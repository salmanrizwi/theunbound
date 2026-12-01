import * as XLSX from 'xlsx';
import { AppDatabase } from '../services/db';
import { japanRailJourneyService } from '../services/rail/JapanRailJourneyService';
import { buildQuotePresentationModel } from '../services/quotePresentationModel';
import {
  transformPackageToQuoteState,
  buildMasterPackageFromQuoteWorkspace
} from '../services/packageToQuoteTransformer';
import { resolveQuoteItemDayNumber, CalendarDayRef } from '../utils/quoteDayResolution';
import { computeQuoteDayItemSequenceMap } from '../services/bookingOperationsSyncService';
import {
  distributeConsolidatedCommercialPrice,
  groupItemsByItineraryDay,
  sortItemsByQuotationSequence
} from '../services/supplierAllocationEngine';
import {
  buildDraftBookingOrder,
  buildBookingOrderEmailContent
} from '../services/bookingOrderEngine';
import { generateBookingOrderPDF } from '../services/bookingDocumentPdfService';
import { generateBookingOrderExcel } from '../services/bookingOrderExcelService';
import {
  B2BPackage,
  Booking,
  CurrencyCode,
  Destination,
  Product,
  Quotation,
  QuoteItem,
  Supplier,
  TripRouteHub,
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

function makeStandardProduct(
  id: string,
  name: string,
  category: string,
  productType: string,
  city: string,
  adultNet: number,
  currency: CurrencyCode = 'JPY'
): Product {
  return {
    id,
    name,
    sku: `SKU-${id}`,
    category,
    productType,
    destinationId: 'dest-japan',
    destinationName: 'Japan',
    country: 'Japan',
    city,
    currency,
    adultNetPrice: adultNet,
    childNetPrice: Math.round(adultNet * 0.7),
    sellingPriceStartingFrom: Math.round(adultNet * 1.25),
    duration: '3 Hours',
    shortDescription: `${name} in ${city}`,
    longDescription: `Detailed private ${name} experience in ${city}.`,
    status: 'ACTIVE',
    availability: 'INSTANT',
    minPax: 1,
    maxPax: 12,
    validityFrom: '2025-01-01',
    validityTo: '2028-12-31',
    inclusions: ['Private service'],
    exclusions: ['Personal expenses'],
    heroImage: 'https://example.com/img.jpg',
    galleryImages: ['https://example.com/img.jpg']
  } as unknown as Product;
}

function makeSimpleQuoteItem(params: {
  id: string;
  product: Product;
  travelDate: string;
  dayNumber: number;
  adults?: number;
  children?: number;
}): QuoteItem {
  const adults = params.adults ?? 2;
  const children = params.children ?? 0;
  const totalNet = (params.product.adultNetPrice || 10000) * adults;
  const totalSell = Math.round(totalNet * 1.25);
  const stableDayId = `day-${params.dayNumber}`;
  return {
    id: params.id,
    quotationItemId: params.id,
    product: params.product,
    productId: params.product.id,
    pax: { adults, children, infants: 0 },
    travelDate: params.travelDate,
    serviceTime: '10:00 AM',
    dayNumber: params.dayNumber,
    daySequence: params.dayNumber,
    dayId: stableDayId,
    itineraryDayId: stableDayId,
    selectedAddonIds: [],
    calculation: {
      productId: params.product.id,
      productName: params.product.name,
      pricingTier: 'B2B',
      pax: { adults, children, infants: 0, totalPax: adults + children },
      travelDate: params.travelDate,
      currency: 'JPY',
      totalNetCost: totalNet,
      finalTotalSellingPrice: totalSell,
      sellingPriceFinal: totalSell,
      b2bWholesaleNetToAgent: totalSell
    } as any,
    metadata: {
      dayNumber: params.dayNumber,
      dayId: stableDayId,
      itineraryDayId: stableDayId
    }
  };
}

async function runAudit() {
  console.log('\n======================================================================');
  console.log('JAPAN RAIL DAY & POSITION RETENTION END-TO-END AUDIT');
  console.log('======================================================================\n');

  const db = AppDatabase.getInstance();

  const adminUser = {
    id: 'usr-admin-rail-audit',
    name: 'Audit Admin',
    email: 'audit-admin@theunbound.in',
    role: 'ADMIN',
    isActive: true
  } as unknown as User;

  const calendarDays: CalendarDayRef[] = [
    { dayNumber: 1, dateString: '2026-10-10' },
    { dayNumber: 2, dateString: '2026-10-11' },
    { dayNumber: 3, dateString: '2026-10-12' },
    { dayNumber: 4, dateString: '2026-10-13' },
    { dayNumber: 5, dateString: '2026-10-14' }
  ];

  // Register test catalog products (note Rail product registered FIRST to prove catalog order never overrides itinerary day/order)
  const railCatalogProd = makeStandardProduct(
    'RAIL-JP-ORD-RESERVED',
    'Ordinary Car — Reserved Seat',
    'Rail',
    'Rail',
    'Tokyo',
    14500,
    'JPY'
  );
  const prodArrival = makeStandardProduct('prod-d1-arr', 'Haneda Airport Arrival Transfer', 'Transfer', 'Transfer', 'Tokyo', 18000);
  const prodTokyoTour = makeStandardProduct('prod-d1-tko', 'Tokyo Heritage & Asakusa Tour', 'Tours & Experiences', 'Private Tour', 'Tokyo', 25000);
  const prodFuji = makeStandardProduct('prod-d2-fuji', 'Mount Fuji & Hakone Full Day', 'Tours & Experiences', 'Private Tour', 'Tokyo', 38000);
  const prodStationTransfer = makeStandardProduct('prod-d3-stf', 'Hotel to Tokyo Station Transfer', 'Transfer', 'Transfer', 'Tokyo', 9500);
  const prodKyotoWalk = makeStandardProduct('prod-d3-kyo', 'Gion Evening Heritage Walk', 'Tours & Experiences', 'Private Tour', 'Kyoto', 16000);
  const prodNara = makeStandardProduct('prod-d4-nar', 'Nara Deer Park & Todai-ji Excursion', 'Tours & Experiences', 'Private Tour', 'Kyoto', 22000);
  const prodTea = makeStandardProduct('prod-d4-tea', 'Uji Traditional Tea Ceremony', 'Tours & Experiences', 'Private Tour', 'Kyoto', 12000);
  const prodDepTransfer = makeStandardProduct('prod-d5-dep', 'Shin-Osaka Hotel to Kansai Airport Transfer', 'Transfer', 'Transfer', 'Osaka', 21000);

  const testProducts = [
    railCatalogProd,
    prodArrival,
    prodTokyoTour,
    prodFuji,
    prodStationTransfer,
    prodKyotoWalk,
    prodNara,
    prodTea,
    prodDepTransfer
  ];
  const productMap = new Map<string, Product>(testProducts.map(p => [p.id, p]));
  const existingProducts = db.getProducts();
  const mergedProducts = [
    ...testProducts,
    ...existingProducts.filter(ep => !testProducts.some(tp => tp.id === ep.id))
  ];
  (db as any).setItem('products', mergedProducts);

  const existingDests = db.getDestinations();
  if (!existingDests.some(d => d.id === 'dest-japan' || d.name === 'Japan')) {
    (db as any).setItem('destinations', [
      { id: 'dest-japan', name: 'Japan', country: 'Japan', status: 'ACTIVE', currency: 'JPY' } as Destination,
      ...existingDests
    ]);
  }
  const existingHubs = db.getCityHubs();
  (db as any).setItem('city_hubs', [
    { id: 'hub-tokyo', name: 'Tokyo', destinationId: 'dest-japan' } as any,
    { id: 'hub-kyoto', name: 'Kyoto', destinationId: 'dest-japan' } as any,
    ...existingHubs.filter(h => h.id !== 'hub-tokyo' && h.id !== 'hub-kyoto')
  ]);

  // ============================================================================
  // MODULE 1: B2B QUOTE BUILDER & JAPAN RAIL CONFIGURATOR RETENTION
  // ============================================================================
  console.log('1) Module 1: B2B Quote Builder & Japan Rail Configurator Day/Order Retention');

  const j3 = japanRailJourneyService.createDefaultJourney({
    portalOrigin: 'B2B_QUOTE_BUILDER',
    userRole: 'ADMIN',
    currency: 'JPY',
    passengers: { adults: 2, children: 0, infants: 0 },
    initialOriginId: 'JP-ST-TOKYO',
    initialDestId: 'JP-ST-KYOTO',
    initialDate: '2026-10-12'
  });
  const day3RailItem = japanRailJourneyService.convertToQuoteItem(j3, 3, {
    existingId: 'qitem-d3-rail',
    quotationItemId: 'qitem-d3-rail',
    dayId: 'day-3',
    itineraryDayId: 'day-3',
    travelDate: '2026-10-12'
  });

  const j5 = japanRailJourneyService.createDefaultJourney({
    portalOrigin: 'B2B_QUOTE_BUILDER',
    userRole: 'ADMIN',
    currency: 'JPY',
    passengers: { adults: 2, children: 0, infants: 0 },
    initialOriginId: 'JP-ST-KYOTO',
    initialDestId: 'JP-ST-SHIN-OSAKA',
    initialDate: '2026-10-14'
  });
  const day5RailItem = japanRailJourneyService.convertToQuoteItem(j5, 5, {
    existingId: 'qitem-d5-rail',
    quotationItemId: 'qitem-d5-rail',
    dayId: 'day-5',
    itineraryDayId: 'day-5',
    travelDate: '2026-10-14'
  });

  assert(
    day3RailItem.dayNumber === 3 && day3RailItem.dayId === 'day-3' && day3RailItem.itineraryDayId === 'day-3',
    'Day 3 Rail item carries explicit dayNumber=3 & dayId="day-3"'
  );
  assert(
    day5RailItem.dayNumber === 5 && day5RailItem.dayId === 'day-5' && day5RailItem.itineraryDayId === 'day-5',
    'Day 5 Rail item carries explicit dayNumber=5 & dayId="day-5"'
  );

  // Verify resolveQuoteItemDayNumber NEVER pulls a Day 3 item onto Day 1 even if travelDate happened to be Day 1 / tomorrow
  const staleDateRailItem: QuoteItem = {
    ...day3RailItem,
    travelDate: '2026-10-10'
  };
  assert(
    resolveQuoteItemDayNumber(staleDateRailItem, calendarDays) === 3,
    'resolveQuoteItemDayNumber prioritizes explicit dayNumber=3 / day-3 over Day 1 travelDate'
  );

  // Verify editing in-place + currency conversion preserves ID, dayNumber, dayId, and within-day sequence
  const j3Inr = japanRailJourneyService.setCurrency(
    japanRailJourneyService.updatePassengers(j3, { adults: 3, children: 1, infants: 0 }, 'ADMIN'),
    'INR',
    'ADMIN'
  );
  const day3RailEdited = japanRailJourneyService.convertToQuoteItem(j3Inr, 3, {
    existingId: day3RailItem.id,
    quotationItemId: day3RailItem.quotationItemId,
    dayId: 'day-3',
    itineraryDayId: 'day-3',
    travelDate: '2026-10-12',
    daySequence: 3,
    dayItemSequence: 2,
    quotationSequence: 5
  });
  assert(
    day3RailEdited.id === 'qitem-d3-rail' &&
    day3RailEdited.dayNumber === 3 &&
    day3RailEdited.dayItemSequence === 2 &&
    day3RailEdited.quotationSequence === 5 &&
    day3RailEdited.calculation.currency === 'INR',
    'In-place edit + currency switch to INR retains id, Day 3, dayItemSequence=2, quotationSequence=5'
  );

  // ============================================================================
  // MODULE 2: PRE-CURATED / READY-MADE PACKAGES DAY & POSITION RETENTION
  // ============================================================================
  console.log('\n2) Module 2: Pre-Curated / Ready-Made Packages Day-Wise Order Retention');

  const samplePackage: B2BPackage = {
    id: 'pkg-rail-retention-audit',
    title: '5-Day Golden Route with Day 4 Mid-Day Rail',
    tagline: 'Day 4 Rail must remain on Day 4 Pos 2',
    description: 'Audit package testing day and position retention for Japan Rail.',
    destinationId: 'dest-japan',
    destinationName: 'Japan',
    durationDays: 5,
    durationNights: 4,
    currency: 'JPY',
    tripType: 'CLASSIC',
    status: 'PUBLISHED',
    featured: true,
    hasLicensedGuide: false,
    isLandOnly: true,
    productIds: [
      prodArrival.id,
      prodTokyoTour.id,
      prodFuji.id,
      prodStationTransfer.id,
      railCatalogProd.id,
      prodKyotoWalk.id,
      prodNara.id,
      prodTea.id,
      prodDepTransfer.id
    ],
    routeHubs: [
      { hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 2, order: 1 },
      { hubId: 'hub-kyoto', hubName: 'Kyoto', nights: 2, order: 2 }
    ],
    itinerary: [
      { dayNumber: 1, title: 'Arrival Tokyo', description: 'Day 1 narrative: Haneda arrival & Asakusa.', hubId: 'hub-tokyo', hubName: 'Tokyo', productIds: [prodArrival.id, prodTokyoTour.id], mealsIncluded: { breakfast: false, lunch: false, dinner: false } },
      { dayNumber: 2, title: 'Mt Fuji', description: 'Day 2 narrative: Fuji excursion.', hubId: 'hub-tokyo', hubName: 'Tokyo', productIds: [prodFuji.id], mealsIncluded: { breakfast: true, lunch: false, dinner: false } },
      { dayNumber: 3, title: 'Kyoto Transfer', description: 'Day 3 narrative: Station transfer & Gion.', hubId: 'hub-kyoto', hubName: 'Kyoto', productIds: [prodStationTransfer.id, prodKyotoWalk.id], mealsIncluded: { breakfast: true, lunch: false, dinner: false } },
      // Notice Day 4 has Rail at Position 2 (between Nara at Pos 1 and Tea Ceremony at Pos 3)
      { dayNumber: 4, title: 'Nara, Rail & Tea', description: 'Day 4 narrative: Nara morning, Shinkansen midday, Tea afternoon.', hubId: 'hub-kyoto', hubName: 'Kyoto', productIds: [prodNara.id, railCatalogProd.id, prodTea.id], mealsIncluded: { breakfast: true, lunch: false, dinner: false } },
      { dayNumber: 5, title: 'Departure', description: 'Day 5 narrative: Airport departure.', hubId: 'hub-kyoto', hubName: 'Kyoto', productIds: [prodDepTransfer.id], mealsIncluded: { breakfast: true, lunch: false, dinner: false } }
    ]
  } as unknown as B2BPackage;

  const transformedState = transformPackageToQuoteState(samplePackage, {
    user: adminUser,
    currency: 'JPY',
    startDate: '2026-10-10',
    adultsCount: 2,
    childrenCount: 0,
    infantsCount: 0
  });

  const pkgDay4Items = transformedState.items.filter(it => resolveQuoteItemDayNumber(it, calendarDays) === 4);
  assert(
    pkgDay4Items.length === 3 &&
    pkgDay4Items[0].product.id === prodNara.id &&
    pkgDay4Items[1].product.id === railCatalogProd.id &&
    pkgDay4Items[2].product.id === prodTea.id,
    'transformPackageToQuoteState preserves Rail on Day 4 at Position 2 ([Nara, Rail, Tea])',
    `Got: ${pkgDay4Items.map(i => `${i.product.id}@d${i.dayNumber}`).join(', ')}`
  );
  assert(
    !transformedState.items.filter(it => resolveQuoteItemDayNumber(it, calendarDays) === 1).some(it => it.product.id === railCatalogProd.id),
    'Ready-Made Package transformation does NOT leak Day 4 Rail onto Day 1'
  );

  // Now test reverse sync: Workspace Quote (with Day 3 Rail at Pos 2 & stale pre-trip travelDate fallback trap) -> buildMasterPackageFromQuoteWorkspace
  const workspaceItems: QuoteItem[] = [
    makeSimpleQuoteItem({ id: 'w-d1-1', product: prodArrival, travelDate: '2026-10-10', dayNumber: 1 }),
    makeSimpleQuoteItem({ id: 'w-d1-2', product: prodTokyoTour, travelDate: '2026-10-10', dayNumber: 1 }),
    makeSimpleQuoteItem({ id: 'w-d2-1', product: prodFuji, travelDate: '2026-10-11', dayNumber: 2 }),
    makeSimpleQuoteItem({ id: 'w-d3-1', product: prodStationTransfer, travelDate: '2026-10-12', dayNumber: 3 }),
    // Simulate a Rail item on Day 3 whose travelDate was earlier than calendarDays[0] (regression trap in buildMasterPackageFromQuoteWorkspace!)
    { ...day3RailItem, id: 'w-d3-2-rail', travelDate: '2026-10-08', dayNumber: 3, dayId: 'day-3', itineraryDayId: 'day-3' },
    makeSimpleQuoteItem({ id: 'w-d3-3', product: prodKyotoWalk, travelDate: '2026-10-12', dayNumber: 3 }),
    makeSimpleQuoteItem({ id: 'w-d4-1', product: prodNara, travelDate: '2026-10-13', dayNumber: 4 }),
    { ...day5RailItem, id: 'w-d5-1-rail', travelDate: '2026-10-14', dayNumber: 5, dayId: 'day-5', itineraryDayId: 'day-5' },
    makeSimpleQuoteItem({ id: 'w-d5-2', product: prodDepTransfer, travelDate: '2026-10-14', dayNumber: 5 })
  ];

  const rebuiltRes = buildMasterPackageFromQuoteWorkspace({
    title: 'Rebuilt Package Audit',
    tagline: 'Audit',
    description: 'Audit description',
    tripType: 'CLASSIC',
    status: 'PUBLISHED',
    featured: false,
    destination: { id: 'dest-japan', name: 'Japan' } as Destination,
    routeHubs: [
      { id: 'rh-1', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 2, order: 1 } as TripRouteHub,
      { id: 'rh-2', hubId: 'hub-kyoto', hubName: 'Kyoto', nights: 2, order: 2 } as TripRouteHub
    ],
    calendarDays: calendarDays.map(c => ({ ...c, dayOfWeek: 'Mon', formattedDate: c.dateString })),
    items: workspaceItems,
    dayThemes: { 1: 'Tokyo Arrival', 3: 'Transfer & Shinkansen', 5: 'Osaka Rail & Departure' },
    dayDescriptions: { 1: 'Day 1 only', 3: 'Day 3 only', 5: 'Day 5 only' },
    adultsCount: 2,
    childrenCount: 0,
    infantsCount: 0,
    currency: 'JPY',
    quotationScope: 'LAND_ONLY',
    user: adminUser
  });

  const rebuiltPkg = rebuiltRes.pkg;
  const rebuiltDay1 = rebuiltPkg.itinerary?.find(d => d.dayNumber === 1);
  const rebuiltDay3 = rebuiltPkg.itinerary?.find(d => d.dayNumber === 3);
  const rebuiltDay5 = rebuiltPkg.itinerary?.find(d => d.dayNumber === 5);

  assert(
    Boolean(rebuiltDay1) && !rebuiltDay1!.productIds.includes(railCatalogProd.id),
    'buildMasterPackageFromQuoteWorkspace does NOT capture Day 3 Rail (even with pre-trip date) into Day 1'
  );
  assert(
    Boolean(rebuiltDay3) &&
    rebuiltDay3!.productIds.length === 3 &&
    rebuiltDay3!.productIds[0] === prodStationTransfer.id &&
    rebuiltDay3!.productIds[1] === railCatalogProd.id &&
    rebuiltDay3!.productIds[2] === prodKyotoWalk.id,
    'buildMasterPackageFromQuoteWorkspace retains Day 3 exact order: [Station Transfer, Rail, Kyoto Walk]',
    `Got Day 3 productIds: ${JSON.stringify(rebuiltDay3?.productIds)}`
  );
  assert(
    Boolean(rebuiltDay5) &&
    rebuiltDay5!.productIds.length === 2 &&
    rebuiltDay5!.productIds[0] === railCatalogProd.id &&
    rebuiltDay5!.productIds[1] === prodDepTransfer.id,
    'buildMasterPackageFromQuoteWorkspace retains Day 5 exact order: [Rail, Departure Transfer]',
    `Got Day 5 productIds: ${JSON.stringify(rebuiltDay5?.productIds)}`
  );

  // ============================================================================
  // MODULE 3: PRESENTATION MODEL, BOOKING PIPELINE, ALLOCATION, ORDER, PDF/EXCEL
  // ============================================================================
  console.log('\n3) Module 3: Presentation Model -> Booking Conversion -> Allocation -> Order -> PDF/Excel');

  const quoteId = 'quote-rail-retention-audit';
  const savedQuote: Quotation = {
    id: quoteId,
    quoteNumber: 'QTE-RAIL-AUDIT-001',
    version: 1,
    latestVersion: 1,
    snapshotVersion: 1,
    status: 'CONFIRMED',
    clientName: 'Kenji Sato',
    clientEmail: 'kenji@example.com',
    clientPhone: '+81-90-1234-5678',
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-14',
    adultsCount: 2,
    childrenCount: 0,
    infantsCount: 0,
    totalPax: 2,
    currency: 'JPY',
    quotationScope: 'LAND_ONLY',
    itineraryOverview: 'Overall Journey Narrative (must NOT replace day-wise narrative)',
    dayOverviews: {
      1: 'Day 1 narrative: Arrival in Tokyo.',
      2: 'Day 2 narrative: Fuji exploration.',
      3: 'Day 3 narrative: Tokyo Station transfer, Shinkansen to Kyoto, Gion walk.',
      4: 'Day 4 narrative: Nara discovery.',
      5: 'Day 5 narrative: Morning Rail to Shin-Osaka and airport departure.'
    },
    dayThemes: {
      1: 'Arrival in Tokyo',
      2: 'Mount Fuji',
      3: 'Bullet Train to Kyoto',
      4: 'Nara Heritage',
      5: 'Osaka Departure'
    },
    itineraryDays: calendarDays.map(c => ({
      itineraryDayId: `day-${c.dayNumber}`,
      dayId: `day-${c.dayNumber}`,
      dayNumber: c.dayNumber,
      daySequence: c.dayNumber,
      date: c.dateString,
      overview: `Day ${c.dayNumber} narrative overview`
    })),
    items: workspaceItems,
    totalNetCost: workspaceItems.reduce((s, i) => s + ((i.calculation as any)?.totalNetCost || 0), 0),
    totalSellingPrice: workspaceItems.reduce((s, i) => s + (i.calculation?.finalTotalSellingPrice || 0), 0),
    finalCustomerSellingPrice: workspaceItems.reduce((s, i) => s + (i.calculation?.finalTotalSellingPrice || 0), 0),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Quotation;

  (db as any).setItem('saved_quotes', [savedQuote]);
  const reloadedQuote = db.getQuoteByIdAuthorized(quoteId, adminUser)!;
  assert(Boolean(reloadedQuote), 'Saved quotation reloads cleanly from repository');

  const presentation = buildQuotePresentationModel(reloadedQuote);
  const presDay1 = presentation.days.find(d => d.dayNumber === 1);
  const presDay3 = presentation.days.find(d => d.dayNumber === 3);
  const presDay5 = presentation.days.find(d => d.dayNumber === 5);

  assert(
    Boolean(presDay1) && !presDay1!.services.some(s => s.isRail),
    'QuotePresentationModel Day 1 contains zero Rail items'
  );
  assert(
    Boolean(presDay3) &&
    presDay3!.services.length === 3 &&
    presDay3!.services[0].rawItem?.id === 'w-d3-1' &&
    presDay3!.services[1].rawItem?.id === 'w-d3-2-rail' &&
    presDay3!.services[1].isRail === true &&
    presDay3!.services[2].rawItem?.id === 'w-d3-3',
    'QuotePresentationModel Day 3 retains exact order: [Transfer, Shinkansen Rail (Pos 2), Gion Walk]'
  );
  assert(
    Boolean(presDay5) &&
    presDay5!.services.length === 2 &&
    presDay5!.services[0].rawItem?.id === 'w-d5-1-rail' &&
    presDay5!.services[0].isRail === true &&
    presDay5!.services[1].rawItem?.id === 'w-d5-2',
    'QuotePresentationModel Day 5 retains exact order: [Shinkansen Rail (Pos 1), Airport Transfer]'
  );

  // Sequence map check
  const seqMap = computeQuoteDayItemSequenceMap(reloadedQuote);
  const rail3Seq = seqMap.byItemId.get('w-d3-2-rail');
  const rail5Seq = seqMap.byItemId.get('w-d5-1-rail');
  assert(
    rail3Seq?.reliable === true && rail3Seq.dayNumber === 3 && rail3Seq.daySequence === 3 && rail3Seq.dayItemSequence === 2,
    'computeQuoteDayItemSequenceMap resolves Day 3 Rail as daySequence=3, dayItemSequence=2'
  );
  assert(
    rail5Seq?.reliable === true && rail5Seq.dayNumber === 5 && rail5Seq.daySequence === 5 && rail5Seq.dayItemSequence === 1,
    'computeQuoteDayItemSequenceMap resolves Day 5 Rail as daySequence=5, dayItemSequence=1'
  );

  // Booking conversion check
  (db as any).setItem('bookings', []);
  const booking: Booking = db.convertQuotationToBooking(reloadedQuote, adminUser)!;
  assert(
    Boolean(booking) && Array.isArray(booking.items) && booking.items.length === workspaceItems.length,
    'db.convertQuotationToBooking created booking preserving all 9 items'
  );

  const bookingItemsOrdered = sortItemsByQuotationSequence(booking.items);
  const dayGroups = groupItemsByItineraryDay(bookingItemsOrdered, booking.itineraryDays);
  const bDay1 = dayGroups.find(g => g.dayNumber === 1);
  const bDay3 = dayGroups.find(g => g.dayNumber === 3);
  const bDay5 = dayGroups.find(g => g.dayNumber === 5);

  assert(
    Boolean(bDay1) && !bDay1!.items.some(i => i.id === 'w-d3-2-rail' || i.id === 'w-d5-1-rail'),
    'Booking Service Items Day 1 contains zero Day 3 / Day 5 Rail items'
  );
  assert(
    Boolean(bDay3) &&
    bDay3!.items.length === 3 &&
    bDay3!.items[0].id === 'w-d3-1' &&
    bDay3!.items[1].id === 'w-d3-2-rail' &&
    bDay3!.items[2].id === 'w-d3-3',
    'Booking Service Items Day 3 retains exact order: [Transfer, Rail (Pos 2), Gion Walk]'
  );
  assert(
    Boolean(bDay5) &&
    bDay5!.items.length === 2 &&
    bDay5!.items[0].id === 'w-d5-1-rail' &&
    bDay5!.items[1].id === 'w-d5-2',
    'Booking Service Items Day 5 retains exact order: [Rail (Pos 1), Airport Transfer]'
  );

  // Consolidated Supplier Allocation check (reverse selection order across Day 5 Rail, Day 3 Transfer, Day 3 Rail)
  const consolidatedSelection = [
    booking.items.find(i => i.id === 'w-d5-1-rail')!,
    booking.items.find(i => i.id === 'w-d3-1')!,
    booking.items.find(i => i.id === 'w-d3-2-rail')!
  ];
  const dist = distributeConsolidatedCommercialPrice({
    items: consolidatedSelection,
    booking,
    productMap,
    hotelMap: new Map(),
    consolidatedCommercialPrice: 70000,
    allocationMethod: 'PROPORTIONAL_NET_COST',
    authorizedCommonCurrency: 'JPY',
    useCentralFxEngine: true
  });
  assert(
    dist.valid &&
    dist.itemAllocations.length === 3 &&
    dist.itemAllocations[0].serviceItemId === 'w-d3-1' &&
    dist.itemAllocations[1].serviceItemId === 'w-d3-2-rail' &&
    dist.itemAllocations[2].serviceItemId === 'w-d5-1-rail',
    'Consolidated Supplier Allocation re-orders selection back to exact quotation day-wise order: [Day 3 Transfer, Day 3 Rail, Day 5 Rail]',
    dist.errors.join('; ') || `Got: ${dist.itemAllocations.map(a => `${a.serviceItemId}@d${a.dayNumber}`).join(', ')}`
  );

  // Booking Order + Email + PDF + Excel check (pass scrambled selection order!)
  const supplier: Supplier = {
    id: 'sup-rail-audit',
    name: 'JR Central & Kansai Ground Ops',
    supplierType: 'RAIL',
    email: 'ops@jr-audit.example.com',
    contactNumber: '+81-3-5555-0000',
    country: 'Japan',
    city: 'Tokyo',
    currency: 'JPY',
    status: 'ACTIVE'
  } as unknown as Supplier;

  const scrambledIds = [...booking.items].reverse().map(i => i.id);
  const draftRes = buildDraftBookingOrder({
    booking,
    serviceItemIds: scrambledIds,
    existingOrders: [],
    allocations: [],
    products: testProducts,
    hotels: [],
    suppliers: [supplier],
    user: adminUser
  });
  assert(draftRes.ok && Boolean(draftRes.draft), 'Draft Booking Order builds from scrambled selection', draftRes.error);
  const draftOrder = draftRes.draft!;

  const orderDays = groupItemsByItineraryDay(sortItemsByQuotationSequence(draftOrder.items), booking.itineraryDays);
  assert(
    orderDays[2]?.dayNumber === 3 &&
    (orderDays[2]?.items[1]?.serviceItemId === 'w-d3-2-rail' || orderDays[2]?.items[1]?.quotationItemId === 'w-d3-2-rail') &&
    orderDays[4]?.dayNumber === 5 &&
    (orderDays[4]?.items[0]?.serviceItemId === 'w-d5-1-rail' || orderDays[4]?.items[0]?.quotationItemId === 'w-d5-1-rail'),
    'Booking Order preserves Day 3 Pos 2 and Day 5 Pos 1 for Japan Rail',
    `Got Day 3[1]=${orderDays[2]?.items[1]?.serviceItemId}, Day 5[0]=${orderDays[4]?.items[0]?.serviceItemId}`
  );

  const emailContent = buildBookingOrderEmailContent(draftOrder, booking);
  const idxD3Trf = emailContent.textBody.indexOf(prodStationTransfer.name);
  const idxD3Rail = emailContent.textBody.indexOf('Ordinary Car');
  const idxD3Walk = emailContent.textBody.indexOf(prodKyotoWalk.name);
  const idxD5Rail = emailContent.textBody.indexOf('Ordinary Car', idxD3Walk);
  const idxD5Dep = emailContent.textBody.indexOf(prodDepTransfer.name);
  assert(
    idxD3Trf >= 0 && idxD3Rail > idxD3Trf && idxD3Walk > idxD3Rail && idxD5Rail > idxD3Walk && idxD5Dep > idxD5Rail,
    'Booking Order Email renders Day 3 [Transfer -> Rail -> Walk] then Day 5 [Rail -> Departure] in exact order'
  );

  const pdfOut = generateBookingOrderPDF(draftOrder, booking);
  assert(
    pdfOut.pageCount >= 1 && !pdfOut.layoutAudit.hasOverlap && !pdfOut.layoutAudit.hasClipping,
    'Booking Order PDF generates cleanly with zero overlap/clipping for multi-day Rail items'
  );

  const excelOut = generateBookingOrderExcel(draftOrder, booking);
  const wb = XLSX.read(excelOut.uint8Array, { type: 'array' });
  const sheet1 = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['Booking Order'], { header: 1 });
  const dataRows = sheet1.slice(1, 1 + workspaceItems.length);
  const excelNames = dataRows.map(r => String(r[3] || ''));
  assert(
    excelNames[3] === prodStationTransfer.name &&
    excelNames[4].includes('Ordinary Car') &&
    excelNames[5] === prodKyotoWalk.name &&
    excelNames[7].includes('Ordinary Car') &&
    excelNames[8] === prodDepTransfer.name,
    'Booking Order Excel exports Day 3 [Transfer, Rail, Walk] at rows 4-6 and Day 5 [Rail, Transfer] at rows 8-9',
    `Got rows: ${JSON.stringify(excelNames)}`
  );

  console.log('\n======================================================================');
  console.log(`SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('======================================================================\n');
  if (failed > 0) {
    process.exit(1);
  }
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
