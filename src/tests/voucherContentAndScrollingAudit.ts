/**
 * ============================================================================
 * VOUCHER CONTENT UPDATE & PDF VIEWER SCROLLING AUDIT SUITE
 * ============================================================================
 * Verifies all requirements:
 *  1. Displays Description and Daywise Narrative & Overview (retrieved strictly
 *     by associated itineraryDayId / service relationship, preserving wording,
 *     paragraph breaks, and rich text formatting).
 *  2. NEVER substitutes overall Journey Narrative & Overview or another day's
 *     narrative when a day's narrative is missing.
 *  3. Completely removes Operational Overview and Operating Partner / Service
 *     Partner from voucher data mapping, preview, and both Activity & Complete
 *     Voucher PDFs (while preserving them in Firestore/BookingItem, Supplier
 *     Allocation, and Supplier Booking Orders).
 *  4. Multi-day services map strictly to each service's own itinerary day.
 *  5. Long multi-page narratives paginate cleanly with zero overlap/clipping/
 *     blank pages.
 *  6. Preview and downloaded PDF resolve identical content fields.
 *  7. Modal wrappers across all 5 Booking Management entry points use the
 *     fixed-viewport VoucherPreviewModal (zero flex items-center overflow-y-auto
 *     inversion, zero nested scroll containers, scroll preservation, zoom controls).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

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
  hydrateBookingServiceItem,
  resolveVoucherServiceDisplayContent
} from '../services/bookingOperationsSyncService';
import {
  generateActivityVoucherPDF,
  generateBookingOrderPDF,
  generateCompleteVoucherPDF
} from '../services/bookingDocumentPdfService';
import { buildDraftBookingOrder } from '../services/bookingOrderEngine';
import { Booking, CentralCompanyProfile, User } from '../types';

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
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
  id: 'admin-voucher-audit',
  name: 'Voucher Audit Lead',
  email: 'ops@theunbound.in',
  role: 'SUPER_ADMIN',
  status: 'ACTIVE'
} as unknown as User;

const companyProfile: CentralCompanyProfile = {
  companyName: 'TheUnbound',
  legalEntityName: 'TheUnbound Global Travels Pvt. Ltd.',
  phone: '+91 9811654959',
  email: 'operations@theunbound.in'
} as unknown as CentralCompanyProfile;

async function run(): Promise<void> {
  console.log('=== VOUCHER CONTENT & PDF VIEWER SCROLLING REGRESSION AUDIT ===\n');
  const db = AppDatabase.getInstance();

  const JOURNEY_OVERALL_NARRATIVE =
    'OVERALL JOURNEY OVERVIEW DO NOT LEAK INTO DAYWISE NARRATIVE: 7-Day Grand Japan Heritage Expedition across Tokyo, Hakone, and Kyoto.';
  const SECRET_OP_OVERVIEW_DAY1 =
    'INTERNAL OPS OVERVIEW DAY 1: Coordinate vendor dispatch desk 45 minutes prior to arrival.';
  const SECRET_OP_OVERVIEW_DAY2 =
    'INTERNAL OPS OVERVIEW DAY 2: Confirm confidential wholesale voucher batch with local operator.';
  const SECRET_PARTNER_DAY1 = 'Kanto Secret Ground Partner LLC';
  const SECRET_PARTNER_DAY2 = 'Kyoto Confidential DMC Co.';
  const SECRET_PARTNER_DAY3 = 'Osaka Private Ops Partner KK';

  const LONG_MULTI_PARAGRAPH_DAY3_NARRATIVE = [
    'Day 3 opens with a tranquil morning promenade through Arashiyama Bamboo Grove before the mid-morning tour coaches arrive. Your licensed historian introduces the Zen architecture of Tenryu-ji Temple and its 14th-century Sogenchi pond garden framed by the Arashiyama hills.',
    'Midday continues along the Katsura River toward Togetsukyo Bridge and the artisan tofu houses of Saga-Toriimoto preserved street. Guests enjoy unhurried time to explore lacquerware workshops, matcha tea pavilions, and hidden mossy shrines tucked along the mountain trail.',
    'In the afternoon, proceed across central Kyoto to Kinkaku-ji (Golden Pavilion) and the serene dry-landscape rock garden of Ryoan-ji. Every stop is paced for photography, cultural storytelling, and comfortable walking gradients.',
    'As golden hour settles over Higashiyama, stroll down Ninenzaka and Sannenzaka stone-paved lanes toward Yasaka Pagoda and the Gion lantern district, concluding your curated day with dining recommendations tailored to your family preferences.',
    'Extended Evening Cultural Notes: Guests wishing to explore Pontocho Alley after the guided portion concludes may request concierge reservations prior to 15:00 local time. Comfortable slip-on walking shoes are strongly recommended for temple interiors.'
  ]
    .concat(
      Array.from(
        { length: 14 },
        (_, i) =>
          `Extended Day 3 Itinerary Segment ${i + 1}: Curated historical commentary, architectural context, seasonal flora notes, and neighborhood etiquette guidance for Kyoto's eastern heritage preservation district.`
      )
    )
    .join('\n\n');

  const booking: Booking = {
    id: 'bk-voucher-content-audit-001',
    bookingReference: 'TUB-2026-VCH-AUDIT',
    status: 'CONFIRMED',
    currency: 'USD',
    totalAmount: 4800,
    finalCustomerSellingPrice: 4800,
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-13',
    itineraryOverview: JOURNEY_OVERALL_NARRATIVE,
    bookingNarrative: JOURNEY_OVERALL_NARRATIVE,
    itineraryDays: [
      {
        itineraryDayId: 'itin-day-alpha',
        dayId: 'itin-day-alpha',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-10',
        theme: 'Tokyo Bay & Digital Art',
        narrativeOverview:
          '<p>Day 1 Alpha Narrative: Arrive in Tokyo Bay and immerse in Toyosu&rsquo;s luminous waterfront pavilions.</p><p>Evening stroll along Odaiba promenade with Rainbow Bridge views.</p><ul><li>Meet guide at Toyosu plaza</li><li>Carry light footwear for water installations</li></ul>'
      },
      {
        itineraryDayId: 'itin-day-beta',
        dayId: 'itin-day-beta',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-11',
        theme: 'Hakone Open-Air Escape',
        // Intentionally EMPTY narrative to test Scenario 3 (missing Daywise Narrative & Overview)
        narrativeOverview: '',
        overview: ''
      },
      {
        itineraryDayId: 'itin-day-gamma',
        dayId: 'itin-day-gamma',
        dayNumber: 3,
        daySequence: 3,
        date: '2026-10-12',
        theme: 'Kyoto Heritage & Gion',
        narrativeOverview: LONG_MULTI_PARAGRAPH_DAY3_NARRATIVE
      }
    ],
    dayOverviews: {
      1: 'Fallback map Day 1 (should defer to itineraryDays[itin-day-alpha])',
      // Day 2 intentionally absent
      3: LONG_MULTI_PARAGRAPH_DAY3_NARRATIVE
    },
    customer: {
      name: 'Aarav Mehta',
      leadTravelerName: 'Aarav Mehta',
      email: 'aarav@example.com',
      phone: '+91 9810000001',
      totalAdults: 2,
      totalChildren: 1,
      totalInfants: 0
    },
    items: [
      // Service 1 (Day 1): BOTH Description and Daywise Narrative populated (rich HTML) + secret Operational Overview & Operating Partner
      {
        id: 'si-day1-teamlab',
        productId: 'prod-teamlab',
        productName: 'teamLab Planets TOKYO Digital Art Admission',
        category: 'Activities',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-alpha',
        dayId: 'itin-day-alpha',
        dayNumber: 1,
        serviceDate: '2026-10-10',
        travelDate: '2026-10-10',
        ticketDate: '2026-10-10',
        ticketEntryTime: '10:30 AM',
        reportingTime: '10:00 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription:
          '<p>Step barefoot into monumental water and flower art spaces in Toyosu.</p><p>Includes timed express admission and secure locker access.</p>',
        serviceOverview: SECRET_OP_OVERVIEW_DAY1,
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_DAY1,
        supplierConfirmationRef: 'CONF-TLP-101',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Toyosu Main Entrance Gate A',
        address: '6-1-16 Toyosu, Koto-ku, Tokyo',
        googleMapsUrl: 'https://maps.google.com/?q=teamLab+Planets+TOKYO',
        inclusions: ['Timed entry ticket', 'Secure locker'],
        exclusions: ['Food and beverages'],
        importantInstructions: 'Arrive 30 minutes before entry slot with photo ID.',
        sellingPrice: 1200,
        totalPrice: 1200,
        netPrice: 900,
        currency: 'USD'
      } as any,
      // Service 2 (Day 2): Description populated, Daywise Narrative MISSING (must NOT leak Journey Narrative or Day 1/3!)
      {
        id: 'si-day2-hakone',
        productId: 'prod-hakone-transfer',
        productName: 'Hakone Private Luxury MPV Transfer',
        category: 'Transfers',
        destination: 'Japan',
        hub: 'Hakone',
        itineraryDayId: 'itin-day-beta',
        dayId: 'itin-day-beta',
        dayNumber: 2,
        serviceDate: '2026-10-11',
        travelDate: '2026-10-11',
        pickupTime: '08:45 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'Door-to-door chauffeur transfer from Tokyo hotel lobby to Hakone ryokan.',
        // Simulate un-migrated journey-level leak on item to ensure sanitizer strips it!
        dayNarrativeOverview: JOURNEY_OVERALL_NARRATIVE,
        serviceOverview: SECRET_OP_OVERVIEW_DAY2,
        vehicleType: 'Toyota Alphard Executive',
        vehicleSeaterCapacity: 6,
        vehicleCount: 1,
        pickupLocation: 'Park Hyatt Tokyo Main Lobby',
        dropoffLocation: 'Gora Kadan Ryokan Entrance',
        supplierId: 'sup-kyoto-02',
        supplierName: SECRET_PARTNER_DAY2,
        supplierConfirmationRef: 'CONF-HAK-202',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        sellingPrice: 1600,
        totalPrice: 1600,
        netPrice: 1100,
        currency: 'USD'
      } as any,
      // Service 3 (Day 3): Description MISSING, Long Multi-Page Daywise Narrative POPULATED
      {
        id: 'si-day3-kyoto',
        productId: 'prod-kyoto-tour',
        productName: 'Kyoto Heritage Full-Day Cultural Immersion',
        category: 'Private Tours',
        destination: 'Japan',
        hub: 'Kyoto',
        itineraryDayId: 'itin-day-gamma',
        dayId: 'itin-day-gamma',
        dayNumber: 3,
        serviceDate: '2026-10-12',
        travelDate: '2026-10-12',
        startTime: '09:00 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: '',
        serviceOverview: 'INTERNAL OPS OVERVIEW DAY 3: Confidential driver briefing.',
        supplierId: 'sup-osaka-03',
        supplierName: SECRET_PARTNER_DAY3,
        supplierConfirmationRef: 'CONF-KYO-303',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Kyoto Station Central Gate',
        sellingPrice: 2000,
        totalPrice: 2000,
        netPrice: 1400,
        currency: 'USD'
      } as any
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Booking;

  db.saveBooking(booking, adminUser);

  // --------------------------------------------------------------------------
  // TEST 1: Authoritative Hydration & Preview Content Resolution (Scenarios 1-4)
  // --------------------------------------------------------------------------
  console.log('[1/6] Testing Itinerary-Day ID Hydration & Journey-Leak Prevention...');
  const h1 = hydrateBookingServiceItem(booking.items[0], booking);
  const h2 = hydrateBookingServiceItem(booking.items[1], booking);
  const h3 = hydrateBookingServiceItem(booking.items[2], booking);

  const c1 = resolveVoucherServiceDisplayContent(h1, booking);
  const c2 = resolveVoucherServiceDisplayContent(h2, booking);
  const c3 = resolveVoucherServiceDisplayContent(h3, booking);

  // Day 1: both populated, HTML stripped cleanly, paragraphs & bullets preserved
  assert(c1.itineraryDayId === 'itin-day-alpha' && c1.dayNumber === 1, 'Day 1 must resolve itin-day-alpha');
  assert(
    c1.description.includes('Step barefoot into monumental water') &&
      c1.description.includes('\n\nIncludes timed express admission'),
    'Day 1 Description must preserve paragraph breaks from rich HTML'
  );
  assert(
    c1.dayNarrativeOverview.includes("Toyosu's luminous waterfront pavilions") &&
      c1.dayNarrativeOverview.includes('- Meet guide at Toyosu plaza') &&
      !c1.dayNarrativeOverview.includes('<p>') &&
      !c1.dayNarrativeOverview.includes('&rsquo;'),
    'Day 1 Daywise Narrative & Overview must preserve rich text formatting cleanly without raw tags/entities'
  );

  // Day 2: description populated, day narrative genuinely missing -> MUST be empty (ZERO Journey Narrative leak!)
  assert(c2.itineraryDayId === 'itin-day-beta' && c2.dayNumber === 2, 'Day 2 must resolve itin-day-beta');
  assert(
    c2.description.includes('Door-to-door chauffeur transfer'),
    'Day 2 Description must be populated'
  );
  assert(
    c2.dayNarrativeOverview === '',
    `Day 2 Daywise Narrative MUST be empty when Day 2 narrative is unavailable (got: "${c2.dayNarrativeOverview}")`
  );

  // Day 3: description missing, long day narrative populated
  assert(c3.itineraryDayId === 'itin-day-gamma' && c3.dayNumber === 3, 'Day 3 must resolve itin-day-gamma');
  assert(c3.description === '', 'Day 3 Description must be empty when missing (never invented)');
  assert(
    c3.dayNarrativeOverview.includes('Arashiyama Bamboo Grove') &&
      c3.dayNarrativeOverview.includes('Extended Day 3 Itinerary Segment 14'),
    'Day 3 must resolve complete long multi-paragraph Day 3 narrative'
  );
  console.log('   PASS: Itinerary Day ID binding, rich formatting, missing-field omission & zero Journey-Narrative leak verified.\n');

  // --------------------------------------------------------------------------
  // TEST 2: Voucher Snapshot Generation & Data-Mapping Cleanliness
  // --------------------------------------------------------------------------
  console.log('[2/6] Generating Activity, Grouped & Complete Vouchers and Auditing Data Mapping...');
  const act1Res = db.generateActivityVoucher(booking.id, 'si-day1-teamlab', adminUser, true);
  const act3Res = db.generateActivityVoucher(booking.id, 'si-day3-kyoto', adminUser, true);
  const groupedRes = db.generateActivityVouchersGrouped(booking.id, 'combined', undefined, adminUser, true);
  const compRes = db.generateBookingVoucher(booking.id, adminUser, true);

  assert(act1Res.success && Boolean(act1Res.voucher), 'Day 1 Activity Voucher generated');
  assert(act3Res.success && Boolean(act3Res.voucher), 'Day 3 Activity Voucher generated');
  assert(groupedRes.success && groupedRes.vouchers.length === 1, 'Combined Activity Voucher generated');
  assert(compRes.success && Boolean(compRes.voucher), 'Complete Booking Voucher generated');

  const act1Voucher = act1Res.voucher!;
  const act3Voucher = act3Res.voucher!;
  const groupedVoucher = groupedRes.vouchers[0];
  const compVoucher = compRes.voucher!;

  // Verify excluded fields are NOT mapped into voucher display snapshots
  assert(!('serviceOverview' in act1Voucher) || !act1Voucher.serviceOverview, 'Activity voucher must NOT map serviceOverview');
  assert(!act1Voucher.supplierName, 'Activity voucher must NOT map supplierName');
  assert(
    act1Voucher.itineraryDayId === 'itin-day-alpha' &&
      Boolean(act1Voucher.dayNarrativeOverview?.includes('Day 1 Alpha Narrative')),
    'Activity voucher must map itineraryDayId & dayNarrativeOverview'
  );
  assert(
    (compVoucher.serviceItemsSnapshot || []).every(
      (snap: any) => snap.serviceOverview === undefined && snap.supplierName === undefined
    ),
    'Complete voucher serviceItemsSnapshot must NOT contain serviceOverview or supplierName'
  );
  assert(
    (groupedVoucher.serviceItemsSnapshot || []).every(
      (snap: any) => snap.serviceOverview === undefined && snap.supplierName === undefined
    ),
    'Grouped voucher serviceItemsSnapshot must NOT contain serviceOverview or supplierName'
  );
  console.log('   PASS: Voucher snapshot data mapping includes Description + Daywise Narrative & Overview and excludes Operational Overview + Operating Partner.\n');

  // --------------------------------------------------------------------------
  // TEST 3: Activity Voucher PDF & Complete Voucher PDF Content + Multi-Page Audit
  // --------------------------------------------------------------------------
  console.log('[3/6] Auditing Real Generated PDFs (Single Activity, Multi-Page Activity, Grouped, Complete)...');
  const latestBooking = db.getBookingById(booking.id, adminUser)!;
  const outDir = '/tmp/theunbound-voucher-content-audit';
  fs.mkdirSync(outDir, { recursive: true });

  // 3A. Day 1 Activity Voucher PDF (both Description & Daywise Narrative populated)
  const act1Pdf = generateActivityVoucherPDF(act1Voucher, latestBooking, companyProfile);
  const act1Bytes = act1Pdf.toUint8Array();
  fs.writeFileSync(path.join(outDir, 'activity-day1.pdf'), act1Bytes);
  const act1Text = extractSelectableTextFromPdf(act1Bytes);

  assert(!act1Pdf.layoutAudit.hasOverlap && !act1Pdf.layoutAudit.hasClipping && act1Pdf.layoutAudit.blankPages.length === 0,
    'Day 1 Activity PDF layout clean');
  assert(act1Text.includes('DESCRIPTION') && act1Text.includes('Step barefoot into monumental water'),
    'Day 1 Activity PDF must display Description');
  assert(
    act1Text.includes('DAYWISE NARRATIVE & OVERVIEW') && act1Text.includes('Day 1 Alpha Narrative'),
    'Day 1 Activity PDF must display Daywise Narrative & Overview for Day 1'
  );
  assert(
    !act1Text.includes('OPERATIONAL OVERVIEW') &&
      !act1Text.includes(SECRET_OP_OVERVIEW_DAY1) &&
      !act1Text.includes('OPERATING PARTNER') &&
      !act1Text.includes('SERVICE PARTNER') &&
      !act1Text.includes(SECRET_PARTNER_DAY1),
    'Day 1 Activity PDF must have ZERO Operational Overview and ZERO Operating/Service Partner'
  );
  assert(
    act1Text.includes('10:30 AM') &&
      act1Text.includes('10:00 AM') &&
      act1Text.includes('CONF-TLP-101') &&
      act1Text.includes('2 Adults, 1 Child') &&
      act1Text.includes('maps.google.com'),
    'Day 1 Activity PDF must retain all operational & passenger details'
  );

  // 3B. Day 3 Long Multi-Page Activity Voucher PDF (missing Description, very long Daywise Narrative)
  const act3Pdf = generateActivityVoucherPDF(act3Voucher, latestBooking, companyProfile);
  const act3Bytes = act3Pdf.toUint8Array();
  fs.writeFileSync(path.join(outDir, 'activity-day3-multipage.pdf'), act3Bytes);
  const act3Text = extractSelectableTextFromPdf(act3Bytes);

  assert(
    act3Pdf.pageCount >= 2 &&
      !act3Pdf.layoutAudit.hasOverlap &&
      !act3Pdf.layoutAudit.hasClipping &&
      act3Pdf.layoutAudit.blankPages.length === 0,
    `Day 3 Long Multi-Page Activity PDF must span >=2 pages cleanly (pages=${act3Pdf.pageCount}, overlap=${act3Pdf.layoutAudit.hasOverlap}, clipping=${act3Pdf.layoutAudit.hasClipping})`
  );
  assert(!act3Text.includes('DESCRIPTION'), 'Day 3 Activity PDF must omit empty Description cleanly');
  assert(
    act3Text.includes('DAYWISE NARRATIVE & OVERVIEW') &&
      act3Text.includes('Arashiyama Bamboo Grove') &&
      act3Text.includes('Extended Day 3 Itinerary Segment 14'),
    'Day 3 Activity PDF must render complete multi-page Day 3 narrative'
  );
  assert(
    !act3Text.includes('Day 1 Alpha Narrative') &&
      !act3Text.includes('OVERALL JOURNEY OVERVIEW') &&
      !act3Text.includes(SECRET_PARTNER_DAY3) &&
      !act3Text.includes('OPERATIONAL OVERVIEW') &&
      !act3Text.includes('OPERATING PARTNER') &&
      !act3Text.includes('SERVICE PARTNER'),
    'Day 3 Activity PDF must NOT leak Day 1 narrative, Journey Narrative, Operational Overview, or Operating Partner'
  );

  // 3C. Complete Booking Voucher PDF (Day 1 + Day 2 missing narrative + Day 3 long narrative)
  const compPdf = generateCompleteVoucherPDF(compVoucher, latestBooking, companyProfile);
  const compBytes = compPdf.toUint8Array();
  fs.writeFileSync(path.join(outDir, 'complete-voucher-multipage.pdf'), compBytes);
  const compText = extractSelectableTextFromPdf(compBytes);

  assert(
    compPdf.pageCount >= 3 &&
      !compPdf.layoutAudit.hasOverlap &&
      !compPdf.layoutAudit.hasClipping &&
      compPdf.layoutAudit.blankPages.length === 0,
    `Complete Voucher PDF must paginate cleanly across >=3 pages (pages=${compPdf.pageCount}, overlap=${compPdf.layoutAudit.hasOverlap}, clipping=${compPdf.layoutAudit.hasClipping}, blank=${compPdf.layoutAudit.blankPages.length})`
  );
  assert(
    compText.includes('Step barefoot into monumental water') &&
      compText.includes('Day 1 Alpha Narrative') &&
      compText.includes('Door-to-door chauffeur transfer') &&
      compText.includes('Arashiyama Bamboo Grove') &&
      compText.includes('Extended Day 3 Itinerary Segment 14') &&
      compText.includes('Toyota Alphard Executive'),
    'Complete Voucher PDF must display each day service Description, correct Daywise Narrative & Overview, and transport details'
  );
  assert(
    !compText.includes('OVERALL JOURNEY OVERVIEW') &&
      !compText.includes('OPERATIONAL OVERVIEW') &&
      !compText.includes(SECRET_OP_OVERVIEW_DAY1) &&
      !compText.includes(SECRET_OP_OVERVIEW_DAY2) &&
      !compText.includes('OPERATING PARTNER') &&
      !compText.includes('SERVICE PARTNER') &&
      !compText.includes(SECRET_PARTNER_DAY1) &&
      !compText.includes(SECRET_PARTNER_DAY2) &&
      !compText.includes(SECRET_PARTNER_DAY3),
    'Complete Voucher PDF must have ZERO Journey Narrative leaks, ZERO Operational Overview, and ZERO Operating Partner'
  );
  console.log(`   PASS: Activity (1p & ${act3Pdf.pageCount}p) and Complete (${compPdf.pageCount}p) PDFs passed content, exclusion & pagination audits.\n`);

  // --------------------------------------------------------------------------
  // TEST 4: Internal Operational Records & Supplier Booking Orders UNTOUCHED
  // --------------------------------------------------------------------------
  console.log('[4/6] Verifying Firestore/BookingItem, Supplier Allocations & Supplier Booking Orders Remain Intact...');
  assert(latestBooking.items[0].serviceOverview === SECRET_OP_OVERVIEW_DAY1, 'BookingItem.serviceOverview preserved');
  assert(latestBooking.items[0].supplierName === SECRET_PARTNER_DAY1, 'BookingItem.supplierName preserved');
  assert(latestBooking.items[1].supplierName === SECRET_PARTNER_DAY2, 'BookingItem 2 supplierName preserved');
  assert(latestBooking.totalAmount === 4800, 'Booking pricing totalAmount preserved untouched');
  assert(
    (compVoucher.supplierAllocationSnapshot || []).some((s: any) => s.supplierName === SECRET_PARTNER_DAY1),
    'Internal supplierAllocationSnapshot retains supplier linkage'
  );

  // Verify internal Supplier Booking Order STILL receives operationalOverview & supplierName!
  const draftOrderRes = buildDraftBookingOrder({
    booking: latestBooking,
    serviceItemIds: ['si-day1-teamlab'],
    user: adminUser
  });
  assert(draftOrderRes.ok && Boolean(draftOrderRes.draft), 'Draft Supplier Booking Order generated cleanly');
  const bookingOrder = draftOrderRes.draft!;
  assert(bookingOrder.supplierName === SECRET_PARTNER_DAY1, 'Supplier Booking Order retains supplierName');
  const orderPdf = generateBookingOrderPDF(bookingOrder, latestBooking, companyProfile);
  const orderText = extractSelectableTextFromPdf(orderPdf.toUint8Array());
  assert(
    orderText.includes(SECRET_PARTNER_DAY1) && orderText.includes(SECRET_OP_OVERVIEW_DAY1),
    'Internal Supplier Booking Order PDF retains Supplier Name and Operational Overview untouched'
  );
  console.log('   PASS: All internal operational records, pricing snapshots & Supplier Booking Orders remain 100% intact.\n');

  // --------------------------------------------------------------------------
  // TEST 5: Fallback Voucher (Detached from Live Booking) Parity Audit
  // --------------------------------------------------------------------------
  console.log('[5/6] Verifying Fallback Detached Voucher Parity (Preview & PDF)...');
  const detachedContent = resolveVoucherServiceDisplayContent(null, null, act1Voucher);
  assert(
    detachedContent.description === c1.description &&
      detachedContent.dayNarrativeOverview === c1.dayNarrativeOverview,
    'Detached voucher preview resolves identical Description & Daywise Narrative & Overview as live booking'
  );
  const detachedPdf = generateActivityVoucherPDF(act1Voucher, null, companyProfile);
  const detachedText = extractSelectableTextFromPdf(detachedPdf.toUint8Array());
  assert(
    detachedText.includes('Step barefoot into monumental water') &&
      detachedText.includes('Day 1 Alpha Narrative') &&
      !detachedText.includes('OPERATIONAL OVERVIEW') &&
      !detachedText.includes('OPERATING PARTNER') &&
      !detachedText.includes(SECRET_PARTNER_DAY1),
    'Detached Activity Voucher PDF matches live PDF content and exclusions'
  );
  console.log('   PASS: Detached voucher preview and PDF parity verified.\n');

  // --------------------------------------------------------------------------
  // TEST 6: Static Structural Audit of Voucher Viewer & All 5 Modal Wrappers
  // --------------------------------------------------------------------------
  console.log('[6/6] Auditing Voucher Viewer Component & All 5 Modal Callers for Scrolling Stability...');
  const viewerSrc = fs.readFileSync(path.resolve('src/components/Bookings/VoucherDocumentView.tsx'), 'utf8');
  assert(!viewerSrc.includes('Operational Overview'), 'VoucherDocumentView must NOT contain Operational Overview');
  assert(!viewerSrc.includes('Operating Partner'), 'VoucherDocumentView must NOT contain Operating Partner');
  assert(viewerSrc.includes('Daywise Narrative &amp; Overview'), 'VoucherDocumentView must render Daywise Narrative & Overview');
  assert(viewerSrc.includes('data-voucher-scroll-viewport="true"'), 'VoucherDocumentView must define dedicated scroll viewport');
  assert(viewerSrc.includes('overscroll-contain') && viewerSrc.includes('[overflow-anchor:none]'), 'VoucherDocumentView must prevent scroll chaining and scroll-anchor jumps');
  assert(viewerSrc.includes('lastScrollTopRef') && viewerSrc.includes('useLayoutEffect'), 'VoucherDocumentView must preserve scroll position across parent re-renders');
  assert(viewerSrc.includes('ZoomIn') && viewerSrc.includes('ZoomOut') && viewerSrc.includes('handleZoomReset'), 'VoucherDocumentView must provide Zoom In/Out/Reset controls');
  assert(viewerSrc.includes('onCloseRef'), 'VoucherPreviewModal must stabilize body scroll lock effect with onCloseRef');

  const callers = [
    'src/components/Bookings/desk/DeskCompleteVoucherSection.tsx',
    'src/components/Bookings/desk/DeskActivityVouchersSection.tsx',
    'src/components/Bookings/desk/DeskServiceItemsSection.tsx',
    'src/components/Bookings/BookingOperationsEngine.tsx',
    'src/components/AdminCMS/LeadDetailDrawer.tsx'
  ];
  for (const callerPath of callers) {
    const src = fs.readFileSync(path.resolve(callerPath), 'utf8');
    assert(src.includes('<VoucherPreviewModal'), `${callerPath} must use stable VoucherPreviewModal`);
    assert(
      !src.includes('flex items-center justify-center p-4 overflow-y-auto">\n          <div className="max-w-4xl'),
      `${callerPath} must NOT wrap VoucherDocumentView in flex items-center + overflow-y-auto`
    );
  }
  console.log('   PASS: VoucherDocumentView and all 5 modal callers verified free of scrolling traps.\n');

  console.log('=== ALL 6 VOUCHER CONTENT & SCROLLING REGRESSION SUITES PASSED ===');
  process.exit(0);
}

run().catch(err => {
  console.error('\nAUDIT FAILED:', err);
  process.exit(1);
});
