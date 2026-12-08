import { db as firestoreDb } from '../services/firebase';
import { collection, getDocs } from 'firebase/firestore';
import { AppDatabase } from '../services/db';
import {
  buildAllocationItemFromOption,
  buildMultiVehicleFleetSnapshot,
  distributePassengersAcrossFleet,
  formatFleetSummaryLabel,
  getEligibleFleetForConfigurator,
  recommendFleetCombinations,
  resolveAuthoritativeVehicleCapacity,
  resolveVehicleCategoryPricingSource,
  toFleetAllocationRequestItems,
  validateFleetAllocation
} from '../services/fleetAllocationEngine';
import {
  buildQuotationCurrencySnapshot,
  calculateProductPrice,
  calculateProductPriceForAgent,
  calculateQuoteInternalBreakdown,
  resolveCapacityPricingTier
} from '../services/pricingEngine';
import {
  buildBookingItemFromQuoteItem,
  hydrateBookingServiceItem
} from '../services/bookingOperationsSyncService';
import { getInventoryConfigurationSummary } from '../utils/inventoryDisplayHelpers';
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
  console.log('\n================================================================================');
  console.log('THEUNBOUND — PRIVATE TOUR & TRANSFER SINGLE SOURCE OF TRUTH ACCEPTANCE SUITE');
  console.log('================================================================================\n');

  // Load LIVE Firestore master_vehicles and products
  const [mvSnap, prodSnap] = await Promise.all([
    getDocs(collection(firestoreDb, 'master_vehicles')),
    getDocs(collection(firestoreDb, 'products'))
  ]);

  const liveMasterVehicles = mvSnap.docs.map(d => ({ id: d.id, ...d.data() })) as VehicleMaster[];
  const liveProducts = prodSnap.docs.map(d => ({ id: d.id, ...d.data() })) as Product[];

  const appDb = AppDatabase.getInstance() as any;
  appDb.setItem('master_vehicles', liveMasterVehicles);
  appDb.setItem('products', liveProducts);

  const liveTransferA =
    liveProducts.find(p => p.sku === 'UB-507535') ||
    liveProducts.find(p => p.category === 'Transfers' && (p.tieredPricing?.length || 0) >= 3);
  const livePrivateTourA =
    liveProducts.find(p => p.sku === 'UB-568220') ||
    liveProducts.find(p => p.category === 'Private Tours' && (p.tieredPricing?.length || 0) >= 3);

  assert(liveMasterVehicles.length >= 3, 'Live Firestore master_vehicles loaded', `${liveMasterVehicles.length} records`);
  assert(Boolean(liveTransferA), 'Live Transfer product A loaded', `${liveTransferA?.sku} (${liveTransferA?.name})`);
  assert(Boolean(livePrivateTourA), 'Live Private Tour product A loaded', `${livePrivateTourA?.sku} (${livePrivateTourA?.name})`);

  if (!liveTransferA || !livePrivateTourA) {
    throw new Error('Required live Firestore products unavailable.');
  }

  const alphard = liveMasterVehicles.find(v => v.id === 'veh-6391')!;
  const hiace10 = liveMasterVehicles.find(v => v.id === 'veh-8123')!;
  const hiace14 = liveMasterVehicles.find(v => v.id === 'veh-0023')!;

  // ============================================================================
  // TEST A — PRODUCT-SPECIFIC CAPACITY PRICING TIERS AUTHORITY (PRIVATE TOURS & TRANSFERS)
  // ============================================================================
  console.log('\n--- TEST A: Product Pricing Authority (Zero Fallback / Zero Cross-Product Reuse) ---');

  // Product B (different prices for exact same vehicle IDs & capacities)
  const transferB: Product = {
    ...liveTransferA,
    id: 'prod-transfer-b-audit',
    sku: 'TRF-B-AUDIT',
    name: 'Transfer B (Distinct Capacity Tiers)',
    tieredPricing: (liveTransferA.tieredPricing || []).map(t => ({
      ...t,
      id: `${t.id || 'tier'}-b`,
      supplierNett: Number(t.supplierNett ?? t.nettPrice ?? 10000) + 15000,
      nettPrice: Number(t.supplierNett ?? t.nettPrice ?? 10000) + 15000,
      netCostPerPax: Number(t.supplierNett ?? t.nettPrice ?? 10000) + 15000
    }))
  };

  const tourB: Product = {
    ...livePrivateTourA,
    id: 'prod-tour-b-audit',
    sku: 'PT-B-AUDIT',
    name: 'Private Tour B (Distinct Capacity Tiers)',
    tieredPricing: (livePrivateTourA.tieredPricing || []).map(t => ({
      ...t,
      id: `${t.id || 'tier'}-b`,
      supplierNett: Number(t.supplierNett ?? t.nettPrice ?? 50000) + 25000,
      nettPrice: Number(t.supplierNett ?? t.nettPrice ?? 50000) + 25000,
      netCostPerPax: Number(t.supplierNett ?? t.nettPrice ?? 50000) + 25000
    }))
  };

  const trfAPrice = calculateProductPrice(liveTransferA, {
    productId: liveTransferA.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [{ vehicleId: hiace10.id, quantity: 1, assignedPassengers: 8 }]
  });
  const trfBPrice = calculateProductPrice(transferB, {
    productId: transferB.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'JPY',
    fleetCategory: 'Transfers',
    fleetAllocations: [{ vehicleId: hiace10.id, quantity: 1, assignedPassengers: 8 }]
  });
  assert(
    trfBPrice.nativeTotalNetCost === (trfAPrice.nativeTotalNetCost || 0) + 15000 &&
      trfBPrice.finalTotalSellingPrice > trfAPrice.finalTotalSellingPrice,
    'Transfer A vs Transfer B retrieve exact own Product-Specific Capacity Pricing Tiers for same vehicle',
    `A nett=¥${trfAPrice.nativeTotalNetCost} (sell ¥${trfAPrice.finalTotalSellingPrice}) vs B nett=¥${trfBPrice.nativeTotalNetCost} (sell ¥${trfBPrice.finalTotalSellingPrice})`
  );

  const ptAPrice = calculateProductPrice(livePrivateTourA, {
    productId: livePrivateTourA.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'JPY',
    fleetCategory: 'Private Tours',
    fleetAllocations: [{ vehicleId: hiace10.id, quantity: 1, assignedPassengers: 8 }]
  });
  const ptBPrice = calculateProductPrice(tourB, {
    productId: tourB.id,
    pricingTier: 'B2B',
    adults: 8,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'JPY',
    fleetCategory: 'Private Tours',
    fleetAllocations: [{ vehicleId: hiace10.id, quantity: 1, assignedPassengers: 8 }]
  });
  assert(
    ptBPrice.nativeTotalNetCost === (ptAPrice.nativeTotalNetCost || 0) + 25000 &&
      ptBPrice.finalTotalSellingPrice > ptAPrice.finalTotalSellingPrice,
    'Private Tour A vs Private Tour B retrieve exact own Product-Specific Capacity Pricing Tiers for same vehicle',
    `A nett=¥${ptAPrice.nativeTotalNetCost} vs B nett=¥${ptBPrice.nativeTotalNetCost}`
  );

  // Legacy vehicleConfig / adultNetPrice / sibling route product MUST NEVER be used when tieredPricing is absent
  const unpricedSameRouteTransfer: Product = {
    ...liveTransferA,
    id: 'prod-transfer-unpriced-audit',
    sku: 'TRF-UNPRICED',
    name: 'Unpriced Transfer With Legacy Fields',
    tieredPricing: [],
    adultNetPrice: 99999,
    vehicleConfig: {
      ...(liveTransferA.vehicleConfig || {}),
      vehicleId: hiace10.id,
      unitVehicleNetCost: 88888,
      totalTransferCost: 88888
    } as any
  };

  const siblingMatchCheck = resolveVehicleCategoryPricingSource(
    hiace10,
    unpricedSameRouteTransfer,
    'Transfers',
    { allProducts: liveProducts, quantity: 1, assignedPassengers: 6 }
  );
  assert(
    !siblingMatchCheck.hasCategoryPricing &&
      Boolean(siblingMatchCheck.missingPricingReason?.includes('TRF-UNPRICED')) &&
      Boolean(siblingMatchCheck.missingPricingReason?.includes(hiace10.id)),
    'Unpriced Transfer ignores legacy vehicleConfig AND ignores same-route sibling products (returns Admin diagnostic)',
    siblingMatchCheck.missingPricingReason
  );

  const unpricedTierRes = resolveCapacityPricingTier({
    product: unpricedSameRouteTransfer,
    passengerCount: 4
  });
  assert(
    !unpricedTierRes.hasMatchedTier &&
      unpricedTierRes.calculatedPrice === 0 &&
      Boolean(unpricedTierRes.validationError?.includes('TRF-UNPRICED')),
    'resolveCapacityPricingTier blocks unpriced Transfer without falling back to legacy vehicleConfig/adultNetPrice'
  );

  let unpricedCalcBlocked = false;
  try {
    calculateProductPrice(unpricedSameRouteTransfer, {
      productId: unpricedSameRouteTransfer.id,
      pricingTier: 'B2B',
      adults: 4,
      children: 0,
      infants: 0,
      travelDate: '2026-07-01',
      targetCurrency: 'JPY'
    });
  } catch (e: any) {
    unpricedCalcBlocked = /Pricing unavailable/i.test(e.message) && e.message.includes('TRF-UNPRICED');
  }
  assert(
    unpricedCalcBlocked,
    'calculateProductPrice throws explicit Pricing Unavailable error (no hardcoded 500 or legacy fallback)'
  );

  // Cross-product allocation injection MUST throw
  let crossProductBlocked = false;
  try {
    calculateProductPrice(liveTransferA, {
      productId: liveTransferA.id,
      pricingTier: 'B2B',
      adults: 6,
      children: 0,
      infants: 0,
      travelDate: '2026-07-01',
      targetCurrency: 'JPY',
      fleetCategory: 'Transfers',
      fleetAllocations: [
        { vehicleId: alphard.id, quantity: 1, assignedPassengers: 6, productId: transferB.id }
      ]
    });
  } catch (e: any) {
    crossProductBlocked = /Strict Single Source of Truth violation/i.test(e.message);
  }
  assert(crossProductBlocked, 'Cross-product fleet allocation pricing attempt strictly rejected');

  // ============================================================================
  // TEST B — RECOMMENDED BEST FIT (USABLE CAPACITY + ELIGIBILITY RULES)
  // ============================================================================
  console.log('\n--- TEST B: Recommended Best Fit (Usable Capacity, Active, Destination & Hub Eligibility) ---');

  const testFleet: VehicleMaster[] = [
    ...liveMasterVehicles,
    { ...hiace10, id: 'veh-inactive-audit', name: 'Inactive Hiace', status: 'INACTIVE' },
    { ...hiace10, id: 'veh-maint-audit', name: 'Maintenance Hiace', status: 'MAINTENANCE' },
    { ...hiace10, id: 'veh-deleted-audit', name: 'Deleted Hiace', status: 'ACTIVE', isDeleted: true } as any,
    { ...hiace10, id: 'veh-wrong-dest-audit', name: 'Korea Hiace', status: 'ACTIVE', destinationId: 'dest-korea', destinationName: 'South Korea' },
    { ...hiace10, id: 'veh-wrong-hub-audit', name: 'Osaka-Only Hiace', status: 'ACTIVE', destinationId: liveTransferA.destinationId, hubId: 'hub-osaka-only', hubName: 'Osaka Only' }
  ];

  const tokyoHubTransfer: Product = {
    ...liveTransferA,
    hubId: 'hub-tokyo-only',
    fromHubId: 'hub-tokyo-only',
    fromHubName: 'Tokyo'
  };

  const eligCheck = getEligibleFleetForConfigurator(tokyoHubTransfer, 'Transfers', {
    masterVehicles: testFleet
  });
  const eligIds = new Set(eligCheck.eligibleVehicles.map(o => o.vehicle.id));

  assert(
    !eligIds.has('veh-inactive-audit') &&
      !eligIds.has('veh-maint-audit') &&
      !eligIds.has('veh-deleted-audit') &&
      !eligIds.has('veh-wrong-dest-audit') &&
      !eligIds.has('veh-wrong-hub-audit'),
    'Inactive, Maintenance, Deleted, Wrong-Destination, and Wrong-Hub vehicles strictly excluded',
    `eligible=[${Array.from(eligIds).join(', ')}]`
  );
  assert(
    eligIds.has(alphard.id) && eligIds.has(hiace10.id) && eligIds.has(hiace14.id),
    'Destination-wide active Fleet Vehicles remain eligible for Tokyo hub product'
  );

  // Verify Recommended Best Fit uses actual usable passenger capacity (6, 9, 13 — NOT advertised 7, 10, 14)
  for (const [label, prod, cat] of [
    ['Transfer', liveTransferA, 'Transfers' as const],
    ['Private Tour', livePrivateTourA, 'Private Tours' as const]
  ] as const) {
    const elig = getEligibleFleetForConfigurator(prod, cat, { masterVehicles: liveMasterVehicles });
    for (const [pax, expectedMinCap, mustNotUseSingleAlphard] of [
      [4, 6, false],
      [6, 6, false],
      [7, 9, true],   // 7 pax MUST NOT fit in 7-seater Alphard (usable = 6)!
      [9, 9, true],
      [10, 13, true], // 10 pax MUST NOT fit in 10-seater Hiace (usable = 9)!
      [13, 13, true],
      [14, 15, true], // 14 pax MUST NOT fit in 14-seater Hiace (usable = 13)!
      [15, 15, true]
    ] as Array<[number, number, boolean]>) {
      const rec = recommendFleetCombinations({
        totalPassengers: pax,
        eligibleResult: elig,
        evaluateCandidatePrice: allocs => {
          const c = calculateProductPrice(prod, {
            productId: prod.id,
            pricingTier: 'B2B',
            adults: pax,
            children: 0,
            infants: 0,
            travelDate: '2026-07-01',
            targetCurrency: 'JPY',
            fleetCategory: cat,
            fleetAllocations: toFleetAllocationRequestItems(allocs)
          });
          return { totalSellingPrice: c.finalTotalSellingPrice, currency: c.currency, fxValid: c.fxDetails?.isValid !== false };
        }
      });
      const r = rec.recommended!;
      const usesOnlyOneAlphard =
        r.allocations.length === 1 && r.allocations[0].vehicleId === alphard.id && r.allocations[0].quantity === 1;
      assert(
        Boolean(r) &&
          r.totalCapacity >= pax &&
          r.totalCapacity >= expectedMinCap &&
          (!mustNotUseSingleAlphard || !usesOnlyOneAlphard),
        `[${label}] Recommended Best Fit for ${pax} pax uses usable capacity >= ${pax}`,
        `${r.label} (${r.totalCapacity} usable pax, ¥${r.totalSellingPrice})`
      );
    }
  }

  // ============================================================================
  // TEST C — ALTERNATIVE VALID COMBINATION & MIXED-FLEET VALIDATION
  // ============================================================================
  console.log('\n--- TEST C: Alternative Valid Combination & Mixed-Fleet Validation ---');

  const ptElig = getEligibleFleetForConfigurator(livePrivateTourA, 'Private Tours', {
    masterVehicles: liveMasterVehicles
  });
  const optAlphard = ptElig.pricedVehicles.find(v => v.vehicle.id === alphard.id)!;
  const optHiace10 = ptElig.pricedVehicles.find(v => v.vehicle.id === hiace10.id)!;

  // Mixed-fleet: 1 × Hiace 10-Seater (9 usable) + 1 × Alphard (6 usable) = 15 usable pax
  const mixed15 = distributePassengersAcrossFleet(
    [buildAllocationItemFromOption(optHiace10, 1, 0), buildAllocationItemFromOption(optAlphard, 1, 0)],
    15
  );
  const valMixed15 = validateFleetAllocation(mixed15, 15, ptElig.eligibleVehicles);
  assert(
    valMixed15.isValid && valMixed15.totalFleetCapacity === 15 && valMixed15.totalVehicles === 2,
    'Mixed-fleet (1 × Hiace 9-pax + 1 × Alphard 6-pax = 15 usable pax) validated for 15 pax'
  );

  // Under-capacity rejected
  const valMixed16 = validateFleetAllocation(mixed15, 16, ptElig.eligibleVehicles);
  assert(
    !valMixed16.isValid && valMixed16.shortagePax === 1,
    'Under-capacity mixed-fleet (15 usable pax for 16 pax) rejected with exact shortage=1'
  );

  // ============================================================================
  // TEST D — MIXED-FLEET PRICING CONSISTENCY, MISSING TIER BLOCK, FX & MARGIN
  // ============================================================================
  console.log('\n--- TEST D: Mixed-Fleet Pricing Consistency, Missing Tier Block, FX & Margin ---');

  // Product with ONLY Alphard priced (missing Hiace 10-Seater tier)
  const partialPricedTour: Product = {
    ...livePrivateTourA,
    id: 'prod-pt-partial-audit',
    sku: 'PT-PARTIAL',
    name: 'Partial Tier Private Tour',
    tieredPricing: (livePrivateTourA.tieredPricing || []).filter(t => t.fleetId === alphard.id)
  };
  const partialElig = getEligibleFleetForConfigurator(partialPricedTour, 'Private Tours', {
    masterVehicles: liveMasterVehicles
  });
  const hiacePartialOpt = partialElig.unpricedVehicles.find(o => o.vehicle.id === hiace10.id);
  assert(
    Boolean(hiacePartialOpt) &&
      Boolean(hiacePartialOpt?.pricing.missingPricingReason?.includes('PT-PARTIAL')) &&
      Boolean(hiacePartialOpt?.pricing.missingPricingReason?.includes(hiace10.id)),
    'Unpriced vehicle in partial-tier product flagged with Admin diagnostic identifying product + vehicle/capacity'
  );

  let mixedUnpricedBlocked = false;
  try {
    calculateProductPrice(partialPricedTour, {
      productId: partialPricedTour.id,
      pricingTier: 'B2B',
      adults: 15,
      children: 0,
      infants: 0,
      travelDate: '2026-07-01',
      targetCurrency: 'JPY',
      fleetCategory: 'Private Tours',
      fleetAllocations: [
        { vehicleId: alphard.id, quantity: 1, assignedPassengers: 6 },
        { vehicleId: hiace10.id, quantity: 1, assignedPassengers: 9 }
      ]
    });
  } catch (e: any) {
    mixedUnpricedBlocked = /Pricing unavailable/i.test(e.message) && e.message.includes('PT-PARTIAL');
  }
  assert(
    mixedUnpricedBlocked,
    'Mixed-fleet containing unpriced vehicle is strictly blocked (no partial/fallback pricing)'
  );

  // FX & Margin applied once on Mixed Fleet (JPY -> INR)
  const mixedAdminJPY = calculateProductPrice(livePrivateTourA, {
    productId: livePrivateTourA.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'JPY',
    productLevelMarginEnabled: false,
    customAgentMarginPercent: 10,
    fleetCategory: 'Private Tours',
    fleetAllocations: [
      { vehicleId: alphard.id, quantity: 1, assignedPassengers: 6 },
      { vehicleId: hiace10.id, quantity: 1, assignedPassengers: 9 }
    ]
  });
  const mixedAgentINR = calculateProductPriceForAgent(livePrivateTourA, {
    productId: livePrivateTourA.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-07-01',
    targetCurrency: 'INR',
    productLevelMarginEnabled: false,
    customAgentMarginPercent: 10,
    fleetCategory: 'Private Tours',
    fleetAllocations: [
      { vehicleId: alphard.id, quantity: 1, assignedPassengers: 6 },
      { vehicleId: hiace10.id, quantity: 1, assignedPassengers: 9 }
    ]
  });
  const fxRate = mixedAgentINR.fxDetails?.effectiveRate || 0;
  const expectedINRFromSingleFX = mixedAdminJPY.finalTotalSellingPrice * fxRate;
  assert(
    mixedAgentINR.fxDetails?.isValid === true &&
      fxRate > 0 &&
      fxRate !== 1 &&
      Math.abs(mixedAgentINR.finalTotalSellingPrice - expectedINRFromSingleFX) <= 2,
    'Central FX JPY → INR applied exactly once (matches JPY selling × effectiveRate)',
    `JPY ¥${mixedAdminJPY.finalTotalSellingPrice} × ${fxRate} = ₹${expectedINRFromSingleFX.toFixed(2)} vs engine ₹${mixedAgentINR.finalTotalSellingPrice}`
  );
  assert(
    (mixedAdminJPY.fleetPricingBreakdown || []).every(l => Boolean(l.pricingTierId) && l.productId === livePrivateTourA.id),
    'Every mixed-fleet line records exact matched Product-Specific pricingTierId on selected product'
  );

  // ============================================================================
  // TEST E — REAL-TIME UPDATES (FLEET CAPACITY/STATUS + PRODUCT TIER PRICE)
  // ============================================================================
  console.log('\n--- TEST E: Real-Time Updates (Fleet Capacity/Status & Product Pricing Tier) ---');

  // Update Hiace 10-Seater usable capacity from 9 -> 8 and test 9 passengers
  const updatedVehiclesCap = liveMasterVehicles.map(v =>
    v.id === hiace10.id ? { ...v, seatingCapacity: 8, usablePassengerCapacity: 8 } : v
  );
  appDb.setItem('master_vehicles', updatedVehiclesCap);
  const eligAfterCapEdit = getEligibleFleetForConfigurator(liveTransferA, 'Transfers');
  const recAfterCapEdit = recommendFleetCombinations({
    totalPassengers: 9,
    eligibleResult: eligAfterCapEdit,
    evaluateCandidatePrice: allocs => {
      const c = calculateProductPrice(liveTransferA, {
        productId: liveTransferA.id,
        pricingTier: 'B2B',
        adults: 9,
        children: 0,
        infants: 0,
        travelDate: '2026-07-01',
        targetCurrency: 'JPY',
        fleetCategory: 'Transfers',
        fleetAllocations: toFleetAllocationRequestItems(allocs)
      });
      return { totalSellingPrice: c.finalTotalSellingPrice, currency: c.currency, fxValid: c.fxDetails?.isValid !== false };
    }
  });
  const hiaceCapNow = resolveAuthoritativeVehicleCapacity(
    eligAfterCapEdit.eligibleVehicles.find(o => o.vehicle.id === hiace10.id)!.vehicle
  ).usablePassengerCapacity;
  assert(
    hiaceCapNow === 8 &&
      recAfterCapEdit.recommended !== null &&
      recAfterCapEdit.recommended.totalCapacity >= 9 &&
      !(recAfterCapEdit.recommended.allocations.length === 1 && recAfterCapEdit.recommended.allocations[0].vehicleId === hiace10.id && recAfterCapEdit.recommended.allocations[0].quantity === 1),
    'Live Fleet Vehicle capacity edit (Hiace 9 → 8 usable pax) immediately upgrades 9-pax recommendation',
    `New recommendation for 9 pax: ${recAfterCapEdit.recommended?.label} (${recAfterCapEdit.recommended?.totalCapacity} usable pax)`
  );

  // Deactivate Hiace 14-Seater and verify it is immediately excluded
  const updatedVehiclesInactive = liveMasterVehicles.map(v =>
    v.id === hiace14.id ? { ...v, status: 'INACTIVE' as const } : v
  );
  appDb.setItem('master_vehicles', updatedVehiclesInactive);
  const eligAfterDeactivate = getEligibleFleetForConfigurator(liveTransferA, 'Transfers');
  assert(
    !eligAfterDeactivate.eligibleVehicles.some(o => o.vehicle.id === hiace14.id) &&
      eligAfterDeactivate.inactiveVehicleWarnings.some(w => w.includes(hiace14.id)),
    'Deactivating Fleet Vehicle (ACTIVE → INACTIVE) immediately removes it from eligible fleet & logs exclusion'
  );

  // Restore live master vehicles
  appDb.setItem('master_vehicles', liveMasterVehicles);

  // ============================================================================
  // TEST F — QUOTATION PERSISTENCE & BOOKING CONVERSION IMMUTABILITY
  // ============================================================================
  console.log('\n--- TEST F: Quotation Snapshot & Booking Conversion Immutability ---');

  const ptMixedCalc = calculateProductPrice(livePrivateTourA, {
    productId: livePrivateTourA.id,
    pricingTier: 'B2B',
    adults: 15,
    children: 0,
    infants: 0,
    travelDate: '2026-07-10',
    targetCurrency: 'USD',
    fleetCategory: 'Private Tours',
    fleetAllocations: toFleetAllocationRequestItems(mixed15)
  });

  const ptSnapshot = buildMultiVehicleFleetSnapshot({
    configurationId: 'cfg-pt-ssot-15',
    configuratorType: 'PRIVATE_TOUR',
    productCategoryId: 'Private Tours',
    primaryProduct: livePrivateTourA,
    allocations: mixed15,
    pricingBreakdown: ptMixedCalc.fleetPricingBreakdown,
    totalPassengers: 15,
    combinedFinalSellingPrice: ptMixedCalc.finalTotalSellingPrice,
    currency: 'USD',
    nativeCurrency: ptMixedCalc.nativeCurrency,
    fxDetails: ptMixedCalc.fxDetails,
    marginMode: ptMixedCalc.activeMarginMode,
    allocationMode: 'MANUAL_OVERRIDE',
    pricingConfigVersion: 1
  });

  assert(
    ptSnapshot.primaryProductId === livePrivateTourA.id &&
      ptSnapshot.primaryProductName === livePrivateTourA.name &&
      (ptSnapshot.pricingTierIds?.length || 0) === 2 &&
      ptSnapshot.selectedVehicles.every(v => Boolean(v.pricingTierId) && Boolean(v.nativeCurrency)) &&
      Boolean(ptSnapshot.fxDetails?.effectiveRate) &&
      Boolean(ptSnapshot.capturedAt),
    'MultiVehicleFleetSnapshot preserves product, vehicles, pricingTierIds, nativeCurrency, FX details, marginMode & timestamp',
    `tierIds=[${ptSnapshot.pricingTierIds?.join(', ')}], USD $${ptSnapshot.combinedFinalSellingPrice}`
  );

  const quoteItemOriginal: QuoteItem = {
    id: 'qi-pt-ssot-001',
    product: livePrivateTourA,
    pax: { adults: 15, children: 0, infants: 0 },
    travelDate: '2026-07-10',
    serviceTime: '09:00',
    category: 'Private Tours',
    vehicleId: ptSnapshot.selectedVehicles[0].vehicleId,
    vehicleNameSnapshot: formatFleetSummaryLabel(ptSnapshot.selectedVehicles),
    vehicleTypeSnapshot: 'Mixed Fleet (2 Vehicle Types)',
    vehicleCapacitySnapshot: 15,
    fleetAllocations: ptSnapshot.selectedVehicles,
    fleetSnapshot: ptSnapshot,
    configuration_snapshot: {
      fleetAllocations: ptSnapshot.selectedVehicles,
      fleetSnapshot: ptSnapshot,
      vehicleCount: 2,
      masterCapacity: 15
    },
    calculation: ptMixedCalc
  };

  // Simulate Save Draft → Reopen (JSON round-trip)
  const reopenedQuote: Quotation = JSON.parse(
    JSON.stringify({
      id: 'QTE-SSOT-PERSIST',
      clientName: 'Audit B2B Partner',
      destination: 'Japan',
      travelStartDate: '2026-07-10',
      travelEndDate: '2026-07-12',
      adultsCount: 15,
      childrenCount: 0,
      infantsCount: 0,
      currency: 'USD',
      items: [quoteItemOriginal],
      status: 'DRAFT',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
  );

  const reopenedItem = reopenedQuote.items[0];
  const breakdown = calculateQuoteInternalBreakdown({ items: [reopenedItem], targetCurrency: 'USD' });
  const breakdownSelling =
    (breakdown as any).finalCustomerSellingPrice ??
    (breakdown as any).totalSellingPrice ??
    (breakdown as any).baseSellingPrice ??
    0;
  const currSnap = buildQuotationCurrencySnapshot({
    quoteId: reopenedQuote.id,
    quoteVersion: 1,
    items: [reopenedItem],
    targetCurrency: 'USD'
  });
  const displaySummary = getInventoryConfigurationSummary(reopenedItem);

  assert(
    Math.abs(breakdownSelling - ptMixedCalc.finalTotalSellingPrice) <= 1 &&
      displaySummary.includes('1 × Toyota Hiace (10 Seater) + 1 × Toyota Alphard (7 Seater)') &&
      displaySummary.includes('15 Usable Seats'),
    'Reopened Draft Quotation preserves exact mixed-fleet price, currency snapshot, and preview summary',
    `breakdown=$${breakdownSelling}, summary="${displaySummary}"`
  );

  // Convert Quotation → Booking
  const bookingItem = buildBookingItemFromQuoteItem({
    quote: reopenedQuote,
    item: reopenedItem,
    masterProduct: livePrivateTourA,
    netCost: ptMixedCalc.totalNetCost,
    finalSellingPrice: ptMixedCalc.finalTotalSellingPrice,
    originalNetCurrency: ptMixedCalc.nativeCurrency
  });

  // NOW mutate live master_vehicles AND live product tiers (simulating later Admin updates)
  const mutatedVehicles = liveMasterVehicles.map(v => ({
    ...v,
    status: 'INACTIVE' as const,
    seatingCapacity: 2,
    usablePassengerCapacity: 2
  }));
  const mutatedProduct: Product = {
    ...livePrivateTourA,
    tieredPricing: (livePrivateTourA.tieredPricing || []).map(t => ({
      ...t,
      supplierNett: Number(t.supplierNett ?? 10000) * 3,
      nettPrice: Number(t.supplierNett ?? 10000) * 3
    }))
  };
  appDb.setItem('master_vehicles', mutatedVehicles);
  appDb.setItem('products', [mutatedProduct]);

  const hydratedAfterMutation = hydrateBookingServiceItem(bookingItem);
  const bookingSnap = (hydratedAfterMutation as any).fleetSnapshot;

  assert(
    hydratedAfterMutation.vehicleCount === 2 &&
      hydratedAfterMutation.vehicleSeaterCapacity === 15 &&
      Math.abs((hydratedAfterMutation.sellingPrice || 0) - ptMixedCalc.finalTotalSellingPrice) <= 1 &&
      bookingSnap?.combinedFinalSellingPrice === ptMixedCalc.finalTotalSellingPrice &&
      (bookingSnap?.pricingTierIds?.length || 0) === 2 &&
      String(hydratedAfterMutation.vehicleType).includes('Toyota Alphard') &&
      String(hydratedAfterMutation.vehicleType).includes('Toyota Hiace'),
    'Converted Booking snapshot stays 100% immutable after subsequent Admin Fleet & Tier edits',
    `count=${hydratedAfterMutation.vehicleCount}, seats=${hydratedAfterMutation.vehicleSeaterCapacity}, sell=$${hydratedAfterMutation.sellingPrice}, tiers=${bookingSnap?.pricingTierIds?.length}`
  );

  // Restore original in-memory caches
  appDb.setItem('master_vehicles', liveMasterVehicles);
  appDb.setItem('products', liveProducts);

  console.log('\n================================================================================');
  console.log(`SINGLE SOURCE OF TRUTH ACCEPTANCE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
