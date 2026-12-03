import http from 'http';
import zlib from 'zlib';
import express from 'express';
import * as XLSX from 'xlsx';
import {
  Booking,
  BookingItem,
  BookingOrder,
  Hotel,
  Product,
  Quotation,
  Supplier,
  SupplierAllocationRecord,
  User
} from '../types';
import { AppDatabase } from '../services/db';
import {
  buildBookingItemFromQuoteItem,
  extractAuthoritativeItineraryDays,
  hydrateBookingServiceItem,
  syncMissingServiceContentFromQuotation
} from '../services/bookingOperationsSyncService';
import {
  buildBookingOrderEmailContent,
  buildDraftBookingOrder,
  findExistingOrdersForItems,
  saveBookingOrderVersion,
  updateBookingOrderStatus
} from '../services/bookingOrderEngine';
import { generateBookingOrderPDF } from '../services/bookingDocumentPdfService';
import {
  BOOKING_ORDER_EXCEL_HEADERS,
  generateBookingOrderExcel
} from '../services/bookingOrderExcelService';
import { sanitizeBookingForAgent } from '../utils/customerQuoteSanitizer';
import {
  hasBookingOperationsPermission,
  resolveBookingOrderPermissions
} from '../services/permissionEngine';
import { buildRfc2822MimeMessage } from '../../server/integrationsService';
import {
  BookingOrderPersistenceAdapter,
  createAdminBookingOrderRouter
} from '../../server/bookingOrderService';
import { verifyInternalOperationsCaller } from '../../server/supplierAllocationService';

// Node localStorage shim for AppDatabase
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

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` -> ${detail}` : ''}`);
  }
}

function extractPdfText(pdfBuffer: Uint8Array): { pageCount: number; fullText: string } {
  const buf = Buffer.from(pdfBuffer);
  const raw = buf.toString('latin1');
  const pageMatches = raw.match(/\/Type\s*\/Page\b/g) || [];
  const pageCount = Math.max(1, pageMatches.length);
  const chunks: string[] = [raw];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(raw)) !== null) {
    const streamData = Buffer.from(match[1], 'latin1');
    try {
      const inflated = zlib.inflateSync(streamData).toString('latin1');
      chunks.push(inflated);
    } catch {
      // skip non-deflate streams
    }
  }
  return { pageCount, fullText: chunks.join('\n') };
}

async function runAudit() {
  console.log('\n=== SUPPLIER BOOKING ORDER & QUOTATION NARRATIVE SYNCHRONISATION AUDIT ===\n');
  const db = AppDatabase.getInstance();

  const adminUser: User = {
    id: 'usr-admin-bo-1',
    name: 'Operations Admin',
    displayName: 'Operations Admin',
    email: 'ops@theunbound.in',
    role: 'ADMIN',
    approvalStatus: 'APPROVED',
    createdAt: '2026-10-01T00:00:00.000Z'
  };

  const agentUser: User = {
    id: 'usr-agent-bo-1',
    name: 'External Agent Partner',
    displayName: 'External Agent Partner',
    email: 'agent@partner.test',
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    createdAt: '2026-10-01T00:00:00.000Z'
  };

  // =========================================================================
  // 1. DAY-WISE NARRATIVE & OVERVIEW PRESERVATION & ZERO JOURNEY LEAKAGE
  // =========================================================================
  console.log('1. Day-wise Narrative & Overview Synchronisation & Isolation...');

  const masterTripNarrative =
    'JOURNEY_LEVEL_ONLY_DO_NOT_LEAK — Overall UAE Bespoke Autumn Journey Summary (must NEVER populate Service Items or Booking Orders).';

  const day1Narrative =
    'DAY-1-NARRATIVE-ALPHA — Arrival & Desert Conservation Safari\n\nAfternoon departure at 15:45 via Gate 4 with dedicated conservation ranger, falconry showcase, and dune-crest sundowner setup. Unclipped verification: 1234567890 END-MARKER-DAY1.';
  const day2Narrative =
    'DAY-2-NARRATIVE-BETA — Abu Dhabi Cultural Exploration\n\nMorning executive chauffeur transfer along Sheikh Zayed Road followed by timed dome entry at Louvre Abu Dhabi. END-MARKER-DAY2.';
  const day3Narrative =
    'DAY-3-NARRATIVE-GAMMA — Marina Luxury Yacht Sunset Charter\n\nPrivate 55ft yacht departure from Dubai Harbour Pier 7 with coastal skyline cruise. END-MARKER-DAY3.';
  // Day 4 intentionally EMPTY — must NEVER receive Journey Narrative or another day's narrative!
  const day4Narrative = '';

  const narrativeActA =
    'ACTIVITY-SPECIFIC-A — Conservation ranger briefing & cold towel service at Gate 4.';
  const descriptionActA =
    'DESCRIPTION ONLY A — Standard desert excursion product description (must never replace Day-wise Narrative & Overview).';

  db.saveDestination(
    {
      id: 'dest-uae',
      name: 'United Arab Emirates',
      code: 'UAE',
      country: 'United Arab Emirates',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );
  db.saveRegion(
    {
      id: 'reg-dubai',
      name: 'Dubai & Abu Dhabi Emirate',
      destinationId: 'dest-uae',
      destinationName: 'United Arab Emirates',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );
  db.saveCityHub(
    {
      id: 'hub-dubai',
      name: 'Dubai',
      destinationId: 'dest-uae',
      destinationName: 'United Arab Emirates',
      regionId: 'reg-dubai',
      regionName: 'Dubai & Abu Dhabi Emirate',
      status: 'ACTIVE',
      isActive: true
    } as any,
    adminUser
  );

  const geoFields = {
    regionId: 'reg-dubai',
    region: 'Dubai & Abu Dhabi Emirate',
    destinationId: 'dest-uae',
    destination: 'United Arab Emirates',
    destinationName: 'United Arab Emirates',
    hubId: 'hub-dubai',
    hubIds: ['hub-dubai'],
    hub: 'Dubai',
    city: 'Dubai'
  };

  const productA: Product = {
    id: 'prod-desert-a',
    name: 'Private Desert Conservation Expedition',
    title: 'Private Desert Conservation Expedition',
    category: 'Excursion / Sightseeing / Experience',
    productCategory: 'Excursion / Sightseeing / Experience',
    ...geoFields,
    currency: 'USD',
    description: descriptionActA,
    productOverview: narrativeActA,
    supplierId: 'sup-dunes-1',
    supplierName: 'Dunes Heritage Ops LLC',
    supplierCurrency: 'USD',
    meetingPoint: 'Reserve South Gate 4',
    operationalInstructions: 'Carry passport copy; confirm dietary notes 24h prior.',
    inclusions: ['4x4 Land Rover Defender', 'Conservation Pass', 'Sundowner Canapes'],
    exclusions: ['Personal gratuities'],
    pricingMode: 'FIXED_PER_GROUP'
  } as any;

  // Activity B intentionally has EMPTY activity-level Narrative (to prove zero cross-leakage from Activity A)
  const productB: Product = {
    id: 'prod-museum-b',
    name: 'Louvre Abu Dhabi Timed Admission',
    title: 'Louvre Abu Dhabi Timed Admission',
    category: 'Attraction Ticket',
    productCategory: 'Attraction Ticket',
    ...geoFields,
    currency: 'USD',
    description: 'DESCRIPTION ONLY B — Timed dome entry ticket.',
    supplierId: 'sup-dunes-1',
    supplierName: 'Dunes Heritage Ops LLC',
    supplierCurrency: 'USD',
    meetingPoint: 'Main Pavilion Welcome Desk',
    pricingMode: 'FIXED_PER_PERSON'
  } as any;

  // Transport Activity C on Day 2 (shares Day 2 with Activity B!)
  const productC: Product = {
    id: 'prod-transfer-c',
    name: 'Dubai to Abu Dhabi Chauffeur Transfer',
    title: 'Dubai to Abu Dhabi Chauffeur Transfer',
    category: 'Private Transfer / Transport',
    productCategory: 'Private Transfer / Transport',
    ...geoFields,
    currency: 'USD',
    description: 'DESCRIPTION ONLY C — Point-to-point executive transfer.',
    supplierId: 'sup-dunes-1',
    supplierName: 'Dunes Heritage Ops LLC',
    supplierCurrency: 'USD'
  } as any;

  // Activity D on Day 3
  const productD: Product = {
    id: 'prod-yacht-d',
    name: 'Private Marina Yacht Sunset Charter',
    title: 'Private Marina Yacht Sunset Charter',
    category: 'Excursion / Sightseeing / Experience',
    productCategory: 'Excursion / Sightseeing / Experience',
    ...geoFields,
    currency: 'USD',
    description: 'DESCRIPTION ONLY D — 2-hour coastal yacht cruise.',
    supplierId: 'sup-dunes-1',
    supplierName: 'Dunes Heritage Ops LLC',
    supplierCurrency: 'USD'
  } as any;

  // Activity E on Day 4 (Day 4 has an EMPTY Day-wise Narrative & Overview!)
  const productE: Product = {
    id: 'prod-airport-e',
    name: 'DXB Airport Private Departure Transfer',
    title: 'DXB Airport Private Departure Transfer',
    category: 'Private Transfer / Transport',
    productCategory: 'Private Transfer / Transport',
    ...geoFields,
    currency: 'USD',
    description: 'DESCRIPTION ONLY E — Private airport drop-off.',
    supplierId: 'sup-dunes-1',
    supplierName: 'Dunes Heritage Ops LLC',
    supplierCurrency: 'USD'
  } as any;

  const supplier1: Supplier = {
    id: 'sup-dunes-1',
    name: 'Dunes Heritage Ops LLC',
    email: 'reservations@dunesops.test',
    phone: '+971-4-555-0192',
    city: 'Dubai',
    destination: 'UAE',
    categories: ['Excursion / Sightseeing / Experience', 'Attraction Ticket', 'Private Transfer / Transport'],
    status: 'ACTIVE'
  } as any;

  db.saveProduct(productA, adminUser);
  db.saveProduct(productB, adminUser);
  db.saveProduct(productC, adminUser);
  db.saveProduct(productD, adminUser);
  db.saveProduct(productE, adminUser);
  db.saveSupplier(supplier1, adminUser);

  const quoteId = 'quote-bo-audit-1';
  const confirmedQuote = {
    id: quoteId,
    quoteReference: 'Q-BO-2026-101',
    reference: 'Q-BO-2026-101',
    clientName: 'Mr. Vikram Sen',
    agentId: agentUser.id,
    agentName: 'Apex Horizon Travel',
    currency: 'USD',
    status: 'CONFIRMED',
    travelStartDate: '2026-11-10',
    travelEndDate: '2026-11-13',
    itineraryOverview: masterTripNarrative,
    dayOverviews: {
      1: day1Narrative,
      2: day2Narrative,
      3: day3Narrative,
      4: day4Narrative
    },
    dayDescriptions: {
      1: day1Narrative,
      2: day2Narrative,
      3: day3Narrative,
      4: day4Narrative
    },
    dayThemes: {
      1: 'Desert Conservation',
      2: 'Abu Dhabi Culture',
      3: 'Coastal Yachting',
      4: 'Departure'
    },
    items: [
      {
        id: 'qi-a',
        productId: productA.id,
        product: productA,
        title: productA.name,
        category: 'Excursion / Sightseeing / Experience',
        travelDate: '2026-11-10',
        dayNumber: 1,
        dayId: 'day-1',
        itineraryDayId: 'day-1',
        serviceTime: '15:45',
        reportingTime: '15:30',
        pickupLocation: 'Four Seasons Resort Jumeirah',
        dropoffLocation: 'Four Seasons Resort Jumeirah',
        pax: { adults: 2, children: 1, infants: 0 },
        ticketTierName: 'Tier 2 Sunset Reserve',
        selected_options: { extra: ['Falconry Add-On', 'Vegan Sundowner'] },
        pricingMode: 'FIXED_PER_GROUP',
        serviceNarrative: narrativeActA,
        serviceOverview: 'Sunset conservation route through Gate 4 reserve.',
        contentSnapshot: {
          description: descriptionActA,
          narrative: narrativeActA
        },
        netCost: 420,
        finalPrice: 690
      } as any,
      {
        id: 'qi-b',
        productId: productB.id,
        product: productB,
        title: productB.name,
        category: 'Attraction Ticket',
        travelDate: '2026-11-11',
        dayNumber: 2,
        dayId: 'day-2',
        itineraryDayId: 'day-2',
        serviceTime: '10:30',
        pax: { adults: 2, children: 1, infants: 0 },
        ticketTierName: 'Tier 3 Gallery VIP',
        pricingMode: 'FIXED_PER_PERSON',
        // Intentionally NO serviceNarrative/serviceOverview on Activity B!
        contentSnapshot: {
          description: productB.description
        },
        netCost: 90,
        finalPrice: 155
      } as any,
      {
        id: 'qi-c',
        productId: productC.id,
        product: productC,
        title: productC.name,
        category: 'Private Transfer / Transport',
        travelDate: '2026-11-11',
        dayNumber: 2,
        dayId: 'day-2',
        itineraryDayId: 'day-2',
        serviceTime: '09:00',
        pickupLocation: 'Four Seasons Resort Jumeirah',
        dropoffLocation: 'Louvre Abu Dhabi',
        pax: { adults: 2, children: 1, infants: 0 },
        vehicleType: 'Mercedes-Benz V-Class (VIP 7-Seater)',
        pricingMode: 'FIXED_PER_VEHICLE',
        serviceNarrative: 'Direct highway chauffeur run via Sheikh Zayed Road with baby seat.',
        // Intentionally netCost 0 / missing so built item has netPrice: undefined
        netCost: 0,
        finalPrice: 240
      } as any,
      {
        id: 'qi-d',
        productId: productD.id,
        product: productD,
        title: productD.name,
        category: 'Excursion / Sightseeing / Experience',
        travelDate: '2026-11-12',
        dayNumber: 3,
        dayId: 'day-3',
        itineraryDayId: 'day-3',
        serviceTime: '17:00',
        pax: { adults: 2, children: 1, infants: 0 },
        pricingMode: 'FIXED_PER_GROUP',
        netCost: 300,
        finalPrice: 495
      } as any,
      {
        id: 'qi-e',
        productId: productE.id,
        product: productE,
        title: productE.name,
        category: 'Private Transfer / Transport',
        travelDate: '2026-11-13',
        dayNumber: 4,
        dayId: 'day-4',
        itineraryDayId: 'day-4',
        serviceTime: '12:00',
        pax: { adults: 2, children: 1, infants: 0 },
        pricingMode: 'FIXED_PER_VEHICLE',
        netCost: 65,
        finalPrice: 120
      } as any
    ]
  } as any;

  db.saveQuote(confirmedQuote as Quotation, adminUser);

  const prodLookup = (pid?: string) =>
    [productA, productB, productC, productD, productE].find(p => p.id === pid);

  const builtItems: BookingItem[] = confirmedQuote.items.map((qi: any) =>
    buildBookingItemFromQuoteItem({
      item: qi,
      quote: confirmedQuote,
      masterProduct: prodLookup(qi.productId),
      finalSellingPrice: qi.finalPrice || 0,
      netCost: qi.netCost || 0
    })
  );

  const extractedQuoteDays = extractAuthoritativeItineraryDays(confirmedQuote as Quotation);
  const quoteHydrationBooking = {
    id: 'bk-preview-check',
    bookingReference: 'UB-CHECK',
    travelStartDate: '2026-11-10',
    travelEndDate: '2026-11-13',
    itineraryOverview: masterTripNarrative,
    itineraryDays: extractedQuoteDays,
    items: builtItems
  } as unknown as Booking;
  const hydratedBuilt = builtItems.map(bi => hydrateBookingServiceItem(bi, quoteHydrationBooking));

  assert(
    builtItems[0].dayNumber === 1 &&
      builtItems[0].dayId === 'day-1' &&
      builtItems[0].itineraryDayId === 'day-1' &&
      !builtItems[0].dayNarrativeOverview &&
      hydratedBuilt[0].resolvedDayNarrativeOverview === day1Narrative &&
      builtItems[0].serviceNarrative === narrativeActA &&
      builtItems[0].serviceDescription === descriptionActA,
    'Day 1 Service Item A binds to itineraryDayId without duplicating Day 1 narrative onto item and resolves Day 1 narrative authoritatively'
  );
  assert(
    builtItems[1].dayNumber === 2 &&
      builtItems[1].itineraryDayId === 'day-2' &&
      !builtItems[1].dayNarrativeOverview &&
      builtItems[2].dayNumber === 2 &&
      builtItems[2].itineraryDayId === 'day-2' &&
      !builtItems[2].dayNarrativeOverview &&
      hydratedBuilt[1].resolvedDayNarrativeOverview === day2Narrative &&
      hydratedBuilt[2].resolvedDayNarrativeOverview === day2Narrative,
    'Multiple activities on Day 2 (Item B + Item C) share parent itineraryDayId without duplicating day narrative onto each activity'
  );
  assert(
    builtItems[3].dayNumber === 3 &&
      builtItems[3].itineraryDayId === 'day-3' &&
      !builtItems[3].dayNarrativeOverview &&
      hydratedBuilt[3].resolvedDayNarrativeOverview === day3Narrative,
    'Day 3 Service Item D resolves Day 3 Narrative & Overview strictly from itineraryDays'
  );
  assert(
    builtItems[4].dayNumber === 4 &&
      !builtItems[4].dayNarrativeOverview &&
      !builtItems[4].quotationNarrativeOverview &&
      !hydratedBuilt[4].resolvedDayNarrativeOverview,
    'Day 4 Service Item E stays EMPTY when Day 4 has no narrative (never falls back to Journey Narrative or another day)'
  );
  assert(
    builtItems.every(
      it =>
        !String(it.dayNarrativeOverview || '').includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
        !String(it.quotationNarrativeOverview || '').includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK')
    ) &&
      hydratedBuilt.every(
        it => !String(it.resolvedDayNarrativeOverview || '').includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK')
      ),
    'Journey Narrative & Overview NEVER leaks into any built Service Item or hydrated narrative'
  );
  assert(
    !builtItems[1].serviceNarrative && !builtItems[1].serviceOverview,
    'Built Service Item B keeps Activity Narrative & Overview empty when item B had none (no fabrication / no cross-leak from Item A)'
  );
  assert(
    builtItems[1].ticketTierName === 'Tier 3 Gallery VIP',
    'Built Service Item B preserves exact selected Ticket Tier 3 without defaulting to Tier 1'
  );
  assert(
    builtItems[2].vehicleType === 'Mercedes-Benz V-Class (VIP 7-Seater)',
    'Built Service Item C preserves exact selected Vehicle Type without pax inference'
  );

  // =========================================================================
  // 2. NON-DESTRUCTIVE BACKFILL + JOURNEY-LEAK REPAIR + UNMAPPABLE FLAGGING
  // =========================================================================
  console.log('\n2. Non-destructive Quotation Backfill, Journey-Leak Repair & Unmappable Flagging...');

  const unmappableLegacyItem: BookingItem = {
    id: 'bk-item-unmappable-legacy',
    productId: productE.id,
    productName: 'Legacy Unmapped Excursion',
    category: 'Excursion / Sightseeing / Experience',
    serviceDate: '2026-12-25', // outside travel window & no dayId/dayNumber
    quantity: 1,
    paxCount: 3,
    sellingPrice: 100,
    unitSellingPrice: 100,
    totalPrice: 100,
    currency: 'USD',
    status: 'CONFIRMED',
    supplierStatus: 'Not Allocated'
  } as any;

  const legacyBooking: Booking = {
    id: 'bk-bo-audit-1',
    bookingReference: 'UB-2026-BO881',
    sourceQuoteId: confirmedQuote.id,
    quoteId: confirmedQuote.id,
    quoteReference: confirmedQuote.quoteReference,
    agencyName: 'Apex Horizon Travel',
    customer: {
      name: 'Mr. Vikram Sen',
      leadTravelerName: 'Mr. Vikram Sen',
      email: 'vikram@client.test',
      phone: '+91-98200-11223',
      totalAdults: 2,
      totalChildren: 1,
      totalInfants: 0,
      totalPax: 3
    },
    travelStartDate: '2026-11-10',
    travelEndDate: '2026-11-13',
    currency: 'USD',
    totalAmount: 1700,
    status: 'CONFIRMED',
    paymentStatus: 'PARTIAL',
    operationalStatus: 'IN_PROGRESS',
    itineraryOverview: masterTripNarrative,
    items: [
      {
        // Legacy Item A missing day narrative & pickup, WITH manually edited operationalInstructions & frozen selling price!
        ...builtItems[0],
        dayNarrativeOverview: undefined,
        quotationNarrativeOverview: undefined,
        serviceNarrative: undefined,
        pickupLocation: undefined,
        operationalInstructions: 'MANUAL OPS OVERRIDE: Driver ask for VIP Lounge escort.',
        sellingPrice: 710, // manually negotiated historical selling price — MUST NOT BE OVERWRITTEN
        unitSellingPrice: 710,
        totalPrice: 710
      },
      {
        // Legacy Item B erroneously polluted with Journey Narrative -> MUST be repaired to Day 2 narrative!
        ...builtItems[1],
        dayNarrativeOverview: undefined,
        quotationNarrativeOverview: masterTripNarrative
      },
      builtItems[2],
      builtItems[3],
      {
        // Legacy Item E (Day 4, empty day) erroneously polluted with Journey Narrative -> MUST be cleared to empty!
        ...builtItems[4],
        dayNarrativeOverview: masterTripNarrative,
        quotationNarrativeOverview: masterTripNarrative
      },
      unmappableLegacyItem
    ],
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z'
  } as any;

  db.saveBooking(legacyBooking, adminUser);
  const backfillRes = syncMissingServiceContentFromQuotation(
    legacyBooking,
    confirmedQuote,
    [productA, productB, productC, productD, productE]
  );
  const hydratedBackfilled0 = hydrateBookingServiceItem(
    backfillRes.updatedBooking.items[0],
    backfillRes.updatedBooking
  );
  const hydratedBackfilled1 = hydrateBookingServiceItem(
    backfillRes.updatedBooking.items[1],
    backfillRes.updatedBooking
  );
  const hydratedBackfilled4 = hydrateBookingServiceItem(
    backfillRes.updatedBooking.items[4],
    backfillRes.updatedBooking
  );

  assert(
    backfillRes.changed &&
      backfillRes.updatedBooking.dayOverviews?.[1] === day1Narrative &&
      backfillRes.updatedBooking.itineraryDays?.find(d => d.itineraryDayId === 'day-1')?.narrativeOverview === day1Narrative &&
      !backfillRes.updatedBooking.items[0].dayNarrativeOverview &&
      hydratedBackfilled0.resolvedDayNarrativeOverview === day1Narrative &&
      backfillRes.updatedBooking.items[0].serviceNarrative === narrativeActA &&
      backfillRes.updatedBooking.items[0].pickupLocation === 'Four Seasons Resort Jumeirah',
    'Non-destructive backfill populates Day 1 Narrative on itineraryDays (not duplicated on items) and missing Pickup Location from saved quotation'
  );
  assert(
    !backfillRes.updatedBooking.items[1].quotationNarrativeOverview &&
      !backfillRes.updatedBooking.items[1].dayNarrativeOverview &&
      hydratedBackfilled1.resolvedDayNarrativeOverview === day2Narrative,
    'Backfill clears erroneous Journey Narrative from legacy Item B and resolves Day 2 Narrative from authoritative itineraryDays'
  );
  assert(
    !backfillRes.updatedBooking.items[4].dayNarrativeOverview &&
      !backfillRes.updatedBooking.items[4].quotationNarrativeOverview &&
      !hydratedBackfilled4.resolvedDayNarrativeOverview,
    'Backfill clears erroneous Journey Narrative from Day 4 Item E so empty Day 4 remains empty'
  );
  assert(
    backfillRes.flaggedForReviewCount >= 1 &&
      backfillRes.updatedBooking.items[5].narrativeReviewRequired === true &&
      !backfillRes.updatedBooking.items[5].dayNarrativeOverview,
    'Backfill flags unmappable legacy items with narrativeReviewRequired: true instead of guessing or copying Journey Narrative'
  );
  assert(
    backfillRes.updatedBooking.items[0].operationalInstructions === 'MANUAL OPS OVERRIDE: Driver ask for VIP Lounge escort.' &&
      backfillRes.updatedBooking.items[0].sellingPrice === 710,
    'Non-destructive backfill preserves manually edited operationalInstructions and historical selling price'
  );
  assert(
    !backfillRes.updatedBooking.items[1].serviceNarrative,
    'Non-destructive backfill does not copy Activity Narrative A onto Item B'
  );

  // Strip the unmappable test item before Booking Order tests on the 5 mapped multi-day items
  const cleanBackedBooking: Booking = {
    ...backfillRes.updatedBooking,
    items: backfillRes.updatedBooking.items.slice(0, 5)
  };
  db.saveBooking(cleanBackedBooking, adminUser);

  // =========================================================================
  // 3. MULTI-DAY CONSOLIDATED ALLOCATION + BOOKING ORDER + NETT ISOLATION
  // =========================================================================
  console.log('\n3. Multi-Day Booking Order Draft, Consolidated Linkage, Duplicate Warning & Nett Isolation...');

  const consolRecord: SupplierAllocationRecord = {
    id: 'alloc-consol-bo-1',
    bookingId: cleanBackedBooking.id,
    bookingReference: cleanBackedBooking.bookingReference,
    serviceItemIds: [builtItems[0].id, builtItems[1].id],
    supplierId: supplier1.id,
    supplierNameSnapshot: supplier1.name,
    supplierEmailSnapshot: supplier1.email,
    supplierPhoneSnapshot: supplier1.phone,
    currency: 'USD',
    allocationMethod: 'PROPORTIONAL_NET_COST',
    totalNetCost: 510,
    consolidatedCommercialPrice: 500,
    totalSellingPrice: 865,
    status: 'ALLOCATED',
    itemAllocations: [
      {
        serviceItemId: builtItems[0].id,
        productName: productA.name,
        serviceDate: '2026-11-10',
        netCost: 420,
        allocatedCommercialPrice: 411.76,
        sellingPrice: 710,
        marginAmount: 298.24,
        confirmationStatus: 'Supplier Selected'
      } as any,
      {
        serviceItemId: builtItems[1].id,
        productName: productB.name,
        serviceDate: '2026-11-11',
        netCost: 90,
        allocatedCommercialPrice: 88.24,
        sellingPrice: 155,
        marginAmount: 66.76,
        confirmationStatus: 'Supplier Selected'
      } as any
    ],
    createdAt: '2026-11-01T11:00:00.000Z',
    updatedAt: '2026-11-01T11:00:00.000Z'
  } as any;

  db.syncConsolidatedAllocationFromServer(consolRecord);

  // Build Multi-Day Booking Order across all 5 mapped items (Day 1, Day 2 x2, Day 3, Day 4 empty)
  const draftRes = buildDraftBookingOrder({
    booking: cleanBackedBooking,
    serviceItemIds: cleanBackedBooking.items.map(i => i.id),
    suppliers: [supplier1],
    allocations: [consolRecord],
    products: [productA, productB, productC, productD, productE],
    hotels: [],
    user: adminUser
  });

  assert(draftRes.ok && Boolean(draftRes.draft), 'buildDraftBookingOrder succeeds with ok: true', draftRes.error);
  const draftOrder = draftRes.draft!;

  assert(
    draftOrder.items.length === 5 &&
      !draftOrder.quotationNarrativeOverview &&
      draftOrder.items[0].dayNumber === 1 &&
      draftOrder.items[0].dayNarrativeOverview === day1Narrative &&
      draftOrder.items[1].dayNumber === 2 &&
      draftOrder.items[1].dayNarrativeOverview === day2Narrative &&
      draftOrder.items[2].dayNumber === 2 &&
      draftOrder.items[2].dayNarrativeOverview === day2Narrative &&
      draftOrder.items[3].dayNumber === 3 &&
      draftOrder.items[3].dayNarrativeOverview === day3Narrative &&
      draftOrder.items[4].dayNumber === 4 &&
      !draftOrder.items[4].dayNarrativeOverview,
    'Multi-day Draft Booking Order preserves exact Day 1 / Day 2 (x2) / Day 3 narratives, leaves Day 4 empty, and never prefills Journey Narrative'
  );
  assert(
    draftOrder.items[0].narrativeOverview === narrativeActA &&
      !draftOrder.items[1].narrativeOverview &&
      draftOrder.items[1].ticketTierName === 'Tier 3 Gallery VIP' &&
      draftOrder.items[2].vehicleType === 'Mercedes-Benz V-Class (VIP 7-Seater)',
    'Draft Booking Order preserves Activity Narrative, Ticket Tier 3, and Vehicle Type without cross-item leakage'
  );
  assert(
    draftOrder.items[0].totalNettPrice === 420 &&
      draftOrder.items[1].totalNettPrice === 90 &&
      draftOrder.items[2].totalNettPrice === 0 &&
      draftOrder.items[2].isPendingSupplierCost === true &&
      draftOrder.items[3].totalNettPrice === 300 &&
      draftOrder.items[4].totalNettPrice === 65,
    'Draft Booking Order preserves Nett Supplier Prices and marks unpriced Item C as isPendingSupplierCost: true'
  );
  const serializedDraft = JSON.stringify(draftOrder);
  assert(
    !serializedDraft.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !serializedDraft.includes('sellingPrice') &&
      !serializedDraft.includes('marginAmount') &&
      !serializedDraft.includes('710') &&
      !serializedDraft.includes('155') &&
      !serializedDraft.includes('240'),
    'Draft Booking Order payload strictly excludes Journey Narrative, customer selling prices (710/155/240), and internal margins'
  );

  // =========================================================================
  // 4. DIFF-GATED VERSIONING (v1 -> NO-OP STAYS v1 -> REAL EDIT -> v2)
  // =========================================================================
  console.log('\n4. Diff-Gated Versioning & Non-Mutation of Master Booking...');

  const v1Res = saveBookingOrderVersion({
    existingOrder: null,
    candidateOrder: draftOrder,
    actor: adminUser,
    editReason: 'Initial supplier order issuance'
  });
  assert(
    v1Res.changed && v1Res.order.version === 1 && v1Res.order.status === 'GENERATED',
    'Initial Booking Order save creates v1 with status GENERATED'
  );

  // Save again WITHOUT changes
  const noOpRes = saveBookingOrderVersion({
    existingOrder: v1Res.order,
    candidateOrder: JSON.parse(JSON.stringify(v1Res.order)),
    actor: adminUser
  });
  assert(
    !noOpRes.changed && !noOpRes.versionIncremented && noOpRes.order.version === 1 && noOpRes.order.versionHistory.length === 1,
    'Re-saving unchanged Booking Order does NOT bump version (stays v1)'
  );

  // Real edit on item C (update serviceTime, Day-wise Narrative note for item C, & consolidated nett override)
  const editedDraft: BookingOrder = JSON.parse(JSON.stringify(v1Res.order));
  editedDraft.items[2].serviceTime = '08:45';
  editedDraft.items[2].dayNarrativeOverview = `${day2Narrative}\nChauffeur arrival confirmed 15 minutes early.`;
  editedDraft.items[2].totalNettPrice = 180;
  editedDraft.items[2].individualNettPrice = 180;
  editedDraft.items[2].isPendingSupplierCost = false;
  editedDraft.totalNettPrice = 1055;
  editedDraft.useConsolidatedPrice = true;
  editedDraft.consolidatedNettPrice = 975;

  const v2Res = saveBookingOrderVersion({
    existingOrder: v1Res.order,
    candidateOrder: editedDraft,
    actor: adminUser,
    editReason: 'Earlier pickup at 08:45 + refined Day 2 narrative + negotiated consolidated Nett 975'
  });
  assert(
    v2Res.versionIncremented &&
      v2Res.order.version === 2 &&
      v2Res.order.versionHistory.length === 2 &&
      v2Res.order.versionHistory[1].changeSummary.some(s => s.includes('Day-wise Narrative & Overview')) &&
      v2Res.order.items[0].dayNarrativeOverview === day1Narrative &&
      v2Res.order.items[3].dayNarrativeOverview === day3Narrative &&
      !v2Res.order.items[4].dayNarrativeOverview,
    'Editing Day-wise Narrative & Nett Cost increments version to v2 with changeSummary without altering other days'
  );

  // Duplicate detection warning test
  const dupCheck = findExistingOrdersForItems([v2Res.order], [builtItems[0].id]);
  assert(
    dupCheck.hasDuplicates && dupCheck.overlappingOrders.some(o => o.orderId === v2Res.order.id),
    'findExistingOrdersForItems warns Operations when Service Items already belong to an active Booking Order'
  );

  // Verify master booking item prices & authoritative Day 2 narrative were NOT touched by Booking Order edits
  const freshBooking = db.getBookingById(cleanBackedBooking.id, adminUser);
  const freshDay2 = (freshBooking?.itineraryDays || []).find(d => d.dayNumber === 2);
  assert(
    freshBooking?.items[0].sellingPrice === 710 &&
      freshBooking?.items[2].netPrice === undefined &&
      !freshBooking?.items[2].dayNarrativeOverview &&
      freshDay2?.narrativeOverview === day2Narrative,
    'Booking Order edits remain completely isolated from master Booking & historical quotation data'
  );

  // Status update test
  const confirmedOrder = updateBookingOrderStatus(v2Res.order, 'CONFIRMED', adminUser, {
    reason: 'Supplier verified by email',
    supplierConfirmationRef: 'SUP-CONF-7788'
  });
  assert(
    confirmedOrder.status === 'CONFIRMED' && confirmedOrder.supplierConfirmationRef === 'SUP-CONF-7788',
    'Booking Order independent status transitions cleanly to CONFIRMED'
  );

  // Agent sanitization check
  const agentSanitizedBooking = sanitizeBookingForAgent({
    ...freshBooking!,
    bookingOrderIds: [v2Res.order.id]
  });
  assert(
    !('bookingOrderIds' in agentSanitizedBooking),
    'sanitizeBookingForAgent strips bookingOrderIds for B2B Agent / Buyer views'
  );

  // Role permission engine checks
  const adminPerms = resolveBookingOrderPermissions(adminUser);
  const agentPerms = resolveBookingOrderPermissions(agentUser);
  assert(
    adminPerms.canCreate &&
      adminPerms.canSendEmail &&
      !agentPerms.canView &&
      !agentPerms.canCreate &&
      !hasBookingOperationsPermission(agentUser, 'manage_booking_orders'),
    'Permission Engine grants Booking Order capabilities to Admin/Ops and strictly denies B2B Agents/Buyers'
  );

  // =========================================================================
  // 5. PDF GENERATION + HISTORICAL VERSION SNAPSHOT + DAY-WISE NARRATIVES
  // =========================================================================
  console.log('\n5. Booking Order PDF Generation (Vector A4, Multi-Day Narratives, Zero Leakage)...');

  const pdfV2 = await generateBookingOrderPDF(confirmedOrder, freshBooking!, {
    companyName: 'TheUnbound DMC',
    email: 'ops@theunbound.in',
    phone: '+971-4-000-0000',
    address: 'Dubai, UAE'
  } as any);
  const pdfV2Bytes = pdfV2.toUint8Array();
  const parsedPdfV2 = extractPdfText(pdfV2Bytes);

  assert(
    pdfV2Bytes.byteLength > 2000 &&
      !pdfV2.layoutAudit.hasOverlap &&
      !pdfV2.layoutAudit.hasClipping &&
      pdfV2.layoutAudit.blankPages.length === 0,
    'PDF v2 passes PdfLayoutAudit (non-empty, zero overlap, zero clipping, zero blank pages)'
  );
  assert(
    parsedPdfV2.fullText.includes('SUPPLIER BOOKING ORDER') &&
      parsedPdfV2.fullText.includes(confirmedOrder.orderNumber) &&
      parsedPdfV2.fullText.includes('v2') &&
      parsedPdfV2.fullText.includes('END-MARKER-DAY1') &&
      parsedPdfV2.fullText.includes('END-MARKER-DAY2') &&
      parsedPdfV2.fullText.includes('END-MARKER-DAY3') &&
      parsedPdfV2.fullText.includes('975.00'),
    'PDF v2 includes SUPPLIER BOOKING ORDER header, order number, v2 badge, unclipped Day 1/2/3 Narratives, and Consolidated Nett Total 975.00'
  );
  assert(
    !parsedPdfV2.fullText.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !parsedPdfV2.fullText.includes('710.00') &&
      !parsedPdfV2.fullText.includes('155.00') &&
      !parsedPdfV2.fullText.includes('240.00') &&
      !parsedPdfV2.fullText.includes('Customer Selling') &&
      !parsedPdfV2.fullText.includes('Margin Amount'),
    'PDF v2 strictly excludes Journey Narrative, customer selling prices, and internal margins'
  );

  // Render historical version v1 specifically
  const pdfV1Historical = await generateBookingOrderPDF(
    confirmedOrder,
    freshBooking!,
    undefined,
    1
  );
  const parsedPdfV1 = extractPdfText(pdfV1Historical.toUint8Array());
  assert(
    parsedPdfV1.fullText.includes('v1') &&
      parsedPdfV1.fullText.includes('Pending Supplier Cost') &&
      !parsedPdfV1.fullText.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK'),
    'Historical PDF export for Version 1 renders historical v1 snapshot (including Pending Supplier Cost and zero Journey Narrative)'
  );

  // =========================================================================
  // 6. REAL .XLSX EXCEL GENERATION + 27 EXACT COLUMNS + DAY-WISE NARRATIVES
  // =========================================================================
  console.log('\n6. Booking Order Excel (.xlsx) Workbook Verification...');

  const excelV1 = generateBookingOrderExcel(v1Res.order, freshBooking!, 1);
  assert(
    excelV1.filename === `Booking_Order_${freshBooking!.bookingReference}_v1.xlsx` &&
      excelV1.uint8Array.byteLength > 1000,
    `Excel filename matches Booking_Order_[Ref]_v[Version].xlsx (${excelV1.filename})`
  );

  const wb = XLSX.read(excelV1.uint8Array, { type: 'array', cellStyles: true });
  assert(
    wb.SheetNames.includes('Booking Order') && wb.SheetNames.includes('Order Overview'),
    'Workbook contains both "Booking Order" and "Order Overview" sheets'
  );

  const mainSheet = wb.Sheets['Booking Order'];
  const headerRows = XLSX.utils.sheet_to_json<string[]>(mainSheet, { header: 1 });
  const actualHeaders = headerRows[0] || [];
  assert(
    JSON.stringify(actualHeaders) === JSON.stringify(BOOKING_ORDER_EXCEL_HEADERS) &&
      BOOKING_ORDER_EXCEL_HEADERS.length === 27,
    'Excel "Booking Order" sheet contains exact 27 required columns (with Itinerary Day & Day-wise Narrative & Overview) in exact order'
  );

  const parsedRows = XLSX.utils.sheet_to_json<Record<string, any>>(mainSheet);
  assert(
    parsedRows.length === 6 && // 5 item rows + 1 TOTAL row
      parsedRows[0]['Itinerary Day'] === 'Day 1' &&
      parsedRows[0]['Activity'] === productA.name &&
      String(parsedRows[0]['Day-wise Narrative & Overview'] || '').includes('END-MARKER-DAY1') &&
      String(parsedRows[0]['Activity Narrative & Overview'] || '').includes(narrativeActA) &&
      parsedRows[1]['Itinerary Day'] === 'Day 2' &&
      String(parsedRows[1]['Day-wise Narrative & Overview'] || '').includes('END-MARKER-DAY2') &&
      parsedRows[1]['Ticket Type'] === 'Tier 3 Gallery VIP' &&
      parsedRows[2]['Itinerary Day'] === 'Day 2' &&
      String(parsedRows[2]['Day-wise Narrative & Overview'] || '').includes('END-MARKER-DAY2') &&
      String(parsedRows[2]['Vehicle Type'] || '').includes('Mercedes-Benz V-Class (VIP 7-Seater)') &&
      parsedRows[2]['Total Nett Price'] === 'Pending Supplier Cost' &&
      parsedRows[3]['Itinerary Day'] === 'Day 3' &&
      String(parsedRows[3]['Day-wise Narrative & Overview'] || '').includes('END-MARKER-DAY3') &&
      parsedRows[4]['Itinerary Day'] === 'Day 4' &&
      !parsedRows[4]['Day-wise Narrative & Overview'],
    'Excel rows preserve exact Itinerary Day, Day-wise Narrative & Overview (empty on Day 4), Ticket Type, Vehicle Type, and Pending Supplier Cost'
  );
  assert(
    Boolean(mainSheet['!autofilter']) && Array.isArray(mainSheet['!cols']) && mainSheet['!cols']!.length === 27,
    'Excel sheet has AutoFilter and structured 27-column widths applied'
  );

  const overviewText = JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets['Order Overview']));
  const mainSheetText = JSON.stringify(parsedRows);
  assert(
    overviewText.includes('END-MARKER-DAY1') &&
      overviewText.includes('END-MARKER-DAY2') &&
      overviewText.includes('END-MARKER-DAY3') &&
      !overviewText.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !mainSheetText.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !mainSheetText.includes('710') &&
      !mainSheetText.includes('155') &&
      !mainSheetText.includes('240') &&
      !overviewText.includes('710'),
    'Excel workbook includes Day 1/2/3 Narratives on Order Overview and zero Journey Narrative / customer selling prices / margins'
  );

  // =========================================================================
  // 7. SUPPLIER EMAIL HTML TABLE + BINARY ATTACHMENTS + MIME VERIFICATION
  // =========================================================================
  console.log('\n7. Email HTML Content & Multipart Binary Attachments...');

  const emailContent = buildBookingOrderEmailContent(
    confirmedOrder,
    freshBooking!,
    {
      companyName: 'TheUnbound DMC'
    } as any
  );
  assert(
    emailContent.defaultSubject.includes(freshBooking!.bookingReference) &&
      emailContent.htmlBody.includes(confirmedOrder.orderNumber) &&
      emailContent.htmlBody.includes('<table') &&
      emailContent.htmlBody.includes('END-MARKER-DAY1') &&
      emailContent.htmlBody.includes('END-MARKER-DAY2') &&
      emailContent.htmlBody.includes('END-MARKER-DAY3') &&
      emailContent.textBody.includes('END-MARKER-DAY1') &&
      emailContent.htmlBody.includes('975.00') &&
      !emailContent.htmlBody.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !emailContent.textBody.includes('JOURNEY_LEVEL_ONLY_DO_NOT_LEAK') &&
      !emailContent.htmlBody.includes('710.00') &&
      !emailContent.htmlBody.includes('155.00') &&
      !emailContent.htmlBody.includes('Margin'),
    'Email HTML & plain text render Day 1/2/3 Narratives, Consolidated Nett 975.00, and ZERO Journey Narrative / selling prices / margins'
  );

  const mimeMessage = buildRfc2822MimeMessage({
    to: supplier1.email!,
    ccList: ['ops@theunbound.in'],
    sender: 'ops@theunbound.in',
    subject: emailContent.defaultSubject,
    htmlBody: emailContent.htmlBody,
    attachments: [
      {
        filename: pdfV2.filename,
        mimeType: 'application/pdf',
        contentBase64: Buffer.from(pdfV2Bytes).toString('base64')
      },
      {
        filename: excelV1.filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        contentBase64: Buffer.from(excelV1.uint8Array).toString('base64')
      }
    ]
  });
  assert(
    mimeMessage.includes('multipart/mixed') &&
      mimeMessage.includes(`filename="${pdfV2.filename}"`) &&
      mimeMessage.includes(`filename="${excelV1.filename}"`),
    'RFC2822 MIME builder emits multipart/mixed message with both PDF and Excel attachments'
  );

  // =========================================================================
  // 8. SERVER API RBAC (401/403 ENFORCEMENT) & EMAIL FAILURE STATUS SAFETY
  // =========================================================================
  console.log('\n8. Server Express Router RBAC (401/403) & Email Failure Handling...');

  const memoryDocs = new Map<string, Record<string, any>>();
  memoryDocs.set(`bookings/${freshBooking!.id}`, JSON.parse(JSON.stringify(freshBooking)));

  const memAdapter: BookingOrderPersistenceAdapter = {
    getDoc: async <T>(col: string, docId: string) => {
      return (memoryDocs.get(`${col}/${docId}`) as T) || null;
    },
    listCollection: async <T>(col: string) => {
      const out: T[] = [];
      memoryDocs.forEach((v, k) => {
        if (k.startsWith(`${col}/`)) out.push(v as T);
      });
      return out;
    },
    writeDoc: async (col: string, docId: string, payload: Record<string, any>) => {
      memoryDocs.set(`${col}/${docId}`, JSON.parse(JSON.stringify(payload)));
    }
  };

  let nextEmailShouldFail = true;
  const mockEmailDispatcher = async () => {
    if (nextEmailShouldFail) {
      return {
        success: false,
        statusCode: 502,
        error: 'Simulated SMTP / Gmail upstream failure'
      };
    }
    return {
      success: true,
      provider: 'GMAIL_API',
      messageId: 'gmail-msg-9911'
    };
  };

  const mockVerifier = async (req: express.Request) => {
    const authHdr = String(req.headers.authorization || '');
    if (!authHdr.startsWith('Bearer ')) {
      return { ok: false as const, status: 401, error: 'Missing Authorization token' };
    }
    const tok = authHdr.slice(7).trim();
    if (tok === 'agent-token') {
      return { ok: false as const, status: 403, error: 'Forbidden: External B2B agents cannot access Booking Orders.' };
    }
    if (tok === 'admin-token') {
      return {
        ok: true as const,
        caller: {
          uid: adminUser.id,
          email: adminUser.email!,
          name: adminUser.name,
          role: 'ADMIN',
          idToken: 'admin-token'
        }
      };
    }
    return verifyInternalOperationsCaller(req);
  };

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(
    '/api/admin/booking-orders',
    createAdminBookingOrderRouter({
      customVerifier: mockVerifier,
      persistence: memAdapter,
      emailDispatcher: mockEmailDispatcher
    })
  );

  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}/api/admin/booking-orders`;

  try {
    const unauthRes = await fetch(`${baseUrl}/${freshBooking!.id}`);
    assert(unauthRes.status === 401, 'GET /api/admin/booking-orders/:bookingId rejects unauthenticated caller (401)');

    const agentGetRes = await fetch(`${baseUrl}/${freshBooking!.id}`, {
      headers: { Authorization: 'Bearer agent-token' }
    });
    assert(agentGetRes.status === 403, 'GET /api/admin/booking-orders/:bookingId rejects B2B Agent caller (403)');

    const agentPostRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer agent-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ order: v1Res.order })
    });
    assert(agentPostRes.status === 403, 'POST /api/admin/booking-orders rejects B2B Agent caller (403)');

    // Admin creates order via API
    const adminPostRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ order: v1Res.order, editReason: 'API create v1' })
    });
    const adminPostJson = (await adminPostRes.json()) as any;
    assert(
      (adminPostRes.status === 200 || adminPostRes.status === 201) &&
        adminPostJson.success &&
        adminPostJson.order.status === 'GENERATED',
      'Admin POST /api/admin/booking-orders persists Booking Order v1 cleanly (201 Created)'
    );

    // Dispatch email with simulated failure -> MUST stay GENERATED (not SENT_TO_SUPPLIER!)
    const failEmailRes = await fetch(`${baseUrl}/${v1Res.order.id}/email-dispatch`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        to: supplier1.email,
        subject: emailContent.defaultSubject,
        htmlBody: emailContent.htmlBody
      })
    });
    const failEmailJson = (await failEmailRes.json()) as any;
    const savedAfterFailure = memoryDocs.get(`booking_orders/${v1Res.order.id}`) as BookingOrder;
    const latestFailedEmail = savedAfterFailure?.emailHistory?.[0];
    assert(
      failEmailRes.status === 502 &&
        failEmailJson.success === false &&
        savedAfterFailure?.status === 'GENERATED' &&
        latestFailedEmail?.status === 'FAILED',
      'Failed supplier email dispatch returns HTTP 502, records FAILED email audit, and does NOT falsely mark order SENT_TO_SUPPLIER'
    );

    // Retry email when provider succeeds -> transitions to SENT_TO_SUPPLIER
    nextEmailShouldFail = false;
    const okEmailRes = await fetch(`${baseUrl}/${v1Res.order.id}/email-dispatch`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        to: supplier1.email,
        subject: emailContent.defaultSubject,
        htmlBody: emailContent.htmlBody
      })
    });
    const okEmailJson = (await okEmailRes.json()) as any;
    const okOrder = okEmailJson.order as BookingOrder;
    const latestOkEmail = okOrder?.emailHistory?.[0];
    assert(
      okEmailRes.status === 200 &&
        okEmailJson.success === true &&
        okOrder?.status === 'SENT_TO_SUPPLIER' &&
        latestOkEmail?.status === 'SENT',
      'Confirmed supplier email dispatch transitions Booking Order status to SENT_TO_SUPPLIER and records SENT audit'
    );
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  console.log(`\n=== AUDIT COMPLETE: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runAudit().catch(err => {
  console.error('Fatal error during audit:', err);
  process.exit(1);
});
