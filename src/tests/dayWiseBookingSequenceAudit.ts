import * as XLSX from 'xlsx';
import { AppDatabase } from '../services/db';
import { currencyEngine } from '../services/currencyEngine';
import {
  distributeConsolidatedCommercialPrice,
  groupItemsByItineraryDay,
  sortItemsByQuotationSequence
} from '../services/supplierAllocationEngine';
import {
  computeQuoteDayItemSequenceMap,
  extractAuthoritativeItineraryDays,
  hydrateBookingServiceItem,
  syncMissingServiceContentFromQuotation
} from '../services/bookingOperationsSyncService';
import {
  buildBookingOrderEmailContent,
  buildDraftBookingOrder,
  saveBookingOrderVersion
} from '../services/bookingOrderEngine';
import { generateBookingOrderPDF } from '../services/bookingDocumentPdfService';
import { generateBookingOrderExcel } from '../services/bookingOrderExcelService';
import {
  Booking,
  BookingItem,
  CurrencyCode,
  ItineraryDayMetadata,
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

// ============================================================================
// MANDATORY 5-DAY END-TO-END ACCEPTANCE AUDIT SUITE:
//   Day-Wise Service & Product Order in Booking Pipeline
//   Quotation -> Booking Conversion -> Service Items -> Consolidated Allocation
//   -> Booking Order -> PDF / Email / Excel -> Reload -> Historical Backfill
// ============================================================================

async function runAudit() {
  console.log('\n======================================================================');
  console.log('DAY-WISE SERVICE & PRODUCT ORDER IN BOOKING PIPELINE AUDIT (5-DAY)');
  console.log('======================================================================\n');

  const db = AppDatabase.getInstance();

  const adminUser: User = {
    id: 'audit-daywise-admin',
    name: 'Operations Lead',
    displayName: 'Operations Lead',
    email: 'ops.lead@theunbound.in',
    role: 'ADMIN',
    status: 'ACTIVE'
  } as unknown as User;

  // Deterministic approved FX rate in Central FX Engine
  currencyEngine.setExchangeRate('JPY', 'INR', 0.58, {
    updateInverse: false,
    provider: 'Audit approved rate'
  });

  // Master geography
  db.saveDestination(
    { id: 'dest-jp-dw', name: 'Japan', code: 'JPN', country: 'Japan', status: 'ACTIVE', isActive: true } as any,
    adminUser
  );
  db.saveRegion(
    { id: 'reg-jp-dw', name: 'Honshu', destinationId: 'dest-jp-dw', destinationName: 'Japan', status: 'ACTIVE', isActive: true } as any,
    adminUser
  );
  for (const hub of [
    { id: 'hub-tokyo-dw', name: 'Tokyo' },
    { id: 'hub-kyoto-dw', name: 'Kyoto' },
    { id: 'hub-osaka-dw', name: 'Osaka' }
  ]) {
    db.saveCityHub(
      {
        id: hub.id,
        name: hub.name,
        destinationId: 'dest-jp-dw',
        destinationName: 'Japan',
        regionId: 'reg-jp-dw',
        regionName: 'Honshu',
        status: 'ACTIVE',
        isActive: true
      } as any,
      adminUser
    );
  }

  // 5-Day Japan Itinerary with REPEATED "Tokyo" hub on Day 1, Day 2, and Day 5
  const itineraryDays: ItineraryDayMetadata[] = [
    {
      itineraryDayId: 'itd-day-1',
      dayId: 'itd-day-1',
      dayNumber: 1,
      daySequence: 1,
      date: '2026-10-10',
      hubName: 'Tokyo',
      destinationName: 'Japan',
      theme: 'Arrival & Tokyo City Orientation',
      overview: 'Day 1 Narrative: Welcome to Tokyo with VIP arrival transfer and evening skyline.'
    },
    {
      itineraryDayId: 'itd-day-2',
      dayId: 'itd-day-2',
      dayNumber: 2,
      daySequence: 2,
      date: '2026-10-11',
      hubName: 'Tokyo', // Repeated hub — MUST NOT merge with Day 1 or Day 5!
      destinationName: 'Japan',
      theme: 'Mount Fuji & Lake Kawaguchi Excursion',
      overview: 'Day 2 Narrative: Scenic journey from Tokyo to Mt Fuji Fifth Station and Lake Kawaguchi.'
    },
    {
      itineraryDayId: 'itd-day-3',
      dayId: 'itd-day-3',
      dayNumber: 3,
      daySequence: 3,
      date: '2026-10-12',
      hubName: 'Kyoto',
      destinationName: 'Japan',
      theme: 'Shinkansen & Kyoto Cultural Immersion',
      overview: 'Day 3 Narrative: High-speed Shinkansen to Kyoto followed by heritage tour and tea ceremony.'
    },
    {
      itineraryDayId: 'itd-day-4',
      dayId: 'itd-day-4',
      dayNumber: 4,
      daySequence: 4,
      date: '2026-10-13',
      hubName: 'Osaka',
      destinationName: 'Japan',
      theme: 'Osaka Gastronomy & Bay Cruise',
      overview: 'Day 4 Narrative: Private cruise and street food tasting across Osaka.'
    },
    {
      itineraryDayId: 'itd-day-5',
      dayId: 'itd-day-5',
      dayNumber: 5,
      daySequence: 5,
      date: '2026-10-14',
      hubName: 'Tokyo', // Repeated hub — MUST stay separate as DAY 5!
      destinationName: 'Japan',
      theme: 'Return to Tokyo & Departure',
      overview: 'Day 5 Narrative: Return bullet rail to Tokyo and seamless airport departure transfer.'
    }
  ];

  // 14 products across 5 days — DELIBERATELY non-alphabetical within every single day (Z before A, M before B, etc.)
  // and mixed categories within each day to defeat alphabetical, category, price, or ID sorting.
  interface DayProductSpec {
    productId: string;
    quoteItemId: string;
    name: string;
    category: Product['category'];
    dayNumber: number;
    dayId: string;
    date: string;
    hub: string;
    expectedDayItemSeq: number;
    netCost: number;
    sellingPrice: number;
  }

  const canonicalSpecs: DayProductSpec[] = [
    // DAY 1 (Tokyo) — Z -> M -> A (non-alphabetical!)
    {
      productId: 'dw-prod-101',
      quoteItemId: 'dw-qi-d1-1',
      name: 'Zero-Wait Haneda Arrival Sedan Transfer',
      category: 'Transfers',
      dayNumber: 1,
      dayId: 'itd-day-1',
      date: '2026-10-10',
      hub: 'Tokyo',
      expectedDayItemSeq: 1,
      netCost: 14000,
      sellingPrice: 18500
    },
    {
      productId: 'dw-prod-102',
      quoteItemId: 'dw-qi-d1-2',
      name: 'Midtown Tokyo Guided Walking Tour',
      category: 'Private Tours',
      dayNumber: 1,
      dayId: 'itd-day-1',
      date: '2026-10-10',
      hub: 'Tokyo',
      expectedDayItemSeq: 2,
      netCost: 22000,
      sellingPrice: 28000
    },
    {
      productId: 'dw-prod-103',
      quoteItemId: 'dw-qi-d1-3',
      name: 'Asakusa Observation Deck Priority Ticket',
      category: 'Tickets',
      dayNumber: 1,
      dayId: 'itd-day-1',
      date: '2026-10-10',
      hub: 'Tokyo',
      expectedDayItemSeq: 3,
      netCost: 6500,
      sellingPrice: 9000
    },

    // DAY 2 (Tokyo — repeated hub!) — Y -> K -> B
    {
      productId: 'dw-prod-201',
      quoteItemId: 'dw-qi-d2-1',
      name: 'Yamanashi Mount Fuji Full-Day Private Tour',
      category: 'Private Tours',
      dayNumber: 2,
      dayId: 'itd-day-2',
      date: '2026-10-11',
      hub: 'Tokyo',
      expectedDayItemSeq: 1,
      netCost: 42000,
      sellingPrice: 54000
    },
    {
      productId: 'dw-prod-202',
      quoteItemId: 'dw-qi-d2-2',
      name: 'Kawaguchi Lake Private Boat Experience',
      category: 'Private Yacht',
      dayNumber: 2,
      dayId: 'itd-day-2',
      date: '2026-10-11',
      hub: 'Tokyo',
      expectedDayItemSeq: 2,
      netCost: 18000,
      sellingPrice: 24000
    },
    {
      productId: 'dw-prod-203',
      quoteItemId: 'dw-qi-d2-3',
      name: 'Back-to-Tokyo Evening Return Transfer',
      category: 'Transfers',
      dayNumber: 2,
      dayId: 'itd-day-2',
      date: '2026-10-11',
      hub: 'Tokyo',
      expectedDayItemSeq: 3,
      netCost: 15000,
      sellingPrice: 20000
    },

    // DAY 3 (Kyoto) — S -> G -> A
    {
      productId: 'dw-prod-301',
      quoteItemId: 'dw-qi-d3-1',
      name: 'Shinkansen Green Car Journey to Kyoto',
      category: 'Rail',
      dayNumber: 3,
      dayId: 'itd-day-3',
      date: '2026-10-12',
      hub: 'Kyoto',
      expectedDayItemSeq: 1,
      netCost: 28000,
      sellingPrice: 35000
    },
    {
      productId: 'dw-prod-302',
      quoteItemId: 'dw-qi-d3-2',
      name: 'Gion Licensed Cultural Guide Walk',
      category: 'Guides',
      dayNumber: 3,
      dayId: 'itd-day-3',
      date: '2026-10-12',
      hub: 'Kyoto',
      expectedDayItemSeq: 2,
      netCost: 19000,
      sellingPrice: 25000
    },
    {
      productId: 'dw-prod-303',
      quoteItemId: 'dw-qi-d3-3',
      name: 'Arashiyama Kaiseki Dinner Experience',
      category: 'Lunch / Dinner Restaurant',
      dayNumber: 3,
      dayId: 'itd-day-3',
      date: '2026-10-12',
      hub: 'Kyoto',
      expectedDayItemSeq: 3,
      netCost: 21000,
      sellingPrice: 27500
    },

    // DAY 4 (Osaka) — W -> C
    {
      productId: 'dw-prod-401',
      quoteItemId: 'dw-qi-d4-1',
      name: 'Waterfront Osaka Bay Sunset Ferry',
      category: 'Ferry',
      dayNumber: 4,
      dayId: 'itd-day-4',
      date: '2026-10-13',
      hub: 'Osaka',
      expectedDayItemSeq: 1,
      netCost: 9500,
      sellingPrice: 13000
    },
    {
      productId: 'dw-prod-402',
      quoteItemId: 'dw-qi-d4-2',
      name: 'Castle & Dotonbori Small Group Tour',
      category: 'Group Tours',
      dayNumber: 4,
      dayId: 'itd-day-4',
      date: '2026-10-13',
      hub: 'Osaka',
      expectedDayItemSeq: 2,
      netCost: 13500,
      sellingPrice: 18000
    },

    // DAY 5 (Tokyo — repeated hub again!) — T -> L -> A
    {
      productId: 'dw-prod-501',
      quoteItemId: 'dw-qi-d5-1',
      name: 'Tokaido Shinkansen Return to Tokyo',
      category: 'Rail',
      dayNumber: 5,
      dayId: 'itd-day-5',
      date: '2026-10-14',
      hub: 'Tokyo',
      expectedDayItemSeq: 1,
      netCost: 27000,
      sellingPrice: 34000
    },
    {
      productId: 'dw-prod-502',
      quoteItemId: 'dw-qi-d5-2',
      name: 'Last-Day Ginza Farewell Lunch',
      category: 'Lunch / Dinner Restaurant',
      dayNumber: 5,
      dayId: 'itd-day-5',
      date: '2026-10-14',
      hub: 'Tokyo',
      expectedDayItemSeq: 2,
      netCost: 11000,
      sellingPrice: 15000
    },
    {
      productId: 'dw-prod-503',
      quoteItemId: 'dw-qi-d5-3',
      name: 'Airport Narita Private Departure Transfer',
      category: 'Transfers',
      dayNumber: 5,
      dayId: 'itd-day-5',
      date: '2026-10-14',
      hub: 'Tokyo',
      expectedDayItemSeq: 3,
      netCost: 16000,
      sellingPrice: 21500
    }
  ];

  const productMap = new Map<string, Product>();
  const savedProducts: Product[] = [];
  for (const spec of canonicalSpecs) {
    const hubId = spec.hub === 'Kyoto' ? 'hub-kyoto-dw' : spec.hub === 'Osaka' ? 'hub-osaka-dw' : 'hub-tokyo-dw';
    const prod: Product = {
      id: spec.productId,
      name: spec.name,
      category: spec.category,
      regionId: 'reg-jp-dw',
      region: 'Honshu',
      destinationId: 'dest-jp-dw',
      destination: 'Japan',
      destinationName: 'Japan',
      hubId,
      hubIds: [hubId],
      hub: spec.hub,
      city: spec.hub,
      country: 'Japan',
      currency: 'JPY',
      netPrice: spec.netCost,
      price: spec.sellingPrice,
      description: `Detailed operational spec for ${spec.name}`,
      status: 'ACTIVE'
    } as unknown as Product;
    db.saveProduct(prod, adminUser);
    productMap.set(prod.id, prod);
    savedProducts.push(prod);
  }

  const supplier: Supplier = {
    id: 'sup-dw-japan-ops',
    name: 'Sakura Master DMC Japan',
    email: 'reservations@sakuradmc.jp',
    phone: '+81-3-6666-1234',
    contactPerson: 'Haruto Watanabe',
    destination: 'Japan',
    city: 'Tokyo',
    status: 'ACTIVE',
    categories: ['DMC_GROUND', 'YACHT', 'TRANSPORT', 'TOURS', 'TICKETING', 'GUIDE', 'DINING', 'EXPERIENCE', 'TRANSFERS']
  } as unknown as Supplier;
  db.saveSupplier(supplier, adminUser);

  // ==========================================================================
  // SECTION 1: QUOTATION WITH OUT-OF-DAY-ORDER RAW ITEMS -> AUTHORITATIVE DAY-WISE MAPPING
  // ==========================================================================
  console.log('--- SECTION 1: 5-Day Quotation -> Day-Wise Data Mapping & Booking Conversion ---');

  // Deliberately interleave days in raw quotation.items (e.g. Day 5 items first, then Day 3, Day 1, Day 4, Day 2),
  // WHILE preserving exact within-day addition order for each day!
  const interleavedSpecs: DayProductSpec[] = [
    ...canonicalSpecs.filter(s => s.dayNumber === 5),
    ...canonicalSpecs.filter(s => s.dayNumber === 3),
    ...canonicalSpecs.filter(s => s.dayNumber === 1),
    ...canonicalSpecs.filter(s => s.dayNumber === 4),
    ...canonicalSpecs.filter(s => s.dayNumber === 2)
  ];

  const quoteId = `QT-DAYWISE-5D-${Date.now()}`;
  const quotation: Quotation = {
    id: quoteId,
    quoteNumber: quoteId,
    status: 'CONFIRMED',
    version: 2,
    destination: 'Japan',
    country: 'Japan',
    currency: 'JPY',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-14',
    customer: {
      name: 'Rohan Kapoor',
      leadTravelerName: 'Rohan Kapoor',
      email: 'rohan@luxurytravel.in',
      totalAdults: 2,
      totalChildren: 1,
      totalInfants: 0,
      totalPax: 3
    },
    itineraryDays,
    items: interleavedSpecs.map(spec => ({
      id: spec.quoteItemId,
      quotationItemId: spec.quoteItemId,
      productId: spec.productId,
      productName: spec.name,
      category: spec.category,
      dayNumber: spec.dayNumber,
      daySequence: spec.dayNumber,
      dayId: spec.dayId,
      itineraryDayId: spec.dayId,
      serviceDate: spec.date,
      destination: 'Japan',
      city: spec.hub,
      hub: spec.hub,
      product: productMap.get(spec.productId),
      currency: 'JPY' as CurrencyCode,
      supplierCurrency: 'JPY' as CurrencyCode,
      netPrice: spec.netCost,
      unitNetPrice: spec.netCost,
      supplierPrice: spec.netCost,
      totalPrice: spec.sellingPrice,
      price: spec.sellingPrice,
      calculation: {
        totalNetCost: spec.netCost,
        finalTotalSellingPrice: spec.sellingPrice,
        currency: 'JPY'
      },
      quantity: 1,
      adults: 2,
      children: 1,
      infants: 0,
      totalPax: 3
    })) as any,
    totalAmount: canonicalSpecs.reduce((sum, s) => sum + s.sellingPrice, 0),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as any;

  db.saveQuote(quotation, adminUser);

  // Check helper functions directly
  const extractedDays = extractAuthoritativeItineraryDays(quotation);
  assert(
    extractedDays.length === 5 &&
      extractedDays.map(d => d.dayNumber).join(',') === '1,2,3,4,5' &&
      extractedDays[0].hubName === 'Tokyo' &&
      extractedDays[1].hubName === 'Tokyo' &&
      extractedDays[4].hubName === 'Tokyo',
    'T1.1 extractAuthoritativeItineraryDays preserves all 5 days including repeated Tokyo hubs (Day 1, 2, 5)'
  );

  const dayItemSeqResult = computeQuoteDayItemSequenceMap(quotation);
  const dayItemSeqMap = dayItemSeqResult.byItemId;
  assert(
    dayItemSeqMap.size === 14 &&
      dayItemSeqMap.get('dw-qi-d1-1')?.daySequence === 1 &&
      dayItemSeqMap.get('dw-qi-d1-1')?.dayItemSequence === 1 &&
      dayItemSeqMap.get('dw-qi-d1-1')?.quotationSequence === 1 &&
      dayItemSeqMap.get('dw-qi-d5-3')?.daySequence === 5 &&
      dayItemSeqMap.get('dw-qi-d5-3')?.dayItemSequence === 3 &&
      dayItemSeqMap.get('dw-qi-d5-3')?.quotationSequence === 14,
    'T1.2 computeQuoteDayItemSequenceMap maps all 14 items into canonical Day 1..Day 5 within-day sequence'
  );

  // Convert Quotation -> Confirmed Booking
  const booking = db.convertQuotationToBooking(quotation.id, adminUser);
  assert(Boolean(booking), 'T1.3a Quotation converts to Confirmed Booking');
  if (!booking) throw new Error('Booking conversion failed');

  const expectedOrderedProductIds = canonicalSpecs.map(s => s.productId);
  const actualBookingProductIds = (booking.items || []).map(i => i.productId);
  assert(
    JSON.stringify(actualBookingProductIds) === JSON.stringify(expectedOrderedProductIds),
    'T1.3b Booking Service Items are stored in EXACT Day 1..Day 5 & within-day quotation sequence (14 items)',
    `expected ${JSON.stringify(expectedOrderedProductIds)}, got ${JSON.stringify(actualBookingProductIds)}`
  );

  // Verify ALL mandatory provenance fields on EVERY Service Item
  const allProvenanceValid = (booking.items || []).every((item, idx) => {
    const spec = canonicalSpecs[idx];
    return (
      Boolean(item.serviceItemId) &&
      item.quotationId === quotation.id &&
      Boolean(item.quotationVersionId) &&
      item.quotationItemId === spec.quoteItemId &&
      item.itineraryDayId === spec.dayId &&
      item.dayNumber === spec.dayNumber &&
      item.daySequence === spec.dayNumber &&
      item.dayItemSequence === spec.expectedDayItemSeq &&
      item.quotationSequence === idx + 1 &&
      item.productId === spec.productId
    );
  });
  assert(
    allProvenanceValid,
    'T1.3c Every Service Item persists quotationId, quotationVersionId, quotationItemId, itineraryDayId, dayNumber, daySequence, dayItemSequence, quotationSequence, serviceItemId, productId'
  );

  assert(
    Array.isArray(booking.itineraryDays) && booking.itineraryDays.length === 5,
    'T1.3d Booking persists all 5 authoritative itineraryDays metadata entries'
  );

  // Verify day-wise grouping preserves 5 distinct days without merging repeated Tokyo hubs
  const dayGroups = groupItemsByItineraryDay(booking.items, booking.itineraryDays);
  assert(
    dayGroups.length === 5 &&
      dayGroups.map(g => g.label).join(',') === 'DAY 1,DAY 2,DAY 3,DAY 4,DAY 5' &&
      dayGroups.map(g => g.items.length).join(',') === '3,3,3,2,3',
    'T1.4a groupItemsByItineraryDay renders 5 distinct day groups (3, 3, 3, 2, 3 items) with zero merging of repeated Tokyo hub'
  );
  assert(
    dayGroups[0].hubName === 'Tokyo' &&
      dayGroups[1].hubName === 'Tokyo' &&
      dayGroups[2].hubName === 'Kyoto' &&
      dayGroups[3].hubName === 'Osaka' &&
      dayGroups[4].hubName === 'Tokyo',
    'T1.4b Repeated hub "Tokyo" stays separate on DAY 1, DAY 2, and DAY 5'
  );

  // Verify Day-wise narrative overview hydration still matches exact day
  const hydratedDay1 = hydrateBookingServiceItem(booking.items[0], booking, productMap.get('dw-prod-101')!, null);
  const hydratedDay5 = hydrateBookingServiceItem(booking.items[13], booking, productMap.get('dw-prod-503')!, null);
  assert(
    hydratedDay1.resolvedDaySequence === 1 &&
      hydratedDay1.resolvedDayItemSequence === 1 &&
      hydratedDay1.resolvedDayNarrativeOverview.includes('Day 1 Narrative') &&
      hydratedDay5.resolvedDaySequence === 5 &&
      hydratedDay5.resolvedDayItemSequence === 3 &&
      hydratedDay5.resolvedDayNarrativeOverview.includes('Day 5 Narrative'),
    'T1.5 Hydrated Service Items carry exact resolvedDaySequence, resolvedDayItemSequence & day-specific narrative'
  );

  // ==========================================================================
  // SECTION 2: RELOAD / REFRESH PERSISTENCE & SHUFFLE INVARIANCE
  // ==========================================================================
  console.log('\n--- SECTION 2: Reload Persistence & Shuffle Invariance ---');

  const reloadedBooking = db.getBookingById(booking.id, adminUser);
  assert(
    Boolean(reloadedBooking) &&
      JSON.stringify((reloadedBooking!.items || []).map(i => i.productId)) === JSON.stringify(expectedOrderedProductIds),
    'T2.1 Reloaded Booking from persistence preserves exact 5-day sequence'
  );

  const reversed = [...booking.items].reverse();
  const sortedFromReversed = sortItemsByQuotationSequence(reversed);
  assert(
    JSON.stringify(sortedFromReversed.map(i => i.productId)) === JSON.stringify(expectedOrderedProductIds),
    'T2.2 sortItemsByQuotationSequence deterministically restores Day 1..Day 5 order from reversed array'
  );

  // ==========================================================================
  // SECTION 3: CONSOLIDATED SUPPLIER ALLOCATION (REVERSE CLICK ORDER)
  // ==========================================================================
  console.log('\n--- SECTION 3: Consolidated Supplier Allocation (Reverse Click Order) ---');

  const d1i3 = booking.items[2];  // Day 1 #3
  const d2i1 = booking.items[3];  // Day 2 #1
  const d3i2 = booking.items[7];  // Day 3 #2
  const d5i3 = booking.items[13]; // Day 5 #3
  const d1i1 = booking.items[0];  // Day 1 #1

  // User clicks checkboxes in reverse/random order: Day 5 #3 -> Day 3 #2 -> Day 1 #3 -> Day 2 #1 -> Day 1 #1
  const randomClickIds = [d5i3.id, d3i2.id, d1i3.id, d2i1.id, d1i1.id];
  const expectedConsolIds = [d1i1.id, d1i3.id, d2i1.id, d3i2.id, d5i3.id];

  const consolPreview = distributeConsolidatedCommercialPrice({
    items: [d5i3, d3i2, d1i3, d2i1, d1i1],
    booking,
    productMap,
    hotelMap: new Map(),
    consolidatedCommercialPrice: 120000,
    allocationMethod: 'PROPORTIONAL_NET_COST',
    authorizedCommonCurrency: 'JPY',
    useCentralFxEngine: true
  });
  assert(consolPreview.valid, 'T3.1a Consolidated preview succeeds', consolPreview.errors.join('; '));
  assert(
    JSON.stringify(consolPreview.itemAllocations.map(a => a.serviceItemId)) === JSON.stringify(expectedConsolIds),
    'T3.1b Consolidated itemAllocations ignore click order and enforce exact Day 1 -> Day 2 -> Day 3 -> Day 5 order'
  );
  assert(
    consolPreview.itemAllocations.every(
      a =>
        typeof a.daySequence === 'number' &&
        typeof a.dayItemSequence === 'number' &&
        Boolean(a.quotationId) &&
        Boolean(a.quotationItemId)
    ),
    'T3.1c Consolidated itemAllocations carry full day-wise provenance metadata'
  );

  const consolPersist = db.createConsolidatedSupplierAllocation(
    {
      bookingId: booking.id,
      serviceItemIds: randomClickIds,
      supplierId: supplier.id,
      consolidatedCommercialPrice: 120000,
      allocationMethod: 'PROPORTIONAL_NET_COST',
      authorizedCommonCurrency: 'JPY',
      status: 'ALLOCATED'
    },
    adminUser
  );
  assert(
    consolPersist.success &&
      JSON.stringify(consolPersist.allocation?.serviceItemIds) === JSON.stringify(expectedConsolIds),
    'T3.2 Persisted Consolidated Allocation stores day-wise ordered serviceItemIds regardless of selection order'
  );

  // ==========================================================================
  // SECTION 4: BOOKING ORDER + EMAIL (HTML/TEXT) + PDF + EXCEL DAY-WISE PARITY
  // ==========================================================================
  console.log('\n--- SECTION 4: Booking Order, Email, PDF & Excel Day-Wise Parity ---');

  // Build Booking Order from ALL 14 items clicked in scrambled reverse order!
  const allScrambledIds = [...booking.items].reverse().map(i => i.id);
  const draftRes = buildDraftBookingOrder({
    booking: db.getBookingById(booking.id, adminUser) || booking,
    serviceItemIds: allScrambledIds,
    existingOrders: [],
    allocations: db.getBookingConsolidatedAllocations(booking.id),
    products: savedProducts,
    hotels: [],
    suppliers: [supplier],
    user: adminUser
  });
  assert(draftRes.ok && Boolean(draftRes.draft), 'T4.1a Draft Booking Order builds cleanly from 14 scrambled selections', draftRes.error);
  const draftOrder = draftRes.draft!;
  assert(
    JSON.stringify(draftOrder.items.map(i => i.productId)) === JSON.stringify(expectedOrderedProductIds),
    'T4.1b Draft Booking Order enforces exact 5-day sequence across all 14 activities'
  );

  const savedOrderRes = saveBookingOrderVersion({
    existingOrder: null,
    candidateOrder: draftOrder,
    actor: adminUser,
    editReason: '5-Day Day-Wise Parity Test'
  });
  db.upsertBookingOrder(savedOrderRes.order, adminUser);
  const persistedOrder = db.getBookingOrderById(savedOrderRes.order.id, adminUser)!;
  assert(
    JSON.stringify(persistedOrder.items.map(i => i.productId)) === JSON.stringify(expectedOrderedProductIds),
    'T4.1c Reloaded Booking Order preserves exact 5-day order'
  );

  // Email HTML & Plain Text Day-Wise Ordering
  const emailOut = buildBookingOrderEmailContent(persistedOrder, booking);
  const htmlDayPositions = [1, 2, 3, 4, 5].map(d => emailOut.htmlBody.indexOf(`DAY ${d}`));
  const escapeForHtml = (s: string) => s.replace(/&/g, '&amp;');
  const htmlItemPositions = canonicalSpecs.map(s => emailOut.htmlBody.indexOf(escapeForHtml(s.name)));
  const textDayPositions = [1, 2, 3, 4, 5].map(d => emailOut.textBody.indexOf(`DAY ${d}`));
  const textItemPositions = canonicalSpecs.map(s => emailOut.textBody.indexOf(s.name));

  const isStrictlyIncreasing = (arr: number[]) =>
    arr.every((v, idx) => v >= 0 && (idx === 0 || v > arr[idx - 1]));

  assert(
    isStrictlyIncreasing(htmlDayPositions) && isStrictlyIncreasing(htmlItemPositions),
    'T4.2a Email HTML renders DAY 1..DAY 5 headers and all 14 services in strictly increasing day-wise quotation sequence'
  );
  assert(
    isStrictlyIncreasing(textDayPositions) && isStrictlyIncreasing(textItemPositions),
    'T4.2b Email Plain Text renders DAY 1..DAY 5 headings and all 14 services in strictly increasing day-wise quotation sequence'
  );

  // PDF Generation & Layout Audit
  const pdfOut = generateBookingOrderPDF(persistedOrder, booking);
  assert(
    pdfOut.pageCount >= 1 && !pdfOut.layoutAudit.hasOverlap && !pdfOut.layoutAudit.hasClipping,
    'T4.3 Booking Order PDF renders all 5 days cleanly with zero overlap and zero clipping'
  );

  // Excel (.xlsx) Day-Wise Parity
  const excelOut = generateBookingOrderExcel(persistedOrder, booking);
  const wb = XLSX.read(excelOut.uint8Array, { type: 'array' });
  const sheet1 = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['Booking Order'], { header: 1 });
  const sheet2 = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['Order Overview'], { header: 1 });
  const excelProductNames = sheet1.slice(1, 15).map(row => row[3]);
  const expectedProductNames = canonicalSpecs.map(s => s.name);
  assert(
    JSON.stringify(excelProductNames) === JSON.stringify(expectedProductNames),
    'T4.4a Excel Sheet 1 rows appear in exact Day 1..Day 5 within-day quotation sequence',
    `got ${JSON.stringify(excelProductNames.slice(0, 4))}`
  );
  const hasDaySummaryInSheet2 = [1, 2, 3, 4, 5].every(d =>
    sheet2.some(r => String(r[0] || '').startsWith(`DAY ${d}`))
  );
  assert(
    hasDaySummaryInSheet2,
    'T4.4b Excel Sheet 2 Order Overview includes DAY 1..DAY 5 itinerary sequence summary rows'
  );

  // ==========================================================================
  // SECTION 5: HISTORICAL BOOKING BACKFILL (PRESERVES MANUAL EDITS + FLAGS AMBIGUOUS)
  // ==========================================================================
  console.log('\n--- SECTION 5: Historical Booking Backfill & Unassignable Item Review ---');

  // Simulate a legacy booking stored in scrambled order with missing itineraryDays, daySequence,
  // dayItemSequence, quotationSequence, plus manually edited operational fields that MUST be preserved,
  // AND one unassignable orphan item that MUST NOT be guessed into Day 1!
  const legacyScrambledItems: BookingItem[] = [
    // Day 5 #3 with manual ops edits
    {
      ...booking.items[13],
      quotationSequence: undefined,
      daySequence: undefined,
      dayItemSequence: undefined,
      itineraryDayId: undefined,
      dayId: undefined,
      sourceQuoteItemId: undefined,
      quotationItemId: undefined,
      meetingPoint: 'CUSTOM MANUAL: Lobby Concierge Desk at 08:15',
      supplierConfirmationRef: 'MANUAL-CONF-D5-999',
      operationalInstructions: 'MANUAL OPS: VIP wheelchair assistance confirmed',
      dayNarrativeOverview: 'MANUAL CUSTOM NARRATIVE: Do not overwrite!'
    },
    // Day 3 #1
    {
      ...booking.items[6],
      quotationSequence: undefined,
      daySequence: undefined,
      dayItemSequence: undefined,
      itineraryDayId: undefined,
      dayId: undefined,
      sourceQuoteItemId: undefined,
      quotationItemId: undefined
    },
    // Day 1 #2
    {
      ...booking.items[1],
      quotationSequence: undefined,
      daySequence: undefined,
      dayItemSequence: undefined,
      itineraryDayId: undefined,
      dayId: undefined,
      sourceQuoteItemId: undefined,
      quotationItemId: undefined
    },
    // Day 1 #1
    {
      ...booking.items[0],
      quotationSequence: undefined,
      daySequence: undefined,
      dayItemSequence: undefined,
      itineraryDayId: undefined,
      dayId: undefined,
      sourceQuoteItemId: undefined,
      quotationItemId: undefined
    },
    // Unassignable orphan item with NO dayNumber, NO serviceDate, unknown product
    ({
      id: 'legacy-orphan-unassigned',
      serviceItemId: 'legacy-orphan-unassigned',
      productId: 'unknown-legacy-prod-999',
      productName: 'AAA Legacy Manual Add-On Without Day', // Starts with AAA to verify it is NOT sorted to top or guessed into Day 1!
      category: 'Private Tours',
      quantity: 1,
      unitPrice: 5000,
      totalPrice: 5000,
      netPrice: 4000,
      supplierCurrency: 'JPY'
    } as unknown as BookingItem)
  ];

  const legacyBooking: Booking = {
    ...JSON.parse(JSON.stringify(booking)),
    id: `bk-legacy-daywise-${Date.now()}`,
    bookingReference: `REF-DW-LEGACY-${Date.now()}`,
    itineraryDays: undefined,
    items: legacyScrambledItems
  };

  const backfillRes = syncMissingServiceContentFromQuotation(legacyBooking, quotation, savedProducts);
  const bfBooking = backfillRes.updatedBooking;

  assert(
    Array.isArray(bfBooking.itineraryDays) && bfBooking.itineraryDays.length === 5,
    'T5.1a Historical backfill restores missing booking.itineraryDays (5 days) from linked quotation'
  );

  // Expected order: Day 1 #1 -> Day 1 #2 -> Day 3 #1 -> Day 5 #3 -> Unassigned orphan at bottom
  const expectedBackfillOrder = ['dw-prod-101', 'dw-prod-102', 'dw-prod-301', 'dw-prod-503', 'unknown-legacy-prod-999'];
  assert(
    JSON.stringify(bfBooking.items.map(i => i.productId)) === JSON.stringify(expectedBackfillOrder),
    'T5.1b Historical backfill reorders matched items into Day 1 -> Day 3 -> Day 5 and keeps unassignable orphan at bottom',
    `got ${JSON.stringify(bfBooking.items.map(i => i.productId))}`
  );

  const bfD5Item = bfBooking.items.find(i => i.productId === 'dw-prod-503')!;
  assert(
    bfD5Item.meetingPoint === 'CUSTOM MANUAL: Lobby Concierge Desk at 08:15' &&
      bfD5Item.supplierConfirmationRef === 'MANUAL-CONF-D5-999' &&
      bfD5Item.operationalInstructions === 'MANUAL OPS: VIP wheelchair assistance confirmed' &&
      bfD5Item.dayNarrativeOverview === 'MANUAL CUSTOM NARRATIVE: Do not overwrite!',
    'T5.2 Historical backfill NEVER overwrites manually edited operational fields or narratives'
  );

  const bfOrphan = bfBooking.items.find(i => i.id === 'legacy-orphan-unassigned')!;
  assert(
    bfOrphan.dayNumber === undefined &&
      bfOrphan.daySequence === undefined &&
      bfOrphan.sequenceReviewRequired === true &&
      Boolean(bfOrphan.sequenceReviewReason),
    'T5.3a Unassignable legacy item is NEVER guessed into Day 1 and is flagged sequenceReviewRequired=true'
  );

  const bfGroups = groupItemsByItineraryDay(bfBooking.items, bfBooking.itineraryDays);
  const lastGroup = bfGroups[bfGroups.length - 1];
  assert(
    lastGroup.isUnassigned === true &&
      lastGroup.items.length === 1 &&
      lastGroup.items[0].id === 'legacy-orphan-unassigned',
    'T5.3b groupItemsByItineraryDay places unassignable item in explicit bottom UNASSIGNED review group'
  );

  console.log('\n======================================================================');
  console.log(`DAY-WISE AUDIT SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runAudit().catch(err => {
  console.error('Day-wise audit crashed:', err);
  process.exit(1);
});
