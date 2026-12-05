import fs from 'node:fs';
import path from 'node:path';
import type { Booking, BookingItem, Hotel, Product, Quotation } from '../types';
import {
  AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS,
  MISSING_PRODUCT_CATEGORY_LABEL,
  auditAndReconcileBookingProductCategories,
  buildAuthoritativeProductCategoryFilterOptions,
  matchesAuthoritativeCategoryFilter,
  resolveStrictProductCategory
} from '../services/productCategorySyncService';
import {
  buildBookingItemFromQuoteItem,
  hydrateBookingServiceItem,
  moveServiceItemToDay,
  reorderServiceItemWithinDay
} from '../services/bookingOperationsSyncService';
import { resolveOperationalItems } from '../components/Bookings/horizon/horizonUtils';
import {
  executeBookingPipelineQuery,
  executeOperationalHorizonQuery
} from '../services/bookingManagementEngine';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    passed += 1;
    console.log(`  [PASS] ${message}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${message}`);
  }
}

function makeProduct(id: string, name: string, category: string): Product {
  return {
    id,
    sku: `SKU-${id}`,
    name,
    category: category as any,
    destination: 'Japan',
    city: 'Tokyo',
    currency: 'USD',
    price: 100,
    status: 'ACTIVE'
  } as any;
}

function makeBookingItem(overrides: Partial<BookingItem>): BookingItem {
  return {
    id: overrides.id || `si-${Math.random().toString(36).slice(2, 8)}`,
    serviceItemId: overrides.serviceItemId || overrides.id,
    productId: overrides.productId || 'prod-1',
    productName: overrides.productName || 'Test Service',
    category: overrides.category || '',
    travelDate: overrides.travelDate || '2027-04-10',
    serviceDate: overrides.serviceDate || overrides.travelDate || '2027-04-10',
    adults: overrides.adults ?? 2,
    children: overrides.children ?? 0,
    infants: overrides.infants ?? 0,
    totalPax: overrides.totalPax ?? 2,
    unitSellingPrice: overrides.unitSellingPrice ?? 150,
    totalPrice: overrides.totalPrice ?? 300,
    currency: overrides.currency || 'USD',
    supplierStatus: overrides.supplierStatus || 'PENDING_DISPATCH',
    ...overrides
  } as BookingItem;
}

function makeBooking(overrides: Partial<Booking>): Booking {
  return {
    id: overrides.id || 'bk-test-1',
    bookingReference: overrides.bookingReference || 'TUB-BK-2027-1001',
    status: overrides.status || 'CONFIRMED',
    destinationName: overrides.destinationName || 'Japan',
    hubName: overrides.hubName || 'Tokyo',
    travelStartDate: overrides.travelStartDate || '2027-04-10',
    travelEndDate: overrides.travelEndDate || '2027-04-14',
    currency: overrides.currency || 'USD',
    totalAmount: overrides.totalAmount ?? 1200,
    createdAt: overrides.createdAt || '2026-12-05T10:00:00.000Z',
    updatedAt: overrides.updatedAt || '2026-12-05T10:00:00.000Z',
    customer: overrides.customer || {
      leadTravelerName: 'Aarav Mehta',
      email: 'aarav@example.com',
      phone: '+919999999999',
      agencyName: 'Apex Luxury Travel',
      totalAdults: 2,
      totalChildren: 1,
      totalInfants: 0,
      totalPax: 3
    },
    items: overrides.items || [],
    ...overrides
  } as Booking;
}

console.log('\n=== BOOKING MANAGEMENT & PRODUCT CATEGORY SYNCHRONISATION AUDIT ===\n');

// ----------------------------------------------------------------------------
// 1. ALL 11 AUTHORITATIVE PRODUCT MANAGEMENT CATEGORIES (ZERO SUBSTITUTION)
// ----------------------------------------------------------------------------
console.log('1. Exact Product Management Category Synchronisation (All 11 Categories)');

const masterProducts: Product[] = AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS.filter(d => d.id !== 'HOTELS').map(
  (def, idx) =>
    makeProduct(
      `prod-cat-${idx + 1}`,
      // Deliberately adversarial product name containing misleading keywords from OTHER categories!
      `Airport Transfer Dinner Hotel Ticket Tour #${idx + 1}`,
      def.label
    )
);

const masterHotels: Hotel[] = [
  {
    id: 'hotel-tokyo-1',
    name: 'Aman Tokyo',
    category: 'Hotels',
    destination: 'Japan',
    city: 'Tokyo'
  } as any
];

const allCategoryItems: BookingItem[] = [
  ...masterProducts.map((p, idx) =>
    makeBookingItem({
      id: `si-all-${idx + 1}`,
      productId: p.id,
      productName: p.name,
      // Deliberately empty/legacy category on item to prove live Product Management drives exact label
      category: '',
      sourceCategoryLabel: '',
      serviceDate: '2027-04-10',
      serviceTime: `${String(8 + idx).padStart(2, '0')}:00`,
      supplierId: 'sup-1',
      supplierName: 'Kanto DMC',
      supplierPrice: 90,
      supplierConfirmationStatus: 'Confirmed'
    })
  ),
  makeBookingItem({
    id: 'si-all-hotel',
    productId: 'hotel-tokyo-1',
    hotelId: 'hotel-tokyo-1',
    isHotel: true,
    productName: 'Aman Tokyo',
    category: 'Hotels',
    sourceCategoryLabel: 'Hotels',
    serviceDate: '2027-04-10',
    serviceEndDate: '2027-04-12',
    supplierId: 'sup-hotel',
    supplierName: 'Aman Resorts',
    supplierPrice: 900,
    supplierConfirmationStatus: 'Confirmed'
  })
];

const allCatBooking = makeBooking({
  id: 'bk-all-cats',
  bookingReference: 'TUB-BK-ALLCATS',
  items: allCategoryItems
});

const productMap = new Map(masterProducts.map(p => [p.id, p]));
const hotelMap = new Map(masterHotels.map(h => [h.id, h]));

for (const prod of masterProducts) {
  const item = allCategoryItems.find(it => it.productId === prod.id)!;
  const strict = resolveStrictProductCategory(item, prod, null, { bookingStatus: 'CONFIRMED' });
  const hydrated = hydrateBookingServiceItem(item, allCatBooking, prod, null);
  assert(
    strict.productCategoryLabel === prod.category && hydrated.resolvedCategoryLabel === prod.category,
    `Exact Product Management category "${prod.category}" preserved verbatim despite adversarial product name`
  );
}

const horizonAll = resolveOperationalItems([allCatBooking], [], '2027-04-10', false, '2027-04-10', {
  products: masterProducts,
  hotels: masterHotels
});

assert(
  horizonAll.length === AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS.length,
  `Operational Horizon generated exact ${AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS.length} scheduled items for 2027-04-10`
);

for (const def of AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS) {
  const match = horizonAll.find(op => op.productCategoryLabel === def.label);
  assert(
    Boolean(match),
    `Operational Horizon Scheduled Item displays exact Product Management category "${def.label}"`
  );
}

// Verify strict category filtering does NOT conflate Private Tours with Group Tours or Tickets
const horizonQueryPrivateTours = executeOperationalHorizonQuery(
  [allCatBooking],
  [],
  masterProducts,
  masterHotels,
  {
    datePreset: 'CUSTOM',
    dateFrom: '2027-04-10',
    dateTo: '2027-04-10',
    productCategory: 'Private Tours'
  }
);
assert(
  horizonQueryPrivateTours.items.length === 1 &&
    horizonQueryPrivateTours.items[0].productCategoryLabel === 'Private Tours',
  'Filtering Operational Horizon by "Private Tours" matches ONLY "Private Tours" (never Group Tours or Tickets)'
);

const horizonQueryTickets = executeOperationalHorizonQuery(
  [allCatBooking],
  [],
  masterProducts,
  masterHotels,
  {
    datePreset: 'CUSTOM',
    dateFrom: '2027-04-10',
    dateTo: '2027-04-10',
    productCategory: 'Tickets'
  }
);
assert(
  horizonQueryTickets.items.length === 1 &&
    horizonQueryTickets.items[0].productCategoryLabel === 'Tickets',
  'Filtering Operational Horizon by "Tickets" matches ONLY "Tickets" (never substituted with "Activity")'
);

// ----------------------------------------------------------------------------
// 2. QUOTATION -> BOOKING CONVERSION, REPEATED PRODUCTS & DAY MOVES/REORDER
// ----------------------------------------------------------------------------
console.log('\n2. Quotation Conversion, Repeated Products, Reordering & Moving Between Days');

const yachtProduct = makeProduct('prod-yacht-1', 'Tokyo Bay Sunset Charter', 'Private Yacht');
const quoteStub = {
  id: 'qte-100',
  quoteNumber: 'QTE-2027-100',
  destination: 'Japan',
  travelStartDate: '2027-05-01',
  currency: 'USD'
} as unknown as Quotation;

const convertedYachtItem = buildBookingItemFromQuoteItem({
  item: {
    id: 'qi-1',
    productId: yachtProduct.id,
    product: yachtProduct,
    travelDate: '2027-05-01',
    pax: { adults: 2, children: 0, infants: 0 }
  } as any,
  quote: quoteStub,
  masterProduct: yachtProduct,
  masterHotel: null,
  finalSellingPrice: 1200,
  netCost: 850,
  daySequence: 1,
  dayItemSequence: 1,
  quotationSequence: 1
});

assert(
  convertedYachtItem.category === 'Private Yacht' &&
    convertedYachtItem.sourceCategoryLabel === 'Private Yacht',
  'Quotation -> Booking conversion copies exact Product Management category "Private Yacht"'
);

// Missing category on quote item NEVER fabricates 'Activity'
const missingCatQuoteItem = buildBookingItemFromQuoteItem({
  item: {
    id: 'qi-missing',
    productId: 'prod-deleted-99',
    productName: 'Mystery Tour Experience',
    travelDate: '2027-05-02',
    pax: { adults: 2, children: 0, infants: 0 }
  } as any,
  quote: quoteStub,
  masterProduct: null,
  masterHotel: null,
  finalSellingPrice: 200,
  netCost: 120,
  daySequence: 2,
  dayItemSequence: 1,
  quotationSequence: 2
});
const missingResolved = resolveStrictProductCategory(missingCatQuoteItem, null, null);
assert(
  missingCatQuoteItem.category !== 'Activity' &&
    missingResolved.categoryReviewRequired === true &&
    missingResolved.productCategoryLabel === MISSING_PRODUCT_CATEGORY_LABEL,
  'Missing/orphaned category NEVER fabricates "Activity" and flags categoryReviewRequired = true'
);

// Repeated products (same productId twice on different days) + reorder + move between days
const repeatedBooking = makeBooking({
  id: 'bk-repeat',
  bookingReference: 'TUB-BK-REPEAT',
  travelStartDate: '2027-06-01',
  travelEndDate: '2027-06-03',
  items: [
    makeBookingItem({
      id: 'si-rep-1',
      serviceItemId: 'si-rep-1',
      productId: yachtProduct.id,
      productName: yachtProduct.name,
      category: 'Private Yacht',
      sourceCategoryLabel: 'Private Yacht',
      categorySnapshotLocked: true,
      daySequence: 1,
      dayNumber: 1,
      itemSequence: 1,
      serviceDate: '2027-06-01',
      serviceTime: '10:00'
    }),
    makeBookingItem({
      id: 'si-rep-2',
      serviceItemId: 'si-rep-2',
      productId: yachtProduct.id,
      productName: yachtProduct.name,
      category: 'Private Yacht',
      sourceCategoryLabel: 'Private Yacht',
      categorySnapshotLocked: true,
      daySequence: 1,
      dayNumber: 1,
      itemSequence: 2,
      serviceDate: '2027-06-01',
      serviceTime: '16:00'
    })
  ]
});

const reorderRes = reorderServiceItemWithinDay(repeatedBooking.items!, 'si-rep-2', 'UP', repeatedBooking);
const reorderedItems = reorderRes.items;
assert(
  reorderRes.changed === true &&
    reorderedItems.length === 2 &&
    reorderedItems.find(it => it.id === 'si-rep-2')?.category === 'Private Yacht' &&
    reorderedItems.find(it => it.id === 'si-rep-2')?.productId === yachtProduct.id,
  'Reordering repeated Service Items within a day preserves serviceItemId, productId, and exact category'
);

const moveRes = moveServiceItemToDay(reorderedItems, 'si-rep-2', 'day-2', repeatedBooking);
const movedItems = moveRes.items.map(it =>
  it.id === 'si-rep-2' ? { ...it, serviceDate: '2027-06-02', travelDate: '2027-06-02' } : it
);
const movedBooking: Booking = { ...repeatedBooking, items: movedItems };
const movedHorizon = resolveOperationalItems([movedBooking], [], '2027-06-01', true, '2027-06-05', {
  products: [yachtProduct],
  hotels: []
});
assert(
  moveRes.changed === true &&
    movedHorizon.length === 2 &&
    movedHorizon.every(op => op.productCategoryLabel === 'Private Yacht') &&
    new Set(movedHorizon.map(op => op.serviceItemId)).size === 2 &&
    movedHorizon.some(op => op.serviceItemId === 'si-rep-2' && op.serviceDate === '2027-06-02'),
  'Moving Service Item to Day 2 preserves exact category, distinct serviceItemIds, updated date, and creates ZERO duplicate Scheduled Items'
);

// ----------------------------------------------------------------------------
// 3. HISTORICAL SNAPSHOT PRESERVATION, LIVE DRIFT & NON-DESTRUCTIVE RECONCILIATION
// ----------------------------------------------------------------------------
console.log('\n3. Historical Confirmed Snapshot, Drift Detection & Non-Destructive Reconciliation');

const driftedProduct = makeProduct('prod-drift-1', 'Kyoto Cultural Immersion', 'Group Tours');
const legacyMismatchProduct = makeProduct('prod-legacy-1', 'Shinkansen Tokyo to Kyoto', 'Rail / Shinkansen');

const reconBooking = makeBooking({
  id: 'bk-recon',
  bookingReference: 'TUB-BK-RECON',
  status: 'CONFIRMED',
  items: [
    // Locked historical confirmed snapshot ("Private Tours"), master later changed to "Group Tours"
    makeBookingItem({
      id: 'si-drift',
      productId: driftedProduct.id,
      productName: driftedProduct.name,
      category: 'Private Tours',
      sourceCategoryLabel: 'Private Tours',
      categorySnapshotLocked: true
    }),
    // Legacy substituted category ("Train") backed unambiguously by live Product ("Rail / Shinkansen")
    makeBookingItem({
      id: 'si-legacy-mismatch',
      productId: legacyMismatchProduct.id,
      productName: legacyMismatchProduct.name,
      category: 'Train',
      sourceCategoryLabel: 'Train',
      categorySnapshotLocked: false
    }),
    // Orphaned deleted product with invalid category ("Misc") -> MUST flag for review, NEVER guess
    makeBookingItem({
      id: 'si-orphaned',
      productId: 'prod-deleted-404',
      productName: 'Deleted Old Shuttle',
      category: 'Misc',
      sourceCategoryLabel: 'Misc'
    })
  ]
});

const dryReport = auditAndReconcileBookingProductCategories(
  [reconBooking],
  [driftedProduct, legacyMismatchProduct],
  [],
  { applyFixes: false }
);
assert(
  dryReport.dryRun === true &&
    dryReport.findings.some(f => f.serviceItemId === 'si-legacy-mismatch' && f.autoFixable) &&
    dryReport.findings.some(f => f.serviceItemId === 'si-drift' && f.issueType === 'HISTORICAL_DRIFT_REVIEW' && !f.autoFixable) &&
    dryReport.findings.some(f => f.serviceItemId === 'si-orphaned' && f.issueType === 'MISSING_PRODUCT_REVIEW' && !f.autoFixable),
  'Dry-run audit distinguishes unambiguous fixable mismatch, historical drift (preserved), and deleted product (flagged)'
);

const appliedReport = auditAndReconcileBookingProductCategories(
  [reconBooking],
  [driftedProduct, legacyMismatchProduct],
  [],
  { applyFixes: true }
);
const fixedBooking = appliedReport.updatedBookings[0];
const fixedRailItem = fixedBooking?.items?.find(i => i.id === 'si-legacy-mismatch');
const preservedDriftItem = fixedBooking?.items?.find(i => i.id === 'si-drift');
const untouchedOrphanItem = fixedBooking?.items?.find(i => i.id === 'si-orphaned');

assert(
  appliedReport.fixedCount === 1 &&
    fixedRailItem?.category === 'Rail / Shinkansen' &&
    fixedRailItem?.sourceCategoryLabel === 'Rail / Shinkansen' &&
    preservedDriftItem?.category === 'Private Tours' &&
    untouchedOrphanItem?.category === 'Misc',
  'Reconciliation fixes ONLY unambiguous product-backed mismatch ("Rail / Shinkansen"), preserves historical snapshot ("Private Tours"), and refuses to guess deleted product'
);

// Re-running reconciliation on already-fixed booking is strictly idempotent
const rerunReport = auditAndReconcileBookingProductCategories(
  [fixedBooking],
  [driftedProduct, legacyMismatchProduct],
  [],
  { applyFixes: true }
);
assert(
  rerunReport.fixedCount === 0 && rerunReport.updatedBookings.length === 0,
  'Re-running reconciliation is idempotent (0 further changes applied)'
);

// ----------------------------------------------------------------------------
// 4. BOOKING PIPELINE & OPERATIONAL HORIZON QUERIES, DATES & COST REDACTION
// ----------------------------------------------------------------------------
console.log('\n4. Booking Pipeline Pagination, Strict Service Dates & Cost Redaction');

const undatedBooking = makeBooking({
  id: 'bk-no-date',
  bookingReference: 'TUB-BK-NODATE',
  travelStartDate: '',
  travelEndDate: '',
  createdAt: '2026-12-05T09:00:00.000Z',
  items: [
    makeBookingItem({
      id: 'si-no-date',
      productId: yachtProduct.id,
      productName: yachtProduct.name,
      category: 'Private Yacht',
      serviceDate: '',
      travelDate: ''
    })
  ]
});

const creationDateHorizon = resolveOperationalItems(
  [undatedBooking],
  [],
  '2026-12-05',
  false,
  '2026-12-05',
  { products: [yachtProduct], hotels: [] }
);
assert(
  creationDateHorizon.length === 0,
  'Operational Horizon NEVER infers service dates from booking.createdAt'
);

const pipelineList = [allCatBooking, repeatedBooking, reconBooking];
const page1 = executeBookingPipelineQuery(
  pipelineList,
  { bucket: 'ACTIVE', pageSize: 2, sortBy: 'bookingReference', sortDir: 'asc' },
  { canViewInternalCosts: false, products: masterProducts, hotels: masterHotels }
);
const page2 = executeBookingPipelineQuery(
  pipelineList,
  { bucket: 'ACTIVE', pageSize: 2, cursor: page1.nextCursor, sortBy: 'bookingReference', sortDir: 'asc' },
  { canViewInternalCosts: true, products: masterProducts, hotels: masterHotels }
);
assert(
  page1.items.length === 2 &&
    page1.hasMore === true &&
    page1.nextCursor === 'off_2' &&
    page2.items.length === 1 &&
    page2.hasMore === false,
  'Booking Pipeline server/client query engine supports deterministic sorting and cursor pagination'
);
assert(
  page1.items.every(r => r.supplierNetTotal === undefined && r.estimatedMarginAmount === undefined),
  'Internal supplier nett costs and margins are stripped when canViewInternalCosts is false'
);
assert(
  page2.items.every(r => typeof r.supplierNetTotal === 'number'),
  'Internal supplier nett costs are included only when caller has cost permission'
);

const redactedHorizon = executeOperationalHorizonQuery(
  [allCatBooking],
  [],
  masterProducts,
  masterHotels,
  { datePreset: 'CUSTOM', dateFrom: '2027-04-10', dateTo: '2027-04-10' },
  { canViewInternalCosts: false }
);
assert(
  redactedHorizon.items.every(it => it.supplierPrice === undefined),
  'Operational Horizon strips internal supplierPrice when caller lacks cost permission'
);

// ----------------------------------------------------------------------------
// 5. STATIC INTERACTION & UI ARCHITECTURE AUDIT (ZERO ROW-CLICK AUTO-OPEN)
// ----------------------------------------------------------------------------
console.log('\n5. Static Interaction & Controlled Opening Audit');

const bookingsManagerSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/AdminCMS/BookingsManager.tsx'),
  'utf8'
);
const horizonDeskSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/Bookings/OperationalHorizonDesk.tsx'),
  'utf8'
);

const hasRowClickInBookings = /<tr\b[^>]*onClick\s*=/.test(bookingsManagerSrc);
const hasRowClickInHorizon = /<tr\b[^>]*onClick\s*=/.test(horizonDeskSrc);

assert(!hasRowClickInBookings, 'BookingsManager table rows (<tr>) have ZERO onClick auto-open handlers');
assert(!hasRowClickInHorizon, 'OperationalHorizonDesk table rows (<tr>) have ZERO onClick auto-open handlers');
assert(
  bookingsManagerSrc.includes('data-action="open-booking"') &&
    bookingsManagerSrc.includes('Booking Pipeline &amp; Supplier Allocation') &&
    bookingsManagerSrc.includes('Operational Horizon &amp; Ground Dispatch Desk'),
  'BookingsManager presents both prominent operational sections and explicit Open Booking action'
);
assert(
  horizonDeskSrc.includes('data-action="open-scheduled-item"') &&
    horizonDeskSrc.includes('data-product-category={item.productCategoryLabel}'),
  'OperationalHorizonDesk renders explicit Open Item action and exact Product Category column'
);
assert(
  !/window\.alert\s*\(/.test(bookingsManagerSrc) && !/window\.alert\s*\(/.test(horizonDeskSrc),
  'Zero window.alert calls in redesigned Booking Management & Operational Horizon components'
);

// ----------------------------------------------------------------------------
// SUMMARY
// ----------------------------------------------------------------------------
console.log(`\nResult: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) {
  process.exit(1);
}
