import { db as firestoreDb } from '../services/firebase';
import { collection, getDocs } from 'firebase/firestore';
import { AppDatabase } from '../services/db';
import { operationalMasterInventory } from '../services/operationalMasterInventoryService';
import {
  buildAllocationItemFromOption,
  buildMultiVehicleFleetSnapshot,
  distributePassengersAcrossFleet,
  formatFleetSummaryLabel,
  getEligibleFleetForConfigurator,
  recommendFleetCombinations,
  resolveAuthoritativeVehicleCapacity,
  toFleetAllocationRequestItems,
  validateFleetAllocation
} from '../services/fleetAllocationEngine';
import {
  buildQuotationCurrencySnapshot,
  calculateProductPrice,
  calculateProductPriceForAgent,
  calculateQuoteInternalBreakdown
} from '../services/pricingEngine';
import { getInventoryConfigurationSummary } from '../utils/inventoryDisplayHelpers';
import {
  buildBookingItemFromQuoteItem,
  hydrateBookingServiceItem
} from '../services/bookingOperationsSyncService';
import { Product, QuoteItem, Quotation, VehicleMaster } from '../types';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function runAudit() {
  console.log('\n====================================================================');
  console.log('THEUNBOUND — MULTI-VEHICLE FLEET ALLOCATION & PRICING LIVE AUDIT');
  console.log('====================================================================\n');

  // 1. Load LIVE Firestore master_vehicles & products
  const [mvSnap, prodSnap] = await Promise.all([
    getDocs(collection(firestoreDb, 'master_vehicles')),
    getDocs(collection(firestoreDb, 'products'))
  ]);

  const masterVehicles = mvSnap.docs.map(d => ({ id: d.id, ...d.data() })) as VehicleMaster[];
  const allProducts = prodSnap.docs.map(d => ({ id: d.id, ...d.data() })) as Product[];

  // Seed AppDatabase in-memory cache with live Firestore records for deterministic sync calls
  const appDb = AppDatabase.getInstance() as any;
  appDb.setItem('master_vehicles', masterVehicles);
  appDb.setItem('products', allProducts);

  const liveTransfer = allProducts.find(p => p.sku === 'UB-507535') || allProducts.find(p => p.category === 'Transfers');
  const livePrivateTour = allProducts.find(p => p.sku === 'UB-568220') || allProducts.find(p => p.category === 'Private Tours');

  assert(masterVehicles.length >= 3, 'Live Firestore master_vehicles loaded', `${masterVehicles.length} vehicles`);
  assert(Boolean(liveTransfer), 'Live Transfer product loaded', `${liveTransfer?.sku} (${liveTransfer?.name})`);
  assert(Boolean(livePrivateTour), 'Live Private Tour product loaded', `${livePrivateTour?.sku} (${livePrivateTour?.name})`);

  if (!liveTransfer || !livePrivateTour) {
    throw new Error('Missing required live Firestore products.');
  }

  // 2. Authoritative Vehicle Master Capacity Verification (driver seat excluded)
  console.log('\n--- 1. Authoritative Vehicle Master Capacity ---');
  const alphard = masterVehicles.find(v => v.id === 'veh-6391')!;
  const hiace10 = masterVehicles.find(v => v.id === 'veh-8123')!;
  const hiace14 = masterVehicles.find(v => v.id === 'veh-0023')!;

  const capAlphard = resolveAuthoritativeVehicleCapacity(alphard);
  const capHiace10 = resolveAuthoritativeVehicleCapacity(hiace10);
  const capHiace14 = resolveAuthoritativeVehicleCapacity(hiace14);

  assert(
    capAlphard.advertisedSeatingCapacity === 7 && capAlphard.usablePassengerCapacity === 6 && capAlphard.driverSeatsExcluded === 1,
    'Toyota Alphard (7 Seater) capacity resolved from Master Inventory',
    `advertised=${capAlphard.advertisedSeatingCapacity}, usable=${capAlphard.usablePassengerCapacity}, luggage=${capAlphard.luggageCapacity}`
  );
  assert(
    capHiace10.advertisedSeatingCapacity === 10 && capHiace10.usablePassengerCapacity === 9 && capHiace10.driverSeatsExcluded === 1,
    'Toyota Hiace (10 Seater) capacity resolved from Master Inventory',
    `advertised=${capHiace10.advertisedSeatingCapacity}, usable=${capHiace10.usablePassengerCapacity}, luggage=${capHiace10.luggageCapacity}`
  );
  assert(
    capHiace14.advertisedSeatingCapacity === 14 && capHiace14.usablePassengerCapacity === 13 && capHiace14.driverSeatsExcluded === 1,
    'Toyota Hiace (14 Seater) capacity resolved from Master Inventory',
    `advertised=${capHiace14.advertisedSeatingCapacity}, usable=${capHiace14.usablePassengerCapacity}, luggage=${capHiace14.luggageCapacity}`
  );

  // 3. Automatic Upward & Downward Tier Switching — Single Vehicle Type (Hiace 10-Seater = 9 usable)
  console.log('\n--- 2. Automatic Upward & Downward Switching (Hiace 10-Seater Only: 9 usable pax) ---');
  const hiaceOnlyEligible = {
    category: 'Transfers' as const,
    eligibleVehicles: getEligibleFleetForConfigurator(liveTransfer, 'Transfers', { masterVehicles }).eligibleVehicles.filter(
      o => o.vehicle.id === 'veh-8123'
    ),
    pricedVehicles: getEligibleFleetForConfigurator(liveTransfer, 'Transfers', { masterVehicles }).pricedVehicles.filter(
      o => o.vehicle.id === 'veh-8123'
    ),
    unpricedVehicles: [],
    orphanVehicleWarnings: [],
    inactiveVehicleWarnings: []
  };

  const singleTypeSteps: Array<[number, number, number]> = [
    [1, 1, 9],
    [9, 1, 9],
    [10, 2, 18],
    [18, 2, 18],
    [19, 3, 27],
    [10, 2, 18],
    [9, 1, 9],
    [2, 1, 9]
  ];
  for (const [pax, expectedVehs, expectedCap] of singleTypeSteps) {
    const rec = recommendFleetCombinations({
      totalPassengers: pax,
      eligibleResult: hiaceOnlyEligible,
      evaluateCandidatePrice: allocs => {
        const c = calculateProductPrice(liveTransfer, {
          productId: liveTransfer.id,
          pricingTier: 'B2B',
          adults: pax,
          children: 0,
          infants: 0,
          travelDate: '2026-06-15',
          targetCurrency: 'JPY',
          fleetCategory: 'Transfers',
          fleetAllocations: toFleetAllocationRequestItems(allocs)
        });
        return { totalSellingPrice: c.finalTotalSellingPrice, currency: c.currency, fxValid: c.fxDetails?.isValid !== false };
      }
    });
    assert(
      rec.recommended?.totalVehicles === expectedVehs && rec.recommended?.totalCapacity === expectedCap,
      `Hiace 10-Seater auto-allocation for ${pax} pax`,
      `${rec.recommended?.label} (${rec.recommended?.totalVehicles} veh, ${rec.recommended?.totalCapacity} cap, ¥${rec.recommended?.totalSellingPrice})`
    );
  }

  // 4. Full Live 3-Vehicle Fleet Auto Recommendation Upward & Downward (Transfer & Private Tour)
  console.log('\n--- 3. Full Live Fleet Upward & Downward Switching (Transfer UB-507535 & Private Tour UB-568220) ---');
  const transferEligible = getEligibleFleetForConfigurator(liveTransfer, 'Transfers', { masterVehicles });
  const tourEligible = getEligibleFleetForConfigurator(livePrivateTour, 'Private Tours', { masterVehicles });

  assert(transferEligible.pricedVehicles.length === 3, 'All 3 active vehicles priced under Transfers', transferEligible.pricedVehicles.map(v => v.vehicle.name).join(', '));
  assert(tourEligible.pricedVehicles.length === 3, 'All 3 active vehicles priced under Private Tours', tourEligible.pricedVehicles.map(v => v.vehicle.name).join(', '));

  const fullFleetSequence = [2, 6, 7, 9, 10, 13, 15, 18, 19, 22, 26, 19, 15, 10, 9, 6, 2];
  for (const pax of fullFleetSequence) {
    const rec = recommendFleetCombinations({
      totalPassengers: pax,
      eligibleResult: transferEligible,
      evaluateCandidatePrice: allocs => {
        const c = calculateProductPrice(liveTransfer, {
          productId: liveTransfer.id,
          pricingTier: 'B2B',
          adults: pax,
          children: 0,
          infants: 0,
          travelDate: '2026-06-15',
          targetCurrency: 'JPY',
          fleetCategory: 'Transfers',
          fleetAllocations: toFleetAllocationRequestItems(allocs)
        });
        return { totalSellingPrice: c.finalTotalSellingPrice, currency: c.currency, fxValid: c.fxDetails?.isValid !== false };
      }
    });
    const r = rec.recommended!;
    const assignedSum = r.allocations.reduce((s, a) => s + a.assignedPassengers, 0);
    assert(
      Boolean(r) && r.totalCapacity >= pax && assignedSum === pax,
      `Transfer full-fleet auto-switch for ${pax} pax`,
      `${r.label} | ${r.totalVehicles} veh | ${r.totalCapacity} cap | ¥${r.totalSellingPrice}`
    );
  }

  // 5. Mixed Vehicle Selection, Quantity Controls, Validation & Shortage Blocking
  console.log('\n--- 4. Mixed Fleet Selection, Passenger Distribution & Validation ---');
  const optAlphard = transferEligible.pricedVehicles.find(v => v.vehicle.id === 'veh-6391')!;
  const optHiace10 = transferEligible.pricedVehicles.find(v => v.vehicle.id === 'veh-8123')!;

  const mixedRaw = [
    buildAllocationItemFromOption(optAlphard, 1, 0),
    buildAllocationItemFromOption(optHiace10, 1, 0)
  ];
  const mixed15 = distributePassengersAcrossFleet(mixedRaw, 15);
  const val15 = validateFleetAllocation(mixed15, 15, transferEligible.eligibleVehicles, { totalLuggage: 10 });
  assert(
    val15.isValid && val15.totalVehicles === 2 && val15.totalFleetCapacity === 15 && val15.assignedPassengersSum === 15,
    'Mixed fleet 1 × Alphard (6) + 1 × Hiace 10-Seater (9) valid for 15 pax',
    `assigned=[${mixed15.map(a => `${a.vehicleNameSnapshot}:${a.assignedPassengers}`).join(', ')}]`
  );

  // Insufficient capacity blocked with exact shortage
  const val17Short = validateFleetAllocation(mixed15, 17, transferEligible.eligibleVehicles);
  assert(
    !val17Short.isValid && val17Short.shortagePax === 2 && val17Short.suggestedAdditions.length > 0,
    'Insufficient capacity (17 pax vs 15 cap) blocked with exact shortage',
    `shortagePax=${val17Short.shortagePax}, suggestions=${val17Short.suggestedAdditions.length}`
  );

  // Over-assigned passengers on one vehicle blocked
  const badOverAssign = mixed15.map(a =>
    a.vehicleId === 'veh-6391' ? { ...a, assignedPassengers: 8 } : { ...a, assignedPassengers: 7 }
  );
  const valOverAssign = validateFleetAllocation(badOverAssign, 15, transferEligible.eligibleVehicles);
  assert(
    !valOverAssign.isValid,
    'Per-vehicle over-assignment (8 pax in 6-usable Alphard) blocked',
    valOverAssign.blockingErrors[0]
  );

  // Inactive vehicle blocked
  const inactiveHiace: VehicleMaster = { ...hiace10, id: 'veh-inactive-test', status: 'INACTIVE' };
  appDb.setItem('master_vehicles', [...masterVehicles, inactiveHiace]);
  const inactiveAlloc = [{ ...buildAllocationItemFromOption(optHiace10, 1, 5), vehicleId: 'veh-inactive-test' }];
  const valInactive = validateFleetAllocation(inactiveAlloc, 5, transferEligible.eligibleVehicles);
  assert(!valInactive.isValid, 'Inactive vehicle blocked from selection', valInactive.blockingErrors[0]);
  appDb.setItem('master_vehicles', masterVehicles);

  // 6. Strict Category Pricing Separation (Transfers vs Private Tours)
  console.log('\n--- 5. Strict Category Pricing Separation (Transfers vs Private Tours) ---');
  const transfer1Hiace = calculateProductPrice(liveTransfer, {
    productId: liveTransfer.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [{ vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 8 }]
  });
  const transfer2Hiace = calculateProductPrice(liveTransfer, {
    productId: liveTransfer.id,
    pricingTier: 'B2B',
    adults: 16,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [{ vehicleId: 'veh-8123', quantity: 2, assignedPassengers: 16 }]
  });
  const transferMixed = calculateProductPrice(liveTransfer, {
    productId: liveTransfer.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [
      { vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 },
      { vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 9 }
    ]
  });
  const transfer1Alphard = calculateProductPrice(liveTransfer, {
    productId: liveTransfer.id,
    pricingTier: 'B2B',
    adults: 6,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [{ vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 }]
  });
  const tour1Hiace = calculateProductPrice(livePrivateTour, {
    productId: livePrivateTour.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Private Tours',
    fleetAllocations: [{ vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 8 }]
  });
  const tourMixed = calculateProductPrice(livePrivateTour, {
    productId: livePrivateTour.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'JPY',
    fleetCategory: 'Private Tours',
    fleetAllocations: [
      { vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 },
      { vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 9 }
    ]
  });

  assert(
    Math.abs(transfer2Hiace.finalTotalSellingPrice - transfer1Hiace.finalTotalSellingPrice * 2) <= 1,
    '2 × Hiace 10-Seater Transfer price equals 2 × 1-unit Transfer price',
    `1×=¥${transfer1Hiace.finalTotalSellingPrice}, 2×=¥${transfer2Hiace.finalTotalSellingPrice}`
  );
  assert(
    Math.abs(transferMixed.finalTotalSellingPrice - (transfer1Alphard.finalTotalSellingPrice + transfer1Hiace.finalTotalSellingPrice)) <= 1,
    'Mixed Transfer (1×Alphard + 1×Hiace) equals exact sum of independent Central Engine lines',
    `Alphard ¥${transfer1Alphard.finalTotalSellingPrice} + Hiace ¥${transfer1Hiace.finalTotalSellingPrice} = ¥${transferMixed.finalTotalSellingPrice}`
  );
  assert(
    tour1Hiace.finalTotalSellingPrice !== transfer1Hiace.finalTotalSellingPrice && tour1Hiace.nativeTotalNetCost === 75700 && transfer1Hiace.nativeTotalNetCost === 12000,
    'Same vehicle (veh-8123) uses strictly separate Transfers vs Private Tours pricing',
    `Transfer nett=¥${transfer1Hiace.nativeTotalNetCost} (sell ¥${transfer1Hiace.finalTotalSellingPrice}) vs Private Tour nett=¥${tour1Hiace.nativeTotalNetCost} (sell ¥${tour1Hiace.finalTotalSellingPrice})`
  );
  assert(
    tourMixed.nativeTotalNetCost === 70500 + 75700,
    'Mixed Private Tour (1×Alphard + 1×Hiace) uses Private Tours nett rates only',
    `Combined nett=¥${tourMixed.nativeTotalNetCost}, sell=¥${tourMixed.finalTotalSellingPrice}`
  );

  // Cross-category misuse MUST throw
  let crossCatBlocked = false;
  try {
    calculateProductPrice(liveTransfer, {
      productId: liveTransfer.id,
      pricingTier: 'B2B',
      adults: 6,
      children: 0,
      infants: 0,
      travelDate: '2026-06-15',
      targetCurrency: 'JPY',
      fleetCategory: 'Private Tours',
      fleetAllocations: [{ vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 }]
    });
  } catch (e: any) {
    crossCatBlocked = /Strict category isolation violation/i.test(e.message);
  }
  assert(crossCatBlocked, 'Cross-category pricing (Transfer product inside Private Tours fleet) rejected');

  // 7. FX Conversion, Margin Exclusivity & B2B Agent Confidentiality
  console.log('\n--- 6. FX Conversion, Margin Exclusivity & Agent Confidentiality ---');
  const agentMixedINR = calculateProductPriceForAgent(livePrivateTour, {
    productId: livePrivateTour.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'INR',
    productLevelMarginEnabled: false,
    customAgentMarginPercent: 12,
    fleetCategory: 'Private Tours',
    fleetAllocations: [
      { vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 },
      { vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 9 }
    ]
  });
  const agentMixedProductMargin = calculateProductPriceForAgent(livePrivateTour, {
    productId: livePrivateTour.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'INR',
    productLevelMarginEnabled: true,
    customAgentMarginPercent: 25,
    fleetCategory: 'Private Tours',
    fleetAllocations: [
      { vehicleId: 'veh-6391', quantity: 1, assignedPassengers: 6 },
      { vehicleId: 'veh-8123', quantity: 1, assignedPassengers: 9 }
    ]
  });

  const leakedNettKeys = JSON.stringify(agentMixedINR);
  const fxRateVal = agentMixedINR.fxDetails?.effectiveRate;
  assert(
    agentMixedINR.fxDetails?.isValid === true &&
      agentMixedINR.fxDetails?.nativeCurrency === 'JPY' &&
      agentMixedINR.fxDetails?.targetCurrency === 'INR' &&
      typeof fxRateVal === 'number' &&
      fxRateVal > 0 &&
      fxRateVal !== 1,
    'Central FX JPY → INR applied accurately (no rate=1 fallback, no double conversion)',
    `effectiveRate=${fxRateVal}, sell=₹${agentMixedINR.finalTotalSellingPrice}`
  );
  assert(
    !leakedNettKeys.includes('unitNettCostNative') &&
      !leakedNettKeys.includes('lineNettCostNative') &&
      !leakedNettKeys.includes('totalNetCost') &&
      !leakedNettKeys.includes('markupAmount'),
    'B2B Agent multi-vehicle response exposes ZERO internal supplier nett or markup fields'
  );
  assert(
    agentMixedINR.finalTotalSellingPrice !== agentMixedProductMargin.finalTotalSellingPrice &&
      agentMixedINR.activeMarginMode !== agentMixedProductMargin.activeMarginMode,
    'Agency Margin Exclusivity enforced (Product-Level ON vs Agent-Level ON)',
    `Agent-Level(12%)=₹${agentMixedINR.finalTotalSellingPrice} [${agentMixedINR.activeMarginMode}] vs Product-Level=₹${agentMixedProductMargin.finalTotalSellingPrice} [${agentMixedProductMargin.activeMarginMode}]`
  );

  // 8. End-to-End Persistence: QuoteItem -> Breakdown -> Currency Snapshot -> Display Summary -> Booking Service Item
  console.log('\n--- 7. End-to-End Persistence, Quote Breakdown, Display & Booking Sync ---');
  const fleetSnapshot = buildMultiVehicleFleetSnapshot({
    configurationId: 'cfg-test-mixed-15',
    configuratorType: 'TRANSFER',
    productCategoryId: 'Transfers',
    primaryProduct: liveTransfer,
    allocations: mixed15,
    pricingBreakdown: transferMixed.fleetPricingBreakdown,
    totalPassengers: 15,
    combinedFinalSellingPrice: transferMixed.finalTotalSellingPrice,
    currency: 'JPY',
    nativeCurrency: 'JPY',
    fxDetails: transferMixed.fxDetails,
    allocationMode: 'MANUAL_OVERRIDE',
    pricingConfigVersion: 1
  });

  const quoteItem: QuoteItem = {
    id: 'qi-fleet-001',
    product: liveTransfer,
    pax: { adults: 15, children: 0, infants: 0 },
    travelDate: '2026-06-15',
    serviceTime: '10:00',
    category: 'Transfers',
    vehicleId: 'veh-6391',
    vehicleNameSnapshot: formatFleetSummaryLabel(fleetSnapshot.selectedVehicles),
    vehicleTypeSnapshot: 'Mixed Fleet (2 Vehicle Types)',
    vehicleCapacitySnapshot: 15,
    fleetAllocations: fleetSnapshot.selectedVehicles,
    fleetSnapshot,
    configuration_snapshot: {
      fleetAllocations: fleetSnapshot.selectedVehicles,
      fleetSnapshot,
      vehicleCount: 2,
      masterCapacity: 15
    },
    calculation: transferMixed
  };

  const mockQuote: Quotation = {
    id: 'QTE-FLEET-TEST',
    clientName: 'Test Agency',
    destination: 'Japan',
    travelStartDate: '2026-06-15',
    travelEndDate: '2026-06-17',
    adultsCount: 15,
    childrenCount: 0,
    infantsCount: 0,
    currency: 'JPY',
    items: [quoteItem],
    status: 'DRAFT',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as any;

  const breakdown = calculateQuoteInternalBreakdown({
    items: [quoteItem],
    targetCurrency: 'JPY'
  });
  const breakdownSelling =
    (breakdown as any).finalCustomerSellingPrice ??
    (breakdown as any).totalSellingPrice ??
    (breakdown as any).baseSellingPrice ??
    0;
  assert(
    Math.abs(breakdownSelling - transferMixed.finalTotalSellingPrice) <= 1,
    'calculateQuoteInternalBreakdown preserves multi-vehicle fleet price',
    `breakdown=¥${breakdownSelling} vs expected=¥${transferMixed.finalTotalSellingPrice}`
  );

  const currSnapUSD = buildQuotationCurrencySnapshot({
    quoteId: mockQuote.id,
    quoteVersion: 1,
    items: [quoteItem],
    targetCurrency: 'USD'
  });
  const expectedUSD = calculateProductPrice(liveTransfer, {
    productId: liveTransfer.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-06-15',
    targetCurrency: 'USD',
    fleetCategory: 'Transfers',
    fleetAllocations: toFleetAllocationRequestItems(mixed15)
  });
  const snapUSDSelling =
    (currSnapUSD as any).totals?.finalCustomerSellingPrice ??
    (currSnapUSD as any).lineItems?.[0]?.finalLineSellingAmount ??
    0;
  assert(
    Math.abs(snapUSDSelling - expectedUSD.finalTotalSellingPrice) <= 1,
    'buildQuotationCurrencySnapshot re-prices multi-vehicle fleet accurately in USD',
    `snapshot=$${snapUSDSelling} vs centralEngine=$${expectedUSD.finalTotalSellingPrice}`
  );

  const summaryStr = getInventoryConfigurationSummary(quoteItem);
  assert(
    summaryStr.includes('1 × Toyota Alphard (7 Seater) + 1 × Toyota Hiace (10 Seater)') &&
      summaryStr.includes('2 Vehicles') &&
      summaryStr.includes('15 Usable Seats'),
    'getInventoryConfigurationSummary renders full multi-vehicle summary for Preview/PDF/Email',
    summaryStr
  );

  const bookingItem = buildBookingItemFromQuoteItem({
    quote: mockQuote,
    item: quoteItem,
    masterProduct: liveTransfer,
    netCost: transferMixed.totalNetCost,
    finalSellingPrice: transferMixed.finalTotalSellingPrice,
    originalNetCurrency: 'JPY'
  });
  const hydratedBookingItem = hydrateBookingServiceItem(bookingItem);
  assert(
    bookingItem.vehicleCount === 2 &&
      bookingItem.vehicleSeaterCapacity === 15 &&
      String(bookingItem.vehicleType).includes('Toyota Alphard') &&
      String(bookingItem.vehicleType).includes('Toyota Hiace') &&
      hydratedBookingItem.vehicleCount === 2 &&
      hydratedBookingItem.vehicleSeaterCapacity === 15 &&
      Math.abs((bookingItem.sellingPrice || 0) - transferMixed.finalTotalSellingPrice) <= 1,
    'Booking Service Item & Hydration preserve multi-vehicle count, capacity, fleet names, and selling price',
    `vehicleCount=${bookingItem.vehicleCount}, seats=${bookingItem.vehicleSeaterCapacity}, type="${bookingItem.vehicleType}", sell=¥${bookingItem.sellingPrice}`
  );

  // 9. Complete Live Firestore Catalog Orphan / Missing Mapping Audit
  console.log('\n--- 8. Live Firestore Transfers (43) & Private Tours (60) Mapping Audit ---');
  const transfersAll = allProducts.filter(p => p.category === 'Transfers');
  const privateToursAll = allProducts.filter(p => p.category === 'Private Tours');
  const productsWithOrphanTiers: Array<{ sku?: string; category: string; name: string; orphanTierFleetIds: string[] }> = [];
  for (const p of [...transfersAll, ...privateToursAll]) {
    const res = getEligibleFleetForConfigurator(p, p.category as 'Transfers' | 'Private Tours', { masterVehicles });
    if (res.orphanVehicleWarnings.length > 0) {
      const ids = (p.tieredPricing || [])
        .map(t => t.fleetId || (t as any).vehicleId)
        .filter(id => id && !masterVehicles.some(mv => mv.id === id));
      productsWithOrphanTiers.push({
        sku: p.sku,
        category: p.category,
        name: p.name,
        orphanTierFleetIds: Array.from(new Set(ids as string[]))
      });
    }
  }
  console.log(`  Live Transfers audited: ${transfersAll.length}, Private Tours audited: ${privateToursAll.length}`);
  console.log(`  Products with orphan tier fleetIds requiring Admin cleanup: ${productsWithOrphanTiers.length}`);
  productsWithOrphanTiers.forEach(o =>
    console.log(`    - [${o.category}] ${o.sku} | ${o.name} | legacy fleetId(s): ${o.orphanTierFleetIds.join(', ')}`)
  );

  console.log(`\n====================================================================`);
  console.log(`AUDIT SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log(`====================================================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
