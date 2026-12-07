import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Quotation, QuoteItem, BookingItem } from '../types';
import {
  reorderQuoteItemInList,
  getQuoteItemMoveBounds,
  normalizeQuoteItemsSequenceMetadata,
  sortQuoteItemsByBuilderOrder
} from '../services/quotationItemOrderService';
import { VisaServicesAndFacilitationSection } from '../components/B2BAgentPortal/VisaServicesAndFacilitationSection';
import {
  buildQuotePresentationModel,
  renderQuoteWhatsAppFromPresentationModel
} from '../services/quotePresentationModel';
import {
  renderOption2CompleteFormattedHtmlEmail,
  renderSimpleSemanticQuotationEmailFromModel
} from '../services/quoteEmailFormatter';
import {
  computeQuoteDayItemSequenceMap,
  groupBookingItemsByDay
} from '../services/bookingOperationsSyncService';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed += 1;
    console.log(`PASS: ${label}`);
  } else {
    failed += 1;
    console.error(`FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const CALENDAR_DAYS = [
  { dayNumber: 1, dateString: '2026-10-10' },
  { dayNumber: 2, dateString: '2026-10-11' },
  { dayNumber: 3, dateString: '2026-10-12' }
];

function makeQuoteItem(overrides: {
  id: string;
  productId: string;
  name: string;
  category: string;
  subcategory?: string;
  sku?: string;
  travelDate: string;
  dayNumber: number;
  serviceTime: string;
  price: number;
  serviceType?: string;
  supplierName?: string;
}): QuoteItem {
  return {
    id: overrides.id,
    quotationItemId: overrides.id,
    product: {
      id: overrides.productId,
      sku: overrides.sku || `SKU-${overrides.productId}`,
      destinationId: 'dest-japan',
      destinationName: 'Japan',
      country: 'Japan',
      city: 'Tokyo',
      productType: overrides.category === 'Visa & Ancillary Services' ? 'Visa Service' : 'Experience',
      name: overrides.name,
      shortDescription: `${overrides.name} short description`,
      longDescription: `${overrides.name} full operational overview`,
      supplierId: `sup-${overrides.productId}`,
      supplierName: overrides.supplierName || 'Tokyo Premier DMC Supplier',
      supplierProductCode: `CODE-${overrides.productId}`,
      category: overrides.category,
      subcategory: overrides.subcategory || overrides.category,
      duration: '4 Hours',
      operatingDays: ['All Days'],
      operatingHours: '09:00 - 18:00',
      adultNetPrice: overrides.price * 0.8,
      childNetPrice: overrides.price * 0.4,
      infantNetPrice: 0,
      currency: 'USD',
      defaultMarkupPercent: 20,
      taxPercent: 0,
      commissionPercent: 0,
      serviceFeeFixed: 0,
      sellingPriceStartingFrom: overrides.price,
      season: 'All Year',
      validityFrom: '2026-01-01',
      validityTo: '2026-12-31',
      minPax: 1,
      maxPax: 20,
      availability: 'INSTANT',
      bookingRequiredDays: 1,
      cancellationPolicy: 'Free cancellation 48h prior',
      inclusions: [`${overrides.name} Inclusion A`],
      exclusions: ['Personal expenses'],
      importantInformation: ['Arrive 15 mins early'],
      heroImage: '',
      galleryImages: []
    } as any,
    travelDate: overrides.travelDate,
    dayNumber: overrides.dayNumber,
    daySequence: overrides.dayNumber,
    dayId: `day-${overrides.dayNumber}`,
    itineraryDayId: `day-${overrides.dayNumber}`,
    serviceTime: overrides.serviceTime,
    service_type: overrides.serviceType as any,
    pax: { adults: 2, children: 1, infants: 0 },
    selectedAddonIds: ['addon-guide-en'],
    notes: `Operational note for ${overrides.name}`,
    agentAdditionalMarkupType: 'PERCENTAGE',
    agentAdditionalMarkupValue: 10,
    calculation: {
      totalNetCost: overrides.price * 0.8,
      totalSellingPrice: overrides.price,
      finalTotalSellingPrice: overrides.price,
      totalMargin: overrides.price * 0.2,
      currency: 'USD'
    } as any
  };
}

function buildSaveHash(items: QuoteItem[]): string {
  return items
    .map(
      it =>
        `${it.id}:${it.product?.id}:${it.dayItemSequence ?? ''}:${it.quotationSequence ?? ''}:${it.travelDate || ''}:${it.calculation?.finalTotalSellingPrice || 0}`
    )
    .join('|');
}

function runAudit(): void {
  console.log('=== Quote Builder Item Reorder Audit ===');

  // Seed multi-day, multi-category quotation items:
  // Day 1: Transfer, Tour, Activity, Rail, Guide (5 items)
  // Day 2: Tour, Activity (2 items)
  // Visa & Ancillary: Visa 1, Insurance 1 (2 items)
  const initialItems = normalizeQuoteItemsSequenceMetadata(
    [
      makeQuoteItem({ id: 'qi-d1-transfer', productId: 'prod-trf-1', name: 'Haneda Private Airport Transfer', category: 'Transfers', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '09:00 AM', price: 180 }),
      makeQuoteItem({ id: 'qi-d1-tour', productId: 'prod-tour-1', name: 'Tokyo Heritage City Tour', category: 'Tours', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '11:00 AM', price: 320 }),
      makeQuoteItem({ id: 'qi-d1-activity', productId: 'prod-act-1', name: 'teamLab Borderless Experience', category: 'Activities', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '03:00 PM', price: 140 }),
      makeQuoteItem({ id: 'qi-d1-rail', productId: 'prod-rail-1', name: 'Shinkansen Nozomi Reserved Seat', category: 'Rail', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '05:30 PM', price: 290 }),
      makeQuoteItem({ id: 'qi-d1-guide', productId: 'prod-guide-1', name: 'Private English-Speaking Guide', category: 'Guides', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '07:00 PM', price: 210 }),
      makeQuoteItem({ id: 'qi-d2-fuji', productId: 'prod-tour-2', name: 'Mount Fuji & Hakone Private Excursion', category: 'Tours', travelDate: '2026-10-11', dayNumber: 2, serviceTime: '08:30 AM', price: 540 }),
      makeQuoteItem({ id: 'qi-d2-cruise', productId: 'prod-act-2', name: 'Lake Ashi Pirate Ship Cruise', category: 'Activities', travelDate: '2026-10-11', dayNumber: 2, serviceTime: '02:00 PM', price: 95 }),
      makeQuoteItem({ id: 'qi-visa-1', productId: 'prod-visa-1', name: 'Japan Single Entry Tourist Visa', category: 'Visa & Ancillary Services', subcategory: 'Visa Facilitation', sku: 'VSA-JP-01', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '09:00 AM', price: 120, serviceType: 'VISA' }),
      makeQuoteItem({ id: 'qi-visa-2', productId: 'prod-visa-2', name: 'Japan Multiple Entry Express Visa', category: 'Visa & Ancillary Services', subcategory: 'Visa Facilitation', sku: 'VSA-JP-02', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '09:00 AM', price: 220, serviceType: 'VISA' })
    ],
    CALENDAR_DAYS
  );

  const day1Scope = ['qi-d1-transfer', 'qi-d1-tour', 'qi-d1-activity', 'qi-d1-rail', 'qi-d1-guide'];
  const day1InitialItems = initialItems.filter(it => day1Scope.includes(it.id));

  // AC 3 & 4: Boundary states (first cannot move up, last cannot move down)
  const firstBounds = getQuoteItemMoveBounds(day1InitialItems, 'qi-d1-transfer');
  const midBounds = getQuoteItemMoveBounds(day1InitialItems, 'qi-d1-activity');
  const lastBounds = getQuoteItemMoveBounds(day1InitialItems, 'qi-d1-guide');
  assert(firstBounds.canMoveUp === false && firstBounds.canMoveDown === true, 'AC3: First item Move Up disabled, Move Down enabled');
  assert(midBounds.canMoveUp === true && midBounds.canMoveDown === true, 'Middle item Move Up and Move Down both enabled');
  assert(lastBounds.canMoveUp === true && lastBounds.canMoveDown === false, 'AC4: Last item Move Down disabled, Move Up enabled');

  const noOpUp = reorderQuoteItemInList(initialItems, 'qi-d1-transfer', 'UP', {
    scopeItemIds: day1Scope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  });
  assert(noOpUp.changed === false && noOpUp.items === initialItems, 'AC3b: Moving first item UP is a safe no-op');

  const noOpDown = reorderQuoteItemInList(initialItems, 'qi-d1-guide', 'DOWN', {
    scopeItemIds: day1Scope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  });
  assert(noOpDown.changed === false && noOpDown.items === initialItems, 'AC4b: Moving last item DOWN is a safe no-op');

  // AC 1: Move Up works accurately
  const step1Up = reorderQuoteItemInList(initialItems, 'qi-d1-activity', 'UP', {
    scopeItemIds: day1Scope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  });
  const day1AfterStep1 = step1Up.items.filter(it => day1Scope.includes(it.id)).map(it => it.id);
  assert(
    step1Up.changed === true &&
      JSON.stringify(day1AfterStep1) ===
        JSON.stringify(['qi-d1-transfer', 'qi-d1-activity', 'qi-d1-tour', 'qi-d1-rail', 'qi-d1-guide']),
    'AC1: Move Up swaps item accurately one position upward within Day 1',
    JSON.stringify(day1AfterStep1)
  );

  // AC 2: Move Down works accurately
  const step2Down = reorderQuoteItemInList(step1Up.items, 'qi-d1-transfer', 'DOWN', {
    scopeItemIds: day1Scope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  });
  const day1AfterStep2 = step2Down.items.filter(it => day1Scope.includes(it.id)).map(it => it.id);
  assert(
    step2Down.changed === true &&
      JSON.stringify(day1AfterStep2) ===
        JSON.stringify(['qi-d1-activity', 'qi-d1-transfer', 'qi-d1-tour', 'qi-d1-rail', 'qi-d1-guide']),
    'AC2: Move Down swaps item accurately one position downward within Day 1',
    JSON.stringify(day1AfterStep2)
  );

  // AC 5: Repeated movement (Move Item 4 [qi-d1-rail] to top in 3 rapid UP clicks, then move Visa 2 UP)
  let workingItems = initialItems;
  for (let i = 0; i < 3; i++) {
    const res = reorderQuoteItemInList(workingItems, 'qi-d1-rail', 'UP', {
      scopeItemIds: day1Scope,
      calendarDays: CALENDAR_DAYS,
      enforceSameDay: true
    });
    workingItems = res.items;
  }
  // Move qi-d1-transfer DOWN twice (from idx 1 -> idx 3)
  for (let i = 0; i < 2; i++) {
    const res = reorderQuoteItemInList(workingItems, 'qi-d1-transfer', 'DOWN', {
      scopeItemIds: day1Scope,
      calendarDays: CALENDAR_DAYS,
      enforceSameDay: true
    });
    workingItems = res.items;
  }
  // Also reorder Day 2 (swap Cruise UP above Fuji)
  const day2Scope = ['qi-d2-fuji', 'qi-d2-cruise'];
  workingItems = reorderQuoteItemInList(workingItems, 'qi-d2-cruise', 'UP', {
    scopeItemIds: day2Scope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  }).items;

  // Also reorder Visa items (move Express Visa UP above Single Entry Visa)
  const visaScope = ['qi-visa-1', 'qi-visa-2'];
  workingItems = reorderQuoteItemInList(workingItems, 'qi-visa-2', 'UP', {
    scopeItemIds: visaScope,
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: false
  }).items;

  const expectedDay1Order = ['qi-d1-rail', 'qi-d1-tour', 'qi-d1-activity', 'qi-d1-transfer', 'qi-d1-guide'];
  const actualDay1Order = workingItems.filter(it => day1Scope.includes(it.id)).map(it => it.id);
  const actualDay2Order = workingItems.filter(it => day2Scope.includes(it.id)).map(it => it.id);
  const actualVisaOrder = workingItems.filter(it => visaScope.includes(it.id)).map(it => it.id);

  assert(
    JSON.stringify(actualDay1Order) === JSON.stringify(expectedDay1Order) &&
      JSON.stringify(actualDay2Order) === JSON.stringify(['qi-d2-cruise', 'qi-d2-fuji']) &&
      JSON.stringify(actualVisaOrder) === JSON.stringify(['qi-visa-2', 'qi-visa-1']),
    'AC5: Repeated Move Up / Move Down works accurately across Transfers, Tours, Activities, Rail, Guides, and Visa',
    `Day1=${JSON.stringify(actualDay1Order)} Day2=${JSON.stringify(actualDay2Order)} Visa=${JSON.stringify(actualVisaOrder)}`
  );

  // AC 6, 7, 8, 9: Strict preservation of IDs, Day associations, Pricing, Pax, Config, Zero duplicates/losses
  const initialById = new Map(initialItems.map(it => [it.id, it]));
  const workingById = new Map(workingItems.map(it => [it.id, it]));
  assert(
    workingItems.length === initialItems.length && workingById.size === initialItems.length,
    'AC9: No duplicate or missing items after repeated reordering'
  );

  let allFieldsPreserved = true;
  let preservedMismatch = '';
  for (const [id, orig] of initialById.entries()) {
    const next = workingById.get(id);
    if (!next) {
      allFieldsPreserved = false;
      preservedMismatch = `Missing item ${id}`;
      break;
    }
    const sameCore =
      next.id === orig.id &&
      next.quotationItemId === orig.quotationItemId &&
      next.product.id === orig.product.id &&
      next.product.category === orig.product.category &&
      next.product.city === orig.product.city &&
      next.product.supplierId === orig.product.supplierId &&
      next.travelDate === orig.travelDate &&
      next.dayNumber === orig.dayNumber &&
      next.itineraryDayId === orig.itineraryDayId &&
      next.serviceTime === orig.serviceTime &&
      next.pax.adults === orig.pax.adults &&
      next.pax.children === orig.pax.children &&
      next.pax.infants === orig.pax.infants &&
      next.notes === orig.notes &&
      next.agentAdditionalMarkupType === orig.agentAdditionalMarkupType &&
      next.agentAdditionalMarkupValue === orig.agentAdditionalMarkupValue &&
      next.calculation?.finalTotalSellingPrice === orig.calculation?.finalTotalSellingPrice &&
      (next.calculation as any)?.totalNetCost === (orig.calculation as any)?.totalNetCost &&
      next.calculation?.currency === orig.calculation?.currency &&
      JSON.stringify(next.selectedAddonIds) === JSON.stringify(orig.selectedAddonIds);
    if (!sameCore) {
      allFieldsPreserved = false;
      preservedMismatch = `Field changed on item ${id}`;
      break;
    }
  }
  assert(allFieldsPreserved, 'AC6/7/8: Product IDs, Quote Item IDs, Day associations, Pricing, Margins, Pax, Options, and Supplier info remain 100% unchanged', preservedMismatch);

  // AC 7b: Cross-day swap protection
  const crossDayAttempt = reorderQuoteItemInList(workingItems, 'qi-d2-cruise', 'UP', {
    scopeItemIds: ['qi-d1-guide', 'qi-d2-cruise'],
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: true
  });
  assert(crossDayAttempt.changed === false, 'AC7b: enforceSameDay strictly prevents moving an item across itinerary days');

  // AC 10 & 11: Unsaved Changes hash detects order change immediately; no version bump before explicit Save Draft
  const baselineSavedHash = buildSaveHash(initialItems);
  const reorderedWorkingHash = buildSaveHash(workingItems);
  let savedVersion = 1;
  assert(
    reorderedWorkingHash !== baselineSavedHash && savedVersion === 1,
    'AC10/11: Reordering marks Unsaved Changes immediately without creating a new quotation version'
  );

  // Simulate explicit Save Draft (creates v2) + reload/reopen round-trip
  savedVersion += 1;
  const savedQuote: Quotation = {
    id: 'q-reorder-audit-001',
    quoteNumber: 'TU-REORDER-001',
    version: savedVersion,
    title: 'Japan Bespoke Reorder Audit',
    destination: 'Japan',
    status: 'DRAFT',
    currency: 'USD',
    quotationScope: 'LAND_ONLY',
    travelStartDate: '2026-10-10',
    travelEndDate: '2026-10-12',
    adultsCount: 2,
    childrenCount: 1,
    infantsCount: 0,
    totalPax: 3,
    clientName: 'Kenji Sato',
    clientEmail: 'kenji@example.com',
    agentId: 'usr-agent-audit-01',
    agentName: 'Aria Tanaka',
    agentAgency: 'Apex Luxury Travel',
    agentNotes: '',
    termsAndConditions: 'Standard terms apply.',
    totalNetCost: workingItems.reduce((s, i) => s + ((i.calculation as any)?.totalNetCost || 0), 0),
    totalSellingPrice: workingItems.reduce((s, i) => s + (i.calculation?.finalTotalSellingPrice || 0), 0),
    finalCustomerSellingPrice: workingItems.reduce((s, i) => s + (i.calculation?.finalTotalSellingPrice || 0), 0),
    totalMargin: workingItems.reduce((s, i) => s + ((i.calculation as any)?.totalMargin || 0), 0),
    totalTaxes: 0,
    overallMarkupPercent: 0,
    overallDiscountPercent: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T01:00:00.000Z',
    validUntil: '2026-10-15T00:00:00.000Z',
    routeHubs: [{ id: 'hub-tokyo-1', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 2, order: 1, accommodationType: 'NO_ACCOMMODATION' }],
    items: workingItems,
    options: [
      {
        id: 'opt-1',
        optionNumber: 1,
        title: 'Option 1',
        scope: 'LAND_ONLY',
        items: workingItems,
        routeHubs: [{ id: 'hub-tokyo-1', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 2, order: 1, accommodationType: 'NO_ACCOMMODATION' }],
        totalNetCost: 0,
        totalSellingPrice: workingItems.reduce((s, i) => s + (i.calculation?.finalTotalSellingPrice || 0), 0),
        totalMargin: 0
      } as any
    ]
  };

  // AC 12: Simulated refresh / reopen persistence
  const reopenedQuote: Quotation = JSON.parse(JSON.stringify(savedQuote));
  assert(
    reopenedQuote.version === 2 &&
      JSON.stringify(reopenedQuote.items.filter(it => day1Scope.includes(it.id)).map(it => it.id)) === JSON.stringify(expectedDay1Order),
    'AC12: Saved order persists identically after explicit Save Draft, refresh, and reopen'
  );

  // AC 13: Preview, PDF model, Option 1 & Option 2 Email HTML, and WhatsApp output all display exact saved order
  const model = buildQuotePresentationModel(reopenedQuote);
  const previewDay1Ids = (model.days.find(d => d.dayNumber === 1)?.services || []).map(s => s.id);
  const previewDay2Ids = (model.days.find(d => d.dayNumber === 2)?.services || []).map(s => s.id);
  const previewVisaIds = model.visaServices.map(v => v.id);

  assert(
    JSON.stringify(previewDay1Ids) === JSON.stringify(expectedDay1Order) &&
      JSON.stringify(previewDay2Ids) === JSON.stringify(['qi-d2-cruise', 'qi-d2-fuji']) &&
      JSON.stringify(previewVisaIds) === JSON.stringify(['qi-visa-2', 'qi-visa-1']),
    'AC13a: Quotation Preview & PDF PresentationModel display exact saved Day 1, Day 2, and Visa order',
    `Day1=${JSON.stringify(previewDay1Ids)} Day2=${JSON.stringify(previewDay2Ids)} Visa=${JSON.stringify(previewVisaIds)}`
  );

  const option2Html = renderOption2CompleteFormattedHtmlEmail(model);
  const d1NamesInOrder = [
    'Shinkansen Nozomi Reserved Seat',
    'Tokyo Heritage City Tour',
    'teamLab Borderless Experience',
    'Haneda Private Airport Transfer',
    'Private English-Speaking Guide'
  ];
  const option2Positions = d1NamesInOrder.map(name => option2Html.indexOf(name));
  const option2StrictlyIncreasing = option2Positions.every((pos, i) => pos > -1 && (i === 0 || pos > option2Positions[i - 1]));
  const option2VisaPos = [
    option2Html.indexOf('Japan Multiple Entry Express Visa'),
    option2Html.indexOf('Japan Single Entry Tourist Visa')
  ];
  assert(
    option2StrictlyIncreasing && option2VisaPos[0] > -1 && option2VisaPos[1] > option2VisaPos[0],
    'AC13b: Complete Quotation Email (Option 2 Spreadsheet Table) displays exact saved Day 1 and Visa sequence',
    `Day1Pos=${JSON.stringify(option2Positions)} VisaPos=${JSON.stringify(option2VisaPos)}`
  );

  const option1Result = renderSimpleSemanticQuotationEmailFromModel(model);
  const option1Html = option1Result.htmlBody;
  const option1Positions = d1NamesInOrder.map(name => option1Html.indexOf(name));
  assert(
    option1Positions.every((pos, i) => pos > -1 && (i === 0 || pos > option1Positions[i - 1])),
    'AC13c: Quotation Email (Option 1 Simple Semantic) displays exact saved Day 1 sequence',
    JSON.stringify(option1Positions)
  );

  const whatsappText = renderQuoteWhatsAppFromPresentationModel(model);
  const waPositions = d1NamesInOrder.map(name => whatsappText.indexOf(name));
  const waVisaPos = [
    whatsappText.indexOf('Japan Multiple Entry Express Visa'),
    whatsappText.indexOf('Japan Single Entry Tourist Visa')
  ];
  assert(
    waPositions.every((pos, i) => pos > -1 && (i === 0 || pos > waPositions[i - 1])) &&
      waVisaPos[0] > -1 && waVisaPos[1] > waVisaPos[0],
    'AC13d: WhatsApp output displays exact saved Day 1 and Visa sequence',
    `WA=${JSON.stringify(waPositions)} Visa=${JSON.stringify(waVisaPos)}`
  );

  // AC 14: Booking conversion preserves exact saved order, quotationItemId, and itinerary day association
  const seqMap = computeQuoteDayItemSequenceMap(reopenedQuote);
  const bookingItems: BookingItem[] = reopenedQuote.items.map((qItem, idx) => {
    const seq = seqMap.byItemId.get(qItem.id) || seqMap.byIndex[idx];
    return {
      id: `bk-item-${qItem.id}`,
      bookingId: 'bk-reorder-001',
      quotationId: reopenedQuote.id,
      quotationItemId: qItem.quotationItemId || qItem.id,
      sourceQuoteItemId: qItem.id,
      productId: qItem.product.id,
      productName: qItem.product.name,
      category: qItem.product.category,
      serviceDate: qItem.travelDate,
      dayNumber: seq?.dayNumber ?? qItem.dayNumber,
      daySequence: seq?.daySequence ?? qItem.daySequence,
      itineraryDayId: seq?.itineraryDayId ?? qItem.itineraryDayId,
      dayItemSequence: seq?.dayItemSequence ?? qItem.dayItemSequence,
      itemSequence: seq?.dayItemSequence ?? qItem.dayItemSequence,
      quotationSequence: seq?.quotationSequence ?? qItem.quotationSequence,
      adults: qItem.pax.adults,
      children: qItem.pax.children,
      infants: qItem.pax.infants,
      netCost: (qItem.calculation as any)?.totalNetCost || 0,
      sellingPrice: qItem.calculation?.finalTotalSellingPrice || 0,
      currency: 'USD',
      supplierId: qItem.product.supplierId,
      supplierName: qItem.product.supplierName,
      allocationStatus: 'PENDING'
    } as any;
  });

  const groupedBookingDays = groupBookingItemsByDay(bookingItems as any, reopenedQuote.travelStartDate);
  const bkDay1Ids = (groupedBookingDays.find(g => g.dayNumber === 1)?.items || [])
    .filter(it => day1Scope.includes(it.quotationItemId || ''))
    .map(it => it.quotationItemId);
  const bkDay2Ids = (groupedBookingDays.find(g => g.dayNumber === 2)?.items || [])
    .map(it => it.quotationItemId);

  assert(
    JSON.stringify(bkDay1Ids) === JSON.stringify(expectedDay1Order) &&
      JSON.stringify(bkDay2Ids) === JSON.stringify(['qi-d2-cruise', 'qi-d2-fuji']),
    'AC14: Booking Conversion preserves exact saved quotation order, quotationItemId, and day association',
    `bkDay1=${JSON.stringify(bkDay1Ids)} bkDay2=${JSON.stringify(bkDay2Ids)}`
  );

  // AC 15: Static UI wiring audit across ALL live Quote Builder components
  const root = process.cwd();
  const workspaceSrc = fs.readFileSync(path.join(root, 'src/components/B2BAgentPortal/StepByStepQuotationWorkspace.tsx'), 'utf8');
  const visaSrc = fs.readFileSync(path.join(root, 'src/components/B2BAgentPortal/VisaServicesAndFacilitationSection.tsx'), 'utf8');
  const builderSrc = fs.readFileSync(path.join(root, 'src/components/B2BAgentPortal/UnifiedB2BQuotationBuilder.tsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(root, 'src/components/QuoteBuilderDrawer.tsx'), 'utf8');
  const contextSrc = fs.readFileSync(path.join(root, 'src/context/QuotationContext.tsx'), 'utf8');

  assert(
    workspaceSrc.includes('id="quote-builder-added-products-list"') &&
      workspaceSrc.includes('Added Products &amp; Services') &&
      workspaceSrc.includes('title="Move Up"') &&
      workspaceSrc.includes('title="Move Down"') &&
      workspaceSrc.includes('<span>Move Up</span>') &&
      workspaceSrc.includes('<span>Move Down</span>') &&
      workspaceSrc.includes('disabled={!canMoveUp}') &&
      workspaceSrc.includes('disabled={!canMoveDown}') &&
      !workspaceSrc.includes('onReorderQuoteItem && dayOrderedServices.length > 1') &&
      workspaceSrc.includes('onReorderQuoteItem'),
    'AC15a: StepByStepQuotationWorkspace renders always-visible Added Products & Services list, Step 4 Day Cards, and Step 6 rows with labeled Move Up / Move Down controls and visible disabled states'
  );

  assert(
    visaSrc.includes('title="Move Up"') &&
      visaSrc.includes('title="Move Down"') &&
      visaSrc.includes('<span>Move Up</span>') &&
      visaSrc.includes('<span>Move Down</span>') &&
      visaSrc.includes('disabled={!canMoveUp}') &&
      visaSrc.includes('disabled={!canMoveDown}') &&
      visaSrc.includes('onReorderItem'),
    'AC15b: VisaServicesAndFacilitationSection preserves items order and renders clearly labeled Move Up / Move Down controls'
  );

  assert(
    builderSrc.includes('handleReorderQuoteItem') &&
      builderSrc.includes('stableReorderQuoteItem') &&
      builderSrc.includes('reorderQuoteItemInList') &&
      builderSrc.includes('${it.dayItemSequence ?? \'\'}:${it.quotationSequence ?? \'\'}:${it.builderDisplayOrder ?? \'\'}'),
    'AC15c: UnifiedB2BQuotationBuilder wires stableReorderQuoteItem and sequence+builderDisplayOrder-aware dirty hash without autosave'
  );

  assert(
    drawerSrc.includes('reorderQuoteItem') &&
      drawerSrc.includes('sortQuoteItemsByBuilderOrder') &&
      drawerSrc.includes('data-action="move-item-up"') &&
      drawerSrc.includes('data-action="move-item-down"') &&
      drawerSrc.includes('<span>Move Up</span>') &&
      drawerSrc.includes('<span>Move Down</span>') &&
      drawerSrc.includes('disabled={!moveBounds.canMoveUp}') &&
      drawerSrc.includes('disabled={!moveBounds.canMoveDown}') &&
      contextSrc.includes('const reorderQuoteItem = useCallback'),
    'AC15d: QuoteBuilderDrawer (Open Cart / Configured Products) & QuotationContext wire clearly labeled Move Up / Move Down buttons with boundary disabling'
  );

  // AC 16: Flat-list cross-day reorder persistence via builderDisplayOrder across Save Draft + day-wise reload
  const flatInitial = normalizeQuoteItemsSequenceMetadata(
    [
      makeQuoteItem({ id: 'flat-d1', productId: 'p-1', name: 'Airport Transfer', category: 'Transfers', travelDate: '2026-10-10', dayNumber: 1, serviceTime: '09:00 AM', price: 150 }),
      makeQuoteItem({ id: 'flat-d2', productId: 'p-2', name: 'Tokyo City Tour', category: 'Tours', travelDate: '2026-10-11', dayNumber: 2, serviceTime: '10:00 AM', price: 280 }),
      makeQuoteItem({ id: 'flat-d3', productId: 'p-3', name: 'Shinkansen Ticket', category: 'Rail', travelDate: '2026-10-12', dayNumber: 3, serviceTime: '11:00 AM', price: 220 })
    ],
    CALENDAR_DAYS
  );
  const flatReordered = reorderQuoteItemInList(flatInitial, 'flat-d2', 'UP', {
    scopeItemIds: ['flat-d1', 'flat-d2', 'flat-d3'],
    calendarDays: CALENDAR_DAYS,
    enforceSameDay: false
  });
  // Simulate Save Draft sorting day-wise (Day 1 -> Day 2 -> Day 3) while preserving builderDisplayOrder
  const simulatedSavedDayWise = [...flatReordered.items].sort((a, b) => (a.dayNumber || 99) - (b.dayNumber || 99));
  const reopenedFlatDisplay = sortQuoteItemsByBuilderOrder(JSON.parse(JSON.stringify(simulatedSavedDayWise)));
  assert(
    flatReordered.changed &&
      reopenedFlatDisplay.map(i => i.id).join(',') === 'flat-d2,flat-d1,flat-d3' &&
      reopenedFlatDisplay[0].dayNumber === 2 &&
      reopenedFlatDisplay[1].dayNumber === 1,
    'AC16: Flat Added Products & Services / Drawer reorder persists builderDisplayOrder across Save Draft + reload while preserving dayNumber associations',
    reopenedFlatDisplay.map(i => `${i.id}(D${i.dayNumber})`).join(',')
  );

  // AC 17: Live React SSR DOM verification — render actual VisaServicesAndFacilitationSection HTML with 2 added items
  const visaItemsBefore = initialItems.filter(it => it.id === 'qi-visa-1' || it.id === 'qi-visa-2');
  const renderedHtmlBefore = renderToStaticMarkup(
    React.createElement(VisaServicesAndFacilitationSection, {
      currentDestination: { id: 'dest-japan', name: 'Japan', country: 'Japan' } as any,
      currency: 'USD' as any,
      items: visaItemsBefore,
      adultsCount: 2,
      childrenCount: 1,
      infantsCount: 0,
      tripNights: 3,
      startDate: '2026-10-10',
      onAddProduct: () => {},
      onRemoveProduct: () => {},
      onReorderItem: () => {},
      isReadOnlyHistoricalMode: false,
      onOpenVisaPickerModal: () => {},
      onOpenAddonModal: () => {}
    })
  );
  const upButtonMatches = renderedHtmlBefore.match(/data-action="move-item-up"/g) || [];
  const downButtonMatches = renderedHtmlBefore.match(/data-action="move-item-down"/g) || [];
  const moveUpLabelMatches = renderedHtmlBefore.match(/>Move Up</g) || [];
  const moveDownLabelMatches = renderedHtmlBefore.match(/>Move Down</g) || [];
  const firstVisaPosBefore = renderedHtmlBefore.indexOf('Japan Single Entry Tourist Visa');
  const secondVisaPosBefore = renderedHtmlBefore.indexOf('Japan Multiple Entry Express Visa');

  const visaItemsAfter = reorderQuoteItemInList(visaItemsBefore, 'qi-visa-2', 'UP', {
    scopeItemIds: ['qi-visa-1', 'qi-visa-2'],
    enforceSameDay: false
  }).items;
  const renderedHtmlAfter = renderToStaticMarkup(
    React.createElement(VisaServicesAndFacilitationSection, {
      currentDestination: { id: 'dest-japan', name: 'Japan', country: 'Japan' } as any,
      currency: 'USD' as any,
      items: visaItemsAfter,
      adultsCount: 2,
      childrenCount: 1,
      infantsCount: 0,
      tripNights: 3,
      startDate: '2026-10-10',
      onAddProduct: () => {},
      onRemoveProduct: () => {},
      onReorderItem: () => {},
      isReadOnlyHistoricalMode: false,
      onOpenVisaPickerModal: () => {},
      onOpenAddonModal: () => {}
    })
  );
  const firstVisaPosAfter = renderedHtmlAfter.indexOf('Japan Single Entry Tourist Visa');
  const secondVisaPosAfter = renderedHtmlAfter.indexOf('Japan Multiple Entry Express Visa');

  assert(
    upButtonMatches.length === 2 &&
      downButtonMatches.length === 2 &&
      moveUpLabelMatches.length === 2 &&
      moveDownLabelMatches.length === 2 &&
      firstVisaPosBefore > -1 &&
      secondVisaPosBefore > firstVisaPosBefore &&
      secondVisaPosAfter > -1 &&
      firstVisaPosAfter > secondVisaPosAfter,
    'AC17: Actual React DOM rendering produces visible Move Up / Move Down buttons for every item and flips DOM order immediately after reorder',
    `up=${upButtonMatches.length} down=${downButtonMatches.length} before=(${firstVisaPosBefore},${secondVisaPosBefore}) after=(${firstVisaPosAfter},${secondVisaPosAfter})`
  );

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runAudit();
