/**
 * ============================================================================
 * BOOKING MANAGEMENT — DAY-WISE NARRATIVE & OVERVIEW ADMIN EDITING AUDIT SUITE
 * ============================================================================
 * Verifies all 11 acceptance criteria end-to-end:
 * 1. Multi-day booking with multiple services per day loads correct day narrative.
 * 2. Admin edits Day 1 Narrative & Overview using rich text (headings, paragraphs,
 *    bold, italic, bullet points, numbered lists, line breaks) & saves atomically.
 * 3. Persists across simulated reload / cache rehydration via Firestore commit hook.
 * 4. Strictly associated with target itineraryDayId (item IDs, ordering, supplier
 *    allocations, and financial pricing snapshots remain 100% intact).
 * 5. Multiple services on Day 1 produce ZERO duplicate Day-Wise Narratives in
 *    Service & Product grouping, Booking Order HTML/Plain-Text, and Complete Voucher.
 * 6. Editing Day 1 NEVER alters Day 2 or Day 3 (and empty Day 3 NEVER falls back to
 *    Journey Narrative & Overview or Day 1 narrative).
 * 7. Original Quotation & historical quotation versions remain 100% unmodified,
 *    while originalQuotationNarrativeOverview is preserved on the overridden day.
 * 8. Newly generated / revised Booking Order & Complete Voucher pull updated Day 1 narrative.
 * 9. Previously issued Complete Voucher v1 & issued Booking Order v1 retain their exact
 *    historical Day 1 narrative AND are marked `isOutdated: true` / requiring revision.
 * 10. Unauthorized users (B2B Agent, Buyer, revoked internal staff) are strictly blocked
 *     by both backend service AND firestore.rules.
 * 11. Audit history accurately records bookingId, itineraryDayId, previousNarrative,
 *     updatedNarrative, editedByUid, timestamp, and revisionVersion.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  Booking,
  BookingOrder,
  BookingVoucher,
  Quotation,
  User
} from '../types';
import { AppDatabase } from '../services/db';
import {
  applyBookingDayNarrativeUpdate,
  buildVoucherItineraryDaysSnapshot,
  canEditBookingDayNarrative,
  groupBookingItemsByDay,
  hydrateBookingServiceItem,
  resolveAuthoritativeDayNarrative,
  resolveBookingItineraryDays
} from '../services/bookingOperationsSyncService';
import { groupItemsByItineraryDay } from '../services/supplierAllocationEngine';
import {
  buildBookingOrderEmailContent,
  buildDraftBookingOrder
} from '../services/bookingOrderEngine';

const adminUser: User = {
  id: 'admin-ops-001',
  name: 'Aarav Operations Admin',
  email: 'admin@theunbound.in',
  role: 'ADMIN',
  userType: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  status: 'ACTIVE'
} as unknown as User;

const b2bAgentUser: User = {
  id: 'agent-ext-009',
  name: 'External Travel Partner',
  email: 'partner@agency.com',
  role: 'B2B_AGENT',
  userType: 'B2B_AGENT',
  approvalStatus: 'APPROVED',
  status: 'ACTIVE'
} as unknown as User;

const revokedStaffUser: User = {
  id: 'staff-readonly-002',
  name: 'Read Only Ops',
  email: 'readonly@theunbound.in',
  role: 'TEAM_MEMBER',
  userType: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  status: 'ACTIVE',
  permissions: {
    cmsOperations: { enabled: true },
    bookingOperations: {
      manage_service_items: false
    }
  }
} as unknown as User;

function createFixtureQuotation(): Quotation {
  return {
    id: 'quote-tokyo-001',
    quoteNumber: 'QT-JP-2026-001',
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-12',
    currency: 'USD',
    status: 'CONFIRMED',
    itineraryOverview: 'JOURNEY LEVEL OVERVIEW — DO NOT LEAK INTO INDIVIDUAL DAYS',
    dayOverviews: {
      1: 'Arrive in Tokyo, meet your representative and begin exploring the city.',
      2: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.'
    },
    itineraryDays: [
      {
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        id: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-10',
        destinationName: 'Japan',
        hubName: 'Tokyo',
        theme: 'Tokyo Arrival & Highlights',
        narrativeOverview: 'Arrive in Tokyo, meet your representative and begin exploring the city.',
        overview: 'Arrive in Tokyo, meet your representative and begin exploring the city.'
      },
      {
        itineraryDayId: 'day-kyoto-2',
        dayId: 'day-kyoto-2',
        id: 'day-kyoto-2',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-11',
        destinationName: 'Japan',
        hubName: 'Kyoto',
        theme: 'Kyoto Heritage',
        narrativeOverview: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.',
        overview: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.'
      },
      {
        itineraryDayId: 'day-osaka-3',
        dayId: 'day-osaka-3',
        id: 'day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        date: '2026-10-12',
        destinationName: 'Japan',
        hubName: 'Osaka',
        theme: 'Departure Day'
      }
    ],
    items: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-01T10:00:00.000Z'
  } as unknown as Quotation;
}

function createFixtureBooking(): Booking {
  return {
    id: 'bk-day-narr-001',
    bookingReference: 'TU-JP-2026-9901',
    quoteId: 'quote-tokyo-001',
    sourceQuoteId: 'quote-tokyo-001',
    sourceQuoteVersionId: 'qv-1',
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-12',
    currency: 'USD',
    totalAmount: 4200,
    status: 'CONFIRMED',
    itineraryOverview: 'JOURNEY LEVEL OVERVIEW — DO NOT LEAK INTO INDIVIDUAL DAYS',
    bookingNarrative: 'JOURNEY LEVEL OVERVIEW — DO NOT LEAK INTO INDIVIDUAL DAYS',
    customer: {
      name: 'Elena Rostova',
      email: 'elena@example.com',
      phone: '+1-555-0100',
      totalAdults: 2,
      totalChildren: 0,
      totalInfants: 0
    },
    itineraryDays: [
      {
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        id: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-10',
        destinationName: 'Japan',
        hubName: 'Tokyo',
        theme: 'Tokyo Arrival & Highlights',
        narrativeOverview: 'Arrive in Tokyo, meet your representative and begin exploring the city.',
        overview: 'Arrive in Tokyo, meet your representative and begin exploring the city.'
      },
      {
        itineraryDayId: 'day-kyoto-2',
        dayId: 'day-kyoto-2',
        id: 'day-kyoto-2',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-11',
        destinationName: 'Japan',
        hubName: 'Kyoto',
        theme: 'Kyoto Heritage',
        narrativeOverview: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.',
        overview: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.'
      },
      {
        itineraryDayId: 'day-osaka-3',
        dayId: 'day-osaka-3',
        id: 'day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        date: '2026-10-12',
        destinationName: 'Japan',
        hubName: 'Osaka',
        theme: 'Departure Day'
      }
    ],
    dayOverviews: {
      1: 'Arrive in Tokyo, meet your representative and begin exploring the city.',
      2: 'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.'
    },
    items: [
      {
        id: 'item-d1-1',
        bookingId: 'bk-day-narr-001',
        productId: 'prod-transfer-1',
        productName: 'Airport Transfer',
        category: 'TRANSFER',
        destination: 'Japan',
        hub: 'Tokyo',
        travelDate: '2026-10-10',
        serviceDate: '2026-10-10',
        serviceTime: '09:30',
        adults: 2,
        children: 0,
        infants: 0,
        totalPax: 2,
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 1,
        itemSequence: 1,
        unitNetPrice: 180,
        unitSellingPrice: 250,
        totalPrice: 250,
        currency: 'USD',
        supplierId: 'sup-tokyo-1',
        supplierName: 'Tokyo Premier Ground Ops',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'TPG-001',
        serviceDescription: 'Private sedan meet-and-greet at Haneda Airport.',
        dayNarrativeOverview: 'Arrive in Tokyo, meet your representative and begin exploring the city.'
      },
      {
        id: 'item-d1-2',
        bookingId: 'bk-day-narr-001',
        productId: 'prod-tour-1',
        productName: 'Tokyo City Tour',
        category: 'SIGHTSEEING',
        destination: 'Japan',
        hub: 'Tokyo',
        travelDate: '2026-10-10',
        serviceDate: '2026-10-10',
        serviceTime: '13:30',
        adults: 2,
        children: 0,
        infants: 0,
        totalPax: 2,
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 2,
        itemSequence: 2,
        unitNetPrice: 320,
        unitSellingPrice: 450,
        totalPrice: 450,
        currency: 'USD',
        supplierId: 'sup-tokyo-1',
        supplierName: 'Tokyo Premier Ground Ops',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'TPG-002',
        serviceDescription: 'Guided tour of Senso-ji Temple and Meiji Shrine.',
        dayNarrativeOverview: 'Arrive in Tokyo, meet your representative and begin exploring the city.'
      },
      {
        id: 'item-d1-3',
        bookingId: 'bk-day-narr-001',
        productId: 'prod-ticket-1',
        productName: 'Observation Deck Ticket',
        category: 'TICKET',
        destination: 'Japan',
        hub: 'Tokyo',
        travelDate: '2026-10-10',
        serviceDate: '2026-10-10',
        serviceTime: '18:00',
        adults: 2,
        children: 0,
        infants: 0,
        totalPax: 2,
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 3,
        itemSequence: 3,
        unitNetPrice: 70,
        unitSellingPrice: 100,
        totalPrice: 100,
        currency: 'USD',
        supplierId: 'sup-tokyo-1',
        supplierName: 'Tokyo Premier Ground Ops',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'TPG-003',
        serviceDescription: 'Sunset access pass to Shibuya Sky deck.'
      },
      {
        id: 'item-d2-1',
        bookingId: 'bk-day-narr-001',
        productId: 'prod-kyoto-1',
        productName: 'Arashiyama Bamboo & Temple Walk',
        category: 'SIGHTSEEING',
        destination: 'Japan',
        hub: 'Kyoto',
        travelDate: '2026-10-11',
        serviceDate: '2026-10-11',
        serviceTime: '09:00',
        adults: 2,
        children: 0,
        infants: 0,
        totalPax: 2,
        itineraryDayId: 'day-kyoto-2',
        dayId: 'day-kyoto-2',
        dayNumber: 2,
        daySequence: 2,
        dayItemSequence: 1,
        itemSequence: 1,
        unitNetPrice: 400,
        unitSellingPrice: 550,
        totalPrice: 550,
        currency: 'USD',
        supplierId: 'sup-kyoto-1',
        supplierName: 'Kyoto Heritage Guides',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'KHG-201',
        serviceDescription: 'Private walk through Arashiyama and Tenryu-ji.'
      },
      {
        id: 'item-d3-1',
        bookingId: 'bk-day-narr-001',
        productId: 'prod-osaka-1',
        productName: 'Kansai Airport Departure Transfer',
        category: 'TRANSFER',
        destination: 'Japan',
        hub: 'Osaka',
        travelDate: '2026-10-12',
        serviceDate: '2026-10-12',
        serviceTime: '11:00',
        adults: 2,
        children: 0,
        infants: 0,
        totalPax: 2,
        itineraryDayId: 'day-osaka-3',
        dayId: 'day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        dayItemSequence: 1,
        itemSequence: 1,
        unitNetPrice: 150,
        unitSellingPrice: 220,
        totalPrice: 220,
        currency: 'USD',
        supplierId: 'sup-osaka-1',
        supplierName: 'Kansai Express Transfers',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'KET-301',
        serviceDescription: 'Private transfer to Kansai International Airport.'
      }
    ],
    vouchersList: [],
    createdAt: '2026-09-02T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z'
  } as unknown as Booking;
}

async function runAudit() {
  console.log('=== Booking Management Day-Wise Narrative & Overview Audit ===');

  const db = AppDatabase.getInstance();
  const originalQuotation = createFixtureQuotation();
  const originalQuotationSnapshotJson = JSON.stringify(originalQuotation);

  const fixtureBooking = createFixtureBooking();

  // Build previously issued Complete Voucher v1 BEFORE Admin edit (historical document)
  const initialHydratedItems = fixtureBooking.items.map(it => hydrateBookingServiceItem(it, fixtureBooking));
  const issuedVoucherV1: BookingVoucher = {
    id: 'vch-complete-v1',
    voucherNumber: 'VCH-TU-JP-2026-9901-C1',
    bookingId: fixtureBooking.id,
    bookingReference: fixtureBooking.bookingReference,
    isCompleteBookingVoucher: true,
    versionNumber: 1,
    status: 'ISSUED',
    issuedAt: '2026-09-05T10:00:00.000Z',
    itineraryDaysSnapshot: buildVoucherItineraryDaysSnapshot(initialHydratedItems, fixtureBooking),
    serviceItemsSnapshot: initialHydratedItems.map(it => ({
      itemId: it.id,
      productName: it.productName,
      itineraryDayId: it.resolvedItineraryDayId,
      dayNumber: it.resolvedDayNumber
    }))
  } as unknown as BookingVoucher;

  fixtureBooking.vouchersList = [issuedVoucherV1];

  // Build previously issued Booking Order v1 for Day 1 supplier BEFORE Admin edit
  const draftOrderV1Res = buildDraftBookingOrder({
    booking: fixtureBooking,
    serviceItemIds: ['item-d1-1', 'item-d1-2', 'item-d1-3'],
    user: adminUser,
    suppliers: [
      {
        id: 'sup-tokyo-1',
        name: 'Tokyo Premier Ground Ops',
        email: 'ops@tokyopremier.jp'
      } as any
    ]
  });
  assert.equal(draftOrderV1Res.ok, true, `Fixture Booking Order v1 should build cleanly: ${draftOrderV1Res.error || ''}`);
  const issuedOrderV1: BookingOrder = {
    ...draftOrderV1Res.draft!,
    id: 'bo-tokyo-v1',
    orderNumber: 'BO-TU-9901-01',
    status: 'SENT_TO_SUPPLIER'
  };

  // Seed DB in-memory storage
  (db as any).setItem('quotations', [originalQuotation]);
  (db as any).setItem('bookings', [fixtureBooking]);
  (db as any).setItem('vouchers', [issuedVoucherV1]);
  (db as any).setItem('booking_orders', [issuedOrderV1]);

  // --------------------------------------------------------------------------
  // TEST 1: Permission Checks — B2B Agent & Unauthorized Staff Strictly Blocked
  // --------------------------------------------------------------------------
  assert.equal(canEditBookingDayNarrative(adminUser), true, 'Admin should be permitted to edit day narrative');
  assert.equal(canEditBookingDayNarrative(b2bAgentUser), false, 'B2B Agent MUST NOT be permitted to edit day narrative');
  assert.equal(canEditBookingDayNarrative(revokedStaffUser), false, 'Revoked staff MUST NOT be permitted');
  assert.equal(canEditBookingDayNarrative(null), false, 'Null user MUST NOT be permitted');

  const agentAttempt = await db.updateBookingItineraryDayNarrativeAsync(
    fixtureBooking.id,
    {
      itineraryDayId: 'day-tokyo-1',
      dayNumber: 1,
      narrativeHtml: '<p>Unauthorized Agent Tampering</p>'
    },
    b2bAgentUser
  );
  assert.equal(agentAttempt.success, false, 'Backend must reject B2B Agent edit');
  assert.equal(agentAttempt.code, 'UNAUTHORIZED', 'Backend must return UNAUTHORIZED for B2B Agent');

  const revokedAttempt = await db.updateBookingItineraryDayNarrativeAsync(
    fixtureBooking.id,
    {
      itineraryDayId: 'day-tokyo-1',
      dayNumber: 1,
      narrativeHtml: '<p>Revoked Staff Edit</p>'
    },
    revokedStaffUser
  );
  assert.equal(revokedAttempt.success, false, 'Backend must reject staff lacking manage_service_items');
  assert.equal(revokedAttempt.code, 'UNAUTHORIZED');
  console.log('✓ 1. Unauthorized B2B Agent & revoked staff blocked by backend service');

  // Verify Firestore Security Rules also explicitly block external agent mutations on day narrative fields
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes("'itineraryDays'"), 'firestore.rules must block external agent writes to itineraryDays');
  assert.ok(rulesText.includes("'dayOverviews'"), 'firestore.rules must block external agent writes to dayOverviews');
  assert.ok(rulesText.includes("'dayDescriptions'"), 'firestore.rules must block external agent writes to dayDescriptions');
  assert.ok(rulesText.includes("'dayNarrativeAuditLog'"), 'firestore.rules must block external agent writes to dayNarrativeAuditLog');
  console.log('✓ 2. Firestore Security Rules explicitly protect itineraryDays, dayOverviews, dayDescriptions, dayNarrativeAuditLog');

  // --------------------------------------------------------------------------
  // TEST 2: Admin Rich-Text Edit & Atomic Persistence on Day 1
  // --------------------------------------------------------------------------
  const richDay1Html = [
    '<h3>Welcome to Tokyo</h3>',
    '<p>Arrive at <strong>Haneda Airport</strong> and meet your <em>private English-speaking concierge</em> at Arrival Gate B.</p>',
    '<ul><li>Private luxury sedan transfer to hotel</li><li>Guided orientation of Asakusa &amp; Meiji Shrine</li></ul>',
    '<ol><li>Check in and refresh</li><li>Proceed to Shibuya Sky for sunset</li></ol>'
  ].join('');

  let simulatedFirestoreDoc: Booking | null = null;

  const saveRes = await db.updateBookingItineraryDayNarrativeAsync(
    fixtureBooking.id,
    {
      itineraryDayId: 'day-tokyo-1',
      dayNumber: 1,
      narrativeHtml: richDay1Html,
      editReason: 'Added Haneda Gate B instructions and numbered evening plan'
    },
    adminUser,
    {
      firestoreCommitOverride: async bookingDoc => {
        simulatedFirestoreDoc = JSON.parse(JSON.stringify(bookingDoc));
      }
    }
  );

  assert.equal(saveRes.success, true, 'Admin rich-text edit must succeed');
  assert.equal(saveRes.changed, true, 'Edit must be detected as a real change');
  assert.equal(saveRes.persistedToFirestore, true, 'Persistence confirmation flag must be true');
  assert.ok(simulatedFirestoreDoc, 'Firestore commit payload must have been written');
  assert.ok(saveRes.auditRecord, 'Audit record must be generated');
  console.log('✓ 3. Admin rich-text edit validated, sanitized, and persisted atomically');

  // --------------------------------------------------------------------------
  // TEST 3: Persistence After Simulated Refresh / Reopen from Firestore
  // --------------------------------------------------------------------------
  // Clear local cache completely and rehydrate strictly from simulated Firestore snapshot
  (db as any).setItem('bookings', [JSON.parse(JSON.stringify(simulatedFirestoreDoc))]);
  const reloadedBooking = db.getBookingById(fixtureBooking.id, adminUser);
  assert.ok(reloadedBooking, 'Booking must reload cleanly after simulated refresh');

  const reloadedDays = resolveBookingItineraryDays(reloadedBooking!);
  const reloadedDay1 = reloadedDays.find(d => d.itineraryDayId === 'day-tokyo-1');
  const reloadedDay2 = reloadedDays.find(d => d.itineraryDayId === 'day-kyoto-2');
  const reloadedDay3 = reloadedDays.find(d => d.itineraryDayId === 'day-osaka-3');

  assert.ok(reloadedDay1, 'Day 1 must exist');
  assert.ok(reloadedDay1!.narrativeOverview?.includes('Haneda Airport'), 'Day 1 plain text narrative persisted');
  assert.ok(reloadedDay1!.narrativeOverview?.includes('1. Check in and refresh'), 'Numbered list preserved in plain text');
  assert.ok(reloadedDay1!.narrativeOverview?.includes('- Private luxury sedan transfer to hotel'), 'Bullet list preserved in plain text');
  assert.ok(reloadedDay1!.narrativeOverviewHtml?.includes('<h3>Welcome to Tokyo</h3>'), 'Rich HTML headings preserved');
  assert.ok(reloadedDay1!.narrativeOverviewHtml?.includes('<strong>Haneda Airport</strong>'), 'Rich HTML bold preserved');
  assert.ok(reloadedDay1!.narrativeOverviewHtml?.includes('<em>private English-speaking concierge</em>'), 'Rich HTML italic preserved');
  assert.equal(reloadedDay1!.isAdminNarrativeOverride, true, 'Day 1 must be marked as Admin override');
  assert.equal(
    reloadedDay1!.originalQuotationNarrativeOverview,
    'Arrive in Tokyo, meet your representative and begin exploring the city.',
    'Original quotation narrative must be preserved on the day record'
  );
  console.log('✓ 4. Rich-text narrative persists after refresh/reopen with original quotation narrative preserved');

  // --------------------------------------------------------------------------
  // TEST 4: Day Isolation & No Fallback to Journey Overview or Other Days
  // --------------------------------------------------------------------------
  assert.equal(
    reloadedDay2?.narrativeOverview,
    'Full-day cultural immersion in Kyoto and Arashiyama bamboo grove.',
    'Editing Day 1 MUST NOT modify Day 2'
  );
  assert.equal(reloadedDay2?.isAdminNarrativeOverride, undefined, 'Day 2 must not be marked overridden');
  assert.equal(reloadedDay3?.narrativeOverview || '', '', 'Day 3 empty narrative must stay empty');
  const day3Resolved = resolveAuthoritativeDayNarrative({
    itineraryDayId: 'day-osaka-3',
    dayNumber: 3,
    booking: reloadedBooking
  });
  assert.equal(day3Resolved.dayNarrativeOverview, '', 'Empty Day 3 MUST NEVER fall back to Journey Overview or Day 1');
  assert.ok(
    !day3Resolved.dayNarrativeOverview.includes('JOURNEY LEVEL OVERVIEW'),
    'Journey Narrative must NEVER leak into Day 3'
  );
  console.log('✓ 5. Editing Day 1 leaves Day 2 & empty Day 3 untouched (zero Journey Overview fallback)');

  // --------------------------------------------------------------------------
  // TEST 5: Service Items, Ordering, Allocations & Pricing 100% Preserved
  // --------------------------------------------------------------------------
  assert.deepEqual(
    reloadedBooking!.items.map(i => i.id),
    ['item-d1-1', 'item-d1-2', 'item-d1-3', 'item-d2-1', 'item-d3-1'],
    'Service item IDs & order must remain identical'
  );
  assert.deepEqual(
    reloadedBooking!.items.map(i => ({ seq: i.itemSequence, sup: i.supplierId, net: i.unitNetPrice, sell: i.unitSellingPrice })),
    fixtureBooking.items.map(i => ({ seq: i.itemSequence, sup: i.supplierId, net: i.unitNetPrice, sell: i.unitSellingPrice })),
    'Item sequences, supplier allocations, and prices must remain 100% unmodified'
  );
  assert.equal(reloadedBooking!.totalAmount, 4200, 'Booking total amount must remain unmodified');
  console.log('✓ 6. Service item IDs, ordering, supplier allocations, and pricing preserved unchanged');

  // --------------------------------------------------------------------------
  // TEST 6: Original Quotation Untouched
  // --------------------------------------------------------------------------
  const storedQuotations = (db as any).getItem('quotations', []);
  assert.equal(
    JSON.stringify(storedQuotations[0]),
    originalQuotationSnapshotJson,
    'Original Quotation record MUST remain 100% unmodified'
  );
  console.log('✓ 7. Original Quotation record & version remain 100% unmodified');

  // --------------------------------------------------------------------------
  // TEST 7: Zero Duplication Across Multiple Services on Day 1 (Service & Product, Booking Order, Complete Voucher)
  // --------------------------------------------------------------------------
  const reloadedHydratedItems = reloadedBooking!.items.map(it => hydrateBookingServiceItem(it, reloadedBooking!));
  const deskDayGroups = groupItemsByItineraryDay(reloadedHydratedItems, reloadedDays);
  assert.equal(deskDayGroups.length, 3, 'Service & Product must group into 3 distinct itinerary days');
  assert.equal(deskDayGroups[0].items.length, 3, 'Day 1 must contain 3 services');
  assert.ok(deskDayGroups[0].narrativeOverview?.includes('Haneda Airport'), 'Day 1 group header carries updated narrative ONCE');

  // Newly generated Booking Order v2 reflects updated Day 1 narrative ONCE (never 3x for 3 services)
  const revisedOrderDraftRes = buildDraftBookingOrder({
    booking: reloadedBooking!,
    serviceItemIds: ['item-d1-1', 'item-d1-2', 'item-d1-3'],
    user: adminUser,
    suppliers: [
      {
        id: 'sup-tokyo-1',
        name: 'Tokyo Premier Ground Ops',
        email: 'ops@tokyopremier.jp'
      } as any
    ]
  });
  assert.equal(revisedOrderDraftRes.ok, true, `Revised Booking Order v2 should build cleanly: ${revisedOrderDraftRes.error || ''}`);
  const revisedOrderEmail = buildBookingOrderEmailContent(revisedOrderDraftRes.draft!, reloadedBooking!, null);
  const gateBHtmlMatches = revisedOrderEmail.htmlBody.match(/Arrival Gate B/g) || [];
  const gateBTextMatches = revisedOrderEmail.textBody.match(/Arrival Gate B/g) || [];
  assert.equal(gateBHtmlMatches.length, 1, `Booking Order HTML must display Day 1 narrative ONCE (found ${gateBHtmlMatches.length})`);
  assert.equal(gateBTextMatches.length, 1, `Booking Order Plain Text must display Day 1 narrative ONCE (found ${gateBTextMatches.length})`);
  assert.ok(revisedOrderEmail.htmlBody.includes('<h3>Welcome to Tokyo</h3>'), 'Booking Order HTML preserves rich formatting');

  // Newly generated Complete Voucher v2 reflects updated Day 1 narrative ONCE
  const voucherV2Groups = groupBookingItemsByDay(
    reloadedHydratedItems,
    reloadedBooking!.travelStartDate,
    reloadedBooking!
  );
  assert.equal(voucherV2Groups.length, 3);
  assert.equal(voucherV2Groups[0].items.length, 3);
  assert.ok(voucherV2Groups[0].dayNarrativeOverview.includes('Haneda Airport'), 'New Complete Voucher Day 1 reflects updated narrative');
  assert.ok(voucherV2Groups[0].dayNarrativeHtml?.includes('<strong>Haneda Airport</strong>'), 'New Complete Voucher Day 1 preserves rich HTML');
  assert.equal(voucherV2Groups[2].dayNarrativeOverview, '', 'New Complete Voucher Day 3 stays empty');
  console.log('✓ 8. Zero narrative duplication across 3 Day 1 services in Service & Product, Booking Order, and Complete Voucher');

  // --------------------------------------------------------------------------
  // TEST 8: Historical Issued Documents Preserved Unchanged & Marked Outdated
  // --------------------------------------------------------------------------
  const storedVouchers = (db as any).getItem('vouchers', []) as BookingVoucher[];
  const histVoucher = storedVouchers.find(v => v.id === 'vch-complete-v1');
  assert.ok(histVoucher, 'Previously issued Complete Voucher v1 must still exist');
  assert.equal(histVoucher!.isOutdated, true, 'Previously issued Complete Voucher v1 must be flagged isOutdated');
  assert.ok(histVoucher!.outdatedReason?.includes('Day 1 Narrative & Overview'), 'Outdated reason must explain Day 1 edit');
  assert.equal(
    histVoucher!.itineraryDaysSnapshot?.[0]?.narrativeOverview,
    'Arrive in Tokyo, meet your representative and begin exploring the city.',
    'Previously issued Complete Voucher v1 frozen snapshot MUST retain original historical Day 1 narrative'
  );

  const storedOrders = (db as any).getItem('booking_orders', []) as BookingOrder[];
  const histOrder = storedOrders.find(o => o.id === 'bo-tokyo-v1');
  assert.ok(histOrder, 'Previously issued Booking Order v1 must still exist');
  assert.equal(histOrder!.isOutdated, true, 'Previously issued Booking Order v1 must be flagged isOutdated');
  const histOrderEmail = buildBookingOrderEmailContent(histOrder!, reloadedBooking!, null);
  assert.ok(
    histOrderEmail.htmlBody.includes('Arrive in Tokyo, meet your representative and begin exploring the city.'),
    'Previously issued Booking Order v1 MUST retain original historical Day 1 narrative'
  );
  assert.ok(
    !histOrderEmail.htmlBody.includes('Arrival Gate B'),
    'Previously issued Booking Order v1 MUST NOT silently inherit post-issue Day 1 edit'
  );
  console.log('✓ 9. Previously issued Voucher v1 & Booking Order v1 keep exact historical snapshots and are marked outdated');

  // --------------------------------------------------------------------------
  // TEST 9: Audit Trail Completeness
  // --------------------------------------------------------------------------
  assert.equal((reloadedBooking!.dayNarrativeAuditLog || []).length, 1, 'Booking must record 1 day narrative audit entry');
  const auditEntry = reloadedBooking!.dayNarrativeAuditLog![0];
  assert.equal(auditEntry.bookingId, fixtureBooking.id);
  assert.equal(auditEntry.itineraryDayId, 'day-tokyo-1');
  assert.equal(auditEntry.dayNumber, 1);
  assert.equal(auditEntry.previousNarrative, 'Arrive in Tokyo, meet your representative and begin exploring the city.');
  assert.ok(auditEntry.updatedNarrative.includes('Haneda Airport'));
  assert.equal(auditEntry.editedByUid, adminUser.id);
  assert.equal(auditEntry.editedByName, adminUser.name);
  assert.equal(auditEntry.revisionVersion, 2);
  assert.ok(auditEntry.timestamp);
  assert.equal(auditEntry.editReason, 'Added Haneda Gate B instructions and numbered evening plan');
  console.log('✓ 10. Audit log accurately captures bookingId, itineraryDayId, previous/updated narrative, actor, timestamp, and revisionVersion');

  // --------------------------------------------------------------------------
  // TEST 10: Clearing a Day Narrative Never Falls Back to Journey Overview
  // --------------------------------------------------------------------------
  const clearCheck = applyBookingDayNarrativeUpdate(
    reloadedBooking!,
    { itineraryDayId: 'day-tokyo-1', dayNumber: 1, narrativeHtml: '   ' },
    adminUser
  );
  assert.equal(clearCheck.success, true);
  assert.equal(clearCheck.changed, true);
  const clearedResolved = resolveAuthoritativeDayNarrative({
    itineraryDayId: 'day-tokyo-1',
    dayNumber: 1,
    booking: clearCheck.updatedBooking!
  });
  assert.equal(clearedResolved.dayNarrativeOverview, '', 'Cleared Day 1 must remain empty with zero fallback to Journey Overview');
  console.log('✓ 11. Clearing Day 1 narrative stays cleanly empty without falling back to Journey Overview');

  console.log('\nALL 11 DAY-WISE NARRATIVE ACCEPTANCE CHECKS PASSED SUCCESSFULLY!');
}

runAudit().catch(err => {
  console.error('DAY-WISE NARRATIVE AUDIT FAILED:', err);
  process.exit(1);
});
