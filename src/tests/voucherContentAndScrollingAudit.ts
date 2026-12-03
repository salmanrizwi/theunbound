/**
 * ============================================================================
 * VOUCHER DAY-LEVEL NARRATIVE, CONTENT & SCROLLING ACCEPTANCE AUDIT SUITE
 * ============================================================================
 * Verifies every requirement end-to-end across real Booking records,
 * real VoucherDocumentView React Preview HTML, and real jsPDF PDFs:
 *
 *  1. Source Non-Duplication:
 *     - Quotation-to-booking conversion stores Daywise Narrative & Overview ONCE
 *       on Booking.itineraryDays (keyed by itineraryDayId), NEVER copied onto
 *       every individual Booking Service Item.
 *     - Voucher snapshots store itineraryDaysSnapshot once per unique itineraryDayId
 *       and NEVER duplicate dayNarrativeOverview onto every activity item.
 *     - Legacy service items with stale/duplicated dayNarrativeOverview defer to
 *       the authoritative booking.itineraryDays record without mutating historical data.
 *
 *  2. Full Acceptance Scenarios (Preview HTML AND Downloaded PDF — Exact Parity):
 *     - Day 1 – Tokyo (itin-day-tokyo-1): 3 activities -> Day 1 narrative appears ONCE,
 *       each of the 3 activities displays ONLY its own Description underneath.
 *     - Day 2 – Tokyo (itin-day-tokyo-2): 1 activity in SAME destination (Tokyo) ->
 *       distinct parent day section via itineraryDayId, Day 2 narrative appears ONCE.
 *     - Day 3 – Osaka (itin-day-osaka-3): 2 activities -> Day 3 narrative appears ONCE,
 *       each of the 2 activities displays ONLY its own Description underneath.
 *     - Day 4 – Kyoto (itin-day-kyoto-4): 1 activity with NO narrative -> Daywise Narrative
 *       section cleanly omitted (ZERO Journey Narrative or other day's narrative fallback).
 *     - Day 5 – Hakone (itin-day-hakone-5): 1 activity with LONG narrative spanning
 *       multiple PDF pages -> appears ONCE, clean pagination, zero overlap/clipping/blanks.
 *
 *  3. Content Exclusions & Internal Preservation:
 *     - Operational Overview and Operating Partner / Service Partner completely excluded
 *       from voucher snapshots, Preview HTML, and Activity / Grouped / Complete PDFs.
 *     - Preserved untouched on BookingItems, Supplier Allocations, and Supplier Booking Orders.
 *
 *  4. Detached Fallback Voucher Parity & Viewer Scrolling Stability across all 5 callers.
 */

import fs from 'node:fs';
import path from 'node:path';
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
  buildBookingItemFromQuoteItem,
  extractAuthoritativeItineraryDays,
  groupBookingItemsByDay,
  hydrateBookingServiceItem,
  resolveVoucherServiceDisplayContent
} from '../services/bookingOperationsSyncService';
import {
  generateActivityVoucherPDF,
  generateBookingOrderPDF,
  generateCompleteVoucherPDF
} from '../services/bookingDocumentPdfService';
import { buildDraftBookingOrder } from '../services/bookingOrderEngine';
import { VoucherDocumentView } from '../components/Bookings/VoucherDocumentView';
import { Booking, CentralCompanyProfile, Quotation, User } from '../types';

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
  console.log('=== VOUCHER DAY-LEVEL NARRATIVE, CONTENT & SCROLLING ACCEPTANCE AUDIT ===\n');
  const db = AppDatabase.getInstance();

  const JOURNEY_OVERALL_NARRATIVE =
    'OVERALL JOURNEY OVERVIEW DO NOT LEAK: 5-Day Grand Japan Expedition across Tokyo, Osaka, Kyoto, and Hakone.';
  const SECRET_OP_OVERVIEW_D1 =
    'INTERNAL OPS OVERVIEW DAY 1: Dispatch local coordinator 45 minutes early at Shibuya desk.';
  const SECRET_PARTNER_D1 = 'Kanto Secret Ground Partner LLC';
  const SECRET_PARTNER_D3 = 'Kansai Confidential DMC KK';

  const DAY1_TOKYO_NARRATIVE_MARKER = 'DAY1-TOKYO-UNIQUE-NARRATIVE-MARKER';
  const DAY2_TOKYO_NARRATIVE_MARKER = 'DAY2-TOKYO-SECOND-DAY-SAME-CITY-MARKER';
  const DAY3_OSAKA_NARRATIVE_MARKER = 'DAY3-OSAKA-UNIQUE-NARRATIVE-MARKER';
  const DAY5_HAKONE_START_MARKER = 'DAY5-HAKONE-MULTIPAGE-START-MARKER';
  const DAY5_HAKONE_END_MARKER = 'DAY5-HAKONE-MULTIPAGE-END-MARKER-SEGMENT-18';
  const STALE_LEGACY_DUPLICATE_TEXT = 'STALE-LEGACY-COPIED-ITEM-NARRATIVE-MUST-NOT-OVERRIDE';

  const LONG_MULTI_PAGE_DAY5_NARRATIVE = [
    `${DAY5_HAKONE_START_MARKER}: Depart central Kyoto by Shinkansen toward Odawara and ascend into the volcanic highlands of Hakone National Park.`,
    'Glide across Lake Ashi aboard a private sightseeing vessel with unobstructed views of Mount Fuji and the vermilion Hakone Shrine torii gate.',
    ...Array.from(
      { length: 18 },
      (_, i) =>
        `Extended Hakone Heritage Chapter ${i + 1}: Detailed mountain caldera geology, Edo-period Tokaido cedar avenue walking guidance, ryokan kaiseki dining etiquette, and private onsen thermal spring instructions.`
    ),
    `${DAY5_HAKONE_END_MARKER}: Evening kaiseki welcome dinner served in-suite at your Gora mountain ryokan.`
  ].join('\n\n');

  // --------------------------------------------------------------------------
  // TEST 1: Prevent Duplication at the Source (Quotation -> Booking Conversion)
  // --------------------------------------------------------------------------
  console.log('[1/7] Verifying Source Non-Duplication during Quotation-to-Booking Conversion...');
  const sampleQuote: Quotation = {
    id: 'qt-day-level-src-001',
    quoteNumber: 'QT-2026-DAYLVL',
    destination: 'Japan',
    currency: 'USD',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-14',
    itineraryOverview: JOURNEY_OVERALL_NARRATIVE,
    itineraryDays: [
      {
        itineraryDayId: 'itin-day-tokyo-1',
        dayId: 'itin-day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-10',
        hubName: 'Tokyo',
        destinationName: 'Japan',
        theme: 'Shibuya & Waterfront',
        narrativeOverview: `${DAY1_TOKYO_NARRATIVE_MARKER}: Explore Tokyo's neon avenues and waterfront digital art pavilions.`
      },
      {
        itineraryDayId: 'itin-day-tokyo-2',
        dayId: 'itin-day-tokyo-2',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-11',
        hubName: 'Tokyo',
        destinationName: 'Japan',
        theme: 'Asakusa & Ginza',
        narrativeOverview: `${DAY2_TOKYO_NARRATIVE_MARKER}: Discover Edo heritage in Asakusa and bespoke culinary ateliers in Ginza.`
      }
    ],
    items: [
      {
        id: 'qi-tok-1',
        productId: 'prod-gokart',
        product: { id: 'prod-gokart', name: 'Shibuya Go-Kart Experience', category: 'Activities', description: 'Guided evening street kart circuit across Shibuya Crossing.' } as any,
        travelDate: '2026-10-10',
        dayNumber: 1,
        dayId: 'itin-day-tokyo-1',
        itineraryDayId: 'itin-day-tokyo-1',
        pax: { adults: 2, children: 0, infants: 0 }
      } as any,
      {
        id: 'qi-tok-2',
        productId: 'prod-citytour',
        product: { id: 'prod-citytour', name: 'Tokyo City Tour', category: 'Private Tours', description: 'Private cultural drive covering Meiji Shrine, Harajuku, and Imperial East Gardens.' } as any,
        travelDate: '2026-10-10',
        dayNumber: 1,
        dayId: 'itin-day-tokyo-1',
        itineraryDayId: 'itin-day-tokyo-1',
        pax: { adults: 2, children: 0, infants: 0 }
      } as any,
      {
        id: 'qi-tok-3',
        productId: 'prod-teamlab',
        product: { id: 'prod-teamlab', name: 'TeamLab Planets', category: 'Activities', description: 'Barefoot sensory immersion through Toyosu water and crystal installations.' } as any,
        travelDate: '2026-10-10',
        dayNumber: 1,
        dayId: 'itin-day-tokyo-1',
        itineraryDayId: 'itin-day-tokyo-1',
        pax: { adults: 2, children: 0, infants: 0 }
      } as any
    ]
  } as unknown as Quotation;

  const extractedDays = extractAuthoritativeItineraryDays(sampleQuote);
  assert(
    extractedDays.length === 2 &&
      extractedDays[0].itineraryDayId === 'itin-day-tokyo-1' &&
      Boolean(extractedDays[0].narrativeOverview?.includes(DAY1_TOKYO_NARRATIVE_MARKER)) &&
      extractedDays[1].itineraryDayId === 'itin-day-tokyo-2' &&
      Boolean(extractedDays[1].narrativeOverview?.includes(DAY2_TOKYO_NARRATIVE_MARKER)),
    'extractAuthoritativeItineraryDays must store each day narrative once at the Itinerary Day level keyed by itineraryDayId'
  );

  const builtFromQuote = sampleQuote.items.map(qi =>
    buildBookingItemFromQuoteItem({
      item: qi,
      quote: sampleQuote,
      finalSellingPrice: 400,
      netCost: 280
    })
  );
  assert(
    builtFromQuote.every(
      bi =>
        bi.itineraryDayId === 'itin-day-tokyo-1' &&
        bi.dayNarrativeOverview === undefined &&
        bi.quotationNarrativeOverview === undefined
    ),
    'buildBookingItemFromQuoteItem must reference parent itineraryDayId and NEVER copy dayNarrativeOverview onto every activity item'
  );
  console.log('   PASS: Quotation-to-booking conversion stores narratives at day level only with zero per-activity duplication.\n');

  // --------------------------------------------------------------------------
  // TEST 2: Build Full 5-Day Multi-Scenario Booking (All 6 Acceptance Scenarios)
  // --------------------------------------------------------------------------
  console.log('[2/7] Building 5-Day Multi-Scenario Booking (3-act day, same-dest Day 2, 2-act Osaka day, empty Kyoto day, multi-page Hakone day)...');
  const booking: Booking = {
    id: 'bk-voucher-daylevel-acceptance-001',
    bookingReference: 'TUB-2026-DAYLVL',
    status: 'CONFIRMED',
    currency: 'USD',
    totalAmount: 9600,
    finalCustomerSellingPrice: 9600,
    destination: 'Japan',
    destinationName: 'Japan',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-14',
    itineraryOverview: JOURNEY_OVERALL_NARRATIVE,
    bookingNarrative: JOURNEY_OVERALL_NARRATIVE,
    itineraryDays: [
      {
        itineraryDayId: 'itin-day-tokyo-1',
        dayId: 'itin-day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        date: '2026-10-10',
        hubName: 'Tokyo',
        destinationName: 'Japan',
        theme: 'Shibuya & Waterfront',
        narrativeOverview: `<p>${DAY1_TOKYO_NARRATIVE_MARKER}: Immerse in Tokyo&rsquo;s modern creative districts from Shibuya to Toyosu.</p><ul><li>Private transfers between venues</li><li>Evening waterfront promenade</li></ul>`
      },
      {
        // Second day in the SAME destination (Tokyo) with distinct itineraryDayId and distinct narrative
        itineraryDayId: 'itin-day-tokyo-2',
        dayId: 'itin-day-tokyo-2',
        dayNumber: 2,
        daySequence: 2,
        date: '2026-10-11',
        hubName: 'Tokyo',
        destinationName: 'Japan',
        theme: 'Asakusa & Imperial Edo',
        narrativeOverview: `${DAY2_TOKYO_NARRATIVE_MARKER}: Experience traditional Edo Tokyo starting at Senso-ji Temple and concluding in Ginza.`
      },
      {
        itineraryDayId: 'itin-day-osaka-3',
        dayId: 'itin-day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        date: '2026-10-12',
        hubName: 'Osaka',
        destinationName: 'Japan',
        theme: 'Castle & Culinary Streetlife',
        narrativeOverview: `${DAY3_OSAKA_NARRATIVE_MARKER}: Travel west to Osaka for feudal castle history and Dotonbori's celebrated evening street cuisine.`
      },
      {
        // Day with NO narrative — must cleanly omit Daywise Narrative & Overview section
        itineraryDayId: 'itin-day-kyoto-4',
        dayId: 'itin-day-kyoto-4',
        dayNumber: 4,
        daySequence: 4,
        date: '2026-10-13',
        hubName: 'Kyoto',
        destinationName: 'Japan',
        theme: 'Free Leisure Day',
        narrativeOverview: '',
        overview: ''
      },
      {
        // Long narrative spanning multiple PDF pages
        itineraryDayId: 'itin-day-hakone-5',
        dayId: 'itin-day-hakone-5',
        dayNumber: 5,
        daySequence: 5,
        date: '2026-10-14',
        hubName: 'Hakone',
        destinationName: 'Japan',
        theme: 'Mount Fuji & Thermal Springs',
        narrativeOverview: LONG_MULTI_PAGE_DAY5_NARRATIVE
      }
    ],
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
      // --- DAY 1 – TOKYO (3 activities; #1 also has a legacy copied stale narrative to prove authoritative day record wins without mutating history) ---
      {
        id: 'si-d1-gokart',
        productId: 'prod-gokart',
        productName: 'Shibuya Go-Kart Experience',
        category: 'Activities',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-tokyo-1',
        dayId: 'itin-day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 1,
        serviceDate: '2026-10-10',
        travelDate: '2026-10-10',
        ticketDate: '2026-10-10',
        ticketEntryTime: '09:30 AM',
        reportingTime: '09:00 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D1-1: Guided street kart ride across Shibuya Crossing with safety briefing and costume selection.',
        dayNarrativeOverview: STALE_LEGACY_DUPLICATE_TEXT,
        serviceOverview: SECRET_OP_OVERVIEW_D1,
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_D1,
        supplierConfirmationRef: 'CONF-D1-GK',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Shibuya West Garage Desk',
        address: '2-10-12 Dogenzaka, Shibuya, Tokyo',
        googleMapsUrl: 'https://maps.google.com/?q=Shibuya+Crossing',
        inclusions: ['Street kart rental', 'Helmet & fuel'],
        exclusions: ['International Driving Permit fee'],
        importantInstructions: 'Carry original passport and valid International Driving Permit.',
        sellingPrice: 900,
        totalPrice: 900,
        netPrice: 650,
        currency: 'USD'
      } as any,
      {
        id: 'si-d1-citytour',
        productId: 'prod-citytour',
        productName: 'Tokyo City Tour',
        category: 'Private Tours',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-tokyo-1',
        dayId: 'itin-day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 2,
        serviceDate: '2026-10-10',
        travelDate: '2026-10-10',
        startTime: '01:00 PM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D1-2: Private guided exploration of Meiji Jingu Forest, Omotesando, and Imperial Palace Gardens.',
        serviceOverview: SECRET_OP_OVERVIEW_D1,
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_D1,
        supplierConfirmationRef: 'CONF-D1-CT',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Hotel Main Lobby',
        inclusions: ['Licensed English-speaking guide'],
        sellingPrice: 1100,
        totalPrice: 1100,
        netPrice: 800,
        currency: 'USD'
      } as any,
      {
        id: 'si-d1-teamlab',
        productId: 'prod-teamlab',
        productName: 'TeamLab Planets',
        category: 'Activities',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-tokyo-1',
        dayId: 'itin-day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        dayItemSequence: 3,
        serviceDate: '2026-10-10',
        travelDate: '2026-10-10',
        ticketDate: '2026-10-10',
        ticketEntryTime: '05:30 PM',
        reportingTime: '05:00 PM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D1-3: Barefoot immersive digital art walk through water and floating orchid installations in Toyosu.',
        serviceOverview: SECRET_OP_OVERVIEW_D1,
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_D1,
        supplierConfirmationRef: 'CONF-D1-TL',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Toyosu Main Entrance Gate A',
        sellingPrice: 800,
        totalPrice: 800,
        netPrice: 550,
        currency: 'USD'
      } as any,

      // --- DAY 2 – TOKYO (1 activity, SAME destination as Day 1, distinct itineraryDayId) ---
      {
        id: 'si-d2-asakusa',
        productId: 'prod-asakusa',
        productName: 'Asakusa & Senso-ji Private Heritage Walk',
        category: 'Private Tours',
        destination: 'Japan',
        hub: 'Tokyo',
        itineraryDayId: 'itin-day-tokyo-2',
        dayId: 'itin-day-tokyo-2',
        dayNumber: 2,
        daySequence: 2,
        dayItemSequence: 1,
        serviceDate: '2026-10-11',
        travelDate: '2026-10-11',
        startTime: '10:00 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D2-1: Curated morning walk through Kaminarimon Gate, Nakamise Street, and tea ceremony pavilion.',
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_D1,
        supplierConfirmationRef: 'CONF-D2-AS',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Kaminarimon Lantern Gate',
        sellingPrice: 1200,
        totalPrice: 1200,
        netPrice: 850,
        currency: 'USD'
      } as any,

      // --- DAY 3 – OSAKA (2 activities) ---
      {
        id: 'si-d3-castle',
        productId: 'prod-osaka-castle',
        productName: 'Osaka Castle Tour',
        category: 'Activities',
        destination: 'Japan',
        hub: 'Osaka',
        itineraryDayId: 'itin-day-osaka-3',
        dayId: 'itin-day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        dayItemSequence: 1,
        serviceDate: '2026-10-12',
        travelDate: '2026-10-12',
        ticketEntryTime: '10:30 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D3-1: Priority entry to Osaka Castle Main Keep museum and Nishinomaru panoramic gardens.',
        supplierId: 'sup-kansai-03',
        supplierName: SECRET_PARTNER_D3,
        supplierConfirmationRef: 'CONF-D3-OC',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Otemon Castle Gate',
        sellingPrice: 1000,
        totalPrice: 1000,
        netPrice: 700,
        currency: 'USD'
      } as any,
      {
        id: 'si-d3-dotonbori',
        productId: 'prod-dotonbori',
        productName: 'Dotonbori Food Walk',
        category: 'Activities',
        destination: 'Japan',
        hub: 'Osaka',
        itineraryDayId: 'itin-day-osaka-3',
        dayId: 'itin-day-osaka-3',
        dayNumber: 3,
        daySequence: 3,
        dayItemSequence: 2,
        serviceDate: '2026-10-12',
        travelDate: '2026-10-12',
        startTime: '06:00 PM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D3-2: Guided five-stop culinary walk sampling takoyaki, kushikatsu, and Hozenji alley izakayas.',
        supplierId: 'sup-kansai-03',
        supplierName: SECRET_PARTNER_D3,
        supplierConfirmationRef: 'CONF-D3-DF',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Ebisubashi Bridge North Side',
        sellingPrice: 1100,
        totalPrice: 1100,
        netPrice: 780,
        currency: 'USD'
      } as any,

      // --- DAY 4 – KYOTO (1 activity, NO Daywise Narrative; also carries a legacy Journey-leak item field to prove strict omission) ---
      {
        id: 'si-d4-kyoto-transfer',
        productId: 'prod-kyoto-trf',
        productName: 'Kyoto Private Station Transfer',
        category: 'Transfers',
        destination: 'Japan',
        hub: 'Kyoto',
        itineraryDayId: 'itin-day-kyoto-4',
        dayId: 'itin-day-kyoto-4',
        dayNumber: 4,
        daySequence: 4,
        dayItemSequence: 1,
        serviceDate: '2026-10-13',
        travelDate: '2026-10-13',
        pickupTime: '09:00 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D4-1: Executive Toyota Alphard private transfer between Kyoto Station and Higashiyama hotel.',
        dayNarrativeOverview: JOURNEY_OVERALL_NARRATIVE,
        vehicleType: 'Toyota Alphard Executive',
        vehicleSeaterCapacity: 6,
        vehicleCount: 1,
        pickupLocation: 'Kyoto Station Hachijo Exit',
        dropoffLocation: 'Park Hyatt Kyoto',
        supplierId: 'sup-kansai-03',
        supplierName: SECRET_PARTNER_D3,
        supplierConfirmationRef: 'CONF-D4-TR',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        sellingPrice: 1500,
        totalPrice: 1500,
        netPrice: 1050,
        currency: 'USD'
      } as any,

      // --- DAY 5 – HAKONE (1 activity, LONG multi-page narrative) ---
      {
        id: 'si-d5-hakone',
        productId: 'prod-hakone-lake',
        productName: 'Hakone Lake Ashi & Ropeway Private Excursion',
        category: 'Private Tours',
        destination: 'Japan',
        hub: 'Hakone',
        itineraryDayId: 'itin-day-hakone-5',
        dayId: 'itin-day-hakone-5',
        dayNumber: 5,
        daySequence: 5,
        dayItemSequence: 1,
        serviceDate: '2026-10-14',
        travelDate: '2026-10-14',
        startTime: '09:30 AM',
        timeZone: 'JST',
        adults: 2,
        children: 1,
        infants: 0,
        totalPax: 3,
        serviceDescription: 'ACTIVITY-DESC-D5-1: Private ropeway ascent over Owakudani valley and scenic cruise across Lake Ashi.',
        supplierId: 'sup-kanto-01',
        supplierName: SECRET_PARTNER_D1,
        supplierConfirmationRef: 'CONF-D5-HK',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        supplierAllocationStatus: 'Supplier Confirmed',
        operationalStatus: 'Confirmed',
        meetingPoint: 'Odawara Station West Plaza',
        sellingPrice: 2000,
        totalPrice: 2000,
        netPrice: 1450,
        currency: 'USD'
      } as any
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Booking;

  db.saveBooking(booking, adminUser);

  // Verify authoritative grouping by itineraryDayId directly
  const hydratedAll = booking.items.map(it => hydrateBookingServiceItem(it, booking));
  const dayGroups = groupBookingItemsByDay(hydratedAll, booking.travelStartDate, booking);
  assert(dayGroups.length === 5, `Expected 5 distinct itinerary day groups (got ${dayGroups.length})`);
  assert(dayGroups[0].itineraryDayId === 'itin-day-tokyo-1' && dayGroups[0].items.length === 3, 'Day 1 Tokyo must group all 3 activities under itin-day-tokyo-1');
  assert(dayGroups[1].itineraryDayId === 'itin-day-tokyo-2' && dayGroups[1].items.length === 1, 'Day 2 Tokyo must remain a separate group under itin-day-tokyo-2 despite same destination Tokyo');
  assert(dayGroups[2].itineraryDayId === 'itin-day-osaka-3' && dayGroups[2].items.length === 2, 'Day 3 Osaka must group 2 activities under itin-day-osaka-3');
  assert(dayGroups[3].itineraryDayId === 'itin-day-kyoto-4' && dayGroups[3].dayNarrativeOverview === '', 'Day 4 Kyoto must have empty dayNarrativeOverview (no Journey or other-day fallback)');
  assert(
    dayGroups[0].dayNarrativeOverview.includes(DAY1_TOKYO_NARRATIVE_MARKER) &&
      !dayGroups[0].dayNarrativeOverview.includes(STALE_LEGACY_DUPLICATE_TEXT),
    'Authoritative booking.itineraryDays record must win over stale legacy copied item text'
  );
  console.log('   PASS: Authoritative itineraryDayId grouping verified across all 5 days (including two separate Tokyo days).\n');

  // --------------------------------------------------------------------------
  // TEST 3: Voucher Snapshot Generation — Day-Level itineraryDaysSnapshot Only
  // --------------------------------------------------------------------------
  console.log('[3/7] Generating Complete, Combined-Grouped & Single Activity Vouchers and Auditing Snapshots...');
  const compRes = db.generateBookingVoucher(booking.id, adminUser, true);
  const groupedRes = db.generateActivityVouchersGrouped(booking.id, 'combined', undefined, adminUser, true);
  const act1Res = db.generateActivityVoucher(booking.id, 'si-d1-gokart', adminUser, true);
  const act5Res = db.generateActivityVoucher(booking.id, 'si-d5-hakone', adminUser, true);

  assert(compRes.success && Boolean(compRes.voucher), 'Complete Booking Voucher generated');
  assert(groupedRes.success && groupedRes.vouchers.length === 1, 'Combined Activity Voucher generated');
  assert(act1Res.success && Boolean(act1Res.voucher), 'Day 1 Single Activity Voucher generated');
  assert(act5Res.success && Boolean(act5Res.voucher), 'Day 5 Single Activity Voucher generated');

  const compVoucher = compRes.voucher!;
  const groupedVoucher = groupedRes.vouchers[0];
  const act1Voucher = act1Res.voucher!;
  const act5Voucher = act5Res.voucher!;

  // Verify ZERO per-activity dayNarrativeOverview duplication in snapshots
  assert(
    (compVoucher.itineraryDaysSnapshot || []).length === 5,
    `Complete voucher must store exactly 5 unique day-level entries in itineraryDaysSnapshot (got ${(compVoucher.itineraryDaysSnapshot || []).length})`
  );
  assert(
    (compVoucher.serviceItemsSnapshot || []).every(
      (snap: any) =>
        snap.dayNarrativeOverview === undefined &&
        snap.serviceOverview === undefined &&
        snap.supplierName === undefined
    ),
    'Complete voucher serviceItemsSnapshot must NOT duplicate dayNarrativeOverview or include serviceOverview / supplierName'
  );
  assert(
    (groupedVoucher.serviceItemsSnapshot || []).every(
      (snap: any) =>
        snap.dayNarrativeOverview === undefined &&
        snap.serviceOverview === undefined &&
        snap.supplierName === undefined
    ),
    'Grouped voucher serviceItemsSnapshot must NOT duplicate dayNarrativeOverview or include serviceOverview / supplierName'
  );
  assert(
    (act1Voucher.itineraryDaysSnapshot || []).length === 1 &&
      act1Voucher.itineraryDaysSnapshot![0].itineraryDayId === 'itin-day-tokyo-1' &&
      (act1Voucher.serviceItemsSnapshot || []).every((snap: any) => snap.dayNarrativeOverview === undefined) &&
      !act1Voucher.supplierName &&
      !act1Voucher.serviceOverview,
    'Single Activity Voucher must store day narrative once on itineraryDaysSnapshot and exclude serviceOverview & supplierName'
  );
  console.log('   PASS: All voucher snapshots store day narratives once on itineraryDaysSnapshot with zero per-activity duplication.\n');

  // --------------------------------------------------------------------------
  // TEST 4: Complete Booking Voucher — Real Preview HTML vs Real PDF Exact Parity
  // --------------------------------------------------------------------------
  console.log('[4/7] Auditing Complete Booking Voucher Preview HTML vs Downloaded PDF (Exact Occurrence Counts)...');
  const latestBooking = db.getBookingById(booking.id, adminUser)!;
  const outDir = '/tmp/theunbound-voucher-daylevel-audit';
  fs.mkdirSync(outDir, { recursive: true });

  const compPreviewHtml = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, {
      voucher: compVoucher,
      booking: latestBooking,
      isModal: false
    })
  );
  const compPdf = generateCompleteVoucherPDF(compVoucher, latestBooking, companyProfile);
  const compBytes = compPdf.toUint8Array();
  fs.writeFileSync(path.join(outDir, 'complete-voucher-daylevel.pdf'), compBytes);
  const compPdfText = extractSelectableTextFromPdf(compBytes);

  // Verify clean multi-page pagination
  assert(
    compPdf.pageCount >= 3 &&
      !compPdf.layoutAudit.hasOverlap &&
      !compPdf.layoutAudit.hasClipping &&
      compPdf.layoutAudit.blankPages.length === 0,
    `Complete Voucher PDF must paginate cleanly across >=3 pages (pages=${compPdf.pageCount}, overlap=${compPdf.layoutAudit.hasOverlap}, clipping=${compPdf.layoutAudit.hasClipping}, blanks=${compPdf.layoutAudit.blankPages.length})`
  );

  // Assert EXACTLY ONCE occurrence of each day's narrative in BOTH Preview HTML and PDF!
  const dayAssertions = [
    { label: 'Day 1 Tokyo (3 activities)', marker: DAY1_TOKYO_NARRATIVE_MARKER, expected: 1 },
    { label: 'Day 2 Tokyo (1 activity, same dest)', marker: DAY2_TOKYO_NARRATIVE_MARKER, expected: 1 },
    { label: 'Day 3 Osaka (2 activities)', marker: DAY3_OSAKA_NARRATIVE_MARKER, expected: 1 },
    { label: 'Day 5 Hakone start (multi-page)', marker: DAY5_HAKONE_START_MARKER, expected: 1 },
    { label: 'Day 5 Hakone end (multi-page)', marker: DAY5_HAKONE_END_MARKER, expected: 1 }
  ];
  for (const check of dayAssertions) {
    const htmlCount = countOccurrences(compPreviewHtml, check.marker);
    const pdfCount = countOccurrences(compPdfText, check.marker);
    assert(
      htmlCount === check.expected,
      `Preview HTML: ${check.label} narrative must appear ${check.expected} time(s), got ${htmlCount}`
    );
    assert(
      pdfCount === check.expected,
      `Downloaded PDF: ${check.label} narrative must appear ${check.expected} time(s), got ${pdfCount}`
    );
  }

  // Total "Daywise Narrative & Overview" blocks must be EXACTLY 4 (Days 1, 2, 3, 5; Day 4 omitted!)
  const htmlDayNarrHeadingCount = countOccurrences(compPreviewHtml, 'Daywise Narrative &amp; Overview');
  const pdfDayNarrHeadingCount = countOccurrences(compPdfText, 'DAYWISE NARRATIVE & OVERVIEW');
  assert(
    htmlDayNarrHeadingCount === 4,
    `Preview HTML must render exactly 4 Daywise Narrative & Overview blocks (Day 4 omitted), got ${htmlDayNarrHeadingCount}`
  );
  assert(
    pdfDayNarrHeadingCount === 4,
    `Downloaded PDF must render exactly 4 Daywise Narrative & Overview blocks (Day 4 omitted), got ${pdfDayNarrHeadingCount}`
  );

  // Every single one of the 8 activities' unique Descriptions must appear EXACTLY ONCE in both Preview & PDF
  const activityDescMarkers = [
    'ACTIVITY-DESC-D1-1',
    'ACTIVITY-DESC-D1-2',
    'ACTIVITY-DESC-D1-3',
    'ACTIVITY-DESC-D2-1',
    'ACTIVITY-DESC-D3-1',
    'ACTIVITY-DESC-D3-2',
    'ACTIVITY-DESC-D4-1',
    'ACTIVITY-DESC-D5-1'
  ];
  for (const descMarker of activityDescMarkers) {
    assert(
      countOccurrences(compPreviewHtml, descMarker) === 1,
      `Preview HTML must show ${descMarker} exactly once`
    );
    assert(
      countOccurrences(compPdfText, descMarker) === 1,
      `Downloaded PDF must show ${descMarker} exactly once`
    );
  }

  // Verify Day 1 narrative appears BEFORE all 3 Day 1 activities in both Preview & PDF
  const pdfD1NarrPos = compPdfText.indexOf(DAY1_TOKYO_NARRATIVE_MARKER);
  const pdfD1Act1Pos = compPdfText.indexOf('ACTIVITY-DESC-D1-1');
  const pdfD1Act2Pos = compPdfText.indexOf('ACTIVITY-DESC-D1-2');
  const pdfD1Act3Pos = compPdfText.indexOf('ACTIVITY-DESC-D1-3');
  assert(
    pdfD1NarrPos > -1 && pdfD1NarrPos < pdfD1Act1Pos && pdfD1Act1Pos < pdfD1Act2Pos && pdfD1Act2Pos < pdfD1Act3Pos,
    'PDF must render Day 1 Narrative ONCE at parent Day 1 level before Activities 1, 2, and 3'
  );

  // Verify ZERO forbidden fields, ZERO stale legacy copies, ZERO Journey Narrative leaks
  const forbiddenTokens = [
    'Operational Overview',
    'OPERATIONAL OVERVIEW',
    'Operating Partner',
    'OPERATING PARTNER',
    'Service Partner',
    'SERVICE PARTNER',
    SECRET_OP_OVERVIEW_D1,
    SECRET_PARTNER_D1,
    SECRET_PARTNER_D3,
    JOURNEY_OVERALL_NARRATIVE,
    STALE_LEGACY_DUPLICATE_TEXT
  ];
  for (const forbidden of forbiddenTokens) {
    assert(!compPreviewHtml.includes(forbidden), `Preview HTML must NOT contain "${forbidden}"`);
    assert(!compPdfText.includes(forbidden), `Downloaded PDF must NOT contain "${forbidden}"`);
  }
  console.log(`   PASS: Complete Voucher Preview HTML & ${compPdf.pageCount}-page PDF achieved 100% parity (4 day narratives once each, 8 activity descriptions once each, Day 4 omitted, zero leaks).\n`);

  // --------------------------------------------------------------------------
  // TEST 5: Grouped Activity Voucher & Single Activity Voucher (Live & Detached)
  // --------------------------------------------------------------------------
  console.log('[5/7] Auditing Grouped Combined Voucher & Single Activity Vouchers (Live & Detached)...');
  const groupedPreviewHtml = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, {
      voucher: groupedVoucher,
      booking: latestBooking,
      isModal: false
    })
  );
  const groupedPdf = generateActivityVoucherPDF(groupedVoucher, latestBooking, companyProfile);
  const groupedPdfText = extractSelectableTextFromPdf(groupedPdf.toUint8Array());

  // Grouped voucher contains all 7 non-transfer activities across Days 1 (3), 2 (1), 3 (2), 5 (1)
  assert(
    countOccurrences(groupedPreviewHtml, DAY1_TOKYO_NARRATIVE_MARKER) === 1 &&
      countOccurrences(groupedPdfText, DAY1_TOKYO_NARRATIVE_MARKER) === 1,
    'Grouped Activity Voucher Preview & PDF must show Day 1 Tokyo narrative ONCE across 3 activities'
  );
  assert(
    countOccurrences(groupedPreviewHtml, DAY2_TOKYO_NARRATIVE_MARKER) === 1 &&
      countOccurrences(groupedPdfText, DAY2_TOKYO_NARRATIVE_MARKER) === 1,
    'Grouped Activity Voucher Preview & PDF must show Day 2 Tokyo narrative ONCE separately from Day 1'
  );
  assert(
    countOccurrences(groupedPreviewHtml, DAY3_OSAKA_NARRATIVE_MARKER) === 1 &&
      countOccurrences(groupedPdfText, DAY3_OSAKA_NARRATIVE_MARKER) === 1,
    'Grouped Activity Voucher Preview & PDF must show Day 3 Osaka narrative ONCE across 2 activities'
  );
  assert(
    countOccurrences(groupedPreviewHtml, 'ACTIVITY-DESC-D1-1') === 1 &&
      countOccurrences(groupedPreviewHtml, 'ACTIVITY-DESC-D1-2') === 1 &&
      countOccurrences(groupedPreviewHtml, 'ACTIVITY-DESC-D1-3') === 1 &&
      countOccurrences(groupedPdfText, 'ACTIVITY-DESC-D1-1') === 1 &&
      countOccurrences(groupedPdfText, 'ACTIVITY-DESC-D1-2') === 1 &&
      countOccurrences(groupedPdfText, 'ACTIVITY-DESC-D1-3') === 1,
    'Grouped Activity Voucher must show each activity Description once underneath its parent day'
  );

  // Detached Single Activity Voucher (no live booking passed -> reads voucher.itineraryDaysSnapshot)
  const detachedAct1PreviewHtml = renderToStaticMarkup(
    React.createElement(VoucherDocumentView, {
      voucher: act1Voucher,
      booking: null,
      isModal: false
    })
  );
  const detachedAct1Pdf = generateActivityVoucherPDF(act1Voucher, null, companyProfile);
  const detachedAct1Text = extractSelectableTextFromPdf(detachedAct1Pdf.toUint8Array());
  const detachedResolved = resolveVoucherServiceDisplayContent(null, null, act1Voucher);
  assert(
    detachedResolved.dayNarrativeOverview.includes(DAY1_TOKYO_NARRATIVE_MARKER) &&
      countOccurrences(detachedAct1PreviewHtml, DAY1_TOKYO_NARRATIVE_MARKER) === 1 &&
      countOccurrences(detachedAct1Text, DAY1_TOKYO_NARRATIVE_MARKER) === 1 &&
      countOccurrences(detachedAct1PreviewHtml, 'ACTIVITY-DESC-D1-1') === 1 &&
      countOccurrences(detachedAct1Text, 'ACTIVITY-DESC-D1-1') === 1 &&
      !detachedAct1Text.includes(SECRET_PARTNER_D1) &&
      !detachedAct1Text.includes(SECRET_OP_OVERVIEW_D1),
    'Detached Single Activity Voucher Preview & PDF must resolve identical Day 1 narrative (once at day level) and Description'
  );

  // Single Activity Multi-Page Voucher (Day 5 Hakone)
  const act5Pdf = generateActivityVoucherPDF(act5Voucher, latestBooking, companyProfile);
  const act5PdfText = extractSelectableTextFromPdf(act5Pdf.toUint8Array());
  assert(
    act5Pdf.pageCount >= 2 &&
      !act5Pdf.layoutAudit.hasOverlap &&
      !act5Pdf.layoutAudit.hasClipping &&
      act5Pdf.layoutAudit.blankPages.length === 0 &&
      countOccurrences(act5PdfText, DAY5_HAKONE_START_MARKER) === 1 &&
      countOccurrences(act5PdfText, DAY5_HAKONE_END_MARKER) === 1 &&
      countOccurrences(act5PdfText, 'ACTIVITY-DESC-D5-1') === 1,
    `Day 5 Long Multi-Page Single Activity Voucher must span >=2 pages cleanly (pages=${act5Pdf.pageCount})`
  );
  console.log('   PASS: Grouped, Single, Detached, and Multi-Page Activity Vouchers verified with Preview-PDF parity.\n');

  // --------------------------------------------------------------------------
  // TEST 6: Historical Records, Pricing & Supplier Booking Orders Untouched
  // --------------------------------------------------------------------------
  console.log('[6/7] Verifying Historical Booking Items, Pricing & Supplier Booking Orders Remain Intact...');
  assert(latestBooking.items[0].serviceOverview === SECRET_OP_OVERVIEW_D1, 'BookingItem.serviceOverview preserved');
  assert(latestBooking.items[0].supplierName === SECRET_PARTNER_D1, 'BookingItem.supplierName preserved');
  assert(
    latestBooking.items[0].dayNarrativeOverview === STALE_LEGACY_DUPLICATE_TEXT,
    'Historical BookingItem legacy field must NOT be deleted or mutated on disk'
  );
  assert(latestBooking.totalAmount === 9600, 'Booking pricing totalAmount preserved untouched');
  assert(
    (compVoucher.supplierAllocationSnapshot || []).some((s: any) => s.supplierName === SECRET_PARTNER_D1),
    'Internal supplierAllocationSnapshot retains supplier linkage'
  );

  const draftOrderRes = buildDraftBookingOrder({
    booking: latestBooking,
    serviceItemIds: ['si-d1-gokart'],
    user: adminUser
  });
  assert(draftOrderRes.ok && Boolean(draftOrderRes.draft), 'Draft Supplier Booking Order generated cleanly');
  const orderPdf = generateBookingOrderPDF(draftOrderRes.draft!, latestBooking, companyProfile);
  const orderText = extractSelectableTextFromPdf(orderPdf.toUint8Array());
  assert(
    orderText.includes(SECRET_PARTNER_D1) &&
      orderText.includes(SECRET_OP_OVERVIEW_D1) &&
      orderText.includes(DAY1_TOKYO_NARRATIVE_MARKER),
    'Internal Supplier Booking Order PDF retains Supplier Name, Operational Overview, and Day 1 Narrative untouched'
  );
  console.log('   PASS: Historical booking items, pricing snapshots & Supplier Booking Orders remain 100% intact.\n');

  // --------------------------------------------------------------------------
  // TEST 7: Static Audit of Viewer Scrolling & All 5 Modal Callers
  // --------------------------------------------------------------------------
  console.log('[7/7] Auditing Voucher Viewer Scrolling Architecture & All 5 Modal Callers...');
  const viewerSrc = fs.readFileSync(path.resolve('src/components/Bookings/VoucherDocumentView.tsx'), 'utf8');
  assert(!viewerSrc.includes('Operational Overview'), 'VoucherDocumentView must NOT contain Operational Overview');
  assert(!viewerSrc.includes('Operating Partner'), 'VoucherDocumentView must NOT contain Operating Partner');
  assert(viewerSrc.includes('data-day-narrative-block="true"'), 'VoucherDocumentView must render Daywise Narrative at parent day block');
  assert(viewerSrc.includes('data-voucher-scroll-viewport="true"'), 'VoucherDocumentView must define dedicated scroll viewport');
  assert(viewerSrc.includes('overscroll-contain') && viewerSrc.includes('[overflow-anchor:none]'), 'VoucherDocumentView must prevent scroll chaining and scroll-anchor jumps');
  assert(viewerSrc.includes('lastScrollTopRef') && viewerSrc.includes('useLayoutEffect'), 'VoucherDocumentView must preserve scroll position across re-renders');
  assert(viewerSrc.includes('ZoomIn') && viewerSrc.includes('ZoomOut') && viewerSrc.includes('handleZoomReset'), 'VoucherDocumentView must provide zoom controls');
  assert(viewerSrc.includes('onCloseRef'), 'VoucherPreviewModal must stabilize body scroll lock effect');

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
  }
  console.log('   PASS: VoucherDocumentView and all 5 modal callers verified free of scrolling traps.\n');

  console.log('=== ALL 7 DAY-LEVEL VOUCHER ACCEPTANCE & SCROLLING SUITES PASSED ===');
  process.exit(0);
}

run().catch(err => {
  console.error('\nAUDIT FAILED:', err);
  process.exit(1);
});
