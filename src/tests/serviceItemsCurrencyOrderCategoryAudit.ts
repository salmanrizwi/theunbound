import * as XLSX from 'xlsx';
import { AppDatabase } from '../services/db';
import { currencyEngine } from '../services/currencyEngine';
import { currencyConversionService } from '../services/currencyConversionService';
import {
  convertServiceAmountWithCentralFx,
  distributeConsolidatedCommercialPrice,
  resolveAuthoritativeCategory,
  sortItemsByQuotationSequence,
  validateConsolidatedCurrency
} from '../services/supplierAllocationEngine';
import {
  hydrateBookingServiceItem,
  syncMissingServiceContentFromQuotation
} from '../services/bookingOperationsSyncService';
import {
  buildBookingOrderEmailContent,
  buildDraftBookingOrder,
  convertBookingOrderCurrencyWithCentralFx,
  saveBookingOrderVersion
} from '../services/bookingOrderEngine';
import { generateBookingOrderPDF } from '../services/bookingDocumentPdfService';
import { generateBookingOrderExcel } from '../services/bookingOrderExcelService';
import {
  Booking,
  BookingItem,
  CurrencyCode,
  Product,
  Quotation,
  Supplier,
  User
} from '../types';

if (typeof (globalThis as any).localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear()
  };
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function assertApprox(actual: number, expected: number, tolerance: number, label: string): void {
  const ok = Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
  assert(ok, label, ok ? undefined : `expected ${expected} (±${tolerance}), got ${actual}`);
}

// ============================================================================
// ACCEPTANCE AUDIT SUITE:
//   1. Service Items & Supplier Allocation Currency Conversion (Central FX Engine)
//   2. Authoritative Quotation Sequence Preservation (Quote -> Booking -> Allocation -> Order -> PDF/Email/Excel)
//   3. Exact Product Management Category Synchronisation & Supplier Eligibility Revalidation
// ============================================================================

async function runAudit() {
  console.log('\n======================================================================');
  console.log('SERVICE ITEMS CURRENCY, QUOTATION ORDER & PRODUCT CATEGORY AUDIT');
  console.log('======================================================================\n');

  const db = AppDatabase.getInstance();

  const adminUser: User = {
    id: 'audit-ops-admin',
    name: 'Operations Admin',
    displayName: 'Operations Admin',
    email: 'ops.admin@theunbound.in',
    role: 'ADMIN',
    status: 'ACTIVE'
  } as unknown as User;

  // --------------------------------------------------------------------------
  // Configure deterministic approved FX rates in the existing Central FX Engine
  // (No hardcoded rates in business logic — rates live strictly in currencyEngine)
  // --------------------------------------------------------------------------
  const fxRates: Array<{ from: CurrencyCode; to: CurrencyCode; rate: number }> = [
    { from: 'JPY', to: 'INR', rate: 0.58 },
    { from: 'INR', to: 'JPY', rate: 1.724138 },
    { from: 'JPY', to: 'USD', rate: 0.0067 },
    { from: 'USD', to: 'JPY', rate: 149.2537 },
    { from: 'USD', to: 'INR', rate: 86.5 },
    { from: 'INR', to: 'USD', rate: 0.011561 }
  ];
  for (const r of fxRates) {
    currencyEngine.setExchangeRate(r.from, r.to, r.rate, {
      updateInverse: false,
      provider: 'Audit approved rate'
    });
  }

  // ==========================================================================
  // SECTION 1: CENTRAL FX ENGINE CURRENCY CONVERSION
  // ==========================================================================
  console.log('--- SECTION 1: Central FX Engine Currency Conversion ---');

  // T1.1: JPY 10,000 -> INR via central FX engine (never displays INR 10,000)
  const jpyToInr = convertServiceAmountWithCentralFx(10000, 'JPY', 'INR', { contextLabel: 'T1.1' });
  assert(jpyToInr.valid, 'T1.1a JPY 10,000 -> INR succeeds via central FX engine');
  assertApprox(jpyToInr.convertedAmount, 5800, 0.01, 'T1.1b JPY 10,000 converts to INR 5,800 (not 10,000)');
  assert(jpyToInr.convertedAmount !== 10000, 'T1.1c Never keeps original numeric value under new currency label');
  assertApprox(jpyToInr.appliedFxRate, 0.58, 0.0001, 'T1.1d Records exact approved FX rate (0.58)');
  assert(Boolean(jpyToInr.fxRateTimestamp && jpyToInr.fxSource), 'T1.1e Captures FX timestamp and source');

  // T1.2: Same-currency identity returns exact value with rate = 1
  const jpyIdentity = convertServiceAmountWithCentralFx(10000, 'JPY', 'JPY');
  assert(jpyIdentity.valid && jpyIdentity.convertedAmount === 10000 && jpyIdentity.appliedFxRate === 1, 'T1.2 Same-currency identity preserves exact 10,000 @ rate 1');

  // T1.3: Missing / paused FX pair blocks cleanly, never defaults to rate = 1, logs diagnostic
  const beforeDiagCount = currencyConversionService.getDiagnosticLogs().length;
  // Pause JPY -> EUR (direct pair explicitly paused blocks without fallback)
  currencyEngine.setExchangeRate('JPY', 'EUR', 0.0061, { provider: 'Audit temp' });
  currencyEngine.setPairAvailability('JPY', 'EUR', false, 'PAUSE');
  const pausedConv = convertServiceAmountWithCentralFx(10000, 'JPY', 'EUR', { contextLabel: 'T1.3' });
  assert(!pausedConv.valid, 'T1.3a Paused FX pair JPY -> EUR is strictly blocked');
  assert(Number.isNaN(pausedConv.convertedAmount), 'T1.3b Blocked conversion never defaults to rate = 1 or raw amount');
  assert(Boolean(pausedConv.error && pausedConv.error.length > 10), 'T1.3c Returns explicit FX error message');
  assert(currencyConversionService.getDiagnosticLogs().length > beforeDiagCount, 'T1.3d Logs FX block diagnostic');
  // Unpause after test
  currencyEngine.setPairAvailability('JPY', 'EUR', true);

  // ==========================================================================
  // SECTION 2: AUTHORITATIVE PRODUCT MANAGEMENT CATEGORIES & 6-ITEM QUOTATION
  // ==========================================================================
  console.log('\n--- SECTION 2: Product Management Categories & 6-Item Quotation Sequence ---');

  const allAuthoritativeCategories: Array<{
    id: string;
    name: string;
    category: Product['category'];
    dayNumber: number;
    serviceDate: string;
    netCost: number;
    netCurrency: CurrencyCode;
    sellingPrice: number;
  }> = [
    {
      id: 'prod-seq-1',
      name: 'Zebra Private Yacht Charter', // Deliberately starts with Z on Day 1 to defeat alphabetical sorting!
      category: 'Private Yacht',
      dayNumber: 1,
      serviceDate: '2026-07-12',
      netCost: 10000,
      netCurrency: 'JPY',
      sellingPrice: 14000
    },
    {
      id: 'prod-seq-2',
      name: 'Alpha Bullet Rail Pass', // Starts with A on Day 1 (appears AFTER Zebra!)
      category: 'Rail',
      dayNumber: 1,
      serviceDate: '2026-07-12',
      netCost: 20000,
      netCurrency: 'JPY',
      sellingPrice: 26000
    },
    {
      id: 'prod-seq-3',
      name: 'Kyoto Kaiseki Fine Dining',
      category: 'Lunch / Dinner Restaurant',
      dayNumber: 2,
      serviceDate: '2026-07-13',
      netCost: 15000,
      netCurrency: 'JPY',
      sellingPrice: 20000
    },
    {
      id: 'prod-seq-4',
      // Misleading product name ("Boat Transfer Buffet") with Product Management category = "Tickets" (starts with B after K on Day 2)
      name: 'Boat Transfer Buffet Observatory Entry',
      category: 'Tickets',
      dayNumber: 2,
      serviceDate: '2026-07-13',
      netCost: 8000,
      netCurrency: 'JPY',
      sellingPrice: 11000
    },
    {
      id: 'prod-seq-5',
      name: 'Narita Airport Sedan Transfer',
      category: 'Transfers',
      dayNumber: 3,
      serviceDate: '2026-07-14',
      netCost: 12000,
      netCurrency: 'JPY',
      sellingPrice: 16000
    },
    {
      id: 'prod-seq-6',
      name: 'Nara Licensed Heritage Guide',
      category: 'Guides',
      dayNumber: 4,
      serviceDate: '2026-07-15',
      netCost: 18000,
      netCurrency: 'JPY',
      sellingPrice: 24000
    }
  ];

  // Also test Private Tours, Group Tours, Ferry in category resolver
  const extraCatProducts: Array<{ id: string; name: string; category: Product['category'] }> = [
    { id: 'prod-cat-pt', name: 'Tokyo Heritage Walk', category: 'Private Tours' },
    { id: 'prod-cat-gt', name: 'Mt Fuji Shared Coach', category: 'Group Tours' },
    { id: 'prod-cat-fe', name: 'Miyajima Express Crossing', category: 'Ferry' }
  ];

  db.saveDestination(
    {
      id: 'dest-japan-audit',
      name: 'Japan',
      code: 'JPN',
      country: 'Japan',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );
  db.saveRegion(
    {
      id: 'reg-kanto-audit',
      name: 'Kanto & Kansai',
      destinationId: 'dest-japan-audit',
      destinationName: 'Japan',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );
  db.saveCityHub(
    {
      id: 'hub-tokyo-audit',
      name: 'Tokyo',
      destinationId: 'dest-japan-audit',
      destinationName: 'Japan',
      regionId: 'reg-kanto-audit',
      regionName: 'Kanto & Kansai',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );

  const geoFields = {
    regionId: 'reg-kanto-audit',
    region: 'Kanto & Kansai',
    destinationId: 'dest-japan-audit',
    destination: 'Japan',
    destinationName: 'Japan',
    hubId: 'hub-tokyo-audit',
    hubIds: ['hub-tokyo-audit'],
    hub: 'Tokyo',
    city: 'Tokyo',
    country: 'Japan'
  };

  const productMap = new Map<string, Product>();
  const savedProducts: Product[] = [];

  for (const spec of allAuthoritativeCategories) {
    const prod: Product = {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      ...geoFields,
      currency: spec.netCurrency,
      netPrice: spec.netCost,
      price: spec.sellingPrice,
      description: `Authoritative Product Management description for ${spec.name}`,
      status: 'ACTIVE'
    } as unknown as Product;
    db.saveProduct(prod, adminUser);
    productMap.set(prod.id, prod);
    savedProducts.push(prod);
  }

  for (const extra of extraCatProducts) {
    const prod: Product = {
      id: extra.id,
      name: extra.name,
      category: extra.category,
      ...geoFields,
      currency: 'JPY',
      netPrice: 5000,
      price: 7000,
      status: 'ACTIVE'
    } as unknown as Product;
    db.saveProduct(prod, adminUser);
    productMap.set(prod.id, prod);
  }

  // Verify ALL 9 Product Management categories resolve 1:1 without lossy collapse or name inference
  const all9Specs = [
    ...allAuthoritativeCategories.map(s => ({ id: s.id, name: s.name, expected: s.category })),
    ...extraCatProducts.map(s => ({ id: s.id, name: s.name, expected: s.category }))
  ];
  for (const sp of all9Specs) {
    const resolved = resolveAuthoritativeCategory(
      { id: `chk-${sp.id}`, productId: sp.id, productName: sp.name } as BookingItem,
      productMap.get(sp.id) || null,
      null
    );
    assert(
      resolved.categoryLabel === sp.expected && resolved.sourceCategoryLabel === sp.expected,
      `T2.1 Exact Product Management category "${sp.expected}" preserved for "${sp.name}"`,
      `got "${resolved.categoryLabel}"`
    );
  }

  // Create active supplier covering all categories for consolidated allocation test
  const multiSupplier: Supplier = {
    id: 'sup-japan-master',
    name: 'Nippon Elite DMC Ground Ops',
    email: 'ops@nipponelite.jp',
    phone: '+81-3-5555-0199',
    contactPerson: 'Kenji Sato',
    destination: 'Japan',
    city: 'Tokyo',
    status: 'ACTIVE',
    categories: ['DMC_GROUND', 'YACHT', 'TRANSPORT', 'TOURS', 'TICKETING', 'GUIDE', 'DINING', 'EXPERIENCE', 'TRANSFERS']
  } as unknown as Supplier;
  db.saveSupplier(multiSupplier, adminUser);

  // Create ticket-only supplier for category-change eligibility revalidation test
  const ticketOnlySupplier: Supplier = {
    id: 'sup-tickets-only',
    name: 'Japan Attractions Ticketing Desk',
    email: 'tickets@japanattractions.jp',
    phone: '+81-3-5555-0200',
    contactPerson: 'Yuki Tanaka',
    destination: 'Japan',
    city: 'Tokyo',
    status: 'ACTIVE',
    categories: ['TICKETING']
  } as unknown as Supplier;
  db.saveSupplier(ticketOnlySupplier, adminUser);

  // Build authoritative 6-item Quotation in explicit quotation sequence 1..6
  const quoteId = `QT-AUDIT-SEQ-${Date.now()}`;
  const quotation: Quotation = {
    id: quoteId,
    quoteNumber: quoteId,
    status: 'CONFIRMED',
    version: 1,
    destination: 'Japan',
    country: 'Japan',
    currency: 'JPY',
    travelStartDate: '2026-07-12',
    travelEndDate: '2026-07-15',
    customer: {
      name: 'Aarav Mehta',
      leadTravelerName: 'Aarav Mehta',
      email: 'aarav@agency.in',
      totalAdults: 2,
      totalChildren: 0,
      totalInfants: 0,
      totalPax: 2
    },
    itineraryDays: [
      { id: 'day-id-1', dayNumber: 1, date: '2026-07-12', theme: 'Arrival & Tokyo Highlights', overview: 'Day 1 narrative overview' },
      { id: 'day-id-2', dayNumber: 2, date: '2026-07-13', theme: 'Kyoto & Nara Heritage', overview: 'Day 2 narrative overview' },
      { id: 'day-id-3', dayNumber: 3, date: '2026-07-14', theme: 'Tokyo Bay Yacht Cruise', overview: 'Day 3 narrative overview' },
      { id: 'day-id-4', dayNumber: 4, date: '2026-07-15', theme: 'Departure Transfer', overview: 'Day 4 narrative overview' }
    ] as any,
    items: allAuthoritativeCategories.map((spec, idx) => ({
      id: `qitem-${idx + 1}`,
      productId: spec.id,
      productName: spec.name,
      category: spec.category,
      quotationSequence: idx + 1,
      dayNumber: spec.dayNumber,
      dayId: `day-id-${spec.dayNumber}`,
      serviceDate: spec.serviceDate,
      destination: 'Japan',
      city: 'Tokyo',
      hub: 'Tokyo',
      product: productMap.get(spec.id),
      currency: spec.netCurrency,
      supplierCurrency: spec.netCurrency,
      netPrice: spec.netCost,
      unitNetPrice: spec.netCost,
      supplierPrice: spec.netCost,
      totalPrice: spec.sellingPrice,
      price: spec.sellingPrice,
      calculation: {
        totalNetCost: spec.netCost,
        finalTotalSellingPrice: spec.sellingPrice,
        currency: spec.netCurrency
      },
      quantity: 1,
      adults: 2,
      children: 0,
      infants: 0,
      totalPax: 2
    })) as any,
    totalAmount: allAuthoritativeCategories.reduce((s, i) => s + i.sellingPrice, 0),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as any;

  db.saveQuote(quotation, adminUser);

  // Convert Quotation -> Confirmed Booking
  const booking = db.convertQuotationToBooking(quotation.id, adminUser);
  assert(Boolean(booking), 'T2.2a Quotation converts to Confirmed Booking cleanly');
  if (!booking) throw new Error('Booking conversion failed');

  const expectedProductIds = allAuthoritativeCategories.map(s => s.id);
  const actualBookingProductIds = (booking.items || []).map(i => i.productId);
  assert(
    JSON.stringify(actualBookingProductIds) === JSON.stringify(expectedProductIds),
    'T2.2b Booking Service Items preserve EXACT original quotation sequence [1..6] (neither alphabetical nor date-sorted)',
    `got ${JSON.stringify(actualBookingProductIds)}`
  );
  assert(
    (booking.items || []).every((it, idx) => it.quotationSequence === idx + 1),
    'T2.2c Every BookingItem carries 1-based quotationSequence matching quotation'
  );
  assert(
    (booking.items || []).every((it, idx) => it.category === allAuthoritativeCategories[idx].category && it.categorySnapshotLocked === true),
    'T2.2d Every BookingItem stores exact Product Management category with locked confirmed snapshot'
  );

  // T2.3: Shuffling items in memory still yields exact quotation sequence via sortItemsByQuotationSequence
  const shuffled = [...booking.items].reverse();
  const resorted = sortItemsByQuotationSequence(shuffled);
  assert(
    JSON.stringify(resorted.map(i => i.productId)) === JSON.stringify(expectedProductIds),
    'T2.3 sortItemsByQuotationSequence deterministically restores exact [1..6] order from shuffled array'
  );

  // ==========================================================================
  // SECTION 3: CONSOLIDATED ALLOCATION (FX CONVERSION + OUT-OF-ORDER SELECTION)
  // ==========================================================================
  console.log('\n--- SECTION 3: Consolidated Allocation (FX Conversion + Quotation Order) ---');

  // Select items out of order by click: [#5, #2, #1] -> must store [#1, #2, #5]
  const item1 = booking.items[0]; // seq 1, JPY 10,000
  const item2 = booking.items[1]; // seq 2, JPY 20,000
  const item5 = booking.items[4]; // seq 5, JPY 12,000
  const outOfOrderSelection = [item5.id, item2.id, item1.id];

  // Convert JPY items into INR via central FX engine (JPY -> INR = 0.58)
  // Expected INR Nett: 10000*0.58 + 20000*0.58 + 12000*0.58 = 5800 + 11600 + 6960 = 24360 INR
  const consolPreview = distributeConsolidatedCommercialPrice({
    items: [item5, item2, item1],
    booking,
    productMap,
    hotelMap: new Map(),
    consolidatedCommercialPrice: 28000,
    allocationMethod: 'PROPORTIONAL_NET_COST',
    authorizedCommonCurrency: 'INR',
    useCentralFxEngine: true
  });
  assert(consolPreview.valid, 'T3.1a Consolidated preview in INR succeeds via central FX engine', consolPreview.errors.join('; '));
  assertApprox(consolPreview.totalNetCost, 24360, 0.01, 'T3.1b Consolidated Total Net Cost in INR = 24,360 (exact FX sum)');
  assert(consolPreview.reconciliationDelta === 0, 'T3.1c Proportional distribution reconciles with 0.00 variance');
  assert(
    JSON.stringify(consolPreview.itemAllocations.map(a => a.serviceItemId)) === JSON.stringify([item1.id, item2.id, item5.id]),
    'T3.1d Consolidated itemAllocations follow exact quotation sequence [#1, #2, #5] ignoring click order [#5, #2, #1]'
  );
  assert(
    consolPreview.itemAllocations[0].originalNetCurrency === 'JPY' &&
      consolPreview.itemAllocations[0].originalNetCost === 10000 &&
      consolPreview.itemAllocations[0].appliedFxRate === 0.58,
    'T3.1e Preserves immutable originalNetCost (10,000 JPY) & appliedFxRate (0.58) on consolidated item distribution'
  );

  // Mixed source currencies test: JPY 10,000 (INR 5,800) + USD 200 (INR 17,300) = INR 23,100
  const mixedUsdItem: BookingItem = {
    ...item2,
    id: 'mixed-usd-item',
    quotationSequence: 2,
    supplierCurrency: 'USD',
    originalNetCurrency: 'USD',
    originalNetPrice: 200,
    netPrice: 200,
    supplierPrice: 200,
    unitNetPrice: 200
  };
  const blockedMixed = validateConsolidatedCurrency([item1, mixedUsdItem], booking, productMap, new Map());
  assert(!blockedMixed.valid, 'T3.2a Mixed currencies (JPY + USD) without target FX currency are strictly blocked');

  const mixedConverted = distributeConsolidatedCommercialPrice({
    items: [mixedUsdItem, item1],
    booking,
    productMap,
    hotelMap: new Map(),
    consolidatedCommercialPrice: 25000,
    allocationMethod: 'PROPORTIONAL_NET_COST',
    authorizedCommonCurrency: 'INR',
    useCentralFxEngine: true
  });
  assert(mixedConverted.valid, 'T3.2b Mixed currencies (JPY 10,000 + USD 200) convert cleanly to INR via central FX engine');
  assertApprox(mixedConverted.totalNetCost, 23100, 0.01, 'T3.2c Mixed JPY 10,000 + USD 200 = INR 23,100 (5,800 + 17,300)');
  assert(
    mixedConverted.fxSnapshot?.appliedRates['JPY_INR'] === 0.58 &&
      mixedConverted.fxSnapshot?.appliedRates['USD_INR'] === 86.5,
    'T3.2d Single fxSnapshot records both JPY_INR and USD_INR rates'
  );

  // Persist Consolidated Supplier Allocation via db.createConsolidatedSupplierAllocation
  const createConsolRes = db.createConsolidatedSupplierAllocation(
    {
      bookingId: booking.id,
      serviceItemIds: outOfOrderSelection,
      supplierId: multiSupplier.id,
      consolidatedCommercialPrice: 28000,
      allocationMethod: 'PROPORTIONAL_NET_COST',
      authorizedCommonCurrency: 'INR',
      status: 'ALLOCATED'
    },
    adminUser
  );
  assert(createConsolRes.success && Boolean(createConsolRes.allocation), 'T3.3a Persisted Consolidated Allocation in INR succeeds', createConsolRes.error);
  assert(
    JSON.stringify(createConsolRes.allocation?.serviceItemIds) === JSON.stringify([item1.id, item2.id, item5.id]),
    'T3.3b Persisted Consolidated Allocation stores quotation-ordered serviceItemIds [#1, #2, #5]'
  );

  // ==========================================================================
  // SECTION 4: BOOKING ORDER FX CONVERSION, NO DOUBLE-CONVERSION & PARITY (UI/PDF/EMAIL/EXCEL)
  // ==========================================================================
  console.log('\n--- SECTION 4: Booking Order FX, Quotation Order & PDF/Email/Excel Parity ---');

  const item3 = booking.items[2]; // seq 3, JPY 15,000
  const item4 = booking.items[3]; // seq 4, JPY 8,000
  const item6 = booking.items[5]; // seq 6, JPY 18,000

  // Build Booking Order with out-of-order click selection [#6, #3, #4] in native JPY first
  const draftRes = buildDraftBookingOrder({
    booking: db.getBookingById(booking.id, adminUser) || booking,
    serviceItemIds: [item6.id, item3.id, item4.id],
    existingOrders: [],
    allocations: db.getBookingConsolidatedAllocations(booking.id),
    products: savedProducts,
    hotels: [],
    suppliers: [multiSupplier, ticketOnlySupplier],
    user: adminUser
  });
  assert(draftRes.ok && Boolean(draftRes.draft), 'T4.1a Draft Booking Order builds cleanly', draftRes.error);
  const jpyOrder = draftRes.draft!;
  assert(
    JSON.stringify(jpyOrder.serviceItemIds) === JSON.stringify([item3.id, item4.id, item6.id]),
    'T4.1b Booking Order preserves exact quotation sequence [#3, #4, #6] ignoring click order [#6, #3, #4]'
  );
  assert(jpyOrder.currency === 'JPY' && jpyOrder.totalNettPrice === 41000, 'T4.1c Native JPY order total = JPY 41,000 (15,000 + 8,000 + 18,000)');
  assert(
    jpyOrder.items[0].categoryLabel === 'Lunch / Dinner Restaurant' &&
      jpyOrder.items[1].categoryLabel === 'Tickets' &&
      jpyOrder.items[2].categoryLabel === 'Guides',
    'T4.1d Booking Order preserves exact Product Management categories'
  );

  // Convert Booking Order: JPY -> INR -> USD -> JPY (ZERO double-conversion drift!)
  const toInr = convertBookingOrderCurrencyWithCentralFx(jpyOrder, 'INR');
  assert(toInr.ok && Boolean(toInr.order), 'T4.2a Booking Order JPY -> INR conversion succeeds');
  const inrOrder = toInr.order!;
  // 15000*0.58=8700, 8000*0.58=4640, 18000*0.58=10440 => total 23780 INR
  assertApprox(inrOrder.totalNettPrice, 23780, 0.01, 'T4.2b Booking Order INR total = 23,780 (exact FX conversion, NOT 41,000)');
  assertApprox(inrOrder.items[0].totalNettPrice, 8700, 0.01, 'T4.2c Item #3 JPY 15,000 -> INR 8,700');
  assertApprox(inrOrder.items[1].totalNettPrice, 4640, 0.01, 'T4.2d Item #4 JPY 8,000 -> INR 4,640');
  assertApprox(inrOrder.items[2].totalNettPrice, 10440, 0.01, 'T4.2e Item #6 JPY 18,000 -> INR 10,440');
  assert(
    inrOrder.items[0].originalNettPrice === 15000 && inrOrder.items[0].originalCurrency === 'JPY',
    'T4.2f Immutable originalNettPrice (15,000) & originalCurrency (JPY) preserved on converted order'
  );

  const toUsd = convertBookingOrderCurrencyWithCentralFx(inrOrder, 'USD');
  assert(toUsd.ok && Boolean(toUsd.order), 'T4.3a Booking Order INR -> USD converts directly from immutable JPY original');
  const usdOrder = toUsd.order!;
  // Direct from JPY original @ 0.0067: 15000*0.0067=100.50, 8000*0.0067=53.60, 18000*0.0067=120.60 => 274.70 USD
  assertApprox(usdOrder.totalNettPrice, 274.7, 0.01, 'T4.3b Direct from JPY original produces exact USD 274.70 (zero cascading INR->USD drift)');

  const backToJpy = convertBookingOrderCurrencyWithCentralFx(usdOrder, 'JPY');
  assert(backToJpy.ok && Boolean(backToJpy.order), 'T4.3c Booking Order USD -> JPY round-trip succeeds');
  assert(
    backToJpy.order!.totalNettPrice === 41000 &&
      backToJpy.order!.items[0].totalNettPrice === 15000 &&
      backToJpy.order!.items[1].totalNettPrice === 8000 &&
      backToJpy.order!.items[2].totalNettPrice === 18000,
    'T4.3d Switching JPY -> INR -> USD -> JPY restores EXACT original JPY amounts (41,000) with ZERO drift'
  );

  // Blocked FX conversion does not mutate order
  currencyEngine.setPairAvailability('JPY', 'EUR', false, 'PAUSE');
  const blockedOrderConv = convertBookingOrderCurrencyWithCentralFx(inrOrder, 'EUR');
  assert(!blockedOrderConv.ok, 'T4.4a Booking Order conversion blocked when JPY -> EUR rate is paused');
  assert(inrOrder.currency === 'INR' && inrOrder.totalNettPrice === 23780, 'T4.4b Blocked conversion leaves order untouched');
  currencyEngine.setPairAvailability('JPY', 'EUR', true);

  // Save converted INR Booking Order & verify persistence + PDF / Email / Excel parity
  const savedOrderRes = saveBookingOrderVersion({
    existingOrder: null,
    candidateOrder: inrOrder,
    actor: adminUser,
    editReason: 'Audit INR Booking Order'
  });
  db.upsertBookingOrder(savedOrderRes.order, adminUser);
  const reloadedOrder = db.getBookingOrderById(savedOrderRes.order.id, adminUser);
  assert(
    Boolean(reloadedOrder) &&
      reloadedOrder!.currency === 'INR' &&
      reloadedOrder!.totalNettPrice === 23780 &&
      JSON.stringify(reloadedOrder!.serviceItemIds) === JSON.stringify([item3.id, item4.id, item6.id]),
    'T4.5 Reopened Booking Order persists converted INR totals & exact quotation sequence'
  );

  // Email Parity (HTML + Text)
  const emailOut = buildBookingOrderEmailContent(reloadedOrder!, booking);
  const posItem3Email = emailOut.htmlBody.indexOf('Kyoto Kaiseki Fine Dining');
  const posItem4Email = emailOut.htmlBody.indexOf('Boat Transfer Buffet Observatory Entry');
  const posItem6Email = emailOut.htmlBody.indexOf('Nara Licensed Heritage Guide');
  assert(
    posItem3Email > 0 && posItem3Email < posItem4Email && posItem4Email < posItem6Email,
    'T4.6a Email HTML renders activities in exact quotation sequence [#3 -> #4 -> #6]'
  );
  assert(
    emailOut.htmlBody.includes('INR 23,780.00') &&
      emailOut.htmlBody.includes('JPY-&gt;INR @ 0.58') &&
      emailOut.textBody.includes('JPY->INR @ 0.58') &&
      emailOut.htmlBody.includes('Lunch / Dinner Restaurant'),
    'T4.6b Email HTML & Text show converted INR total, FX basis, and exact Product Management category'
  );

  // PDF Parity
  const pdfOut = generateBookingOrderPDF(reloadedOrder!, booking);
  assert(pdfOut.pageCount >= 1 && !pdfOut.layoutAudit.hasOverlap && !pdfOut.layoutAudit.hasClipping, 'T4.7a Booking Order PDF generates cleanly with zero overlap/clipping');
  const pdfText = new TextDecoder('latin1').decode(pdfOut.toUint8Array());
  assert(pdfText.length > 1000, 'T4.7b Booking Order PDF contains full rendered binary output');

  // Excel (.xlsx) Parity
  const excelOut = generateBookingOrderExcel(reloadedOrder!, booking);
  const parsedWb = XLSX.read(excelOut.uint8Array, { type: 'array' });
  const sheet1Rows = XLSX.utils.sheet_to_json<any[]>(parsedWb.Sheets['Booking Order'], { header: 1 });
  const sheet2Rows = XLSX.utils.sheet_to_json<any[]>(parsedWb.Sheets['Order Overview'], { header: 1 });
  assert(
    sheet1Rows[1]?.[3] === 'Kyoto Kaiseki Fine Dining' &&
      sheet1Rows[2]?.[3] === 'Boat Transfer Buffet Observatory Entry' &&
      sheet1Rows[3]?.[3] === 'Nara Licensed Heritage Guide',
    'T4.8a Excel Sheet 1 rows appear in exact quotation sequence [#3 -> #4 -> #6]'
  );
  assert(
    sheet1Rows[1]?.[25] === 8700 &&
      sheet1Rows[2]?.[25] === 4640 &&
      sheet1Rows[3]?.[25] === 10440 &&
      sheet1Rows[4]?.[25] === 23780 &&
      sheet1Rows[4]?.[26] === 'INR',
    'T4.8b Excel Sheet 1 stores exact converted INR amounts (8700, 4640, 10440 => 23780 INR)'
  );
  const fxOverviewRow = sheet2Rows.find(r => r[0] === 'FX Conversion Basis');
  assert(
    Boolean(fxOverviewRow && String(fxOverviewRow[1]).includes('JPY->INR @ 0.58')),
    'T4.8c Excel Sheet 2 Order Overview includes FX Conversion Basis metadata'
  );

  // ==========================================================================
  // SECTION 5: HISTORICAL BACKFILL & UNMAPPABLE SEQUENCE FLAGGING
  // ==========================================================================
  console.log('\n--- SECTION 5: Historical Sequence Backfill & Review Flagging ---');

  const legacyBooking: Booking = {
    ...JSON.parse(JSON.stringify(booking)),
    id: `bk-legacy-${Date.now()}`,
    bookingReference: `REF-LEGACY-${Date.now()}`,
    items: [
      // Strip quotationSequence & provenance from two items, plus add one unmappable orphan item
      { ...booking.items[2], quotationSequence: undefined, daySequence: undefined, dayItemSequence: undefined, sourceQuoteItemId: undefined, quotationItemId: undefined },
      { ...booking.items[0], quotationSequence: undefined, daySequence: undefined, dayItemSequence: undefined, sourceQuoteItemId: undefined, quotationItemId: undefined },
      {
        ...booking.items[1],
        id: 'orphan-legacy-item',
        serviceItemId: 'orphan-legacy-item',
        productId: 'non-existent-product',
        productName: 'Legacy Unmapped Excursion',
        quotationSequence: undefined,
        daySequence: undefined,
        dayItemSequence: undefined,
        sourceQuoteItemId: undefined,
        quotationItemId: undefined
      }
    ]
  };
  const backfilled = syncMissingServiceContentFromQuotation(legacyBooking, quotation, savedProducts);
  const bfItem3 = backfilled.updatedBooking.items.find(i => i.productId === 'prod-seq-3');
  const bfItem1 = backfilled.updatedBooking.items.find(i => i.productId === 'prod-seq-1');
  const bfOrphan = backfilled.updatedBooking.items.find(i => i.id === 'orphan-legacy-item');
  assert(
    bfItem1?.quotationSequence === 1 && bfItem3?.quotationSequence === 3,
    'T5.1a Historical backfill restores exact quotationSequence (1 and 3) from linked quotation version'
  );
  assert(
    bfOrphan?.sequenceReviewRequired === true && Boolean(bfOrphan.sequenceReviewReason),
    'T5.1b Unmappable legacy service item is flagged sequenceReviewRequired=true instead of fabricating order'
  );

  // ==========================================================================
  // SECTION 6: PRODUCT CATEGORY UPDATE -> CONFIRMED SNAPSHOT LOCK + SUPPLIER ELIGIBILITY REVALIDATION
  // ==========================================================================
  console.log('\n--- SECTION 6: Product Category Update & Supplier Eligibility Revalidation ---');

  // Assign ticket-only supplier to item #4 (currently category = "Tickets") with confirmation ref
  const allocTicketRes = db.allocateServiceItemSupplier(
    booking.id,
    item4.id,
    {
      supplierId: ticketOnlySupplier.id,
      supplierName: ticketOnlySupplier.name,
      supplierType: 'GROUND_RESOURCE',
      supplierConfirmationRef: 'TKT-CONF-9988',
      allocationStatus: 'Supplier Confirmed'
    },
    adminUser
  );
  assert(allocTicketRes.success, 'T6.1a Assigned TICKETING supplier to item #4 ("Tickets") with confirmation ref');

  // Now Admin updates product 'prod-seq-4' in Product Management from "Tickets" -> "Private Yacht"
  const updatedProd4: Product = {
    ...productMap.get('prod-seq-4')!,
    category: 'Private Yacht'
  };
  db.saveProduct(updatedProd4, adminUser);

  const bookingAfterCatChange = db.getBookingById(booking.id, adminUser)!;
  const item4After = bookingAfterCatChange.items.find(i => i.id === item4.id)!;
  const hydratedItem4After = hydrateBookingServiceItem(item4After, bookingAfterCatChange, updatedProd4, null);

  assert(
    hydratedItem4After.resolvedCategoryLabel === 'Tickets',
    'T6.2a Confirmed historical booking preserves locked category snapshot ("Tickets")'
  );
  assert(
    hydratedItem4After.categoryDriftDetected === true && hydratedItem4After.liveProductCategory === 'Private Yacht',
    'T6.2b Hydrated view surfaces categoryDriftDetected & liveProductCategory ("Private Yacht")'
  );
  assert(
    item4After.supplierEligibilityReviewRequired === true && Boolean(item4After.supplierEligibilityReviewReason),
    'T6.2c Revalidation flags supplierEligibilityReviewRequired=true because TICKETING supplier is incompatible with Private Yacht'
  );
  assert(
    item4After.supplierId === ticketOnlySupplier.id && item4After.supplierConfirmationRef === 'TKT-CONF-9988',
    'T6.2d Revalidation NEVER silently reassigns supplier or erases confirmation ref / history'
  );

  // Verify a brand-new booking/unfinalised item referencing updatedProd4 immediately receives "Private Yacht"
  const newItemHydrated = hydrateBookingServiceItem(
    {
      id: 'new-unfinalised-item',
      productId: updatedProd4.id,
      productName: updatedProd4.name,
      category: undefined as any,
      categorySnapshotLocked: false
    } as BookingItem,
    bookingAfterCatChange,
    updatedProd4,
    null
  );
  assert(
    newItemHydrated.resolvedCategoryLabel === 'Private Yacht',
    'T6.3 New/unfinalised booking item immediately reflects updated Product Management category ("Private Yacht")'
  );

  // Verify previously issued Booking Order was NOT silently mutated by Product Management category change
  const orderAfterCatChange = db.getBookingOrderById(savedOrderRes.order.id, adminUser)!;
  assert(
    orderAfterCatChange.items.find(i => i.serviceItemId === item4.id)?.categoryLabel === 'Tickets',
    'T6.4 Issued Booking Order preserves locked historical category snapshot ("Tickets")'
  );

  console.log('\n======================================================================');
  console.log(`AUDIT SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
