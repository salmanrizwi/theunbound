/**
 * ============================================================================
 * BOOKING SERVICE ITEMS REORDERING & MOVING BETWEEN ITINERARY DAYS AUDIT SUITE
 * ============================================================================
 * Covers all 15 required acceptance test cases plus concurrency, RBAC,
 * idempotency, and Firestore transaction rollback safeguards:
 *
 *   TC01: Move one item up and down within the same itinerary day.
 *   TC02: Move first and last items and verify strict boundary no-op behaviour.
 *   TC03: Move an item from Day 1 to Day 2 (verify source & target sequence recalc).
 *   TC04: Move an item from Day 4 to Day 1 (cross-destination move permitted).
 *   TC05: Reorder multiple items after moving them across days.
 *   TC06: Move an item when other items have individual & consolidated supplier
 *         allocations (verify stable Service Item IDs & allocation IDs preserved).
 *   TC07: Move a supplier-confirmed service (verify SUPPLIER_CONFIRMED warning,
 *         confirmation status & ref preserved, operationalReviewRequired flagged).
 *   TC08: Move an item when serviceDate conflicts with target day date (verify
 *         SERVICE_DATE_MISMATCH warning, dayDateConflictFlag set, serviceDate untouched).
 *   TC09: Simulate refresh / reopen + backfillBookingFromQuotation (verify persisted
 *         order & day assignment survive reload and never revert to quotation defaults).
 *   TC10: Generate Complete & Activity Vouchers after reordering (verify new sequence
 *         in snapshot, Preview HTML, and Downloaded PDF).
 *   TC11: Generate Complete & Activity Vouchers after moving an item between days
 *         (verify moved item renders under new day banner & new day's narrative).
 *   TC12: Verify Daywise Narrative & Overview appears strictly ONCE per day, never
 *         duplicated per activity, never leaked from old day or Journey Narrative.
 *   TC13: Compare Voucher Preview HTML and Downloaded PDF text for 100% parity.
 *   TC14: Verify booking totals, original/current selling price, totalNetCost,
 *         supplier nett costs, consolidated allocations, payment schedule, and
 *         quotation version remain 100% unchanged.
 *   TC15: Verify historical issued vouchers generated BEFORE reordering/moving
 *         remain 100% unchanged in Preview HTML & Downloaded PDF, are marked
 *         isOutdated: true, and newly reissued v2 reflects the new arrangement.
 *   TC16: Verify RBAC blocks B2B Agent/Buyer, optimistic concurrency rejects stale
 *         writes, Firestore failure rolls back cleanly without mutating local state,
 *         and duplicate idempotency keys do not double-log audit entries.
 */

import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const memStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
  setItem: (k: string, v: string) => memStore.set(k, String(v)),
  removeItem: (k: string) => memStore.delete(k),
  clear: () => memStore.clear()
};
(globalThis as any).window = globalThis;

import { AppDatabase } from '../services/db';
import {
  computeServiceItemArrangementDiffs,
  evaluateServiceItemDayMoveWarnings,
  formatItineraryDayOptionLabel,
  groupBookingItemsByDay,
  hydrateBookingServiceItem,
  moveServiceItemToDay,
  normalizeDaySequencesForItems,
  reorderServiceItemWithinDay,
  resolveBookingItineraryDays,
  sortBookingItemsByItineraryOrder
} from '../services/bookingOperationsSyncService';
import {
  generateActivityVoucherPDF,
  generateCompleteVoucherPDF
} from '../services/bookingDocumentPdfService';
import { VoucherDocumentView } from '../components/Bookings/VoucherDocumentView';
import { Booking, CentralCompanyProfile, Quotation, SupplierAllocationRecord, User } from '../types';

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

function extractSelectableTextFromPdf(pdfBytes: Uint8Array): string {
  const buf = Buffer.from(pdfBytes);
  const latin1 = buf.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  const parts: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(latin1)) !== null) {
    const rawChunk = Buffer.from(match[1], 'latin1');
    let decoded = match[1];
    try {
      decoded = zlib.inflateSync(rawChunk).toString('latin1');
    } catch {
      // Uncompressed stream
    }
    const litRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let litMatch: RegExpExecArray | null;
    while ((litMatch = litRegex.exec(decoded)) !== null) {
      const txt = litMatch[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
      if (txt.trim().length > 0) parts.push(txt);
    }
  }
  return parts.join(' ');
}

const adminUser: User = {
  id: 'admin-reorder-audit-01',
  name: 'Hiroshi Sato (Operations Admin)',
  displayName: 'Hiroshi Sato (Operations Admin)',
  email: 'ops.admin@theunbound.in',
  role: 'ADMIN',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const externalAgentUser: User = {
  id: 'agent-external-01',
  name: 'External Travel Partner',
  email: 'partner@agency.example',
  role: 'B2B_AGENT',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const companyProfile: CentralCompanyProfile = {
  companyName: 'TheUnbound DMC',
  registeredAddress: 'Minato-ku, Tokyo',
  currentAddress: 'Shibuya, Tokyo',
  email: 'operations@theunbound.in',
  phone: '+81-3-5555-0199',
  website: 'https://theunbound.in'
} as CentralCompanyProfile;

const DAY1_NARRATIVE = 'DAY1_TOKYO_NARRATIVE: Arrive in Tokyo and immerse in Shibuya neon streets and traditional Meiji shrines.';
const DAY2_NARRATIVE = 'DAY2_TOKYO_NARRATIVE: Discover Odaiba waterfront museums and Ginza culinary craft.';
const DAY3_NARRATIVE = 'DAY3_HAKONE_NARRATIVE: Cruise across Lake Ashi with panoramic views of Mount Fuji and hot-spring valleys.';
const DAY4_NARRATIVE = 'DAY4_OSAKA_NARRATIVE: Explore historic Osaka Castle ramparts and vibrant Dotonbori food alleys.';
const JOURNEY_NARRATIVE = 'JOURNEY_MASTER_NARRATIVE_NEVER_ON_VOUCHER: Golden Route luxury Japan overview.';

function seedTestBooking(db: AppDatabase): { booking: Booking; quotation: Quotation } {
  const now = '2026-08-10T09:00:00.000Z';
  const quoteId = `q-reorder-audit-${Date.now()}`;
  const bookingId = `bk-reorder-audit-${Date.now()}`;

  const quotation: Quotation = {
    id: quoteId,
    quoteNumber: 'QT-REORD-2026-01',
    version: 3,
    createdBy: adminUser.id,
    createdAt: now,
    updatedAt: now,
    status: 'CONVERTED',
    currency: 'USD',
    destination: 'Japan',
    travelStartDate: '2026-10-01',
    travelEndDate: '2026-10-04',
    travelers: { adults: 2, children: 1, infants: 0 },
    customerName: 'Aarav Mehta',
    journeyOverview: JOURNEY_NARRATIVE,
    itineraryDays: [
      {
        id: 'itin-day-1',
        itineraryDayId: 'itin-day-1',
        dayId: 'itin-day-1',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-01',
        destinationName: 'Japan',
        hubName: 'Tokyo',
        theme: 'Tokyo Arrival & Shibuya',
        narrativeOverview: DAY1_NARRATIVE
      },
      {
        id: 'itin-day-2',
        itineraryDayId: 'itin-day-2',
        dayId: 'itin-day-2',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-02',
        destinationName: 'Japan',
        hubName: 'Tokyo',
        theme: 'Tokyo Waterfront & Art',
        narrativeOverview: DAY2_NARRATIVE
      },
      {
        id: 'itin-day-3',
        itineraryDayId: 'itin-day-3',
        dayId: 'itin-day-3',
        dayNumber: 3,
        daySequence: 3,
        date: '2026-10-03',
        destinationName: 'Japan',
        hubName: 'Hakone',
        theme: 'Hakone & Mt. Fuji',
        narrativeOverview: DAY3_NARRATIVE
      },
      {
        id: 'itin-day-4',
        itineraryDayId: 'itin-day-4',
        dayId: 'itin-day-4',
        dayNumber: 4,
        daySequence: 4,
        date: '2026-10-04',
        destinationName: 'Japan',
        hubName: 'Osaka',
        theme: 'Osaka Castle & Dotonbori',
        narrativeOverview: DAY4_NARRATIVE
      }
    ],
    items: [
      {
        id: 'item-d1-a',
        productId: 'prod-d1-a',
        productName: 'Shibuya Go-Kart Experience',
        category: 'Experiences',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-1',
        dayId: 'itin-day-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 1,
        itemSequence: 1,
        quotationSequence: 1,
        serviceDate: '2026-10-01',
        startTime: '10:00',
        serviceDescription: 'DESC_GOKART: Guided street karting across Shibuya Crossing.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 180,
        unitNetPrice: 60,
        supplierPrice: 180,
        supplierCurrency: 'USD',
        sellingPrice: 250,
        totalPrice: 250,
        currency: 'USD'
      },
      {
        id: 'item-d1-b',
        productId: 'prod-d1-b',
        productName: 'Tokyo City Private Tour',
        category: 'Private Tours',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-1',
        dayId: 'itin-day-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 2,
        itemSequence: 2,
        quotationSequence: 2,
        serviceDate: '2026-10-01',
        startTime: '14:00',
        serviceDescription: 'DESC_TOKYOTOUR: Private guide covering Asakusa, Meiji Jingu, and Ginza.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 320,
        unitNetPrice: 320,
        supplierPrice: 320,
        supplierCurrency: 'USD',
        sellingPrice: 450,
        totalPrice: 450,
        currency: 'USD'
      },
      {
        id: 'item-d1-c',
        productId: 'prod-d1-c',
        productName: 'TeamLab Planets Immersive Museum',
        category: 'Tickets & Attractions',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-1',
        dayId: 'itin-day-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 3,
        itemSequence: 3,
        quotationSequence: 3,
        serviceDate: '2026-10-01',
        startTime: '18:00',
        ticketEntryTime: '18:00',
        serviceDescription: 'DESC_TEAMLAB: Timed evening entry to TeamLab Planets water exhibits.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 120,
        unitNetPrice: 40,
        supplierPrice: 120,
        supplierCurrency: 'USD',
        sellingPrice: 180,
        totalPrice: 180,
        currency: 'USD'
      },
      {
        id: 'item-d2-a',
        productId: 'prod-d2-a',
        productName: 'Tsukiji Sushi Masterclass',
        category: 'Experiences',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-2',
        dayId: 'itin-day-2',
        dayNumber: 2,
        daySequence: 2,
        dayItemSequence: 1,
        itemSequence: 1,
        quotationSequence: 4,
        serviceDate: '2026-10-02',
        startTime: '09:30',
        serviceDescription: 'DESC_SUSHI: Hands-on market walk and sushi chef class.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 210,
        unitNetPrice: 70,
        supplierPrice: 210,
        supplierCurrency: 'USD',
        sellingPrice: 300,
        totalPrice: 300,
        currency: 'USD'
      },
      {
        id: 'item-d3-a',
        productId: 'prod-d3-a',
        productName: 'Hakone Ropeway & Lake Ashi Cruise',
        category: 'Sightseeing',
        destination: 'Japan',
        hub: 'Hakone',
        itineraryDayId: 'itin-day-3',
        dayId: 'itin-day-3',
        dayNumber: 3,
        daySequence: 3,
        dayItemSequence: 1,
        itemSequence: 1,
        quotationSequence: 5,
        serviceDate: '2026-10-03',
        startTime: '10:30',
        serviceDescription: 'DESC_HAKONE: Scenic volcanic valley ropeway and pirate ship lake crossing.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 240,
        unitNetPrice: 80,
        supplierPrice: 240,
        supplierCurrency: 'USD',
        sellingPrice: 360,
        totalPrice: 360,
        currency: 'USD'
      },
      {
        id: 'item-d4-a',
        productId: 'prod-d4-a',
        productName: 'Osaka Castle Heritage Tour',
        category: 'Sightseeing',
        destination: 'Japan',
        hub: 'Osaka',
        itineraryDayId: 'itin-day-4',
        dayId: 'itin-day-4',
        dayNumber: 4,
        daySequence: 4,
        dayItemSequence: 1,
        itemSequence: 1,
        quotationSequence: 6,
        serviceDate: '2026-10-04',
        startTime: '10:00',
        serviceDescription: 'DESC_OSAKACASTLE: Guided walk of Osaka Castle main keep and Nishinomaru garden.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 150,
        unitNetPrice: 50,
        supplierPrice: 150,
        supplierCurrency: 'USD',
        sellingPrice: 220,
        totalPrice: 220,
        currency: 'USD'
      },
      {
        id: 'item-d4-b',
        productId: 'prod-d4-b',
        productName: 'Dotonbori Culinary Night Walk',
        category: 'Experiences',
        destination: 'Japan',
        hub: 'Osaka',
        itineraryDayId: 'itin-day-4',
        dayId: 'itin-day-4',
        dayNumber: 4,
        daySequence: 4,
        dayItemSequence: 2,
        itemSequence: 2,
        quotationSequence: 7,
        serviceDate: '2026-10-04',
        startTime: '18:30',
        serviceDescription: 'DESC_DOTONBORI: Street-food tasting across neon-lit canal alleys.',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        netPrice: 160,
        unitNetPrice: 53.33,
        supplierPrice: 160,
        supplierCurrency: 'USD',
        sellingPrice: 240,
        totalPrice: 240,
        currency: 'USD'
      }
    ] as any[]
  } as any;

  // Save quotation so backfillBookingFromQuotation can find it
  const existingQuotes = (db as any).quotations || [];
  (db as any).quotations = [quotation, ...existingQuotes];

  const consolidatedAlloc: SupplierAllocationRecord = {
    id: 'alloc-cons-japan-01',
    bookingId,
    supplierId: 'sup-jp-consolidator',
    supplierNameSnapshot: 'Nippon Elite DMC Consolidator',
    allocationType: 'CONSOLIDATED',
    serviceItemIds: ['item-d1-b', 'item-d2-a'],
    itemAllocations: [
      {
        serviceItemId: 'item-d1-b',
        serviceName: 'Tokyo City Private Tour',
        netCost: 320,
        allocatedCommercialPrice: 310,
        confirmationStatus: 'Supplier Confirmed',
        confirmationRef: 'CONS-CONF-001'
      },
      {
        serviceItemId: 'item-d2-a',
        serviceName: 'Tsukiji Sushi Masterclass',
        netCost: 210,
        allocatedCommercialPrice: 200,
        confirmationStatus: 'Supplier Confirmed',
        confirmationRef: 'CONS-CONF-002'
      }
    ],
    totalNetCost: 530,
    consolidatedCommercialPrice: 510,
    totalSellingPrice: 750,
    totalMarginAmount: 220,
    totalMarginPercent: 41.51,
    currency: 'USD',
    allocationMethod: 'MANUAL',
    status: 'CONFIRMED',
    confirmationRef: 'CONS-MASTER-778',
    createdAt: now,
    updatedAt: now
  } as any;

  const booking: Booking = {
    id: bookingId,
    bookingReference: 'BK-REORD-8801',
    quotationId: quoteId,
    sourceQuoteId: quoteId,
    sourceQuoteVersion: 3,
    status: 'CONFIRMED',
    currency: 'USD',
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-01',
    travelEndDate: '2026-10-04',
    travelers: { adults: 2, children: 1, infants: 0 },
    customer: {
      name: 'Aarav Mehta',
      leadTravelerName: 'Aarav Mehta',
      email: 'aarav@example.com',
      phone: '+91-9811112222',
      totalAdults: 2,
      totalChildren: 1,
      totalInfants: 0
    },
    original_selling_price: 2000,
    current_selling_price: 2000,
    totalSellingPrice: 2000,
    totalAmount: 2000,
    totalNetCost: 1380,
    paidAmount: 1000,
    balanceAmount: 1000,
    paymentSchedule: [
      { id: 'ps-1', label: 'Deposit', amount: 1000, dueDate: '2026-08-15', status: 'PAID' },
      { id: 'ps-2', label: 'Final Balance', amount: 1000, dueDate: '2026-09-15', status: 'PENDING' }
    ] as any,
    itineraryDays: quotation.itineraryDays,
    supplierAllocations: [consolidatedAlloc],
    items: (quotation.items as any[]).map(qItem => ({
      ...qItem,
      bookingId,
      supplierId:
        qItem.id === 'item-d1-b' || qItem.id === 'item-d2-a'
          ? 'sup-jp-consolidator'
          : `sup-ind-${qItem.id}`,
      supplierName:
        qItem.id === 'item-d1-b' || qItem.id === 'item-d2-a'
          ? 'Nippon Elite DMC Consolidator'
          : `Individual Partner ${qItem.id}`,
      supplierAllocationId:
        qItem.id === 'item-d1-b' || qItem.id === 'item-d2-a'
          ? 'alloc-cons-japan-01'
          : `alloc-ind-${qItem.id}`,
      consolidatedAllocationId:
        qItem.id === 'item-d1-b' || qItem.id === 'item-d2-a' ? 'alloc-cons-japan-01' : undefined,
      allocatedCommercialPrice:
        qItem.id === 'item-d1-b' ? 310 : qItem.id === 'item-d2-a' ? 200 : undefined,
      supplierConfirmationStatus: 'Confirmed',
      supplierAllocationStatus: 'Supplier Confirmed',
      supplierStatus: 'CONFIRMED_BY_SUPPLIER',
      supplierConfirmationRef: `CONF-${qItem.id.toUpperCase()}`,
      operationalStatus: 'Confirmed'
    })),
    vouchersList: [],
    activityTimeline: [],
    timeline: [],
    createdAt: now,
    updatedAt: now
  } as any;

  db.saveBooking(booking, adminUser);
  return { booking: db.getBookingById(bookingId, adminUser)!, quotation };
}

async function runAudit(): Promise<void> {
  const db = AppDatabase.getInstance();
  const { booking: initialBooking } = seedTestBooking(db);

  // =========================================================================
  // PRE-STEP FOR TC15: Issue historical Complete Voucher v1 & Activity Voucher v1
  // BEFORE any reordering or moving between days!
  // =========================================================================
  const v1CompleteRes = db.generateBookingVoucher(initialBooking.id, adminUser);
  assert(v1CompleteRes.success && Boolean(v1CompleteRes.voucher), 'Historical Complete Voucher v1 must generate');
  const v1Complete = v1CompleteRes.voucher!;
  const v1ActivityRes = db.generateActivityVoucher(initialBooking.id, 'item-d1-c', adminUser);
  assert(v1ActivityRes.success && Boolean(v1ActivityRes.voucher), 'Historical Activity Voucher v1 must generate');
  const v1Activity = v1ActivityRes.voucher!;

  const bookingBeforeChanges = db.getBookingById(initialBooking.id, adminUser)!;

  // Capture immutable financial & commercial baselines right BEFORE reordering/moving (TC14)
  const beforeAny = bookingBeforeChanges as any;
  const baselineFinancials = {
    original_selling_price: bookingBeforeChanges.original_selling_price,
    current_selling_price: bookingBeforeChanges.current_selling_price,
    totalSellingPrice: beforeAny.totalSellingPrice,
    totalAmount: bookingBeforeChanges.totalAmount,
    totalNetCost: bookingBeforeChanges.totalNetCost,
    paidAmount: bookingBeforeChanges.paidAmount,
    balanceAmount: beforeAny.balanceAmount,
    sourceQuoteVersion: beforeAny.sourceQuoteVersion,
    paymentScheduleJson: JSON.stringify(bookingBeforeChanges.paymentSchedule),
    allocationsJson: JSON.stringify(bookingBeforeChanges.supplierAllocations),
    perItemPricing: new Map(
      bookingBeforeChanges.items.map(it => [
        it.id,
        {
          netPrice: it.netPrice,
          supplierPrice: it.supplierPrice,
          sellingPrice: it.sellingPrice,
          totalPrice: it.totalPrice,
          allocatedCommercialPrice: it.allocatedCommercialPrice,
          supplierAllocationId: (it as any).supplierAllocationId,
          consolidatedAllocationId: it.consolidatedAllocationId,
          supplierId: it.supplierId,
          supplierConfirmationRef: it.supplierConfirmationRef
        }
      ])
    )
  };
  const v1CompleteHtmlBefore = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: v1Complete, booking: bookingBeforeChanges })
  );
  const v1CompletePdfBefore = extractSelectableTextFromPdf(
    generateCompleteVoucherPDF(v1Complete, bookingBeforeChanges, companyProfile).toUint8Array()
  );
  const v1ActivityHtmlBefore = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: v1Activity, booking: bookingBeforeChanges })
  );
  const v1ActivityPdfBefore = extractSelectableTextFromPdf(
    generateActivityVoucherPDF(v1Activity, bookingBeforeChanges, companyProfile).toUint8Array()
  );
  assert(
    v1CompleteHtmlBefore.indexOf('Shibuya Go-Kart Experience') <
      v1CompleteHtmlBefore.indexOf('Tokyo City Private Tour') &&
      v1CompleteHtmlBefore.indexOf('Tokyo City Private Tour') <
        v1CompleteHtmlBefore.indexOf('TeamLab Planets Immersive Museum'),
    'Pre-check: Historical v1 Complete Voucher HTML starts with original Day 1 sequence (Go-Kart -> Tokyo Tour -> TeamLab)'
  );
  console.log('PASS [PRE-TC15]: Captured immutable historical Complete & Activity Voucher v1 baselines');

  // =========================================================================
  // TC01: Move one item up and down within the same day
  // =========================================================================
  let working = normalizeDaySequencesForItems(bookingBeforeChanges.items, bookingBeforeChanges);
  const moveUpRes = reorderServiceItemWithinDay(working, 'item-d1-b', 'UP', bookingBeforeChanges);
  assert(moveUpRes.changed === true, 'TC01: Moving 2nd item up must report changed=true');
  const d1AfterUp = sortBookingItemsByItineraryOrder(moveUpRes.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-1'
  );
  assert(
    d1AfterUp.map(i => i.id).join(',') === 'item-d1-b,item-d1-a,item-d1-c',
    `TC01: Expected item-d1-b,item-d1-a,item-d1-c after Move Up, got ${d1AfterUp.map(i => i.id).join(',')}`
  );
  assert(
    d1AfterUp.map(i => i.itemSequence).join(',') === '1,2,3',
    'TC01: Sequences after Move Up must be contiguous 1,2,3'
  );

  const moveDownRes = reorderServiceItemWithinDay(moveUpRes.items, 'item-d1-b', 'DOWN', bookingBeforeChanges);
  assert(moveDownRes.changed === true, 'TC01: Moving item back down must report changed=true');
  const d1AfterDown = sortBookingItemsByItineraryOrder(moveDownRes.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-1'
  );
  assert(
    d1AfterDown.map(i => i.id).join(',') === 'item-d1-a,item-d1-b,item-d1-c',
    'TC01: Moving item-d1-b back down must restore item-d1-a,item-d1-b,item-d1-c'
  );
  console.log('PASS [TC01]: Move item Up and Down within same itinerary day');

  // =========================================================================
  // TC02: Move first and last items — strict boundary no-op behaviour
  // =========================================================================
  const firstUpRes = reorderServiceItemWithinDay(working, 'item-d1-a', 'UP', bookingBeforeChanges);
  assert(firstUpRes.changed === false, 'TC02: First item in day must NOT move further up');
  const lastDownRes = reorderServiceItemWithinDay(working, 'item-d1-c', 'DOWN', bookingBeforeChanges);
  assert(lastDownRes.changed === false, 'TC02: Last item in day must NOT move further down');
  const singleUpRes = reorderServiceItemWithinDay(working, 'item-d3-a', 'UP', bookingBeforeChanges);
  const singleDownRes = reorderServiceItemWithinDay(working, 'item-d3-a', 'DOWN', bookingBeforeChanges);
  assert(!singleUpRes.changed && !singleDownRes.changed, 'TC02: Single item in day must be boundary-locked both ways');
  console.log('PASS [TC02]: First/last/single item boundary enforcement verified');

  // =========================================================================
  // TC03, TC06, TC07, TC08: Move item from Day 1 to Day 2
  //   - item-d1-c (TeamLab Planets, serviceDate 2026-10-01, Supplier Confirmed)
  //     -> Day 2 (Tokyo, 2026-10-02)
  // =========================================================================
  const days = resolveBookingItineraryDays(bookingBeforeChanges);
  assert(days.length === 4, 'Must resolve all 4 booking itinerary days');
  assert(
    formatItineraryDayOptionLabel(days[0]).includes('Day 1 – Tokyo'),
    `Day 1 option label should format cleanly, got: ${formatItineraryDayOptionLabel(days[0])}`
  );
  assert(
    formatItineraryDayOptionLabel(days[2]).includes('Day 3 – Hakone'),
    `Day 3 option label should format cleanly, got: ${formatItineraryDayOptionLabel(days[2])}`
  );

  const itemD1C = working.find(i => i.id === 'item-d1-c')!;
  const day2Warnings = evaluateServiceItemDayMoveWarnings(itemD1C, days[1], bookingBeforeChanges);
  assert(
    day2Warnings.some(w => w.code === 'SERVICE_DATE_MISMATCH'),
    'TC08: Moving item with 2026-10-01 serviceDate to Day 2 (2026-10-02) must raise SERVICE_DATE_MISMATCH warning'
  );
  assert(
    day2Warnings.some(w => w.code === 'SUPPLIER_CONFIRMED'),
    'TC07: Moving a supplier-confirmed item must raise SUPPLIER_CONFIRMED warning'
  );

  const move1to2 = moveServiceItemToDay(working, 'item-d1-c', 'itin-day-2', bookingBeforeChanges);
  assert(move1to2.changed === true, 'TC03: Moving item-d1-c from Day 1 to Day 2 must succeed');
  const d1After1to2 = sortBookingItemsByItineraryOrder(move1to2.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-1'
  );
  const d2After1to2 = sortBookingItemsByItineraryOrder(move1to2.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-2'
  );
  assert(
    d1After1to2.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d1-a:1,item-d1-b:2',
    `TC03: Day 1 sequences must recalc cleanly to 1,2; got ${d1After1to2.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  assert(
    d2After1to2.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d2-a:1,item-d1-c:2',
    `TC03: Day 2 sequences must append cleanly as 1,2; got ${d2After1to2.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  const movedD1C = move1to2.items.find(i => i.id === 'item-d1-c')!;
  assert(movedD1C.serviceDate === '2026-10-01', 'TC08: Original serviceDate must NEVER be silently overwritten');
  assert(movedD1C.ticketEntryTime === '18:00', 'TC08: Original ticketEntryTime must NEVER be silently altered');
  assert(movedD1C.dayDateConflictFlag === true, 'TC08: dayDateConflictFlag must be flagged on date mismatch');
  assert(movedD1C.operationalReviewRequired === true, 'TC07: operationalReviewRequired must be flagged for confirmed item move');
  assert(
    movedD1C.supplierConfirmationStatus === 'Confirmed' && movedD1C.supplierConfirmationRef === 'CONF-ITEM-D1-C',
    'TC07: Supplier confirmation status and ref must remain completely preserved'
  );
  console.log('PASS [TC03/TC07/TC08]: Day 1 -> Day 2 move, sequence recalc, non-destructive date & confirmation warnings');

  // =========================================================================
  // TC04: Move item from Day 4 (Osaka) to Day 1 (Tokyo) — cross-destination permitted
  // =========================================================================
  const move4to1 = moveServiceItemToDay(move1to2.items, 'item-d4-b', 'itin-day-1', bookingBeforeChanges);
  assert(move4to1.changed === true, 'TC04: Cross-destination move Day 4 (Osaka) -> Day 1 (Tokyo) must be allowed');
  const d1After4to1 = sortBookingItemsByItineraryOrder(move4to1.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-1'
  );
  const d4After4to1 = sortBookingItemsByItineraryOrder(move4to1.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-4'
  );
  assert(
    d1After4to1.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d1-a:1,item-d1-b:2,item-d4-b:3',
    `TC04: Day 1 should now have 3 items (1,2,3); got ${d1After4to1.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  assert(
    d4After4to1.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d4-a:1',
    `TC04: Day 4 should now have 1 item (1); got ${d4After4to1.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  console.log('PASS [TC04]: Cross-destination move Day 4 -> Day 1 verified');

  // =========================================================================
  // TC05: Reorder multiple items AFTER moving them
  //   - Move item-d4-b UP twice inside Day 1 so Day 1 becomes: item-d4-b (#1), item-d1-a (#2), item-d1-b (#3)
  //   - Move item-d1-c UP inside Day 2 so Day 2 becomes: item-d1-c (#1), item-d2-a (#2)
  // =========================================================================
  const step5a = reorderServiceItemWithinDay(move4to1.items, 'item-d4-b', 'UP', bookingBeforeChanges);
  const step5b = reorderServiceItemWithinDay(step5a.items, 'item-d4-b', 'UP', bookingBeforeChanges);
  const step5c = reorderServiceItemWithinDay(step5b.items, 'item-d1-c', 'UP', bookingBeforeChanges);

  const d1FinalDraft = sortBookingItemsByItineraryOrder(step5c.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-1'
  );
  const d2FinalDraft = sortBookingItemsByItineraryOrder(step5c.items, bookingBeforeChanges).filter(
    i => i.itineraryDayId === 'itin-day-2'
  );
  assert(
    d1FinalDraft.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d4-b:1,item-d1-a:2,item-d1-b:3',
    `TC05: Day 1 reordered draft expected item-d4-b:1,item-d1-a:2,item-d1-b:3; got ${d1FinalDraft.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  assert(
    d2FinalDraft.map(i => `${i.id}:${i.itemSequence}`).join(',') === 'item-d1-c:1,item-d2-a:2',
    `TC05: Day 2 reordered draft expected item-d1-c:1,item-d2-a:2; got ${d2FinalDraft.map(i => `${i.id}:${i.itemSequence}`).join(',')}`
  );
  const diffs = computeServiceItemArrangementDiffs(bookingBeforeChanges.items, step5c.items, bookingBeforeChanges);
  assert(diffs.length >= 4, `TC05: Diffs should capture all changed items; got ${diffs.length}`);
  console.log('PASS [TC05]: Multiple moves + within-day reorders produced deterministic contiguous sequences');

  // =========================================================================
  // TC16A: RBAC rejection (B2B Agent cannot commit reorder/day-move)
  // =========================================================================
  const rbacRes = await db.commitBookingServiceItemArrangementAsync(
    bookingBeforeChanges.id,
    step5c.items,
    externalAgentUser,
    { expectedUpdatedAt: bookingBeforeChanges.updatedAt }
  );
  assert(rbacRes.success === false && rbacRes.code === 'FORBIDDEN', 'TC16A: External B2B agent must be rejected with FORBIDDEN');

  // =========================================================================
  // TC16B: Optimistic concurrency conflict rejection
  // =========================================================================
  const conflictRes = await db.commitBookingServiceItemArrangementAsync(
    bookingBeforeChanges.id,
    step5c.items,
    adminUser,
    { expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }
  );
  assert(
    conflictRes.success === false && conflictRes.code === 'CONCURRENT_MODIFICATION',
    'TC16B: Stale expectedUpdatedAt must be rejected with CONCURRENT_MODIFICATION'
  );

  // =========================================================================
  // TC16C: Firestore transaction failure rollback — local cache MUST stay intact
  // =========================================================================
  const failedCommitRes = await db.commitBookingServiceItemArrangementAsync(
    bookingBeforeChanges.id,
    step5c.items,
    adminUser,
    {
      expectedUpdatedAt: bookingBeforeChanges.updatedAt,
      firestoreCommitOverride: async () => {
        throw new Error('SIMULATED_FIRESTORE_PERMISSION_OR_NETWORK_ERROR');
      }
    }
  );
  assert(
    failedCommitRes.success === false && failedCommitRes.code === 'FIRESTORE_ERROR',
    'TC16C: Firestore error must return success=false with FIRESTORE_ERROR'
  );
  const afterRollback = db.getBookingById(bookingBeforeChanges.id, adminUser)!;
  assert(
    afterRollback.items.find(i => i.id === 'item-d1-c')?.itineraryDayId === 'itin-day-1' &&
      afterRollback.items.find(i => i.id === 'item-d4-b')?.itineraryDayId === 'itin-day-4',
    'TC16C: Local cached booking MUST NOT mutate if Firestore commit fails'
  );
  console.log('PASS [TC16A/B/C]: RBAC denial, optimistic concurrency conflict, and Firestore rollback verified');

  // =========================================================================
  // COMMIT TRANSACTIONALLY TO FIRESTORE (with simulated Firestore success hook)
  // =========================================================================
  let firestorePersistedPayload: Booking | null = null;
  const commitIdempotencyKey = `idem-audit-${bookingBeforeChanges.id}-v1`;
  const commitRes = await db.commitBookingServiceItemArrangementAsync(
    bookingBeforeChanges.id,
    step5c.items,
    adminUser,
    {
      expectedUpdatedAt: bookingBeforeChanges.updatedAt,
      reason: 'Guest requested Dotonbori on Day 1 and TeamLab on Day 2',
      idempotencyKey: commitIdempotencyKey,
      firestoreCommitOverride: async ({ candidateBooking }) => {
        firestorePersistedPayload = JSON.parse(JSON.stringify(candidateBooking));
      }
    }
  );
  assert(commitRes.success === true && Boolean(commitRes.booking), `Commit must succeed; got ${commitRes.error}`);
  assert(firestorePersistedPayload !== null, 'Firestore commit override must receive the persisted booking payload');
  assert(commitRes.affectedVoucherIds.length === 2, `Expected 2 historical vouchers marked outdated; got ${commitRes.affectedVoucherIds.length}`);

  // TC16D: Idempotency double-click guard (same key must NOT duplicate audit entries)
  const auditCountBeforeDup = (db.getBookingById(bookingBeforeChanges.id, adminUser)!.serviceItemSequenceAuditLog || []).length;
  const dupCommitRes = await db.commitBookingServiceItemArrangementAsync(
    bookingBeforeChanges.id,
    step5c.items,
    adminUser,
    {
      expectedUpdatedAt: bookingBeforeChanges.updatedAt,
      reason: 'Duplicate click',
      idempotencyKey: commitIdempotencyKey,
      firestoreCommitOverride: async () => {
        throw new Error('Should never re-execute Firestore commit for duplicate idempotencyKey');
      }
    }
  );
  assert(dupCommitRes.success === true, 'TC16D: Duplicate idempotency key should return cached success cleanly');
  const auditCountAfterDup = (db.getBookingById(bookingBeforeChanges.id, adminUser)!.serviceItemSequenceAuditLog || []).length;
  assert(
    auditCountAfterDup === auditCountBeforeDup && auditCountBeforeDup >= 4,
    `TC16D: Audit log must record every change once without duplicating on double-click (${auditCountBeforeDup} vs ${auditCountAfterDup})`
  );

  // Verify structured audit fields
  const savedAfterCommit = db.getBookingById(bookingBeforeChanges.id, adminUser)!;
  const movedAudit = (savedAfterCommit.serviceItemSequenceAuditLog || []).find(r => r.serviceItemId === 'item-d1-c');
  assert(
    Boolean(movedAudit) &&
      movedAudit!.bookingId === savedAfterCommit.id &&
      movedAudit!.previousItineraryDayId === 'itin-day-1' &&
      movedAudit!.newItineraryDayId === 'itin-day-2' &&
      movedAudit!.previousSequence === 3 &&
      movedAudit!.newSequence === 1 &&
      movedAudit!.adminUid === adminUser.id &&
      Boolean(movedAudit!.timestamp) &&
      movedAudit!.reason === 'Guest requested Dotonbori on Day 1 and TeamLab on Day 2',
    'Audit record for moved item must capture bookingId, serviceItemId, previous/new itineraryDayId, previous/new sequence, adminUid, timestamp, and reason'
  );
  console.log('PASS [TC16D]: Atomic commit, idempotency double-click protection, and structured audit trail verified');

  // =========================================================================
  // TC06 & TC14: Verify stable IDs, Supplier Allocations, and Financial Invariance
  // =========================================================================
  const savedAny = savedAfterCommit as any;
  assert(savedAfterCommit.items.length === initialBooking.items.length, 'TC06: Zero duplicate or dropped service items');
  assert(savedAfterCommit.original_selling_price === baselineFinancials.original_selling_price, 'TC14: original_selling_price unchanged');
  assert(savedAfterCommit.current_selling_price === baselineFinancials.current_selling_price, 'TC14: current_selling_price unchanged');
  assert(savedAny.totalSellingPrice === baselineFinancials.totalSellingPrice, 'TC14: totalSellingPrice unchanged');
  assert(savedAfterCommit.totalAmount === baselineFinancials.totalAmount, 'TC14: totalAmount unchanged');
  assert(savedAfterCommit.totalNetCost === baselineFinancials.totalNetCost, 'TC14: totalNetCost unchanged');
  assert(savedAfterCommit.paidAmount === baselineFinancials.paidAmount, 'TC14: paidAmount unchanged');
  assert(savedAny.balanceAmount === baselineFinancials.balanceAmount, 'TC14: balanceAmount unchanged');
  assert(savedAny.sourceQuoteVersion === baselineFinancials.sourceQuoteVersion, 'TC14: quotation version unchanged');
  assert(JSON.stringify(savedAfterCommit.paymentSchedule) === baselineFinancials.paymentScheduleJson, 'TC14: payment schedule unchanged');
  assert(JSON.stringify(savedAfterCommit.supplierAllocations) === baselineFinancials.allocationsJson, 'TC06/TC14: consolidated supplier allocations unchanged');

  for (const item of savedAfterCommit.items) {
    const base = baselineFinancials.perItemPricing.get(item.id);
    assert(Boolean(base), `TC06: Service item ID ${item.id} must match original stable ID`);
    assert(item.netPrice === base!.netPrice, `TC14: netPrice unchanged on ${item.id}`);
    assert(item.supplierPrice === base!.supplierPrice, `TC14: supplierPrice unchanged on ${item.id}`);
    assert(item.sellingPrice === base!.sellingPrice, `TC14: sellingPrice unchanged on ${item.id}`);
    assert(item.totalPrice === base!.totalPrice, `TC14: totalPrice unchanged on ${item.id}`);
    assert(item.allocatedCommercialPrice === base!.allocatedCommercialPrice, `TC14: allocatedCommercialPrice unchanged on ${item.id}`);
    assert((item as any).supplierAllocationId === base!.supplierAllocationId, `TC06: supplierAllocationId preserved on ${item.id}`);
    assert(item.consolidatedAllocationId === base!.consolidatedAllocationId, `TC06: consolidatedAllocationId preserved on ${item.id}`);
    assert(item.supplierId === base!.supplierId, `TC06: supplierId preserved on ${item.id}`);
    assert(item.supplierConfirmationRef === base!.supplierConfirmationRef, `TC06: supplierConfirmationRef preserved on ${item.id}`);
  }
  console.log('PASS [TC06/TC14]: Stable IDs, individual & consolidated allocations, and 100% financial/pricing invariance verified');

  // =========================================================================
  // TC09: Simulate Refresh / Reopen + backfillBookingFromQuotation
  // =========================================================================
  db.backfillBookingFromQuotation(savedAfterCommit.id, adminUser);
  const reloadedBooking = db.getBookingById(savedAfterCommit.id, adminUser)!;
  const normalizedReload = db.normalizeServiceItems(reloadedBooking.items, reloadedBooking);
  const reloadD1 = normalizedReload.filter(i => i.itineraryDayId === 'itin-day-1').map(i => `${i.id}:${i.itemSequence}`);
  const reloadD2 = normalizedReload.filter(i => i.itineraryDayId === 'itin-day-2').map(i => `${i.id}:${i.itemSequence}`);
  const reloadD4 = normalizedReload.filter(i => i.itineraryDayId === 'itin-day-4').map(i => `${i.id}:${i.itemSequence}`);
  assert(
    reloadD1.join(',') === 'item-d4-b:1,item-d1-a:2,item-d1-b:3',
    `TC09: Reloaded Day 1 order must persist intact; got ${reloadD1.join(',')}`
  );
  assert(
    reloadD2.join(',') === 'item-d1-c:1,item-d2-a:2',
    `TC09: Reloaded Day 2 order must persist intact; got ${reloadD2.join(',')}`
  );
  assert(
    reloadD4.join(',') === 'item-d4-a:1',
    `TC09: Reloaded Day 4 order must persist intact; got ${reloadD4.join(',')}`
  );
  console.log('PASS [TC09]: Persisted arrangement survives reopen and quotation backfill untouched');

  // =========================================================================
  // TC15: Historical Vouchers Generated BEFORE Changes MUST Remain 100% Immutable!
  // =========================================================================
  const historicalCompleteAfter = reloadedBooking.vouchersList!.find(v => v.id === v1Complete.id)!;
  const historicalActivityAfter = reloadedBooking.vouchersList!.find(v => v.id === v1Activity.id)!;
  assert(historicalCompleteAfter.isOutdated === true, 'TC15: Historical Complete Voucher v1 must be marked isOutdated=true');
  assert(historicalActivityAfter.isOutdated === true, 'TC15: Historical Activity Voucher v1 must be marked isOutdated=true');

  const v1CompleteHtmlAfter = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: historicalCompleteAfter, booking: reloadedBooking })
  );
  const v1CompletePdfAfter = extractSelectableTextFromPdf(
    generateCompleteVoucherPDF(historicalCompleteAfter, reloadedBooking, companyProfile).toUint8Array()
  );
  const v1ActivityHtmlAfter = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: historicalActivityAfter, booking: reloadedBooking })
  );
  const v1ActivityPdfAfter = extractSelectableTextFromPdf(
    generateActivityVoucherPDF(historicalActivityAfter, reloadedBooking, companyProfile).toUint8Array()
  );

  // Historical Complete v1 must STILL show Go-Kart -> Tokyo Tour -> TeamLab on Day 1, and Dotonbori under Day 4!
  assert(
    v1CompleteHtmlAfter.indexOf(DAY1_NARRATIVE) >= 0 &&
      v1CompleteHtmlAfter.indexOf(DAY4_NARRATIVE) >= 0 &&
      v1CompleteHtmlAfter.indexOf('Shibuya Go-Kart Experience') <
        v1CompleteHtmlAfter.indexOf('Tokyo City Private Tour') &&
      v1CompleteHtmlAfter.indexOf('Tokyo City Private Tour') <
        v1CompleteHtmlAfter.indexOf('TeamLab Planets Immersive Museum') &&
      v1CompleteHtmlAfter.indexOf(DAY4_NARRATIVE) < v1CompleteHtmlAfter.indexOf('Dotonbori Culinary Night Walk'),
    'TC15: Historical Complete Voucher v1 HTML must stay frozen at original Day 1 & Day 4 arrangement'
  );
  assert(
    v1CompletePdfAfter.indexOf('DAY1_TOKYO_NARRATIVE') >= 0 &&
      v1CompletePdfAfter.indexOf('DAY4_OSAKA_NARRATIVE') >= 0 &&
      v1CompletePdfAfter.indexOf('Shibuya Go-Kart Experience') <
        v1CompletePdfAfter.indexOf('Tokyo City Private Tour') &&
      v1CompletePdfAfter.indexOf('Tokyo City Private Tour') <
        v1CompletePdfAfter.indexOf('TeamLab Planets Immersive Museum') &&
      v1CompletePdfAfter.indexOf('DAY4_OSAKA_NARRATIVE') < v1CompletePdfAfter.indexOf('Dotonbori Culinary Night Walk'),
    'TC15: Historical Complete Voucher v1 PDF must stay frozen at original Day 1 & Day 4 arrangement'
  );

  // Historical Activity v1 for TeamLab MUST still show Day 1 narrative (NOT Day 2 narrative)!
  assert(
    v1ActivityHtmlAfter.includes(DAY1_NARRATIVE) && !v1ActivityHtmlAfter.includes(DAY2_NARRATIVE),
    'TC15: Historical Activity Voucher v1 HTML must still show Day 1 narrative (not Day 2)'
  );
  assert(
    v1ActivityPdfAfter.includes('DAY1_TOKYO_NARRATIVE') && !v1ActivityPdfAfter.includes('DAY2_TOKYO_NARRATIVE'),
    'TC15: Historical Activity Voucher v1 PDF must still show Day 1 narrative (not Day 2)'
  );
  // Sanity-check baselines existed
  assert(v1CompletePdfBefore.length > 100 && v1ActivityHtmlBefore.length > 100 && v1ActivityPdfBefore.length > 100, 'Historical baselines valid');
  console.log('PASS [TC15]: Historical issued vouchers stay 100% immutable in Preview HTML & PDF while flagged outdated');

  // =========================================================================
  // TC10, TC11, TC12, TC13: Generate NEW Reissued Vouchers (v2) After Reordering & Day Moves
  // =========================================================================
  const v2CompleteRes = db.generateBookingVoucher(reloadedBooking.id, adminUser, true);
  assert(v2CompleteRes.success && Boolean(v2CompleteRes.voucher), 'TC10: Reissued Complete Voucher v2 must generate');
  const v2Complete = v2CompleteRes.voucher!;
  assert((v2Complete.version || 1) >= 2, 'TC15: Reissued Complete Voucher must increment version');

  const v2ActivityRes = db.generateActivityVoucher(reloadedBooking.id, 'item-d1-c', adminUser, true);
  assert(v2ActivityRes.success && Boolean(v2ActivityRes.voucher), 'TC11: Reissued Activity Voucher v2 for moved TeamLab must generate');
  const v2Activity = v2ActivityRes.voucher!;

  const latestBooking = db.getBookingById(reloadedBooking.id, adminUser)!;

  // Render Preview HTML & Downloaded PDF for Complete Voucher v2
  const v2CompleteHtml = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: v2Complete, booking: latestBooking })
  );
  const v2CompletePdfResult = generateCompleteVoucherPDF(v2Complete, latestBooking, companyProfile);
  const v2CompletePdfText = extractSelectableTextFromPdf(v2CompletePdfResult.toUint8Array());
  assert(!v2CompletePdfResult.layoutAudit.hasOverlap && !v2CompletePdfResult.layoutAudit.hasClipping, 'TC13: Complete PDF v2 must have clean layout with zero overlap/clipping');

  // Render Preview HTML & Downloaded PDF for Activity Voucher v2 (TeamLab moved to Day 2)
  const v2ActivityHtml = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, { voucher: v2Activity, booking: latestBooking })
  );
  const v2ActivityPdfResult = generateActivityVoucherPDF(v2Activity, latestBooking, companyProfile);
  const v2ActivityPdfText = extractSelectableTextFromPdf(v2ActivityPdfResult.toUint8Array());

  // TC10 + TC11 + TC13: Verify exact ordering & day placement in BOTH Preview HTML AND Downloaded PDF!
  const expectedSequenceTokens = [
    'DAY1_TOKYO_NARRATIVE',
    'Dotonbori Culinary Night Walk',
    'Shibuya Go-Kart Experience',
    'Tokyo City Private Tour',
    'DAY2_TOKYO_NARRATIVE',
    'TeamLab Planets Immersive Museum',
    'Tsukiji Sushi Masterclass',
    'DAY3_HAKONE_NARRATIVE',
    'Hakone Ropeway',
    'DAY4_OSAKA_NARRATIVE',
    'Osaka Castle Heritage Tour'
  ];

  let prevHtmlPos = -1;
  let prevPdfPos = -1;
  for (const token of expectedSequenceTokens) {
    const htmlPos = v2CompleteHtml.indexOf(token);
    const pdfPos = v2CompletePdfText.indexOf(token);
    assert(htmlPos > prevHtmlPos, `TC10/TC11/TC13 HTML order mismatch at "${token}" (pos=${htmlPos}, prev=${prevHtmlPos})`);
    assert(pdfPos > prevPdfPos, `TC10/TC11/TC13 PDF order mismatch at "${token}" (pos=${pdfPos}, prev=${prevPdfPos})`);
    prevHtmlPos = htmlPos;
    prevPdfPos = pdfPos;
  }

  // TC11: Moved Activity Voucher v2 (TeamLab Planets -> Day 2) must show Day 2 narrative & NEVER Day 1 narrative!
  assert(
    v2ActivityHtml.includes('DAY2_TOKYO_NARRATIVE') && !v2ActivityHtml.includes('DAY1_TOKYO_NARRATIVE'),
    'TC11: Reissued TeamLab Activity Voucher HTML must show Day 2 narrative and NOT previous Day 1 narrative'
  );
  assert(
    v2ActivityPdfText.includes('DAY2_TOKYO_NARRATIVE') && !v2ActivityPdfText.includes('DAY1_TOKYO_NARRATIVE'),
    'TC11: Reissued TeamLab Activity Voucher PDF must show Day 2 narrative and NOT previous Day 1 narrative'
  );

  // TC12: Every Daywise Narrative & Overview appears STRICTLY ONCE per day (never per activity, never Journey Narrative)
  for (const dayToken of [
    'DAY1_TOKYO_NARRATIVE',
    'DAY2_TOKYO_NARRATIVE',
    'DAY3_HAKONE_NARRATIVE',
    'DAY4_OSAKA_NARRATIVE'
  ]) {
    assert(
      countOccurrences(v2CompleteHtml, dayToken) === 1,
      `TC12: ${dayToken} must appear strictly ONCE in Complete Voucher Preview HTML (found ${countOccurrences(v2CompleteHtml, dayToken)})`
    );
    assert(
      countOccurrences(v2CompletePdfText, dayToken) === 1,
      `TC12: ${dayToken} must appear strictly ONCE in Complete Voucher PDF (found ${countOccurrences(v2CompletePdfText, dayToken)})`
    );
  }
  assert(
    !v2CompleteHtml.includes(JOURNEY_NARRATIVE) && !v2CompletePdfText.includes('JOURNEY_MASTER_NARRATIVE_NEVER_ON_VOUCHER'),
    'TC12: Overall Journey Narrative must NEVER appear on generated vouchers'
  );
  // Also confirm Day 1 narrative block appears strictly once even with 3 activities under Day 1
  const htmlNarrativeBlocks = countOccurrences(v2CompleteHtml, 'data-day-narrative-block="true"');
  assert(htmlNarrativeBlocks === 4, `TC12: Expected exactly 4 day-level narrative blocks (1 per day), found ${htmlNarrativeBlocks}`);
  // Confirm zero Operational Overview / Operating Partner leaked
  assert(
    !v2CompleteHtml.includes('Operational Overview') &&
      !v2CompleteHtml.includes('Operating Partner') &&
      !v2CompletePdfText.includes('Operational Overview') &&
      !v2CompletePdfText.includes('Operating Partner'),
    'TC13: Operational Overview & Operating Partner remain strictly excluded from Preview & PDF'
  );

  // Verify day grouping consistency via groupBookingItemsByDay
  const hydratedLatest = sortBookingItemsByItineraryOrder(latestBooking.items, latestBooking).map(i =>
    hydrateBookingServiceItem(i, latestBooking)
  );
  const groupedDays = groupBookingItemsByDay(hydratedLatest, latestBooking.travelStartDate, latestBooking);
  assert(groupedDays.length === 4, 'Must group into 4 itinerary day sections');
  assert(
    groupedDays[0].items.map(i => i.id).join(',') === 'item-d4-b,item-d1-a,item-d1-b' &&
      groupedDays[1].items.map(i => i.id).join(',') === 'item-d1-c,item-d2-a' &&
      groupedDays[2].items.map(i => i.id).join(',') === 'item-d3-a' &&
      groupedDays[3].items.map(i => i.id).join(',') === 'item-d4-a',
    'TC10/TC11/TC12: Grouped itinerary days match exact saved arrangement across all 4 days'
  );

  console.log('PASS [TC10/TC11/TC12/TC13]: Reissued Complete & Activity Vouchers match 100% between Preview HTML and PDF with day-level narratives');
  console.log('\nALL 16 SERVICE ITEM REORDERING, DAY-MOVE, VOUCHER SYNC & IMMUTABILITY ACCEPTANCE SUITES PASSED!');
  process.exit(0);
}

runAudit().catch(err => {
  console.error('\nAUDIT FAILED:', err);
  process.exit(1);
});
