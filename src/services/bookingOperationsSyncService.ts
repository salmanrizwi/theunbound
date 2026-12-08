import {
  Booking,
  BookingDayNarrativeAuditRecord,
  BookingInvoice,
  BookingItem,
  CurrencyCode,
  Hotel,
  ItineraryDayMetadata,
  Product,
  Quotation,
  QuoteItem,
  ServiceItemConfirmationStatus,
  ServiceItemItineraryChangeRecord,
  SupplierAllocationStatus,
  User
} from '../types';
import {
  getLatestBookingPricingSnapshot,
  resolveAuthoritativeBookingFinancials,
  roundMoney
} from './bookingManualDiscountEngine';
import {
  CanonicalCategoryId,
  resolveAuthoritativeCategory,
  resolveAuthoritativeItemSequence,
  resolveServiceItemFinancials,
  roundCurrency,
  sortItemsByQuotationSequence
} from './supplierAllocationEngine';
import { resolveStrictProductCategory } from './productCategorySyncService';
import {
  hasBookingOperationsPermission,
  isInternalStaff
} from './permissionEngine';
import {
  convertPlainTextToSemanticHtml,
  isHtmlContent,
  sanitizeRichText
} from '../utils/richTextFormatter';

// ============================================================================
// AUTHORITATIVE BOOKING OPERATIONS SYNCHRONISATION & VALIDATION ENGINE
// Single Source of Truth for:
//   - Service Items <-> Supplier Allocation
//   - Activity Vouchers
//   - Complete Booking Vouchers
//   - Proforma Invoices (Final Booking Amount Only)
// ============================================================================

export type CanonicalAllocationStatus =
  | 'Pending Allocation'
  | 'Supplier Selected'
  | 'Sent to Supplier'
  | 'Awaiting Supplier Confirmation'
  | 'Supplier Confirmed'
  | 'Amendment Required'
  | 'Rejected by Supplier'
  | 'Cancelled'
  | 'Completed';

export const CANONICAL_ALLOCATION_STATUSES: CanonicalAllocationStatus[] = [
  'Pending Allocation',
  'Supplier Selected',
  'Sent to Supplier',
  'Awaiting Supplier Confirmation',
  'Supplier Confirmed',
  'Amendment Required',
  'Rejected by Supplier',
  'Cancelled',
  'Completed'
];

export interface HydratedBookingServiceItem extends BookingItem {
  // Resolved operational convenience fields (strictly authoritative, never fabricated)
  resolvedDescription: string;
  resolvedNarrative: string;
  resolvedOverview: string;
  resolvedDayNumber?: number;
  resolvedDaySequence?: number;
  resolvedDayItemSequence?: number;
  resolvedDayId?: string;
  resolvedItineraryDayId?: string;
  resolvedDayTheme?: string;
  resolvedQuotationId?: string;
  resolvedQuotationVersionId?: string;
  resolvedQuotationItemId?: string;
  resolvedDayNarrativeOverview: string;
  resolvedDayNarrativeHtml?: string;
  resolvedQuotationNarrativeOverview: string;
  narrativeReviewRequired?: boolean;
  narrativeReviewReason?: string;
  resolvedTicketTierId?: string;
  resolvedTicketTierName?: string;
  resolvedTicketTierDescription?: string;
  resolvedSelectedOptionsSummary?: string;
  resolvedCategoryId: CanonicalCategoryId;
  resolvedCategoryLabel: string;
  resolvedProductCategoryEnum?: string;
  categoryDriftDetected?: boolean;
  liveProductCategory?: string;
  categoryReviewRequired?: boolean;
  categoryReviewReason?: string;
  resolvedQuotationSequence?: number;
  resolvedNetPrice: number;
  resolvedNetCurrency: CurrencyCode;
  resolvedOriginalNetPrice?: number;
  resolvedOriginalNetCurrency?: CurrencyCode;
  resolvedSellingPrice: number;
  resolvedMarginAmount: number;
  resolvedMarginPercent: number | null;
  resolvedHasNetPrice: boolean;
  resolvedIsLegacyMissingNet: boolean;
  resolvedInclusions: string[];
  resolvedExclusions: string[];
  resolvedServiceDate: string;
  resolvedStartTime: string;
  resolvedEndTime: string;
  resolvedReportingTime: string;
  resolvedTicketDate: string;
  resolvedTicketEntryTime: string;
  resolvedPickupDate: string;
  resolvedPickupTime: string;
  resolvedReturnTime: string;
  resolvedTimeZone: string;
  resolvedMeetingPoint: string;
  resolvedAddress: string;
  resolvedGoogleMapsUrl: string;
  resolvedPickupLocation: string;
  resolvedDropoffLocation: string;
  resolvedImportantInstructions: string;
  resolvedPassengerBreakdown: string;
  resolvedCanonicalAllocationStatus: CanonicalAllocationStatus;
  isTransportService: boolean;
  isTicketedActivity: boolean;
  isAccommodationService: boolean;
  isConfirmedForVoucher: boolean;
  passengerValidationMismatch?: string;
}

export interface ServiceAmendmentDetectionResult {
  requiresReconfirmation: boolean;
  changedFields: string[];
  reason: string;
  affectsVouchers: boolean;
}

export interface VoucherCompletenessValidation {
  isReady: boolean;
  confirmedItems: HydratedBookingServiceItem[];
  pendingItems: HydratedBookingServiceItem[];
  cancelledItems: HydratedBookingServiceItem[];
  errors: string[];
  warnings: string[];
  itemDiagnostics: {
    itemId: string;
    productName: string;
    serviceDate: string;
    isConfirmed: boolean;
    missingFields: string[];
  }[];
}

export interface ChronologicalDayGroup {
  dayKey: string; // Authoritative itineraryDayId first, then day-{dayNumber}, then YYYY-MM-DD, then 'UNSCHEDULED'
  itineraryDayId?: string;
  dayNumber: number | null;
  daySequence?: number;
  date?: string;
  destinationName?: string;
  hubName?: string;
  dayTheme?: string;
  dayTitleLabel: string; // e.g. "Day 1 – Tokyo" or "UNSCHEDULED DATE"
  displayDateLabel: string;
  /** Authoritative Daywise Narrative & Overview resolved ONCE at the Itinerary Day level (never repeated per activity) */
  dayNarrativeOverview: string;
  /** Sanitized rich-text HTML for Daywise Narrative & Overview when formatted with rich text */
  dayNarrativeHtml?: string;
  items: HydratedBookingServiceItem[];
}

export interface AuthoritativeProformaFinancials {
  finalBookingAmount: number;
  originalBookingAmount: number;
  adminManualDiscountTotal: number;
  currency: CurrencyCode;
  amountPaid: number;
  balanceDue: number;
  creditBalance: number;
  isOverpaid: boolean;
  paymentStatus: Booking['paymentStatus'];
  sourcePricingSnapshotId: string;
  sourcePricingSnapshotVersion: number;
  // Underlying financial components preserved internally (NEVER rendered separately on Proforma PDF)
  internalUnderlyingTaxTotal: number;
  internalUnderlyingServiceFeeTotal: number;
  internalUnderlyingDiscountTotal: number;
  internalUnderlyingSubtotal: number;
}

export interface ProformaInvoiceFreshness {
  isOutdated: boolean;
  isSupersededByNewerVersion: boolean;
  statusLabel: 'CURRENT' | 'OUTDATED_PRICING' | 'SUPERSEDED';
  reason?: string;
  invoiceSnapshotId: string;
  invoiceSnapshotVersion: number;
  latestSnapshotId: string;
  latestSnapshotVersion: number;
  invoiceAmount: number;
  latestBookingAmount: number;
}

// ----------------------------------------------------------------------------
// 1. CATEGORY CLASSIFIERS
// ----------------------------------------------------------------------------

const TRANSPORT_KEYWORDS = [
  'transfer',
  'transport',
  'chauffeur',
  'airport',
  'charter',
  'car',
  'van',
  'coach',
  'bus',
  'limousine',
  'taxi',
  'pickup',
  'drop-off',
  'dropoff',
  'shuttle',
  'vehicle',
  'driver'
];

const TICKET_ACTIVITY_KEYWORDS = [
  'ticket',
  'attraction',
  'theme park',
  'museum',
  'observatory',
  'entry',
  'pass',
  'show',
  'experience',
  'activity',
  'excursion',
  'tour',
  'sightseeing',
  'cruise',
  'ferry',
  'rail',
  'train',
  'shinkansen',
  'teamlab',
  'disney',
  'universal',
  'aquarium',
  'cable car',
  'skytree'
];

const ACCOMMODATION_KEYWORDS = [
  'hotel',
  'resort',
  'villa',
  'ryokan',
  'accommodation',
  'stay',
  'room',
  'lodging',
  'apartment'
];

export function isTransportServiceCategory(item: Partial<BookingItem>): boolean {
  const itemAny = item as any;
  if (
    (Array.isArray(itemAny.fleetAllocations) && itemAny.fleetAllocations.length > 0) ||
    (Array.isArray(itemAny.fleetSnapshot?.selectedVehicles) && itemAny.fleetSnapshot.selectedVehicles.length > 0) ||
    (Array.isArray(itemAny.configuration_snapshot?.fleetAllocations) && itemAny.configuration_snapshot.fleetAllocations.length > 0)
  ) {
    return true;
  }

  const cat = String(item.category || '').toLowerCase();
  const type = String(item.service_type || item.productType || item.itemType || '').toLowerCase();
  const name = String(item.productName || item.title || '').toLowerCase();
  const supType = String(item.supplierType || '').toLowerCase();

  if (supType === 'transport') return true;
  if (cat.includes('private tour') || type.includes('private_tour')) return true;
  if (item.serviceTransferDetails && (item.serviceTransferDetails.vehicleType || item.serviceTransferDetails.pickupPoint)) {
    return true;
  }
  const combined = `${cat} ${type} ${name}`;
  // Exclude guided walking/museum ticket activities unless explicitly transport/transfer/chauffeur/charter
  if (TRANSPORT_KEYWORDS.some(kw => cat.includes(kw) || type.includes(kw))) {
    return true;
  }
  if (
    (name.includes('transfer') || name.includes('chauffeur') || name.includes('private car') || name.includes('airport pickup') || name.includes('airport drop')) &&
    !cat.includes('hotel') &&
    !cat.includes('visa')
  ) {
    return true;
  }
  return Boolean(item.vehicleType && (combined.includes('transfer') || combined.includes('transport') || combined.includes('chauffeur') || combined.includes('charter') || combined.includes('tour')));
}

export function isAccommodationServiceCategory(item: Partial<BookingItem>): boolean {
  if (item.isHotel || item.hotelId || item.serviceHotelDetails) return true;
  const combined = `${item.category || ''} ${item.service_type || ''} ${item.productType || ''} ${item.itemType || ''}`.toLowerCase();
  return ACCOMMODATION_KEYWORDS.some(kw => combined.includes(kw));
}

export function isTicketedActivityCategory(item: Partial<BookingItem>): boolean {
  if (isAccommodationServiceCategory(item)) return false;
  if (item.ticketDate || item.ticketEntryTime) return true;
  const cat = String(item.category || '').toLowerCase();
  const type = String(item.service_type || item.productType || item.itemType || '').toLowerCase();
  const name = String(item.productName || item.title || '').toLowerCase();
  const supType = String(item.supplierType || '').toLowerCase();

  if (supType === 'activity' || supType === 'ticket_partner' || supType === 'guide') return true;
  if (cat.includes('visa') || cat.includes('flight') || cat.includes('insurance')) return false;
  const combined = `${cat} ${type} ${name}`;
  return TICKET_ACTIVITY_KEYWORDS.some(kw => combined.includes(kw));
}

// ----------------------------------------------------------------------------
// 2. SAFE URL & TEXT HELPERS (NO FABRICATION)
// ----------------------------------------------------------------------------

export function sanitizeVerifiedGoogleMapsUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const host = parsed.hostname.toLowerCase();
    const isGoogleMaps =
      host === 'maps.google.com' ||
      host.endsWith('.google.com') ||
      host === 'goo.gl' ||
      host === 'maps.app.goo.gl' ||
      host === 'g.page';
    return isGoogleMaps ? trimmed : '';
  } catch {
    return '';
  }
}

export function cleanStringList(input: unknown): string[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input
      .map(v => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean);
  }
  if (typeof input === 'string') {
    return input
      .split(/\r?\n|•|;/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  return [];
}

function firstNonEmpty(...values: (string | undefined | null)[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

// ----------------------------------------------------------------------------
// 3. CANONICAL SUPPLIER ALLOCATION STATUS MAPPING (9 UNIFIED STATUSES)
// ----------------------------------------------------------------------------

export function resolveCanonicalAllocationStatus(item: Partial<BookingItem>): CanonicalAllocationStatus {
  if (item.isCancelled || item.operationalStatus === 'Cancelled' || item.supplierConfirmationStatus === 'Cancelled' || item.supplierStatus === 'CANCELLED' || item.supplierAllocationStatus === 'Cancelled' || item.supplierAllocationStatus === 'Supplier Cancelled') {
    return 'Cancelled';
  }
  if (item.operationalStatus === 'Completed' || item.supplierConfirmationStatus === 'Completed' || item.supplierAllocationStatus === 'Completed' || item.workflowStage === 'COMPLETED') {
    return 'Completed';
  }
  if (
    item.supplierConfirmationStatus === 'Amendment Required' ||
    item.supplierConfirmationStatus === 'Supplier Reconfirmation Required' ||
    item.supplierConfirmationStatus === 'Reconfirmation Required' ||
    item.supplierAllocationStatus === 'Amendment Required' ||
    item.supplierAllocationStatus === 'Supplier Reconfirmation Required' ||
    item.supplierStatus === 'AMENDMENT_REQUESTED' ||
    item.operationalStatus === 'Supplier Reconfirmation Required'
  ) {
    return 'Amendment Required';
  }
  if (
    item.supplierStatus === 'REJECTED_BY_SUPPLIER' ||
    item.supplierConfirmationStatus === 'Rejected by Supplier' ||
    item.supplierAllocationStatus === 'Rejected by Supplier'
  ) {
    return 'Rejected by Supplier';
  }
  if (
    item.supplierConfirmationStatus === 'Confirmed' ||
    item.supplierStatus === 'CONFIRMED_BY_SUPPLIER' ||
    item.supplierAllocationStatus === 'Supplier Confirmed' ||
    item.operationalStatus === 'Confirmed'
  ) {
    return 'Supplier Confirmed';
  }
  if (
    item.supplierStatus === 'WAITING_FOR_SUPPLIER' ||
    item.supplierConfirmationStatus === 'Awaiting Supplier Confirmation' ||
    item.supplierConfirmationStatus === 'Confirmation Pending' ||
    item.supplierAllocationStatus === 'Awaiting Supplier Confirmation'
  ) {
    return 'Awaiting Supplier Confirmation';
  }
  if (
    item.supplierStatus === 'SENT_TO_SUPPLIER' ||
    item.supplierConfirmationStatus === 'Confirmation Requested' ||
    item.supplierAllocationStatus === 'Sent to Supplier'
  ) {
    return 'Sent to Supplier';
  }
  if (
    item.supplierId ||
    item.supplierName ||
    item.supplierAllocationStatus === 'Supplier Selected' ||
    item.supplierAllocationStatus === 'Allocated'
  ) {
    return 'Supplier Selected';
  }
  return 'Pending Allocation';
}

export function mapCanonicalAllocationStatusToItemFields(
  status: CanonicalAllocationStatus
): {
  supplierAllocationStatus: SupplierAllocationStatus;
  supplierConfirmationStatus: ServiceItemConfirmationStatus;
  supplierStatus: BookingItem['supplierStatus'];
  operationalStatus: BookingItem['operationalStatus'];
} {
  switch (status) {
    case 'Pending Allocation':
      return {
        supplierAllocationStatus: 'Pending Allocation',
        supplierConfirmationStatus: 'Supplier Not Allocated',
        supplierStatus: 'PENDING_DISPATCH',
        operationalStatus: 'Supplier Not Allocated'
      };
    case 'Supplier Selected':
      return {
        supplierAllocationStatus: 'Supplier Selected',
        supplierConfirmationStatus: 'Not Confirmed',
        supplierStatus: 'PENDING_DISPATCH',
        operationalStatus: 'Processing'
      };
    case 'Sent to Supplier':
      return {
        supplierAllocationStatus: 'Sent to Supplier',
        supplierConfirmationStatus: 'Confirmation Requested',
        supplierStatus: 'SENT_TO_SUPPLIER',
        operationalStatus: 'Confirmation Pending'
      };
    case 'Awaiting Supplier Confirmation':
      return {
        supplierAllocationStatus: 'Awaiting Supplier Confirmation',
        supplierConfirmationStatus: 'Confirmation Pending',
        supplierStatus: 'WAITING_FOR_SUPPLIER',
        operationalStatus: 'Confirmation Pending'
      };
    case 'Supplier Confirmed':
      return {
        supplierAllocationStatus: 'Supplier Confirmed',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        operationalStatus: 'Confirmed'
      };
    case 'Amendment Required':
      return {
        supplierAllocationStatus: 'Amendment Required',
        supplierConfirmationStatus: 'Supplier Reconfirmation Required',
        supplierStatus: 'AMENDMENT_REQUESTED',
        operationalStatus: 'Supplier Reconfirmation Required'
      };
    case 'Rejected by Supplier':
      return {
        supplierAllocationStatus: 'Rejected by Supplier',
        supplierConfirmationStatus: 'Rejected by Supplier',
        supplierStatus: 'REJECTED_BY_SUPPLIER',
        operationalStatus: 'Processing'
      };
    case 'Cancelled':
      return {
        supplierAllocationStatus: 'Cancelled',
        supplierConfirmationStatus: 'Cancelled',
        supplierStatus: 'CANCELLED',
        operationalStatus: 'Cancelled'
      };
    case 'Completed':
      return {
        supplierAllocationStatus: 'Completed',
        supplierConfirmationStatus: 'Confirmed',
        supplierStatus: 'CONFIRMED_BY_SUPPLIER',
        operationalStatus: 'Completed'
      };
  }
}

// ----------------------------------------------------------------------------
// 4. AUTHORITATIVE SERVICE ITEM HYDRATOR (SINGLE SOURCE OF TRUTH)
// ----------------------------------------------------------------------------

export function formatPassengerBreakdown(adults: number, children: number, infants: number): string {
  const parts: string[] = [];
  if (adults > 0) parts.push(`${adults} Adult${adults === 1 ? '' : 's'}`);
  if (children > 0) parts.push(`${children} Child${children === 1 ? '' : 'ren'}`);
  if (infants > 0) parts.push(`${infants} Infant${infants === 1 ? '' : 's'}`);
  if (parts.length === 0) return 'Passenger count not specified';
  return parts.join(', ');
}

/**
 * Converts optional rich HTML or plain text into clean, readable multi-paragraph text
 * preserving line breaks and bullet lists while safely stripping raw HTML tags.
 */
export function formatRichContentForDisplay(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw;
  if (/<[a-z][\s\S]*>/i.test(text)) {
    // Preserve ordered list numbering (1., 2., 3.) cleanly before converting unordered <li> to "- "
    text = text.replace(/<\s*ol[^>]*>([\s\S]*?)<\/\s*ol\s*>/gi, (_match, inner: string) => {
      let idx = 0;
      const numbered = inner.replace(/<\s*li[^>]*>([\s\S]*?)<\/\s*li\s*>/gi, (_m, itemBody: string) => {
        idx += 1;
        return `\n${idx}. ${itemBody.trim()}`;
      });
      return `\n${numbered}\n`;
    });
    text = text
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/\s*(p|div|h1|h2|h3|h4|h5|h6|tr)\s*>/gi, '\n\n')
      .replace(/<\s*li[^>]*>/gi, '\n- ')
      .replace(/<\/\s*li\s*>/gi, '')
      .replace(/<\/\s*(ul|ol)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '');
  }
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&mdash;/gi, ' — ')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '...')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

export function hydrateBookingServiceItem(
  item: BookingItem,
  booking?: Booking | null,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null
): HydratedBookingServiceItem {
  const cfg = (item.configuration_snapshot || {}) as Record<string, any>;
  const contentSnap = (item.contentSnapshot || {}) as Record<string, any>;
  const bookingTravelers = (booking as any)?.travelers || (
    booking?.customer && (booking.customer.totalAdults !== undefined || booking.customer.totalChildren !== undefined)
      ? {
          adults: booking.customer.totalAdults || 0,
          children: booking.customer.totalChildren || 0,
          infants: booking.customer.totalInfants || 0
        }
      : undefined
  );

  // Authoritative passenger numbers: use item counts if explicitly present, else booking traveler counts (never fabricate "2")
  const hasExplicitPax =
    typeof item.adults === 'number' ||
    typeof item.children === 'number' ||
    typeof item.infants === 'number';

  const adults = hasExplicitPax
    ? Math.max(0, Number(item.adults || 0))
    : Math.max(0, Number(bookingTravelers?.adults ?? (typeof item.totalPax === 'number' ? item.totalPax : 0)));
  const children = hasExplicitPax
    ? Math.max(0, Number(item.children || 0))
    : Math.max(0, Number(bookingTravelers?.children ?? 0));
  const infants = hasExplicitPax
    ? Math.max(0, Number(item.infants || 0))
    : Math.max(0, Number(bookingTravelers?.infants ?? 0));

  const computedTotalPax = adults + children + infants;
  const totalPax = computedTotalPax > 0 ? computedTotalPax : Math.max(0, Number(item.totalPax || 0));

  // Validate passenger configuration against booking total (warning only, never silently overwrite)
  let passengerValidationMismatch: string | undefined;
  if (bookingTravelers) {
    const bookingTotal = (bookingTravelers.adults || 0) + (bookingTravelers.children || 0) + (bookingTravelers.infants || 0);
    if (bookingTotal > 0 && totalPax > bookingTotal) {
      passengerValidationMismatch = `Service PAX (${totalPax}) exceeds booking total (${bookingTotal}).`;
    }
  }

  // Authoritative Category Identity & Financials (strict Product Management single source of truth; respects locked confirmed-booking snapshots)
  const resolvedCat = resolveAuthoritativeCategory(item, productRecord, hotelRecord, {
    bookingStatus: booking?.status,
    respectConfirmedSnapshot: true
  });
  const strictCat = resolveStrictProductCategory(item, productRecord, hotelRecord, {
    bookingStatus: booking?.status,
    respectConfirmedSnapshot: true
  });
  const financials = resolveServiceItemFinancials(item, booking, productRecord, hotelRecord);

  // Category classification
  const isTransportService = isTransportServiceCategory(item) || resolvedCat.categoryId === 'TRANSFER';
  const isAccommodationService = isAccommodationServiceCategory(item) || resolvedCat.categoryId === 'HOTEL';
  const isTicketedActivity = isTicketedActivityCategory(item) || resolvedCat.categoryId === 'ACTIVITY';

  // Authoritative Description, Narrative & Overview (Historical item snapshot FIRST -> Master Product/Hotel -> Empty, NEVER fabricated)
  const resolvedDescription = formatRichContentForDisplay(
    firstNonEmpty(
      item.serviceDescription,
      contentSnap.description,
      cfg.serviceDescription,
      cfg.description,
      productRecord?.longDescription,
      productRecord?.description,
      hotelRecord?.description
    )
  );

  const resolvedNarrative = formatRichContentForDisplay(
    firstNonEmpty(
      item.serviceNarrative,
      contentSnap.narrative,
      cfg.serviceNarrative,
      cfg.narrative,
      productRecord?.narrative,
      hotelRecord?.narrative
    )
  );

  // Resolve authoritative Itinerary Day association strictly by itineraryDayId/dayId FIRST,
  // then dayNumber, then unambiguous date offset against booking.travelStartDate.
  const itineraryDaysList: ItineraryDayMetadata[] = Array.isArray(booking?.itineraryDays)
    ? booking!.itineraryDays
    : [];
  const explicitDayIdToken = firstNonEmpty(item.itineraryDayId, item.dayId);
  const matchedItineraryDayById: ItineraryDayMetadata | undefined = explicitDayIdToken
    ? itineraryDaysList.find(
        d =>
          d.itineraryDayId === explicitDayIdToken ||
          d.dayId === explicitDayIdToken ||
          d.id === explicitDayIdToken
      )
    : undefined;

  const resolvedDayNumber: number | undefined = (() => {
    if (
      matchedItineraryDayById &&
      typeof matchedItineraryDayById.dayNumber === 'number' &&
      Number.isInteger(matchedItineraryDayById.dayNumber) &&
      matchedItineraryDayById.dayNumber >= 1
    ) {
      return matchedItineraryDayById.dayNumber;
    }
    if (typeof item.dayNumber === 'number' && Number.isInteger(item.dayNumber) && item.dayNumber >= 1) {
      return item.dayNumber;
    }
    if (explicitDayIdToken) {
      const m = explicitDayIdToken.match(/^day[-_]?(\d+)$/i);
      if (m) return Number(m[1]);
    }
    const itemDate = firstNonEmpty(item.serviceDate, item.travelDate);
    if (itemDate && itineraryDaysList.length > 0) {
      const dateMatched = itineraryDaysList.filter(d => d.date && d.date.slice(0, 10) === itemDate.slice(0, 10));
      if (dateMatched.length === 1 && Number.isInteger(dateMatched[0].dayNumber) && dateMatched[0].dayNumber >= 1) {
        return dateMatched[0].dayNumber;
      }
    }
    const startDate = booking?.travelStartDate;
    if (itemDate && startDate) {
      const diff = computeIsoDayOffset(startDate, itemDate);
      if (diff !== null && diff >= 0 && diff <= 60) {
        return diff + 1;
      }
    }
    return undefined;
  })();

  const matchedItineraryDay: ItineraryDayMetadata | undefined =
    matchedItineraryDayById ||
    (resolvedDayNumber !== undefined
      ? itineraryDaysList.find(d => d.dayNumber === resolvedDayNumber)
      : undefined);

  const resolvedDayId: string | undefined =
    firstNonEmpty(
      matchedItineraryDay?.itineraryDayId,
      matchedItineraryDay?.dayId,
      matchedItineraryDay?.id,
      item.itineraryDayId,
      item.dayId
    ) ||
    (resolvedDayNumber !== undefined ? `day-${resolvedDayNumber}` : undefined);

  const resolvedDayTheme: string | undefined =
    firstNonEmpty(
      item.dayTheme,
      matchedItineraryDay?.theme,
      resolvedDayNumber !== undefined ? booking?.dayThemes?.[resolvedDayNumber] : undefined
    ) || undefined;

  // Individual Day-wise Narrative & Overview ONLY.
  // CRITICAL:
  //   1. Match strictly via associated itineraryDayId / dayId -> itineraryDays metadata -> that exact dayNumber map.
  //   2. NEVER fall back to Journey-level booking.itineraryOverview or booking.bookingNarrative!
  //   3. NEVER substitute another day's narrative when this day's narrative is genuinely empty.
  const rawJourneyTexts = new Set(
    [booking?.itineraryOverview, booking?.bookingNarrative]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map(s => formatRichContentForDisplay(s))
  );
  const itineraryDayMetadataText = matchedItineraryDay
    ? firstNonEmpty(matchedItineraryDay.narrativeOverview, matchedItineraryDay.overview)
    : '';
  const bookingDayMapText =
    resolvedDayNumber !== undefined
      ? firstNonEmpty(
          booking?.dayOverviews?.[resolvedDayNumber],
          booking?.dayDescriptions?.[resolvedDayNumber]
        )
      : '';
  const authoritativeDayRecordText = firstNonEmpty(itineraryDayMetadataText, bookingDayMapText);
  const formattedAuthoritativeDayRecordText = authoritativeDayRecordText
    ? formatRichContentForDisplay(authoritativeDayRecordText)
    : '';
  const isAuthoritativeDayJourneyLeak =
    Boolean(formattedAuthoritativeDayRecordText) &&
    rawJourneyTexts.has(formattedAuthoritativeDayRecordText) &&
    !itineraryDayMetadataText;

  const explicitDayNarrative = firstNonEmpty(item.dayNarrativeOverview);
  const formattedExplicitDayNarrative = explicitDayNarrative
    ? formatRichContentForDisplay(explicitDayNarrative)
    : '';
  const isExplicitDayJourneyLeak =
    Boolean(formattedExplicitDayNarrative) &&
    rawJourneyTexts.has(formattedExplicitDayNarrative) &&
    (!formattedAuthoritativeDayRecordText || formattedAuthoritativeDayRecordText !== formattedExplicitDayNarrative);

  const legacyItemQuoteNarrative = firstNonEmpty(item.quotationNarrativeOverview);
  const formattedLegacyItemQuoteNarrative = legacyItemQuoteNarrative
    ? formatRichContentForDisplay(legacyItemQuoteNarrative)
    : '';
  const isLegacyJourneyLeak =
    Boolean(formattedLegacyItemQuoteNarrative) &&
    rawJourneyTexts.has(formattedLegacyItemQuoteNarrative) &&
    (!formattedAuthoritativeDayRecordText || formattedAuthoritativeDayRecordText !== formattedLegacyItemQuoteNarrative);

  const hasAuthoritativeDayRecord = Boolean(matchedItineraryDay);
  const rawDayNarrativeSource =
    (!isAuthoritativeDayJourneyLeak ? authoritativeDayRecordText : '') ||
    (!hasAuthoritativeDayRecord && !isExplicitDayJourneyLeak ? explicitDayNarrative : '') ||
    (!hasAuthoritativeDayRecord && !isLegacyJourneyLeak ? legacyItemQuoteNarrative : '');
  const resolvedDayNarrativeOverview = formatRichContentForDisplay(rawDayNarrativeSource);
  const resolvedDayNarrativeHtml =
    matchedItineraryDay?.narrativeOverviewHtml
      ? sanitizeRichText(matchedItineraryDay.narrativeOverviewHtml)
      : rawDayNarrativeSource && isHtmlContent(rawDayNarrativeSource)
      ? sanitizeRichText(rawDayNarrativeSource)
      : undefined;
  const resolvedQuotationNarrativeOverview = resolvedDayNarrativeOverview;

  const productHighlights: string[] | undefined = (productRecord as any)?.highlights;
  const resolvedOverview = formatRichContentForDisplay(
    firstNonEmpty(
      item.serviceOverview,
      contentSnap.overview,
      contentSnap.overviewSpecifications,
      contentSnap.shortDescription,
      cfg.serviceOverview,
      cfg.overview,
      productRecord?.overview,
      productRecord?.shortDescription,
      productRecord?.summary,
      hotelRecord?.overview,
      hotelRecord?.shortDescription,
      productHighlights?.length ? productHighlights.join(' • ') : ''
    )
  );

  // Exact Ticket Tier (never defaulted to Tier 1)
  const resolvedTicketTierId = firstNonEmpty(
    item.ticketTierId,
    (item.pricing_snapshot as any)?.selectedTicketTierId,
    (item.selected_options as any)?.ticketTierId,
    (item.selectedOptions as any)?.ticketTierId,
    cfg.ticketTierId
  ) || undefined;
  const resolvedTicketTierName = firstNonEmpty(
    item.ticketTierName,
    (item.pricing_snapshot as any)?.selectedTicketTierName,
    (item.selected_options as any)?.ticketTierName,
    (item.selectedOptions as any)?.ticketTierName,
    cfg.ticketTierName
  ) || undefined;
  const resolvedTicketTierDescription = firstNonEmpty(
    item.ticketTierDescription,
    (item.pricing_snapshot as any)?.selectedTicketTierDescription,
    (item.selected_options as any)?.ticketTierDescription,
    (item.selectedOptions as any)?.ticketTierDescription,
    cfg.ticketTierDescription
  ) || undefined;

  // Compact selected options summary
  const optionParts: string[] = [];
  if (Array.isArray(item.selectedAddonNames) && item.selectedAddonNames.length > 0) {
    optionParts.push(`Add-ons: ${item.selectedAddonNames.join(', ')}`);
  }
  const rawSelOpts = (item.selected_options || item.selectedOptions || {}) as Record<string, any>;
  for (const [k, v] of Object.entries(rawSelOpts)) {
    if (
      v !== undefined &&
      v !== null &&
      v !== '' &&
      !['ticketTierId', 'ticketTierName', 'ticketTierDescription'].includes(k) &&
      typeof v !== 'object'
    ) {
      optionParts.push(`${k}: ${String(v)}`);
    }
  }
  const resolvedSelectedOptionsSummary = optionParts.length > 0 ? optionParts.join(' | ') : undefined;

  const resolvedInclusions = cleanStringList(
    item.inclusions?.length
      ? item.inclusions
      : cfg.inclusions?.length
      ? cfg.inclusions
      : productRecord?.inclusions
  );

  const resolvedExclusions = cleanStringList(
    item.exclusions?.length
      ? item.exclusions
      : cfg.exclusions?.length
      ? cfg.exclusions
      : productRecord?.exclusions
  );

  // Authoritative Date & Time (strictly from item/config, never invented "09:00 AM")
  const resolvedServiceDate = firstNonEmpty(
    item.serviceDate,
    item.travelDate,
    item.ticketDate,
    item.pickupDate,
    item.serviceHotelDetails?.checkInDate,
    booking?.travelStartDate
  );

  const resolvedStartTime = firstNonEmpty(
    item.startTime,
    item.serviceTime,
    cfg.startTime,
    cfg.serviceTime
  );
  const resolvedEndTime = firstNonEmpty(item.endTime, cfg.endTime);
  const resolvedReportingTime = firstNonEmpty(item.reportingTime, cfg.reportingTime);
  const resolvedTicketDate = firstNonEmpty(
    item.ticketDate,
    cfg.ticketDate,
    (item.ticketEntryTime || cfg.ticketEntryTime || cfg.entryTime) ? resolvedServiceDate : ''
  );
  const resolvedTicketEntryTime = firstNonEmpty(
    item.ticketEntryTime,
    cfg.ticketEntryTime,
    cfg.entryTime
  );
  const resolvedPickupDate = firstNonEmpty(
    item.pickupDate,
    cfg.pickupDate,
    isTransportService ? resolvedServiceDate : ''
  );
  const resolvedPickupTime = firstNonEmpty(
    item.pickupTime,
    item.serviceTransferDetails?.pickupTime,
    cfg.pickupTime,
    isTransportService ? resolvedStartTime : ''
  );
  const resolvedReturnTime = firstNonEmpty(item.returnTime, cfg.returnTime);
  const resolvedTimeZone = firstNonEmpty(item.timeZone, item.serviceTimezone, cfg.timeZone);

  // Meeting Point, Pickup, Dropoff, Address, Google Maps
  const resolvedMeetingPoint = firstNonEmpty(
    item.meetingPoint,
    item.serviceSightseeingDetails?.meetingPoint,
    cfg.meetingPoint,
    productRecord?.meetingPoint
  );
  const resolvedPickupLocation = firstNonEmpty(
    item.pickupLocation,
    item.serviceTransferDetails?.pickupPoint,
    cfg.pickupLocation,
    cfg.pickupPoint
  );
  const resolvedDropoffLocation = firstNonEmpty(
    item.dropoffLocation,
    item.serviceTransferDetails?.dropoffPoint,
    cfg.dropoffLocation,
    cfg.dropoffPoint
  );
  const resolvedAddress = firstNonEmpty(
    item.address,
    cfg.address,
    item.manualHotelDetails?.address,
    productRecord?.location
  );
  const resolvedGoogleMapsUrl = sanitizeVerifiedGoogleMapsUrl(
    firstNonEmpty(item.googleMapsUrl, cfg.googleMapsUrl, (productRecord as any)?.googleMapsUrl)
  );

  const resolvedImportantInstructions = firstNonEmpty(
    item.importantInstructions,
    item.customerFacingNotes,
    item.operationalInstructions,
    cfg.importantInstructions,
    (productRecord as any)?.importantNotes
  );

  // Vehicle Config (STRICTLY populated ONLY for transport/transfer services so non-transport services never leak vehicle blocks)
  // Never infer or invent vehicle type from passenger count.
  const itemFleetAllocations: any[] = isTransportService
    ? (Array.isArray((item as any).fleetAllocations) && (item as any).fleetAllocations.length > 0
        ? (item as any).fleetAllocations
        : Array.isArray((item as any).fleetSnapshot?.selectedVehicles) && (item as any).fleetSnapshot.selectedVehicles.length > 0
          ? (item as any).fleetSnapshot.selectedVehicles
          : Array.isArray(cfg.fleetAllocations) && cfg.fleetAllocations.length > 0
            ? cfg.fleetAllocations
            : [])
    : [];
  const fleetLabelFromAllocations =
    itemFleetAllocations.length > 0
      ? itemFleetAllocations
          .map((a: any) => `${Math.max(1, Number(a.quantity) || 1)} × ${a.vehicleNameSnapshot || a.vehicleName || 'Vehicle'}`)
          .join(' + ')
      : undefined;
  const fleetCountFromAllocations =
    itemFleetAllocations.length > 0
      ? itemFleetAllocations.reduce((s: number, a: any) => s + Math.max(1, Number(a.quantity) || 1), 0)
      : undefined;
  const fleetSeatsFromAllocations =
    itemFleetAllocations.length > 0
      ? itemFleetAllocations.reduce(
          (s: number, a: any) => s + Math.max(1, Number(a.quantity) || 1) * Math.max(1, Number(a.usablePassengerCapacity) || 1),
          0
        )
      : undefined;

  const vehicleType = isTransportService
    ? firstNonEmpty(
        fleetLabelFromAllocations,
        item.vehicleType,
        item.serviceTransferDetails?.vehicleType,
        item.vehicle,
        cfg.vehicleType,
        cfg.vehicle,
        (item.selected_options as any)?.vehicleType,
        (item.selectedOptions as any)?.vehicleType
      ) || undefined
    : undefined;
  const vehicleCategory = isTransportService
    ? firstNonEmpty(item.vehicleCategory, cfg.vehicleCategory) || undefined
    : undefined;
  const vehicleSeaterCapacity = isTransportService
    ? (fleetSeatsFromAllocations ?? item.vehicleSeaterCapacity ?? item.passengerCapacity ?? cfg.vehicleSeaterCapacity ?? cfg.passengerCapacity)
    : undefined;
  const vehicleCount = isTransportService
    ? (fleetCountFromAllocations ?? item.vehicleCount ?? cfg.vehicleCount ?? (vehicleType ? 1 : undefined))
    : undefined;
  const luggageCapacity = isTransportService
    ? firstNonEmpty(item.luggageCapacity, cfg.luggageCapacity)
    : undefined;
  const routeDetails = isTransportService
    ? firstNonEmpty(item.routeDetails, cfg.routeDetails)
    : undefined;

  // Authoritative Pricing Snapshot link
  const latestSnapshot = booking ? getLatestBookingPricingSnapshot(booking) : null;
  const pricingSnapshotId = item.pricingSnapshotId || latestSnapshot?.snapshotId;
  const pricingSnapshotVersion = item.pricingSnapshotVersion || latestSnapshot?.version;

  const resolvedCanonicalAllocationStatus = resolveCanonicalAllocationStatus(item);
  const isConfirmedForVoucher =
    !item.isCancelled &&
    (resolvedCanonicalAllocationStatus === 'Supplier Confirmed' || resolvedCanonicalAllocationStatus === 'Completed');

  const resolvedPassengerBreakdown =
    firstNonEmpty(item.passengerBreakdown) || formatPassengerBreakdown(adults, children, infants);

  return {
    ...item,
    adults,
    children,
    infants,
    totalPax,
    categoryId: resolvedCat.categoryId,
    sourceCategoryLabel: resolvedCat.sourceCategoryLabel,
    serviceDate: resolvedServiceDate || item.serviceDate,
    travelDate: resolvedServiceDate || item.travelDate,
    serviceTime: resolvedStartTime || item.serviceTime,
    serviceDescription: resolvedDescription || item.serviceDescription,
    serviceNarrative: resolvedNarrative || item.serviceNarrative,
    serviceOverview: resolvedOverview || item.serviceOverview,
    inclusions: resolvedInclusions,
    exclusions: resolvedExclusions,
    meetingPoint: resolvedMeetingPoint || item.meetingPoint,
    address: resolvedAddress || item.address,
    googleMapsUrl: resolvedGoogleMapsUrl || undefined,
    pickupLocation: resolvedPickupLocation || item.pickupLocation,
    dropoffLocation: resolvedDropoffLocation || item.dropoffLocation,
    importantInstructions: resolvedImportantInstructions || item.importantInstructions,
    startTime: resolvedStartTime || undefined,
    endTime: resolvedEndTime || undefined,
    reportingTime: resolvedReportingTime || undefined,
    ticketDate: resolvedTicketDate || undefined,
    ticketEntryTime: resolvedTicketEntryTime || undefined,
    pickupDate: resolvedPickupDate || undefined,
    pickupTime: resolvedPickupTime || undefined,
    returnTime: resolvedReturnTime || undefined,
    timeZone: resolvedTimeZone || undefined,
    passengerBreakdown: resolvedPassengerBreakdown,
    vehicleType,
    vehicleCategory,
    vehicleSeaterCapacity,
    vehicleCount,
    luggageCapacity,
    routeDetails,
    pricingSnapshotId,
    pricingSnapshotVersion,
    // Hydrated helper properties
    resolvedDescription,
    resolvedNarrative,
    resolvedOverview,
    resolvedDayNumber,
    resolvedDaySequence:
      typeof item.daySequence === 'number' && Number.isFinite(item.daySequence) && item.daySequence >= 1
        ? item.daySequence
        : resolvedDayNumber,
    resolvedDayItemSequence:
      resolveAuthoritativeItemSequence(item) ?? undefined,
    itemSequence:
      resolveAuthoritativeItemSequence(item) ?? undefined,
    resolvedDayId,
    resolvedItineraryDayId: item.itineraryDayId || resolvedDayId,
    resolvedDayTheme,
    resolvedQuotationId: item.quotationId || item.sourceQuoteId || booking?.quoteId || booking?.sourceQuoteId,
    resolvedQuotationVersionId: item.quotationVersionId || booking?.sourceQuoteVersionId,
    resolvedQuotationItemId: item.quotationItemId || item.sourceQuoteItemId || item.id,
    resolvedDayNarrativeOverview,
    ...(resolvedDayNarrativeHtml ? { resolvedDayNarrativeHtml } : {}),
    resolvedQuotationNarrativeOverview,
    narrativeReviewRequired: item.narrativeReviewRequired,
    narrativeReviewReason: item.narrativeReviewReason,
    resolvedTicketTierId,
    resolvedTicketTierName,
    resolvedTicketTierDescription,
    resolvedSelectedOptionsSummary,
    resolvedCategoryId: strictCat.canonicalCategoryId || resolvedCat.categoryId,
    resolvedCategoryLabel: strictCat.productCategoryLabel,
    resolvedProductCategoryEnum: strictCat.productCategoryId || resolvedCat.productCategoryEnum,
    categoryDriftDetected: strictCat.categoryDriftDetected || resolvedCat.categoryDriftDetected,
    liveProductCategory: strictCat.liveProductCategory || resolvedCat.liveProductCategory,
    categoryReviewRequired: strictCat.categoryReviewRequired,
    categoryReviewReason: strictCat.categoryReviewReason,
    resolvedQuotationSequence:
      typeof item.quotationSequence === 'number' && Number.isFinite(item.quotationSequence) && item.quotationSequence >= 1
        ? item.quotationSequence
        : undefined,
    resolvedNetPrice: financials.netPrice,
    resolvedNetCurrency: financials.netCurrency,
    resolvedOriginalNetPrice:
      typeof item.originalNetPrice === 'number' && item.originalNetPrice > 0
        ? item.originalNetPrice
        : financials.hasNetPrice
        ? financials.netPrice
        : undefined,
    resolvedOriginalNetCurrency:
      item.originalNetCurrency || (financials.hasNetPrice ? financials.netCurrency : financials.currency),
    resolvedSellingPrice: financials.sellingPrice,
    resolvedMarginAmount: financials.marginAmount,
    resolvedMarginPercent: financials.marginPercent,
    resolvedHasNetPrice: financials.hasNetPrice,
    resolvedIsLegacyMissingNet: financials.isLegacyMissingNet,
    resolvedInclusions,
    resolvedExclusions,
    resolvedServiceDate,
    resolvedStartTime,
    resolvedEndTime,
    resolvedReportingTime,
    resolvedTicketDate,
    resolvedTicketEntryTime,
    resolvedPickupDate,
    resolvedPickupTime,
    resolvedReturnTime,
    resolvedTimeZone,
    resolvedMeetingPoint,
    resolvedAddress,
    resolvedGoogleMapsUrl,
    resolvedPickupLocation,
    resolvedDropoffLocation,
    resolvedImportantInstructions,
    resolvedPassengerBreakdown,
    resolvedCanonicalAllocationStatus,
    isTransportService,
    isTicketedActivity,
    isAccommodationService,
    isConfirmedForVoucher,
    passengerValidationMismatch
  };
}

export interface VoucherServiceDisplayContent {
  description: string;
  dayNarrativeOverview: string;
  itineraryDayId?: string;
  dayNumber?: number;
  dayTheme?: string;
}

export interface ResolvedItineraryDayDisplay {
  dayKey: string;
  itineraryDayId?: string;
  dayNumber: number | null;
  daySequence?: number;
  date?: string;
  destinationName?: string;
  hubName?: string;
  dayTheme?: string;
  dayTitleLabel: string;
  displayDateLabel: string;
  dayNarrativeOverview: string;
  dayNarrativeHtml?: string;
}

function buildVoucherDayTitleLabel(params: {
  dayNumber: number | null;
  hubName?: string;
  destinationName?: string;
  dayTheme?: string;
}): string {
  if (params.dayNumber === null || !Number.isInteger(params.dayNumber) || params.dayNumber < 1) {
    return 'Unscheduled Date';
  }
  const locationLabel = firstNonEmpty(params.hubName, params.destinationName, params.dayTheme);
  return locationLabel ? `Day ${params.dayNumber} – ${locationLabel}` : `Day ${params.dayNumber}`;
}

/**
 * Resolves authoritative day-level metadata and Daywise Narrative & Overview ONCE for an Itinerary Day.
 * Priority:
 *  1. Authoritative booking.itineraryDays (or voucher.itineraryDaysSnapshot) matched strictly by itineraryDayId / dayId
 *  2. booking.dayOverviews[dayNumber] / booking.dayDescriptions[dayNumber] (when matching dayNumber, non-Journey)
 *  3. Legacy-only fallback (ONLY when no authoritative itinerary-day record exists for this day)
 *
 * Strictly NEVER falls back to Journey Narrative & Overview or another day's narrative.
 * When a day genuinely has no narrative, returns empty string so the section is omitted cleanly.
 */
export function resolveAuthoritativeDayNarrative(params: {
  itineraryDayId?: string;
  dayId?: string;
  dayNumber?: number | null;
  date?: string;
  fallbackDestination?: string;
  fallbackHub?: string;
  fallbackTheme?: string;
  booking?: Booking | null;
  itineraryDaysSnapshot?: ItineraryDayMetadata[];
  legacyFallbackTexts?: (string | undefined | null)[];
}): ResolvedItineraryDayDisplay {
  const { booking, itineraryDaysSnapshot } = params;
  const authoritativeDays: ItineraryDayMetadata[] =
    Array.isArray(booking?.itineraryDays) && booking!.itineraryDays.length > 0
      ? booking!.itineraryDays
      : Array.isArray(itineraryDaysSnapshot)
      ? itineraryDaysSnapshot
      : [];

  const explicitDayId = firstNonEmpty(params.itineraryDayId, params.dayId);
  const matchedById = explicitDayId
    ? authoritativeDays.find(
        d => d.itineraryDayId === explicitDayId || d.dayId === explicitDayId || d.id === explicitDayId
      )
    : undefined;

  const explicitDayNum =
    typeof params.dayNumber === 'number' && Number.isInteger(params.dayNumber) && params.dayNumber >= 1
      ? params.dayNumber
      : undefined;

  // Match by dayNumber ONLY when explicitDayId didn't match an ID AND wasn't pointing to a different ID
  const matchedByNumber =
    !matchedById && explicitDayNum !== undefined
      ? authoritativeDays.find(d => d.dayNumber === explicitDayNum)
      : undefined;

  const isoDate = params.date && /^\d{4}-\d{2}-\d{2}/.test(params.date) ? params.date.slice(0, 10) : '';
  const matchedByUniqueDate =
    !matchedById && !matchedByNumber && !explicitDayId && isoDate
      ? (() => {
          const hits = authoritativeDays.filter(d => d.date && d.date.slice(0, 10) === isoDate);
          return hits.length === 1 ? hits[0] : undefined;
        })()
      : undefined;

  const matchedDay = matchedById || matchedByNumber || matchedByUniqueDate;

  const resolvedDayNumber: number | null =
    matchedDay?.dayNumber && Number.isInteger(matchedDay.dayNumber) && matchedDay.dayNumber >= 1
      ? matchedDay.dayNumber
      : explicitDayNum ?? null;

  const resolvedItineraryDayId =
    firstNonEmpty(matchedDay?.itineraryDayId, matchedDay?.dayId, matchedDay?.id, explicitDayId) ||
    (resolvedDayNumber !== null ? `day-${resolvedDayNumber}` : undefined);

  const resolvedDate = firstNonEmpty(matchedDay?.date, isoDate) || undefined;
  const resolvedHubName = firstNonEmpty(matchedDay?.hubName, params.fallbackHub) || undefined;
  const resolvedDestinationName =
    firstNonEmpty(matchedDay?.destinationName, params.fallbackDestination) || undefined;
  const resolvedTheme =
    firstNonEmpty(
      matchedDay?.theme,
      params.fallbackTheme,
      resolvedDayNumber !== null ? booking?.dayThemes?.[resolvedDayNumber] : undefined
    ) || undefined;

  const rawJourneyTexts = new Set(
    [booking?.itineraryOverview, booking?.bookingNarrative]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map(s => formatRichContentForDisplay(s))
  );

  const isJourneyLeak = (candidate: string, isFromExplicitDayRecord: boolean): boolean => {
    if (!candidate) return false;
    const formatted = formatRichContentForDisplay(candidate);
    if (!formatted) return false;
    return rawJourneyTexts.has(formatted) && !isFromExplicitDayRecord;
  };

  let rawNarrative = '';

  if (matchedDay) {
    // Authoritative Itinerary Day record exists -> use ONLY its own narrative (or matching dayNumber map if day record has empty overview)
    const dayMetaText = firstNonEmpty(matchedDay.narrativeOverview, matchedDay.overview);
    if (dayMetaText) {
      rawNarrative = dayMetaText;
    } else if (resolvedDayNumber !== null) {
      const bookingMapText = firstNonEmpty(
        booking?.dayOverviews?.[resolvedDayNumber],
        booking?.dayDescriptions?.[resolvedDayNumber]
      );
      if (bookingMapText && !isJourneyLeak(bookingMapText, false)) {
        rawNarrative = bookingMapText;
      }
    }
    // Note: if matchedDay exists and has no narrative, rawNarrative stays '' — NEVER fall back to another day or copied item text!
  } else {
    // Legacy booking without authoritative itineraryDays record for this day
    if (resolvedDayNumber !== null) {
      const bookingMapText = firstNonEmpty(
        booking?.dayOverviews?.[resolvedDayNumber],
        booking?.dayDescriptions?.[resolvedDayNumber]
      );
      if (bookingMapText && !isJourneyLeak(bookingMapText, false)) {
        rawNarrative = bookingMapText;
      }
    }
    if (!rawNarrative && Array.isArray(params.legacyFallbackTexts)) {
      for (const candidate of params.legacyFallbackTexts) {
        const clean = firstNonEmpty(candidate);
        if (clean && !isJourneyLeak(clean, false)) {
          rawNarrative = clean;
          break;
        }
      }
    }
  }

  const dayKey =
    resolvedItineraryDayId ||
    (resolvedDayNumber !== null ? `day-${resolvedDayNumber}` : '') ||
    resolvedDate ||
    'UNSCHEDULED';

  const formattedNarrative = rawNarrative ? formatRichContentForDisplay(rawNarrative) : '';
  const resolvedNarrativeHtml =
    matchedDay?.narrativeOverviewHtml
      ? sanitizeRichText(matchedDay.narrativeOverviewHtml)
      : rawNarrative && isHtmlContent(rawNarrative)
      ? sanitizeRichText(rawNarrative)
      : undefined;

  return {
    dayKey,
    itineraryDayId: resolvedItineraryDayId,
    dayNumber: resolvedDayNumber,
    daySequence: matchedDay?.daySequence ?? (resolvedDayNumber ?? undefined),
    date: resolvedDate,
    destinationName: resolvedDestinationName,
    hubName: resolvedHubName,
    dayTheme: resolvedTheme,
    dayTitleLabel: buildVoucherDayTitleLabel({
      dayNumber: resolvedDayNumber,
      hubName: resolvedHubName,
      destinationName: resolvedDestinationName,
      dayTheme: resolvedTheme
    }),
    displayDateLabel: resolvedDate ? formatReadableDate(resolvedDate) : 'Date To Be Confirmed',
    dayNarrativeOverview: formattedNarrative,
    ...(resolvedNarrativeHtml ? { dayNarrativeHtml: resolvedNarrativeHtml } : {})
  };
}

/**
 * Builds the non-duplicated day-level ItineraryDayMetadata[] snapshot for a voucher
 * containing exactly ONE authoritative entry per unique itineraryDayId referenced by `items`.
 */
export function buildVoucherItineraryDaysSnapshot(
  items: HydratedBookingServiceItem[],
  booking?: Booking | null
): ItineraryDayMetadata[] {
  const seenKeys = new Set<string>();
  const result: ItineraryDayMetadata[] = [];

  for (const item of items) {
    const resolved = resolveAuthoritativeDayNarrative({
      itineraryDayId: item.resolvedItineraryDayId || item.itineraryDayId,
      dayId: item.resolvedDayId || item.dayId,
      dayNumber: item.resolvedDayNumber ?? item.dayNumber ?? null,
      date: item.resolvedServiceDate,
      fallbackDestination: item.destination || item.destinationName,
      fallbackHub: item.hub || item.city,
      fallbackTheme: item.resolvedDayTheme || item.dayTheme,
      booking,
      legacyFallbackTexts: [item.dayNarrativeOverview, item.quotationNarrativeOverview]
    });

    if (!resolved.itineraryDayId && resolved.dayNumber === null) continue;
    const key = resolved.itineraryDayId || `day-${resolved.dayNumber}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    result.push({
      itineraryDayId: key,
      dayId: key,
      dayNumber: resolved.dayNumber ?? result.length + 1,
      daySequence: resolved.daySequence ?? resolved.dayNumber ?? result.length + 1,
      ...(resolved.date ? { date: resolved.date } : {}),
      ...(resolved.hubName ? { hubName: resolved.hubName } : {}),
      ...(resolved.destinationName ? { destinationName: resolved.destinationName } : {}),
      ...(resolved.dayTheme ? { theme: resolved.dayTheme } : {}),
      ...(resolved.dayNarrativeOverview
        ? {
            narrativeOverview: resolved.dayNarrativeOverview,
            overview: resolved.dayNarrativeOverview,
            ...(resolved.dayNarrativeHtml ? { narrativeOverviewHtml: resolved.dayNarrativeHtml } : {})
          }
        : {})
    });
  }

  result.sort((a, b) => {
    const seqA = a.daySequence ?? a.dayNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.daySequence ?? b.dayNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return (a.dayNumber ?? Number.MAX_SAFE_INTEGER) - (b.dayNumber ?? Number.MAX_SAFE_INTEGER);
  });

  return result;
}

/**
 * Activity-level voucher content resolver: strictly returns ONLY the activity's own Description
 * and parent itinerary day reference. Daywise Narrative & Overview is NEVER rendered per activity;
 * it is resolved and rendered ONCE at the parent Itinerary Day level via `resolveAuthoritativeDayNarrative`
 * and `groupBookingItemsByDay`.
 */
export function resolveVoucherActivityDisplayContent(
  hydratedItem: HydratedBookingServiceItem | null,
  voucherFallback?: {
    serviceDescription?: string;
    activityDescription?: string;
    itineraryDayId?: string;
    dayId?: string;
    dayNumber?: number;
    dayTheme?: string;
  } | null
): {
  description: string;
  itineraryDayId?: string;
  dayNumber?: number;
  dayTheme?: string;
} {
  if (hydratedItem) {
    return {
      description: hydratedItem.resolvedDescription || '',
      itineraryDayId: hydratedItem.resolvedItineraryDayId || hydratedItem.resolvedDayId,
      dayNumber: hydratedItem.resolvedDayNumber,
      dayTheme: hydratedItem.resolvedDayTheme
    };
  }
  return {
    description: formatRichContentForDisplay(
      firstNonEmpty(voucherFallback?.serviceDescription, voucherFallback?.activityDescription)
    ),
    itineraryDayId: firstNonEmpty(voucherFallback?.itineraryDayId, voucherFallback?.dayId) || undefined,
    dayNumber:
      typeof voucherFallback?.dayNumber === 'number' && voucherFallback.dayNumber >= 1
        ? voucherFallback.dayNumber
        : undefined,
    dayTheme: firstNonEmpty(voucherFallback?.dayTheme) || undefined
  };
}

/**
 * Single Source of Truth helper retained for backwards compatibility.
 * Resolves activity Description + authoritative day-level narrative via `resolveAuthoritativeDayNarrative`.
 *
 * Explicitly excluded from voucher mapping & rendering:
 *   - Operational Overview
 *   - Operating Partner / Service Partner
 */
export function resolveVoucherServiceDisplayContent(
  hydratedItem: HydratedBookingServiceItem | null,
  booking?: Booking | null,
  voucherFallback?: {
    serviceDescription?: string;
    activityDescription?: string;
    dayNarrativeOverview?: string;
    itineraryDayId?: string;
    dayId?: string;
    dayNumber?: number;
    dayTheme?: string;
    itineraryDaysSnapshot?: ItineraryDayMetadata[];
  } | null
): VoucherServiceDisplayContent {
  const activity = resolveVoucherActivityDisplayContent(hydratedItem, voucherFallback);
  const dayDisplay = resolveAuthoritativeDayNarrative({
    itineraryDayId: activity.itineraryDayId,
    dayId: hydratedItem?.resolvedDayId || voucherFallback?.dayId,
    dayNumber: activity.dayNumber ?? null,
    date: hydratedItem?.resolvedServiceDate,
    fallbackDestination: hydratedItem?.destination || hydratedItem?.destinationName,
    fallbackHub: hydratedItem?.hub || hydratedItem?.city,
    fallbackTheme: activity.dayTheme,
    booking,
    itineraryDaysSnapshot: voucherFallback?.itineraryDaysSnapshot,
    legacyFallbackTexts: [
      hydratedItem?.dayNarrativeOverview,
      hydratedItem?.quotationNarrativeOverview,
      voucherFallback?.dayNarrativeOverview
    ]
  });

  return {
    description: activity.description,
    dayNarrativeOverview: dayDisplay.dayNarrativeOverview,
    itineraryDayId: dayDisplay.itineraryDayId,
    dayNumber: dayDisplay.dayNumber ?? undefined,
    dayTheme: dayDisplay.dayTheme
  };
}

// ----------------------------------------------------------------------------
// 5. CONFIRMED SERVICE AMENDMENT DETECTOR
// Requirement Section 3.4:
//   If service date, passenger count, vehicle type, or ticket time changes after
//   supplier confirmation -> flag allocation for operational review ("Amendment Required")
//   and mark affected vouchers outdated WITHOUT silently overwriting confirmation records.
// ----------------------------------------------------------------------------

export function detectConfirmedServiceAmendment(
  previousItem: BookingItem,
  updates: Partial<BookingItem>
): ServiceAmendmentDetectionResult {
  const prevStatus = resolveCanonicalAllocationStatus(previousItem);
  const wasConfirmed = prevStatus === 'Supplier Confirmed' || prevStatus === 'Completed';

  const changedFields: string[] = [];

  const checkDiff = (label: string, oldVal: unknown, newVal: unknown) => {
    if (newVal === undefined) return;
    const normOld = String(oldVal ?? '').trim();
    const normNew = String(newVal ?? '').trim();
    if (normOld !== normNew) {
      changedFields.push(`${label} (${normOld || 'unset'} -> ${normNew || 'unset'})`);
    }
  };

  checkDiff('Service Date', previousItem.serviceDate || previousItem.travelDate, updates.serviceDate ?? updates.travelDate);
  checkDiff('Service Time', previousItem.startTime || previousItem.serviceTime, updates.startTime ?? updates.serviceTime);
  checkDiff('Ticket Date', previousItem.ticketDate, updates.ticketDate);
  checkDiff('Ticket Entry Time', previousItem.ticketEntryTime, updates.ticketEntryTime);
  checkDiff('Pickup Time', previousItem.pickupTime, updates.pickupTime);
  checkDiff('Pickup Location', previousItem.pickupLocation, updates.pickupLocation);
  checkDiff('Drop-off Location', previousItem.dropoffLocation, updates.dropoffLocation);
  checkDiff('Meeting Point', previousItem.meetingPoint, updates.meetingPoint);
  checkDiff('Adults', previousItem.adults, updates.adults);
  checkDiff('Children', previousItem.children, updates.children);
  checkDiff('Infants', previousItem.infants, updates.infants);
  checkDiff('Total PAX', previousItem.totalPax, updates.totalPax);
  checkDiff('Vehicle Type', previousItem.vehicleType || previousItem.vehicle, updates.vehicleType ?? updates.vehicle);
  checkDiff('Vehicle Capacity', previousItem.vehicleSeaterCapacity, updates.vehicleSeaterCapacity);
  checkDiff('Vehicle Count', previousItem.vehicleCount, updates.vehicleCount);

  if (updates.supplierId !== undefined && (previousItem.supplierId || '') !== (updates.supplierId || '')) {
    changedFields.push(`Supplier (${previousItem.supplierName || 'None'} -> ${updates.supplierName || 'None'})`);
  }
  if (updates.supplierPrice !== undefined && previousItem.supplierPrice !== updates.supplierPrice) {
    changedFields.push(`Supplier Rate (${previousItem.supplierPrice ?? 'unset'} -> ${updates.supplierPrice})`);
  }

  // Operational fields that affect voucher text even if not confirmed yet
  const voucherDisplayChanged =
    changedFields.length > 0 ||
    (updates.serviceDescription !== undefined && (updates.serviceDescription || '') !== (previousItem.serviceDescription || '')) ||
    (updates.serviceNarrative !== undefined && (updates.serviceNarrative || '') !== (previousItem.serviceNarrative || '')) ||
    (updates.serviceOverview !== undefined && (updates.serviceOverview || '') !== (previousItem.serviceOverview || '')) ||
    (updates.dayNarrativeOverview !== undefined && (updates.dayNarrativeOverview || '') !== (previousItem.dayNarrativeOverview || '')) ||
    (updates.quotationNarrativeOverview !== undefined && (updates.quotationNarrativeOverview || '') !== (previousItem.quotationNarrativeOverview || '')) ||
    (updates.importantInstructions !== undefined && (updates.importantInstructions || '') !== (previousItem.importantInstructions || '')) ||
    (updates.supplierConfirmationRef !== undefined && (updates.supplierConfirmationRef || '') !== (previousItem.supplierConfirmationRef || ''));

  const requiresReconfirmation = wasConfirmed && changedFields.length > 0;

  return {
    requiresReconfirmation,
    changedFields,
    reason: requiresReconfirmation
      ? `Confirmed service amended (${changedFields.join('; ')}). Supplier reconfirmation required.`
      : changedFields.length > 0
      ? `Service details updated (${changedFields.join('; ')}).`
      : '',
    affectsVouchers: voucherDisplayChanged
  };
}

// ----------------------------------------------------------------------------
// 6. CHRONOLOGICAL ORDERING & DAY-WISE GROUPING (COMPLETE VOUCHER)
// Requirement Section 5.4:
//   Sort strictly by actual service date & time. Never by creation order.
//   Never invent day numbers if dates are absent.
// ----------------------------------------------------------------------------

function parseTimeToMinutes(timeStr?: string): number {
  if (!timeStr) return 9999; // Unspecified times sort after scheduled times on the same date
  const cleaned = timeStr.trim().toUpperCase();
  const match = cleaned.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/);
  if (!match) return 9999;
  let hours = parseInt(match[1], 10);
  const mins = parseInt(match[2], 10);
  const meridiem = match[3];
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  return hours * 60 + mins;
}

function getEffectiveSortDate(item: HydratedBookingServiceItem): string {
  return item.resolvedServiceDate || item.resolvedTicketDate || item.resolvedPickupDate || '';
}

function getEffectiveSortTime(item: HydratedBookingServiceItem): string {
  return (
    item.resolvedTicketEntryTime ||
    item.resolvedPickupTime ||
    item.resolvedStartTime ||
    item.resolvedReportingTime ||
    ''
  );
}

export function sortBookingItemsChronologically(
  items: HydratedBookingServiceItem[]
): HydratedBookingServiceItem[] {
  return [...items].sort((a, b) => {
    const dateA = getEffectiveSortDate(a);
    const dateB = getEffectiveSortDate(b);

    if (dateA && dateB && dateA !== dateB) {
      return dateA.localeCompare(dateB);
    }
    if (dateA && !dateB) return -1;
    if (!dateA && dateB) return 1;

    const timeA = parseTimeToMinutes(getEffectiveSortTime(a));
    const timeB = parseTimeToMinutes(getEffectiveSortTime(b));
    if (timeA !== timeB) return timeA - timeB;

    return (a.productName || '').localeCompare(b.productName || '');
  });
}

export function formatReadableDate(isoDate?: string): string {
  if (!isoDate) return 'Date Pending Confirmation';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  const d = new Date(Date.UTC(year, month, day));
  if (isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

/**
 * Groups booking service items by their authoritative `itineraryDayId` FIRST (falling back to
 * dayNumber, then ISO service date, then 'UNSCHEDULED' only when no stable itineraryDayId exists).
 *
 * Resolves `dayNarrativeOverview` ONCE at the parent Itinerary Day level so every day's narrative
 * appears strictly once regardless of how many activities belong to that day, and repeated
 * destinations across different itinerary days remain strictly separate parent sections.
 */
export function groupBookingItemsByDay(
  items: HydratedBookingServiceItem[],
  travelStartDate?: string,
  booking?: Booking | null,
  itineraryDaysSnapshot?: ItineraryDayMetadata[]
): ChronologicalDayGroup[] {
  const sorted = sortBookingItemsChronologically(items);
  if (sorted.length === 0) return [];

  const authoritativeDays: ItineraryDayMetadata[] =
    Array.isArray(booking?.itineraryDays) && booking!.itineraryDays.length > 0
      ? booking!.itineraryDays
      : Array.isArray(itineraryDaysSnapshot)
      ? itineraryDaysSnapshot
      : [];

  const daysById = new Map<string, ItineraryDayMetadata>();
  const daysByNumber = new Map<number, ItineraryDayMetadata>();
  const daysByDate = new Map<string, ItineraryDayMetadata[]>();
  for (const d of authoritativeDays) {
    if (d.itineraryDayId) daysById.set(d.itineraryDayId, d);
    if (d.dayId) daysById.set(d.dayId, d);
    if (d.id) daysById.set(d.id, d);
    if (typeof d.dayNumber === 'number' && Number.isInteger(d.dayNumber) && d.dayNumber >= 1 && !daysByNumber.has(d.dayNumber)) {
      daysByNumber.set(d.dayNumber, d);
    }
    if (d.date && /^\d{4}-\d{2}-\d{2}/.test(d.date)) {
      const iso = d.date.slice(0, 10);
      const list = daysByDate.get(iso) || [];
      list.push(d);
      daysByDate.set(iso, list);
    }
  }

  // Anchor date for computing dayNumber ONLY on legacy items that lack both itineraryDayId and dayNumber
  const datedTokens = sorted
    .map(it => getEffectiveSortDate(it))
    .filter(d => /^\d{4}-\d{2}-\d{2}/.test(d))
    .map(d => d.slice(0, 10))
    .sort();
  const anchorDateStr =
    travelStartDate && /^\d{4}-\d{2}-\d{2}/.test(travelStartDate)
      ? travelStartDate.slice(0, 10)
      : datedTokens[0] || '';
  const anchorMs = anchorDateStr ? Date.parse(`${anchorDateStr}T00:00:00Z`) : NaN;

  interface BucketAccumulator {
    dayKey: string;
    itineraryDayId?: string;
    dayNumber: number | null;
    daySequence?: number;
    date?: string;
    items: HydratedBookingServiceItem[];
  }

  const bucketMap = new Map<string, BucketAccumulator>();

  for (const it of sorted) {
    const rawDate = getEffectiveSortDate(it);
    const isoDate = rawDate && /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : '';
    const explicitDayId = firstNonEmpty(it.itineraryDayId, it.dayId, it.resolvedItineraryDayId, it.resolvedDayId);
    const matchedById = explicitDayId ? daysById.get(explicitDayId) : undefined;

    const itemDayNum =
      typeof it.resolvedDayNumber === 'number' && Number.isInteger(it.resolvedDayNumber) && it.resolvedDayNumber >= 1
        ? it.resolvedDayNumber
        : typeof it.dayNumber === 'number' && Number.isInteger(it.dayNumber) && it.dayNumber >= 1
        ? it.dayNumber
        : undefined;

    let dayKey = 'UNSCHEDULED';
    let resolvedItineraryDayId: string | undefined;
    let resolvedDayNum: number | null = null;
    let resolvedDaySeq: number | undefined;
    let resolvedDate: string | undefined = isoDate || undefined;

    if (matchedById) {
      resolvedItineraryDayId = matchedById.itineraryDayId || matchedById.dayId || matchedById.id || explicitDayId;
      dayKey = resolvedItineraryDayId;
      resolvedDayNum = matchedById.dayNumber ?? itemDayNum ?? null;
      resolvedDaySeq = matchedById.daySequence ?? (resolvedDayNum ?? undefined);
      resolvedDate = matchedById.date ? matchedById.date.slice(0, 10) : resolvedDate;
    } else if (explicitDayId) {
      resolvedItineraryDayId = explicitDayId;
      dayKey = explicitDayId;
      resolvedDayNum = itemDayNum ?? null;
      resolvedDaySeq = it.resolvedDaySequence ?? it.daySequence ?? (resolvedDayNum ?? undefined);
    } else if (itemDayNum !== undefined && daysByNumber.has(itemDayNum)) {
      const meta = daysByNumber.get(itemDayNum)!;
      resolvedItineraryDayId = meta.itineraryDayId || meta.dayId || `day-${itemDayNum}`;
      dayKey = resolvedItineraryDayId;
      resolvedDayNum = meta.dayNumber;
      resolvedDaySeq = meta.daySequence ?? meta.dayNumber;
      resolvedDate = meta.date ? meta.date.slice(0, 10) : resolvedDate;
    } else if (isoDate && daysByDate.get(isoDate)?.length === 1) {
      const meta = daysByDate.get(isoDate)![0];
      resolvedItineraryDayId = meta.itineraryDayId || meta.dayId || `day-${meta.dayNumber}`;
      dayKey = resolvedItineraryDayId;
      resolvedDayNum = meta.dayNumber;
      resolvedDaySeq = meta.daySequence ?? meta.dayNumber;
      resolvedDate = isoDate;
    } else if (itemDayNum !== undefined) {
      resolvedItineraryDayId = `day-${itemDayNum}`;
      dayKey = resolvedItineraryDayId;
      resolvedDayNum = itemDayNum;
      resolvedDaySeq = it.resolvedDaySequence ?? it.daySequence ?? itemDayNum;
    } else if (isoDate) {
      dayKey = isoDate;
      if (!Number.isNaN(anchorMs)) {
        const currentMs = Date.parse(`${isoDate}T00:00:00Z`);
        if (!Number.isNaN(currentMs)) {
          const diffDays = Math.floor((currentMs - anchorMs) / (1000 * 60 * 60 * 24));
          resolvedDayNum = diffDays >= 0 ? diffDays + 1 : 1;
          resolvedDaySeq = resolvedDayNum;
        }
      }
    }

    let bucket = bucketMap.get(dayKey);
    if (!bucket) {
      bucket = {
        dayKey,
        itineraryDayId: resolvedItineraryDayId,
        dayNumber: resolvedDayNum,
        daySequence: resolvedDaySeq,
        date: resolvedDate,
        items: []
      };
      bucketMap.set(dayKey, bucket);
    }
    bucket.items.push(it);
    if (!bucket.date && resolvedDate) bucket.date = resolvedDate;
    if (bucket.dayNumber === null && resolvedDayNum !== null) bucket.dayNumber = resolvedDayNum;
    if (bucket.daySequence === undefined && resolvedDaySeq !== undefined) bucket.daySequence = resolvedDaySeq;
  }

  const orderedBuckets = Array.from(bucketMap.values()).sort((a, b) => {
    const aUnsched = a.dayKey === 'UNSCHEDULED';
    const bUnsched = b.dayKey === 'UNSCHEDULED';
    if (aUnsched !== bUnsched) return aUnsched ? 1 : -1;

    const seqA = a.daySequence ?? a.dayNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.daySequence ?? b.dayNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;

    if (a.date && b.date && a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;

    return a.dayKey.localeCompare(b.dayKey);
  });

  return orderedBuckets.map(bucket => {
    const firstItem = bucket.items[0];
    const dayInfo = resolveAuthoritativeDayNarrative({
      itineraryDayId: bucket.itineraryDayId,
      dayNumber: bucket.dayNumber,
      date: bucket.date,
      fallbackDestination: firstItem?.destination || firstItem?.destinationName,
      fallbackHub: firstItem?.hub || firstItem?.city,
      fallbackTheme: firstItem?.resolvedDayTheme || firstItem?.dayTheme,
      booking,
      itineraryDaysSnapshot,
      legacyFallbackTexts: bucket.items.flatMap(it => [it.dayNarrativeOverview, it.quotationNarrativeOverview])
    });

    // Preserve authoritative within-day item sequence (`itemSequence` / `dayItemSequence`) strictly FIRST;
    // only fall back to service time when sequence is equal or unavailable.
    const orderedItems = [...bucket.items].sort((a, b) => {
      const seqA = resolveAuthoritativeItemSequence(a) ?? a.resolvedDayItemSequence;
      const seqB = resolveAuthoritativeItemSequence(b) ?? b.resolvedDayItemSequence;
      const hasSeqA = typeof seqA === 'number' && Number.isFinite(seqA) && seqA >= 1;
      const hasSeqB = typeof seqB === 'number' && Number.isFinite(seqB) && seqB >= 1;
      if (hasSeqA && hasSeqB && seqA !== seqB) {
        return seqA - seqB;
      }
      if (hasSeqA !== hasSeqB) {
        return hasSeqA ? -1 : 1;
      }
      const timeA = parseTimeToMinutes(getEffectiveSortTime(a));
      const timeB = parseTimeToMinutes(getEffectiveSortTime(b));
      if (timeA !== timeB) return timeA - timeB;
      return 0;
    });

    return {
      dayKey: bucket.dayKey,
      itineraryDayId: dayInfo.itineraryDayId,
      dayNumber: dayInfo.dayNumber,
      daySequence: dayInfo.daySequence,
      date: dayInfo.date,
      destinationName: dayInfo.destinationName,
      hubName: dayInfo.hubName,
      dayTheme: dayInfo.dayTheme,
      dayTitleLabel: dayInfo.dayTitleLabel,
      displayDateLabel: dayInfo.displayDateLabel,
      dayNarrativeOverview: dayInfo.dayNarrativeOverview,
      ...(dayInfo.dayNarrativeHtml ? { dayNarrativeHtml: dayInfo.dayNarrativeHtml } : {}),
      items: orderedItems
    };
  });
}

// ----------------------------------------------------------------------------
// 7. PRE-GENERATION VOUCHER COMPLETENESS VALIDATORS
// ----------------------------------------------------------------------------

function inspectSingleItemCompleteness(item: HydratedBookingServiceItem): string[] {
  const missing: string[] = [];
  if (!item.resolvedServiceDate) missing.push('Service Date');
  if (item.totalPax <= 0) missing.push('Passenger Count');
  if (!item.resolvedDescription && !item.resolvedOverview) missing.push('Service Description / Overview');

  if (item.isTransportService) {
    if (!item.vehicleType) missing.push('Vehicle Type');
    if (!item.resolvedPickupLocation) missing.push('Pickup Location');
    if (!item.resolvedDropoffLocation) missing.push('Drop-off Location');
    if (!item.resolvedPickupTime) missing.push('Pickup Time');
  } else if (item.isTicketedActivity) {
    if (!item.resolvedTicketEntryTime && !item.resolvedStartTime) missing.push('Ticket / Service Entry Time');
    if (!item.resolvedMeetingPoint && !item.resolvedAddress) missing.push('Meeting Point / Venue Address');
  }

  if (!item.supplierName) missing.push('Allocated Supplier');
  if (item.isConfirmedForVoucher && !item.supplierConfirmationRef) {
    missing.push('Supplier Confirmation Reference');
  }

  return missing;
}

export function validateActivityVoucherReadiness(
  item: HydratedBookingServiceItem
): {
  canGenerate: boolean;
  errors: string[];
  warnings: string[];
  missingFields: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const missingFields = inspectSingleItemCompleteness(item);

  if (item.isCancelled) {
    errors.push('Cannot generate an Activity Voucher for a cancelled service item.');
  }
  if (!item.productName?.trim()) {
    errors.push('Service name is missing.');
  }
  if (!item.isConfirmedForVoucher) {
    warnings.push(
      `Supplier status is "${item.resolvedCanonicalAllocationStatus}" (not yet confirmed). Voucher will display current status without fabricating a confirmation.`
    );
  }
  if (missingFields.length > 0) {
    warnings.push(`Incomplete operational fields: ${missingFields.join(', ')}.`);
  }
  if (item.passengerValidationMismatch) {
    warnings.push(item.passengerValidationMismatch);
  }

  return {
    canGenerate: errors.length === 0,
    errors,
    warnings,
    missingFields
  };
}

export function validateCompleteVoucherReadiness(
  booking: Booking,
  hydratedItems: HydratedBookingServiceItem[]
): VoucherCompletenessValidation {
  const activeItems = hydratedItems.filter(it => !it.isCancelled);
  const cancelledItems = hydratedItems.filter(it => it.isCancelled);
  const confirmedItems = sortBookingItemsChronologically(activeItems.filter(it => it.isConfirmedForVoucher));
  const pendingItems = sortBookingItemsChronologically(activeItems.filter(it => !it.isConfirmedForVoucher));

  const errors: string[] = [];
  const warnings: string[] = [];
  const itemDiagnostics: VoucherCompletenessValidation['itemDiagnostics'] = [];

  if (activeItems.length === 0) {
    errors.push('Booking has no active service items to include in a Complete Booking Voucher.');
  }

  if (!booking.customer?.leadTravelerName && !booking.customer?.name) {
    warnings.push('Lead traveller full name is missing on the booking master record.');
  }
  if (!booking.travelStartDate || !booking.travelEndDate) {
    warnings.push('Booking travel start/end dates are incomplete.');
  }

  if (pendingItems.length > 0) {
    warnings.push(
      `${pendingItems.length} active service(s) are not yet Supplier Confirmed (${pendingItems
        .map(p => `${p.productName} [${p.resolvedCanonicalAllocationStatus}]`)
        .join(', ')}). They will be clearly separated as Pending Confirmation and never marked confirmed.`
    );
  }

  for (const it of activeItems) {
    const missing = inspectSingleItemCompleteness(it);
    itemDiagnostics.push({
      itemId: it.id,
      productName: it.productName,
      serviceDate: it.resolvedServiceDate || 'Pending Date',
      isConfirmed: it.isConfirmedForVoucher,
      missingFields: missing
    });
    if (missing.length > 0) {
      warnings.push(`${it.productName}: missing ${missing.join(', ')}.`);
    }
  }

  return {
    isReady: errors.length === 0,
    confirmedItems,
    pendingItems,
    cancelledItems,
    errors,
    warnings,
    itemDiagnostics
  };
}

// ----------------------------------------------------------------------------
// 8. AUTHORITATIVE PROFORMA INVOICE FINANCIAL RESOLVER
// Requirement Section 6:
//   - Source Final Booking Amount strictly from the latest committed BookingPricingSnapshot
//   - Display ONLY Final Booking Amount (NO Tax / GST / Service Fee lines)
//   - Preserve underlying tax/fee components internally without modifying or removing them
// ----------------------------------------------------------------------------

export function resolveAuthoritativeProformaAmount(booking: Booking): AuthoritativeProformaFinancials {
  const fin = resolveAuthoritativeBookingFinancials(booking);
  const latestSnapshot = fin.latestSnapshot;

  // Preserve underlying internal components in the database record (never displayed on Proforma PDF)
  const internalUnderlyingTaxTotal = roundMoney(Math.max(0, Number((booking as any).taxAmount || (booking as any).taxTotal || 0)));
  const internalUnderlyingServiceFeeTotal = roundMoney(Math.max(0, Number((booking as any).serviceFeeTotal || (booking as any).serviceFee || 0)));
  const internalUnderlyingDiscountTotal = roundMoney(
    Math.max(0, (latestSnapshot.b2bPromotionDiscountAmount || 0) + (latestSnapshot.cumulativeAdminManualDiscount || 0))
  );
  const internalUnderlyingSubtotal = roundMoney(
    Math.max(0, fin.revisedBookingAmount - internalUnderlyingTaxTotal - internalUnderlyingServiceFeeTotal)
  );

  return {
    finalBookingAmount: fin.revisedBookingAmount,
    originalBookingAmount: fin.originalBookingAmount,
    adminManualDiscountTotal: fin.adminManualDiscountTotal,
    currency: fin.currency,
    amountPaid: fin.verifiedPaidAmount,
    balanceDue: fin.outstandingBalance,
    creditBalance: fin.creditBalance,
    isOverpaid: fin.isOverpaid,
    paymentStatus: fin.paymentStatus,
    sourcePricingSnapshotId: fin.latestSnapshotId,
    sourcePricingSnapshotVersion: fin.latestSnapshotVersion,
    internalUnderlyingTaxTotal,
    internalUnderlyingServiceFeeTotal,
    internalUnderlyingDiscountTotal,
    internalUnderlyingSubtotal
  };
}

/**
 * Evaluates whether an existing immutable Proforma Invoice reflects the booking's
 * latest committed BookingPricingSnapshot or is now Outdated / Superseded.
 * Never mutates the historical invoice record.
 */
export function evaluateProformaInvoiceFreshness(
  invoice: BookingInvoice,
  booking: Booking | null | undefined,
  allBookingInvoices?: BookingInvoice[]
): ProformaInvoiceFreshness {
  const invoiceAmount = roundMoney(Number(invoice.proformaFinalBookingAmount ?? invoice.totalAmount ?? 0));
  const invoiceSnapshotVersion = Number(invoice.sourcePricingSnapshotVersion || 1);
  const invoiceSnapshotId = invoice.sourcePricingSnapshotId || `SNAP-v${invoiceSnapshotVersion}`;

  if (!booking) {
    return {
      isOutdated: invoice.status === 'SUPERSEDED',
      isSupersededByNewerVersion: invoice.status === 'SUPERSEDED',
      statusLabel: invoice.status === 'SUPERSEDED' ? 'SUPERSEDED' : 'CURRENT',
      invoiceSnapshotId,
      invoiceSnapshotVersion,
      latestSnapshotId: invoiceSnapshotId,
      latestSnapshotVersion: invoiceSnapshotVersion,
      invoiceAmount,
      latestBookingAmount: invoiceAmount
    };
  }

  const latest = resolveAuthoritativeBookingFinancials(booking);
  const latestSnapshotVersion = latest.latestSnapshotVersion;
  const latestSnapshotId = latest.latestSnapshotId;
  const latestBookingAmount = latest.revisedBookingAmount;

  const isSupersededByNewerVersion =
    invoice.status === 'SUPERSEDED' ||
    Boolean(
      allBookingInvoices &&
        allBookingInvoices.some(
          other =>
            other.id !== invoice.id &&
            other.status !== 'VOIDED' &&
            (Number(other.invoiceVersion || 1) > Number(invoice.invoiceVersion || 1) ||
              Number(other.sourcePricingSnapshotVersion || 1) > invoiceSnapshotVersion)
        )
    ) ||
    Boolean(
      booking.activeProformaInvoiceId &&
        booking.activeProformaInvoiceId !== invoice.id &&
        allBookingInvoices?.some(other => other.id === booking.activeProformaInvoiceId)
    );

  const snapshotVersionBehind = invoiceSnapshotVersion < latestSnapshotVersion;
  const snapshotIdMismatch =
    Boolean(invoice.sourcePricingSnapshotId) &&
    Boolean(latestSnapshotId) &&
    invoice.sourcePricingSnapshotId !== latestSnapshotId;
  const amountDiffers = Math.abs(invoiceAmount - latestBookingAmount) > 0.01;

  const isOutdated = snapshotVersionBehind || snapshotIdMismatch || amountDiffers;

  let statusLabel: ProformaInvoiceFreshness['statusLabel'] = 'CURRENT';
  let reason: string | undefined;

  if (isSupersededByNewerVersion) {
    statusLabel = 'SUPERSEDED';
    reason = isOutdated
      ? `Superseded by a newer revised Proforma Invoice (Issued on Snapshot v${invoiceSnapshotVersion} at ${invoice.currency} ${invoiceAmount.toLocaleString()}; current booking is Snapshot v${latestSnapshotVersion} at ${latest.currency} ${latestBookingAmount.toLocaleString()}).`
      : 'Superseded by a newer Proforma Invoice version.';
  } else if (isOutdated) {
    statusLabel = 'OUTDATED_PRICING';
    reason = `Issued on Pricing Snapshot v${invoiceSnapshotVersion} (${invoice.currency} ${invoiceAmount.toLocaleString()}), before booking was revised to Snapshot v${latestSnapshotVersion} (${latest.currency} ${latestBookingAmount.toLocaleString()}). Generate a Revised Proforma Invoice to reflect the updated amount.`;
  }

  return {
    isOutdated,
    isSupersededByNewerVersion,
    statusLabel,
    reason,
    invoiceSnapshotId,
    invoiceSnapshotVersion,
    latestSnapshotId,
    latestSnapshotVersion,
    invoiceAmount,
    latestBookingAmount
  };
}

// ----------------------------------------------------------------------------
// 9. DETERMINISTIC IDEMPOTENCY KEY HELPER
// ----------------------------------------------------------------------------

export function buildDocumentIdempotencyKey(
  docType: 'ACTIVITY_VOUCHER' | 'COMPLETE_VOUCHER' | 'PROFORMA_INVOICE' | 'BOOKING_ORDER',
  bookingId: string,
  versionOrScope: string
): string {
  return `${docType}::${bookingId}::${versionOrScope}`;
}

// ----------------------------------------------------------------------------
// 10. AUTHORITATIVE QUOTE-ITEM -> BOOKING-ITEM MAPPER & NON-DESTRUCTIVE BACKFILL
// Preserves Narrative & Overview (never fabricated, never truncated, never cross-copied),
// exact Ticket Tier (no Tier-1 fallback), exact Vehicle Type (no pax inference),
// and all category-relevant operational fields across Product -> Quote -> Booking.
// ----------------------------------------------------------------------------

function pickNonEmptyString(...candidates: Array<unknown>): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function parseIsoDateUtcMs(dateStr?: unknown): number | null {
  if (typeof dateStr !== 'string') return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d) || mo < 1 || mo > 12 || d < 1 || d > 31) {
    return null;
  }
  return Date.UTC(y, mo - 1, d);
}

function computeIsoDayOffset(startDateStr?: unknown, itemDateStr?: unknown): number | null {
  const startMs = parseIsoDateUtcMs(startDateStr);
  const itemMs = parseIsoDateUtcMs(itemDateStr);
  if (startMs === null || itemMs === null) return null;
  return Math.round((itemMs - startMs) / 86400000);
}

/**
 * Extracts overall Journey-level Narrative & Overview strictly for Booking-level trip metadata.
 * NEVER use this function for Service Item or Supplier Booking Order Day-wise Narrative & Overview.
 */
export function extractQuoteNarrativeAndOverview(quote?: Partial<Quotation> | null): string | undefined {
  if (!quote) return undefined;
  return pickNonEmptyString(quote.itineraryOverview, (quote as any).narrative);
}

export interface QuoteDayEntryInfo {
  dayNumber?: number;
  daySequence?: number;
  dayId: string;
  date?: string;
  hubId?: string;
  hubName?: string;
  destinationName?: string;
  theme?: string;
  narrativeOverview?: string;
  notes?: string;
}

export interface ExtractedQuoteDayMaps {
  dayOverviews: Record<number, string>;
  dayDescriptions: Record<number, string>;
  dayThemes: Record<number, string>;
  dayNotes: Record<number, string>;
  daysById: Map<string, QuoteDayEntryInfo>;
  daysByNumber: Map<number, QuoteDayEntryInfo>;
  daysByDate: Map<string, QuoteDayEntryInfo[]>;
  orderedDays: QuoteDayEntryInfo[];
}

/**
 * Extracts authoritative Day-wise Narrative & Overview, Themes, Notes, and Day Sequence Metadata
 * from a Quotation (`itineraryDays[]` -> active option -> top-level maps -> snapshot -> `days[]`).
 * Strictly isolated from Journey-level itineraryOverview / narrative.
 */
export function extractQuoteDayMaps(quote?: Partial<Quotation> | null): ExtractedQuoteDayMaps {
  const dayOverviews: Record<number, string> = {};
  const dayDescriptions: Record<number, string> = {};
  const dayThemes: Record<number, string> = {};
  const dayNotes: Record<number, string> = {};
  const daysById = new Map<string, QuoteDayEntryInfo>();
  const daysByNumber = new Map<number, QuoteDayEntryInfo>();
  const daysByDate = new Map<string, QuoteDayEntryInfo[]>();
  const orderedDays: QuoteDayEntryInfo[] = [];

  if (!quote) {
    return { dayOverviews, dayDescriptions, dayThemes, dayNotes, daysById, daysByNumber, daysByDate, orderedDays };
  }

  const qAny = quote as any;
  const activeOption =
    Array.isArray(quote.options) && quote.options.length > 0
      ? (quote.activeOptionId
          ? quote.options.find(o => o.id === quote.activeOptionId)
          : undefined) || quote.options[0]
      : undefined;
  const snapItin = quote.authoritativeSnapshot?.itinerary as any;

  const absorbStringMap = (
    target: Record<number, string>,
    sources: Array<Record<number | string, string> | undefined | null>
  ) => {
    for (const src of sources) {
      if (!src || typeof src !== 'object') continue;
      for (const [k, v] of Object.entries(src)) {
        const dayNum = Number(k);
        if (!Number.isInteger(dayNum) || dayNum < 1) continue;
        if (target[dayNum] !== undefined) continue;
        if (typeof v === 'string' && v.trim().length > 0) {
          target[dayNum] = v.trim();
        }
      }
    }
  };

  absorbStringMap(dayOverviews, [
    (activeOption as any)?.dayOverviews,
    quote.dayOverviews,
    snapItin?.dayOverviews
  ]);
  absorbStringMap(dayDescriptions, [
    (activeOption as any)?.dayDescriptions,
    quote.dayDescriptions,
    snapItin?.dayDescriptions
  ]);
  absorbStringMap(dayThemes, [
    (activeOption as any)?.dayThemes,
    quote.dayThemes,
    snapItin?.dayThemes
  ]);
  absorbStringMap(dayNotes, [
    (activeOption as any)?.dayNotes,
    quote.dayNotes,
    snapItin?.dayNotes
  ]);

  // Also unify dayOverviews <-> dayDescriptions so dayOverviews always reflects either day-level key
  const allDayNums = new Set<number>([
    ...Object.keys(dayOverviews).map(Number),
    ...Object.keys(dayDescriptions).map(Number),
    ...Object.keys(dayThemes).map(Number),
    ...Object.keys(dayNotes).map(Number)
  ]);

  const rawDaysArray: any[] = Array.isArray(qAny.itineraryDays) && qAny.itineraryDays.length > 0
    ? qAny.itineraryDays
    : Array.isArray((activeOption as any)?.itineraryDays) && (activeOption as any).itineraryDays.length > 0
    ? (activeOption as any).itineraryDays
    : Array.isArray(snapItin?.itineraryDays) && snapItin.itineraryDays.length > 0
    ? snapItin.itineraryDays
    : Array.isArray(qAny.days) && qAny.days.length > 0
    ? qAny.days
    : Array.isArray((activeOption as any)?.days) && (activeOption as any).days.length > 0
    ? (activeOption as any).days
    : Array.isArray(snapItin?.days) && snapItin.days.length > 0
    ? snapItin.days
    : [];

  rawDaysArray.forEach((rawDay: any, idx: number) => {
    if (!rawDay || typeof rawDay !== 'object') return;
    const rawNum = Number(rawDay.dayNumber ?? rawDay.day ?? rawDay.dayIndex);
    const dayNumber = Number.isInteger(rawNum) && rawNum >= 1 ? rawNum : idx + 1;
    const rawSeq = Number(rawDay.daySequence);
    const daySequence = Number.isInteger(rawSeq) && rawSeq >= 1 ? rawSeq : idx + 1;
    const stableId =
      pickNonEmptyString(rawDay.itineraryDayId, rawDay.dayId, rawDay.id) || `day-${dayNumber}`;
    const narrativeOverview = pickNonEmptyString(
      rawDay.dayNarrativeOverview,
      rawDay.dayOverview,
      rawDay.narrativeOverview,
      rawDay.overview,
      rawDay.description,
      rawDay.narrative,
      dayOverviews[dayNumber],
      dayDescriptions[dayNumber]
    );
    const theme = pickNonEmptyString(rawDay.theme, rawDay.dayTheme, rawDay.title, dayThemes[dayNumber]);
    const notes = pickNonEmptyString(rawDay.notes, rawDay.dayNotes, dayNotes[dayNumber]);
    const dateVal = pickNonEmptyString(rawDay.date, rawDay.dateString);
    const hubId = pickNonEmptyString(rawDay.hubId);
    const hubName = pickNonEmptyString(rawDay.hubName, rawDay.city, rawDay.hub);
    const destinationName = pickNonEmptyString(rawDay.destinationName, rawDay.destination, quote.destination);

    if (narrativeOverview && !dayOverviews[dayNumber]) dayOverviews[dayNumber] = narrativeOverview;
    if (narrativeOverview && !dayDescriptions[dayNumber]) dayDescriptions[dayNumber] = narrativeOverview;
    if (theme && !dayThemes[dayNumber]) dayThemes[dayNumber] = theme;
    if (notes && !dayNotes[dayNumber]) dayNotes[dayNumber] = notes;

    const entry: QuoteDayEntryInfo = {
      dayNumber,
      daySequence,
      dayId: stableId,
      date: dateVal,
      hubId,
      hubName,
      destinationName,
      theme,
      narrativeOverview,
      notes
    };
    daysById.set(stableId, entry);
    daysByNumber.set(dayNumber, entry);
    orderedDays.push(entry);
    if (dateVal) {
      const normalizedDate = dateVal.slice(0, 10);
      const list = daysByDate.get(normalizedDate) || [];
      list.push(entry);
      daysByDate.set(normalizedDate, list);
    }
    allDayNums.add(dayNumber);
  });

  Array.from(allDayNums)
    .sort((a, b) => a - b)
    .forEach(dayNumber => {
      const narrativeOverview = pickNonEmptyString(dayOverviews[dayNumber], dayDescriptions[dayNumber]);
      if (narrativeOverview) {
        dayOverviews[dayNumber] = narrativeOverview;
        if (!dayDescriptions[dayNumber]) dayDescriptions[dayNumber] = narrativeOverview;
      }
      if (!daysByNumber.has(dayNumber)) {
        const stableId = `day-${dayNumber}`;
        const entry: QuoteDayEntryInfo = {
          dayNumber,
          daySequence: dayNumber,
          dayId: stableId,
          destinationName: quote.destination,
          theme: dayThemes[dayNumber],
          narrativeOverview,
          notes: dayNotes[dayNumber]
        };
        daysByNumber.set(dayNumber, entry);
        if (!daysById.has(stableId)) daysById.set(stableId, entry);
        orderedDays.push(entry);
      }
    });

  orderedDays.sort((a, b) => {
    const seqA = a.daySequence ?? a.dayNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.daySequence ?? b.dayNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return (a.dayNumber ?? Number.MAX_SAFE_INTEGER) - (b.dayNumber ?? Number.MAX_SAFE_INTEGER);
  });

  return { dayOverviews, dayDescriptions, dayThemes, dayNotes, daysById, daysByNumber, daysByDate, orderedDays };
}

/**
 * Extracts canonical ordered `ItineraryDayMetadata[]` from a Quotation to persist on Booking.
 */
export function extractAuthoritativeItineraryDays(quote?: Partial<Quotation> | null): ItineraryDayMetadata[] {
  if (!quote) return [];
  const maps = extractQuoteDayMaps(quote);
  return maps.orderedDays
    .filter(d => typeof d.dayNumber === 'number' && d.dayNumber >= 1)
    .map((d, idx) => ({
      itineraryDayId: d.dayId || `day-${d.dayNumber}`,
      dayId: d.dayId || `day-${d.dayNumber}`,
      dayNumber: d.dayNumber!,
      daySequence: d.daySequence ?? idx + 1,
      ...(d.date ? { date: d.date } : {}),
      ...(d.hubId ? { hubId: d.hubId } : {}),
      ...(d.hubName ? { hubName: d.hubName } : {}),
      ...(d.destinationName ? { destinationName: d.destinationName } : {}),
      ...(d.theme ? { theme: d.theme } : {}),
      ...(d.narrativeOverview
        ? { narrativeOverview: d.narrativeOverview, overview: d.narrativeOverview }
        : {})
    }));
}

export interface QuoteDayAssociationResult {
  reliable: boolean;
  dayNumber?: number;
  daySequence?: number;
  dayId?: string;
  itineraryDayId?: string;
  dayTheme?: string;
  matchedBy?: 'DAY_ID' | 'DAY_NUMBER' | 'EXACT_DAY_DATE' | 'START_DATE_OFFSET';
  ambiguousReason?: string;
}

/**
 * Resolves an activity / service item's authoritative itinerary day in the quotation.
 * Priority:
 *  1. Stable explicit dayId / itineraryDayId matching quotation day entries
 *  2. Explicit positive integer dayNumber
 *  3. Exact single date match against quotation days[] or deterministic offset from travelStartDate
 * Never invents Day 1 or falls back to array index when unmappable.
 */
export function resolveQuoteDayAssociation(
  item: Partial<QuoteItem> | Partial<BookingItem> | null | undefined,
  quote?: Partial<Quotation> | null
): QuoteDayAssociationResult {
  if (!item) {
    return { reliable: false, ambiguousReason: 'Missing service item record.' };
  }
  const itemAny = item as any;
  const cfg = (itemAny.configuration_snapshot || {}) as Record<string, any>;
  const sel = (itemAny.selected_options || itemAny.selectedOptions || {}) as Record<string, any>;
  const meta = (itemAny.metadata || {}) as Record<string, any>;
  const dayMaps = extractQuoteDayMaps(quote);

  // 1. Stable itinerary day ID
  const explicitDayId = pickNonEmptyString(
    itemAny.dayId,
    itemAny.itineraryDayId,
    meta.dayId,
    meta.itineraryDayId,
    cfg.dayId,
    cfg.itineraryDayId,
    sel.dayId,
    sel.itineraryDayId
  );
  if (explicitDayId) {
    const byId = dayMaps.daysById.get(explicitDayId);
    if (byId) {
      return {
        reliable: true,
        dayNumber: byId.dayNumber,
        daySequence: byId.daySequence ?? byId.dayNumber,
        dayId: byId.dayId,
        itineraryDayId: byId.dayId,
        dayTheme: byId.theme || (byId.dayNumber ? dayMaps.dayThemes[byId.dayNumber] : undefined),
        matchedBy: 'DAY_ID'
      };
    }
    const idMatch = explicitDayId.match(/^day[-_]?(\d+)$/i);
    if (idMatch) {
      const parsedNum = Number(idMatch[1]);
      if (Number.isInteger(parsedNum) && parsedNum >= 1) {
        const byNum = dayMaps.daysByNumber.get(parsedNum);
        return {
          reliable: true,
          dayNumber: parsedNum,
          daySequence: byNum?.daySequence ?? parsedNum,
          dayId: explicitDayId,
          itineraryDayId: explicitDayId,
          dayTheme: byNum?.theme || dayMaps.dayThemes[parsedNum],
          matchedBy: 'DAY_ID'
        };
      }
    }
  }

  // 2. Explicit dayNumber
  const rawDayNum =
    itemAny.dayNumber ?? meta.dayNumber ?? cfg.dayNumber ?? sel.dayNumber;
  if (rawDayNum !== undefined && rawDayNum !== null && String(rawDayNum).trim() !== '') {
    const parsedNum = Number(rawDayNum);
    if (Number.isInteger(parsedNum) && parsedNum >= 1) {
      const byNum = dayMaps.daysByNumber.get(parsedNum);
      const stableId = byNum?.dayId || explicitDayId || `day-${parsedNum}`;
      return {
        reliable: true,
        dayNumber: parsedNum,
        daySequence: byNum?.daySequence ?? (typeof itemAny.daySequence === 'number' && itemAny.daySequence >= 1 ? itemAny.daySequence : parsedNum),
        dayId: stableId,
        itineraryDayId: stableId,
        dayTheme: byNum?.theme || dayMaps.dayThemes[parsedNum],
        matchedBy: 'DAY_NUMBER'
      };
    }
  }

  // 3. Unambiguous calendar date match against quote days[] or travelStartDate
  const itemDate = pickNonEmptyString(
    itemAny.serviceDate,
    itemAny.travelDate,
    itemAny.checkInDate,
    itemAny.manualHotelDetails?.checkInDate
  );
  if (itemDate) {
    const normalizedDate = itemDate.slice(0, 10);
    const exactDateMatches = dayMaps.daysByDate.get(normalizedDate);
    if (exactDateMatches && exactDateMatches.length === 1) {
      const entry = exactDateMatches[0];
      return {
        reliable: true,
        dayNumber: entry.dayNumber,
        daySequence: entry.daySequence ?? entry.dayNumber,
        dayId: entry.dayId,
        itineraryDayId: entry.dayId,
        dayTheme: entry.theme,
        matchedBy: 'EXACT_DAY_DATE'
      };
    }
    if (exactDateMatches && exactDateMatches.length > 1) {
      return {
        reliable: false,
        ambiguousReason: `Multiple quotation itinerary days match service date ${normalizedDate}. Admin review required to assign the correct day narrative.`
      };
    }

    const startDate = quote?.travelStartDate;
    const offset = computeIsoDayOffset(startDate, normalizedDate);
    if (offset !== null) {
      const endOffset = quote?.travelEndDate ? computeIsoDayOffset(startDate, quote.travelEndDate) : null;
      const maxAllowedOffset = endOffset !== null && endOffset >= 0 ? endOffset + 1 : 60;
      if (offset >= 0 && offset <= maxAllowedOffset) {
        const dayNum = offset + 1;
        const byNum = dayMaps.daysByNumber.get(dayNum);
        const stableId = byNum?.dayId || `day-${dayNum}`;
        return {
          reliable: true,
          dayNumber: dayNum,
          daySequence: byNum?.daySequence ?? dayNum,
          dayId: stableId,
          itineraryDayId: stableId,
          dayTheme: byNum?.theme || dayMaps.dayThemes[dayNum],
          matchedBy: 'START_DATE_OFFSET'
        };
      }
      return {
        reliable: false,
        ambiguousReason: `Service date (${normalizedDate}) falls outside quotation itinerary dates (${startDate || 'unset'} to ${quote?.travelEndDate || 'unset'}). Admin review required.`
      };
    }
  }

  return {
    reliable: false,
    ambiguousReason:
      'Original itinerary day association could not be reliably established (missing dayId, dayNumber, or valid service date within quotation range). Admin review required.'
  };
}

export interface QuoteItemDaySequenceInfo {
  reliable: boolean;
  dayNumber?: number;
  daySequence?: number;
  itineraryDayId?: string;
  dayItemSequence?: number;
  quotationSequence?: number;
  ambiguousReason?: string;
}

/**
 * Computes authoritative day-wise ordering (`daySequence`, `dayItemSequence`, and global day-wise
 * `quotationSequence`) for every item in a Quotation directly from the quotation's day structure
 * and exact within-day item sequence.
 * - Day 1 items appear in exact original quotation order (dayItemSequence 1, 2, 3...)
 * - Followed by Day 2 items (dayItemSequence 1, 2, 3...), Day 3..., etc.
 * - Unassigned items (where day cannot be reliably determined) are NEVER guessed into Day 1;
 *   they are marked `reliable: false` with an `ambiguousReason`.
 */
export function computeQuoteDayItemSequenceMap(
  quote?: Partial<Quotation> | null
): {
  byItemId: Map<string, QuoteItemDaySequenceInfo>;
  byIndex: QuoteItemDaySequenceInfo[];
} {
  const byItemId = new Map<string, QuoteItemDaySequenceInfo>();
  const byIndex: QuoteItemDaySequenceInfo[] = [];

  const quoteItems = Array.isArray(quote?.items) ? quote!.items : [];
  if (quoteItems.length === 0) {
    return { byItemId, byIndex };
  }

  type WorkingEntry = {
    idx: number;
    item: QuoteItem;
    assoc: QuoteDayAssociationResult;
    daySeq: number | null;
    explicitWithinDay: number | null;
    explicitGlobalSeq: number | null;
  };

  const entries: WorkingEntry[] = quoteItems.map((item, idx) => {
    const assoc = resolveQuoteDayAssociation(item, quote);
    const daySeq =
      assoc.reliable
        ? (typeof item.daySequence === 'number' && Number.isFinite(item.daySequence) && item.daySequence >= 1
            ? Math.floor(item.daySequence)
            : assoc.daySequence ?? assoc.dayNumber ?? null)
        : null;
    const explicitWithinDay =
      typeof item.dayItemSequence === 'number' && Number.isFinite(item.dayItemSequence) && item.dayItemSequence >= 1
        ? Math.floor(item.dayItemSequence)
        : null;
    const explicitGlobalSeq =
      typeof item.quotationSequence === 'number' && Number.isFinite(item.quotationSequence) && item.quotationSequence >= 1
        ? Math.floor(item.quotationSequence)
        : null;
    return { idx, item, assoc, daySeq, explicitWithinDay, explicitGlobalSeq };
  });

  // Sort day-wise: Day 1 -> Day 2 -> Day 3 ...; within each day preserve explicit dayItemSequence -> quotationSequence -> original array order
  const ordered = [...entries].sort((a, b) => {
    const dA = a.daySeq ?? Number.MAX_SAFE_INTEGER;
    const dB = b.daySeq ?? Number.MAX_SAFE_INTEGER;
    if (dA !== dB) return dA - dB;
    const wA = a.explicitWithinDay ?? a.explicitGlobalSeq ?? Number.MAX_SAFE_INTEGER;
    const wB = b.explicitWithinDay ?? b.explicitGlobalSeq ?? Number.MAX_SAFE_INTEGER;
    if (wA !== wB) return wA - wB;
    return a.idx - b.idx;
  });

  const perDayCounter = new Map<number, number>();
  let globalCounter = 0;

  for (const entry of ordered) {
    if (entry.assoc.reliable && entry.daySeq !== null) {
      const nextWithin = (perDayCounter.get(entry.daySeq) || 0) + 1;
      perDayCounter.set(entry.daySeq, nextWithin);
      globalCounter += 1;

      const info: QuoteItemDaySequenceInfo = {
        reliable: true,
        dayNumber: entry.assoc.dayNumber ?? entry.daySeq,
        daySequence: entry.daySeq,
        itineraryDayId: entry.assoc.itineraryDayId || entry.assoc.dayId || `day-${entry.assoc.dayNumber ?? entry.daySeq}`,
        dayItemSequence: nextWithin,
        quotationSequence: globalCounter
      };
      byIndex[entry.idx] = info;
      if (entry.item.id) byItemId.set(entry.item.id, info);
      if (entry.item.quotationItemId) byItemId.set(entry.item.quotationItemId, info);
    } else {
      const info: QuoteItemDaySequenceInfo = {
        reliable: false,
        ambiguousReason: entry.assoc.ambiguousReason || 'Itinerary day mapping missing in quotation.'
      };
      byIndex[entry.idx] = info;
      if (entry.item.id) byItemId.set(entry.item.id, info);
      if (entry.item.quotationItemId) byItemId.set(entry.item.quotationItemId, info);
    }
  }

  return { byItemId, byIndex };
}

/**
 * Extracts ONLY the individual itinerary day's Narrative & Overview from the quotation.
 * CRITICAL RULES:
 *  - NEVER reads Journey-level quote.itineraryOverview or quote.narrative.
 *  - NEVER falls back to another day or Journey text when the matched day's narrative is empty.
 *  - Returns undefined when the matched day has an empty narrative or when day association is unreliable.
 */
export function extractQuoteDayNarrativeAndOverview(
  quote: Partial<Quotation> | null | undefined,
  association: QuoteDayAssociationResult,
  item?: Partial<QuoteItem> | Partial<BookingItem> | null
): string | undefined {
  if (!association.reliable) return undefined;

  const dayMaps = extractQuoteDayMaps(quote);

  // 1. Direct lookup by stable dayId
  if (association.dayId) {
    const byId = dayMaps.daysById.get(association.dayId);
    if (byId?.narrativeOverview && byId.narrativeOverview.trim().length > 0) {
      return byId.narrativeOverview.trim();
    }
  }

  // 2. Direct lookup by authoritative dayNumber
  if (association.dayNumber !== undefined) {
    const direct = pickNonEmptyString(
      dayMaps.dayOverviews[association.dayNumber],
      dayMaps.dayDescriptions[association.dayNumber],
      dayMaps.daysByNumber.get(association.dayNumber)?.narrativeOverview
    );
    if (direct) return direct;
  }

  // 3. Explicit day-level snapshot carried on the item itself (guarding against Journey-level text)
  const itemDaySnap = pickNonEmptyString((item as any)?.dayNarrativeOverview);
  if (itemDaySnap) {
    const journeyText = extractQuoteNarrativeAndOverview(quote);
    if (!journeyText || formatRichContentForDisplay(itemDaySnap) !== formatRichContentForDisplay(journeyText)) {
      return itemDaySnap;
    }
  }

  // Empty day-wise narrative MUST stay empty — NEVER fall back to Journey Narrative.
  return undefined;
}

export function buildBookingItemFromQuoteItem(params: {
  item: QuoteItem;
  quote: Quotation;
  masterProduct?: Product | null;
  masterHotel?: Hotel | null;
  finalSellingPrice: number;
  netCost: number;
  quotationSequence?: number;
  daySequence?: number;
  dayItemSequence?: number;
  originalNetCurrency?: CurrencyCode;
}): BookingItem {
  const { item, quote, masterProduct, masterHotel, finalSellingPrice, netCost } = params;
  const itemAny = item as any;
  const cfg = (item.configuration_snapshot || {}) as Record<string, any>;
  const selOpts = (item.selected_options || {}) as Record<string, any>;
  const contentSnap = (item.contentSnapshot || {}) as Record<string, any>;
  const hotelIdRef = itemAny.hotelId || (item.product as any)?.hotelId;
  const isHotelItem = Boolean(itemAny.isHotel || itemAny.isManualHotel || item.product?.isManualHotel || masterHotel);

  const stableItemId =
    item.id || `bitem-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

  const quoteSeqLookup =
    params.daySequence !== undefined && params.dayItemSequence !== undefined && params.quotationSequence !== undefined
      ? undefined
      : computeQuoteDayItemSequenceMap(quote);
  const seqFromQuote = quoteSeqLookup
    ? (item.id ? quoteSeqLookup.byItemId.get(item.id) : undefined) ||
      (item.quotationItemId ? quoteSeqLookup.byItemId.get(item.quotationItemId) : undefined)
    : undefined;

  const resolvedQuotationSequence: number | undefined = (() => {
    if (typeof params.quotationSequence === 'number' && Number.isFinite(params.quotationSequence) && params.quotationSequence >= 1) {
      return Math.floor(params.quotationSequence);
    }
    if (seqFromQuote?.reliable && seqFromQuote.quotationSequence !== undefined) {
      return seqFromQuote.quotationSequence;
    }
    if (typeof item.quotationSequence === 'number' && Number.isFinite(item.quotationSequence) && item.quotationSequence >= 1) {
      return Math.floor(item.quotationSequence);
    }
    const idxInQuote = Array.isArray(quote.items) ? quote.items.findIndex(qi => qi.id && qi.id === item.id) : -1;
    return idxInQuote >= 0 ? idxInQuote + 1 : undefined;
  })();

  const resolvedDaySequence: number | undefined = (() => {
    if (typeof params.daySequence === 'number' && Number.isFinite(params.daySequence) && params.daySequence >= 1) {
      return Math.floor(params.daySequence);
    }
    if (seqFromQuote?.reliable && seqFromQuote.daySequence !== undefined) {
      return seqFromQuote.daySequence;
    }
    if (typeof item.daySequence === 'number' && Number.isFinite(item.daySequence) && item.daySequence >= 1) {
      return Math.floor(item.daySequence);
    }
    return undefined;
  })();

  const resolvedDayItemSequence: number | undefined = (() => {
    if (typeof params.dayItemSequence === 'number' && Number.isFinite(params.dayItemSequence) && params.dayItemSequence >= 1) {
      return Math.floor(params.dayItemSequence);
    }
    if (seqFromQuote?.reliable && seqFromQuote.dayItemSequence !== undefined) {
      return seqFromQuote.dayItemSequence;
    }
    if (typeof item.dayItemSequence === 'number' && Number.isFinite(item.dayItemSequence) && item.dayItemSequence >= 1) {
      return Math.floor(item.dayItemSequence);
    }
    return undefined;
  })();

  const resolvedQuoteVersionNum = Number(quote.snapshotVersion || quote.versionNumber || quote.latestVersion || quote.version || 1);
  const resolvedQuotationVersionId =
    quote.latestVersionId ||
    (quote.id ? `${quote.id}-v${resolvedQuoteVersionNum}` : undefined);

  const resolvedCat = resolveAuthoritativeCategory(
    {
      id: stableItemId,
      productId: item.product?.id || item.productId || '',
      productName: item.product?.name || item.customTitle || item.title || item.productName || '',
      category: item.product?.category || item.category || item.product?.productType,
      productType: item.product?.productType,
      hotelId: hotelIdRef,
      isHotel: isHotelItem,
      travelDate: item.travelDate || quote.travelStartDate || '',
      adults: item.pax?.adults ?? 1,
      children: item.pax?.children ?? 0,
      infants: item.pax?.infants ?? 0,
      totalPax: (item.pax?.adults ?? 1) + (item.pax?.children ?? 0) + (item.pax?.infants ?? 0),
      unitSellingPrice: finalSellingPrice,
      totalPrice: finalSellingPrice,
      currency: quote.currency || 'USD',
      supplierStatus: 'PENDING_DISPATCH'
    } as BookingItem,
    masterProduct || item.product || null,
    masterHotel || null,
    { respectConfirmedSnapshot: false }
  );

  // Separate Description vs Narrative vs Overview — strictly per-activity, never truncated or fabricated
  const descSnap = pickNonEmptyString(
    contentSnap.description,
    cfg.serviceDescription,
    cfg.description,
    masterProduct?.longDescription,
    masterProduct?.description,
    item.product?.longDescription,
    item.product?.description,
    masterHotel?.description
  );

  const narrativeSnap = pickNonEmptyString(
    itemAny.serviceNarrative,
    itemAny.narrative,
    contentSnap.narrative,
    cfg.serviceNarrative,
    cfg.narrative,
    masterProduct?.narrative,
    item.product?.narrative,
    masterHotel?.narrative
  );

  const overviewSnap = pickNonEmptyString(
    itemAny.serviceOverview,
    itemAny.overview,
    contentSnap.overview,
    contentSnap.overviewSpecifications,
    contentSnap.shortDescription,
    cfg.serviceOverview,
    cfg.overview,
    masterProduct?.overview,
    masterProduct?.shortDescription,
    masterProduct?.summary,
    item.product?.overview,
    item.product?.shortDescription,
    masterHotel?.overview,
    masterHotel?.shortDescription
  );

  // Authoritative Itinerary Day reference ONLY (Daywise Narrative & Overview lives ONCE on Booking.itineraryDays,
  // associated via itineraryDayId — NEVER duplicated onto every individual Booking Service Item)
  const dayAssociation = resolveQuoteDayAssociation(item, quote);

  // Exact Ticket Tier preservation (never default to Tier 1)
  const ticketTierId = pickNonEmptyString(
    item.ticketTierId,
    (item.calculation as any)?.selectedTicketTierId,
    selOpts.ticketTierId,
    cfg.ticketTierId,
    item.metadata?.ticketTierId
  );
  const ticketTierName = pickNonEmptyString(
    item.ticketTierName,
    (item.calculation as any)?.selectedTicketTierName,
    selOpts.ticketTierName,
    cfg.ticketTierName,
    item.metadata?.ticketTierName
  );
  const ticketTierDescription = pickNonEmptyString(
    item.ticketTierDescription,
    (item.calculation as any)?.selectedTicketTierDescription,
    selOpts.ticketTierDescription,
    cfg.ticketTierDescription
  );

  // Exact Vehicle fields ONLY if explicitly present on quote item / transport product (never infer from pax)
  const isTransport = isTransportServiceCategory({
    category: resolvedCat.sourceCategoryLabel || item.product?.category || item.category,
    productType: item.product?.productType,
    service_type: item.service_type,
    categoryId: resolvedCat.categoryId,
    fleetAllocations: itemAny.fleetAllocations,
    fleetSnapshot: itemAny.fleetSnapshot || cfg.fleetSnapshot,
    configuration_snapshot: cfg
  } as any) || resolvedCat.categoryId === 'TRANSFER';

  const quoteFleetAllocations: any[] = isTransport
    ? (Array.isArray(itemAny.fleetAllocations) && itemAny.fleetAllocations.length > 0
        ? itemAny.fleetAllocations
        : Array.isArray(itemAny.fleetSnapshot?.selectedVehicles) && itemAny.fleetSnapshot.selectedVehicles.length > 0
          ? itemAny.fleetSnapshot.selectedVehicles
          : Array.isArray(cfg.fleetAllocations) && cfg.fleetAllocations.length > 0
            ? cfg.fleetAllocations
            : [])
    : [];
  const quoteFleetLabel =
    quoteFleetAllocations.length > 0
      ? quoteFleetAllocations
          .map((a: any) => `${Math.max(1, Number(a.quantity) || 1)} × ${a.vehicleNameSnapshot || a.vehicleName || 'Vehicle'}`)
          .join(' + ')
      : undefined;
  const quoteFleetCount =
    quoteFleetAllocations.length > 0
      ? quoteFleetAllocations.reduce((s: number, a: any) => s + Math.max(1, Number(a.quantity) || 1), 0)
      : undefined;
  const quoteFleetCapacity =
    quoteFleetAllocations.length > 0
      ? quoteFleetAllocations.reduce(
          (s: number, a: any) => s + Math.max(1, Number(a.quantity) || 1) * Math.max(1, Number(a.usablePassengerCapacity) || 1),
          0
        )
      : undefined;
  const quoteFleetLuggage =
    quoteFleetAllocations.length > 0
      ? `${quoteFleetAllocations.reduce(
          (s: number, a: any) => s + Math.max(1, Number(a.quantity) || 1) * Math.max(0, Number(a.luggageCapacity) || 0),
          0
        )} Suitcases`
      : undefined;

  const vehicleType = isTransport
    ? pickNonEmptyString(
        quoteFleetLabel,
        itemAny.vehicleType,
        item.vehicleTypeSnapshot,
        itemAny.transferDetails?.vehicleType,
        cfg.vehicleType,
        selOpts.vehicleType,
        masterProduct?.vehicleConfig?.vehicleType,
        masterProduct?.vehicleTypeSnapshot
      )
    : undefined;
  const vehicleCategory = isTransport
    ? pickNonEmptyString(
        quoteFleetAllocations.length > 1 ? `Mixed Fleet (${quoteFleetAllocations.length} Vehicle Types)` : undefined,
        itemAny.vehicleCategory,
        cfg.vehicleCategory,
        selOpts.vehicleCategory
      )
    : undefined;
  const vehicleSeaterCapacity = isTransport
    ? (quoteFleetCapacity ?? itemAny.vehicleSeaterCapacity ?? item.vehicleCapacitySnapshot ?? cfg.vehicleSeaterCapacity ?? masterProduct?.vehicleConfig?.maxSeats)
    : undefined;
  const vehicleCount = isTransport
    ? (quoteFleetCount ?? itemAny.vehicleCount ?? cfg.vehicleCount ?? selOpts.vehicleCount)
    : undefined;
  const luggageCapacity = isTransport
    ? pickNonEmptyString(quoteFleetLuggage, itemAny.luggageCapacity, cfg.luggageCapacity, selOpts.luggageCapacity)
    : undefined;

  const destination = pickNonEmptyString(
    item.product?.destinationName,
    item.product?.destination,
    quote.destination
  );
  const cityHub = pickNonEmptyString(
    itemAny.hubName,
    item.product?.city,
    masterProduct?.city,
    itemAny.manualHotelDetails?.cityHub,
    destination
  );

  const selectedAddonNames = Array.isArray(item.selectedAddonIds) && item.selectedAddonIds.length > 0
    ? item.selectedAddonIds.map(
        aid => masterProduct?.addons?.find(a => a.id === aid)?.name || item.product?.addons?.find(a => a.id === aid)?.name || aid
      )
    : [];

  const inclusionsList =
    contentSnap.inclusions?.length
      ? contentSnap.inclusions
      : masterProduct?.inclusions?.length
      ? masterProduct.inclusions
      : item.product?.inclusions;
  const exclusionsList =
    contentSnap.exclusions?.length
      ? contentSnap.exclusions
      : masterProduct?.exclusions?.length
      ? masterProduct.exclusions
      : item.product?.exclusions;

  const serviceDateVal =
    pickNonEmptyString(item.travelDate, item.checkInDate, itemAny.manualHotelDetails?.checkInDate, quote.travelStartDate) ||
    new Date().toISOString().split('T')[0];

  const startTimeVal = pickNonEmptyString(item.serviceTime, cfg.startTime, cfg.serviceTime, selOpts.serviceTime);
  const reportingTimeVal = pickNonEmptyString(itemAny.reportingTime, cfg.reportingTime, selOpts.reportingTime);
  const meetingPointVal = pickNonEmptyString(
    itemAny.meetingPoint,
    cfg.meetingPoint,
    selOpts.meetingPoint,
    masterProduct?.meetingPoint,
    item.product?.meetingPoint
  );
  const pickupLocationVal = pickNonEmptyString(
    itemAny.pickupLocation,
    itemAny.transferDetails?.pickupLocation,
    cfg.pickupLocation,
    cfg.pickupPoint,
    selOpts.pickupLocation,
    masterProduct?.pickupPoint,
    masterProduct?.pickupInformation
  );
  const dropoffLocationVal = pickNonEmptyString(
    itemAny.dropoffLocation,
    itemAny.transferDetails?.dropoffLocation,
    cfg.dropoffLocation,
    cfg.dropoffPoint,
    selOpts.dropoffLocation,
    masterProduct?.dropoffLocation,
    masterProduct?.dropoffPoint
  );
  const operationalInstructionsVal = pickNonEmptyString(
    itemAny.operationalInstructions,
    item.notes,
    cfg.importantInstructions,
    selOpts.operationalInstructions,
    masterProduct?.importantInformation?.join('\n')
  );

  const adults = item.pax?.adults ?? 1;
  const children = item.pax?.children ?? 0;
  const infants = item.pax?.infants ?? 0;

  const quoteCurrency = (quote.currency || 'USD') as CurrencyCode;
  const resolvedOriginalNetCurrency = (
    params.originalNetCurrency ||
    itemAny.supplierCurrency ||
    (item.calculation as any)?.netCurrency ||
    (item.pricing_snapshot as any)?.sourceCurrency ||
    quoteCurrency
  ) as CurrencyCode;

  return {
    id: stableItemId,
    serviceItemId: stableItemId,
    productId: item.product?.id || item.productId || 'prod-custom',
    productName: item.customTitle || item.product?.name || item.productName || item.title || 'Custom Travel Service',
    productSku: item.product?.sku || 'SKU-CUSTOM',
    destination: destination || 'Destination',
    destinationName: destination || 'Destination',
    hub: cityHub,
    cityHub,
    city: cityHub || 'City',
    category: masterProduct?.category?.trim() || item.product?.category?.trim() || (resolvedCat.source !== 'SERVICE_ITEM_SNAPSHOT' ? resolvedCat.categoryLabel : (itemAny.sourceCategoryLabel || item.category || '')),
    categoryId: resolvedCat.categoryId,
    ...(resolvedCat.productCategoryEnum ? { productCategoryEnum: resolvedCat.productCategoryEnum } : {}),
    sourceCategoryLabel: masterProduct?.category?.trim() || item.product?.category?.trim() || resolvedCat.sourceCategoryLabel || '',
    categorySnapshotLocked: Boolean(masterProduct?.category?.trim() || item.product?.category?.trim() || resolvedCat.sourceCategoryLabel),
    ...(resolvedQuotationSequence !== undefined ? { quotationSequence: resolvedQuotationSequence } : {}),
    ...(quote.id ? { sourceQuoteId: quote.id, quotationId: quote.id } : {}),
    ...(resolvedQuotationVersionId ? { quotationVersionId: resolvedQuotationVersionId } : {}),
    sourceQuoteVersion: resolvedQuoteVersionNum,
    sourceQuoteItemId: item.quotationItemId || item.id || stableItemId,
    quotationItemId: item.quotationItemId || item.id || stableItemId,
    productType: item.product?.productType,
    service_type: itemAny.service_type,
    itemType: itemAny.itemType,
    hotelId: hotelIdRef,
    isHotel: isHotelItem,
    isManualHotel: Boolean(itemAny.isManualHotel || item.product?.isManualHotel),
    manualHotelDetails: itemAny.manualHotelDetails,
    accommodationType: itemAny.accommodationType || item.product?.accommodationType,
    travelDate: serviceDateVal,
    serviceDate: serviceDateVal,
    ...(startTimeVal ? { serviceTime: startTimeVal, startTime: startTimeVal } : {}),
    ...(reportingTimeVal ? { reportingTime: reportingTimeVal } : {}),
    ...(meetingPointVal ? { meetingPoint: meetingPointVal } : {}),
    ...(pickupLocationVal ? { pickupLocation: pickupLocationVal } : {}),
    ...(dropoffLocationVal ? { dropoffLocation: dropoffLocationVal } : {}),
    ...(vehicleType ? { vehicleType } : {}),
    ...(vehicleCategory ? { vehicleCategory } : {}),
    ...(vehicleSeaterCapacity !== undefined ? { vehicleSeaterCapacity } : {}),
    ...(vehicleCount !== undefined ? { vehicleCount } : {}),
    ...(luggageCapacity ? { luggageCapacity } : {}),
    ...(quoteFleetAllocations.length > 0
      ? { fleetAllocations: JSON.parse(JSON.stringify(quoteFleetAllocations)) }
      : {}),
    ...((itemAny.fleetSnapshot || cfg.fleetSnapshot || itemAny.metadata?.fleetSnapshot)
      ? {
          fleetSnapshot: JSON.parse(
            JSON.stringify(itemAny.fleetSnapshot || cfg.fleetSnapshot || itemAny.metadata?.fleetSnapshot)
          )
        }
      : {}),
    ...(ticketTierId ? { ticketTierId } : {}),
    ...(ticketTierName ? { ticketTierName } : {}),
    ...(ticketTierDescription ? { ticketTierDescription } : {}),
    adults,
    children,
    infants,
    totalPax: adults + children + infants,
    selectedAddonNames,
    ...(item.selected_options ? { selected_options: item.selected_options, selectedOptions: item.selected_options } : {}),
    ...(item.configuration_snapshot ? { configuration_snapshot: item.configuration_snapshot } : {}),
    ...(item.pricing_snapshot ? { pricing_snapshot: item.pricing_snapshot } : {}),
    ...(item.railJourneyDetails ? { routeDetails: `${item.railJourneyDetails.originStationName} -> ${item.railJourneyDetails.destinationStationName}` } : {}),
    unitNetPrice: netCost,
    netPrice: netCost > 0 ? netCost : undefined,
    ...(netCost > 0 ? { originalNetPrice: netCost, originalNetCurrency: resolvedOriginalNetCurrency } : {}),
    supplierCurrency: resolvedOriginalNetCurrency,
    unitSellingPrice: finalSellingPrice,
    sellingPrice: roundCurrency(finalSellingPrice),
    totalPrice: finalSellingPrice,
    currency: quoteCurrency,
    supplierStatus: 'PENDING_DISPATCH',
    ...(item.notes ? { supplierNotes: item.notes } : {}),
    ...(operationalInstructionsVal ? { operationalInstructions: operationalInstructionsVal } : {}),
    ...(descSnap ? { serviceDescription: descSnap } : {}),
    ...(narrativeSnap ? { serviceNarrative: narrativeSnap } : {}),
    ...(overviewSnap ? { serviceOverview: overviewSnap } : {}),
    ...(dayAssociation.reliable && dayAssociation.dayNumber !== undefined
      ? {
          dayNumber: dayAssociation.dayNumber,
          daySequence: resolvedDaySequence ?? dayAssociation.daySequence ?? dayAssociation.dayNumber
        }
      : {}),
    ...(dayAssociation.reliable && resolvedDayItemSequence !== undefined
      ? { dayItemSequence: resolvedDayItemSequence }
      : {}),
    ...(dayAssociation.reliable && dayAssociation.dayId
      ? { dayId: dayAssociation.dayId, itineraryDayId: dayAssociation.itineraryDayId || dayAssociation.dayId }
      : {}),
    ...(dayAssociation.reliable && dayAssociation.dayTheme
      ? { dayTheme: dayAssociation.dayTheme }
      : {}),
    ...(!dayAssociation.reliable
      ? {
          narrativeReviewRequired: true,
          narrativeReviewReason: dayAssociation.ambiguousReason,
          sequenceReviewRequired: true,
          sequenceReviewReason: dayAssociation.ambiguousReason
        }
      : {}),
    ...(inclusionsList?.length ? { inclusions: inclusionsList } : {}),
    ...(exclusionsList?.length ? { exclusions: exclusionsList } : {}),
    ...(item.visaSnapshot ? { visaSnapshot: item.visaSnapshot } : {}),
    ...(item.contentSnapshot ? { contentSnapshot: item.contentSnapshot } : {}),
    ...(quote.authoritativeSnapshot?.snapshotId
      ? { pricingSnapshotId: quote.authoritativeSnapshot.snapshotId }
      : {}),
    ...(quote.authoritativeSnapshot?.versionNumber
      ? { pricingSnapshotVersion: quote.authoritativeSnapshot.versionNumber }
      : {})
  };
}

/**
 * Safely backfills missing Narrative & Overview and operational specifications on existing Bookings
 * strictly from their linked confirmed quotation, NEVER overwriting already populated or
 * manually edited booking fields and NEVER mutating historical pricing or snapshots.
 */
export function syncMissingServiceContentFromQuotation(
  booking: Booking,
  quote: Quotation | null | undefined,
  products: Product[] = [],
  hotels: Hotel[] = []
): {
  changed: boolean;
  updatedBooking: Booking;
  backfilledFieldsCount: number;
  flaggedForReviewCount: number;
} {
  if (!booking || !quote) {
    return { changed: false, updatedBooking: booking, backfilledFieldsCount: 0, flaggedForReviewCount: 0 };
  }

  let changed = false;
  let backfilledFieldsCount = 0;
  let flaggedForReviewCount = 0;
  const productMap = new Map<string, Product>();
  products.forEach(p => { if (p?.id) productMap.set(p.id, p); });
  const hotelMap = new Map<string, Hotel>();
  hotels.forEach(h => { if (h?.id) hotelMap.set(h.id, h); });

  const quoteOverview = extractQuoteNarrativeAndOverview(quote);
  const quoteDayMaps = extractQuoteDayMaps(quote);
  const quoteItineraryDays = extractAuthoritativeItineraryDays(quote);
  const quoteSeqResult = computeQuoteDayItemSequenceMap(quote);

  let nextItineraryOverview = booking.itineraryOverview;
  let nextBookingNarrative = booking.bookingNarrative;
  let nextDayOverviews = booking.dayOverviews ? { ...booking.dayOverviews } : undefined;
  let nextDayDescriptions = booking.dayDescriptions ? { ...booking.dayDescriptions } : undefined;
  let nextDayThemes = booking.dayThemes ? { ...booking.dayThemes } : undefined;
  let nextDayNotes = booking.dayNotes ? { ...booking.dayNotes } : undefined;
  let nextItineraryDays = Array.isArray(booking.itineraryDays) && booking.itineraryDays.length > 0
    ? booking.itineraryDays.map(d => ({ ...d }))
    : undefined;

  if (!nextItineraryDays && quoteItineraryDays.length > 0) {
    nextItineraryDays = quoteItineraryDays;
    changed = true;
    backfilledFieldsCount++;
  } else if (nextItineraryDays && quoteItineraryDays.length > 0) {
    // Non-destructively merge missing itinerary day entries or missing day-level narrative/metadata
    for (const qDay of quoteItineraryDays) {
      const existing = nextItineraryDays.find(
        d =>
          (qDay.itineraryDayId && (d.itineraryDayId === qDay.itineraryDayId || d.dayId === qDay.itineraryDayId)) ||
          d.dayNumber === qDay.dayNumber
      );
      if (!existing) {
        nextItineraryDays.push({ ...qDay });
        changed = true;
        backfilledFieldsCount++;
      } else {
        if (!pickNonEmptyString(existing.narrativeOverview, existing.overview) && pickNonEmptyString(qDay.narrativeOverview, qDay.overview)) {
          const authNarr = pickNonEmptyString(qDay.narrativeOverview, qDay.overview)!;
          existing.narrativeOverview = authNarr;
          existing.overview = authNarr;
          changed = true;
          backfilledFieldsCount++;
        }
        if (!pickNonEmptyString(existing.theme) && qDay.theme) {
          existing.theme = qDay.theme;
          changed = true;
          backfilledFieldsCount++;
        }
        if (!pickNonEmptyString(existing.hubName) && qDay.hubName) {
          existing.hubName = qDay.hubName;
          changed = true;
          backfilledFieldsCount++;
        }
        if (!pickNonEmptyString(existing.destinationName) && qDay.destinationName) {
          existing.destinationName = qDay.destinationName;
          changed = true;
          backfilledFieldsCount++;
        }
        if (!pickNonEmptyString(existing.date) && qDay.date) {
          existing.date = qDay.date;
          changed = true;
          backfilledFieldsCount++;
        }
      }
    }
  }

  if (!pickNonEmptyString(nextItineraryOverview) && quoteOverview) {
    nextItineraryOverview = quoteOverview;
    changed = true;
    backfilledFieldsCount++;
  }
  if (!pickNonEmptyString(nextBookingNarrative) && quoteOverview) {
    nextBookingNarrative = quoteOverview;
    changed = true;
    backfilledFieldsCount++;
  }

  const mergeMissingDayMap = (
    existingMap: Record<number, string> | undefined,
    sourceMap: Record<number, string>
  ): Record<number, string> | undefined => {
    const sourceEntries = Object.entries(sourceMap);
    if (sourceEntries.length === 0) return existingMap;
    const merged: Record<number, string> = { ...(existingMap || {}) };
    let localChanged = false;
    for (const [k, v] of sourceEntries) {
      const dayNum = Number(k);
      if (!Number.isInteger(dayNum) || dayNum < 1) continue;
      if (!pickNonEmptyString(merged[dayNum]) && pickNonEmptyString(v)) {
        merged[dayNum] = v.trim();
        localChanged = true;
        backfilledFieldsCount++;
      }
    }
    if (localChanged) {
      changed = true;
      return merged;
    }
    return existingMap;
  };

  nextDayOverviews = mergeMissingDayMap(nextDayOverviews, quoteDayMaps.dayOverviews);
  nextDayDescriptions = mergeMissingDayMap(nextDayDescriptions, quoteDayMaps.dayDescriptions);
  nextDayThemes = mergeMissingDayMap(nextDayThemes, quoteDayMaps.dayThemes);
  nextDayNotes = mergeMissingDayMap(nextDayNotes, quoteDayMaps.dayNotes);

  // Set of known Journey-level narrative texts to detect & repair legacy Journey leaks on Service Items
  const journeyTextsNormalized = new Set(
    [quoteOverview, booking.itineraryOverview, booking.bookingNarrative]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map(s => formatRichContentForDisplay(s))
  );

  const quoteItems = Array.isArray(quote.items) ? quote.items : [];
  // Count occurrences per productId and (productId + date/day) so fallback matching NEVER guesses across ambiguous duplicates
  const quoteProductCounts = new Map<string, number>();
  const quoteProductDateCounts = new Map<string, number>();
  quoteItems.forEach(qi => {
    const pid = qi.product?.id || qi.productId || '';
    if (pid) {
      quoteProductCounts.set(pid, (quoteProductCounts.get(pid) || 0) + 1);
      const qDate = (qi.travelDate || qi.checkInDate || '').slice(0, 10);
      if (qDate) {
        const key = `${pid}__${qDate}`;
        quoteProductDateCounts.set(key, (quoteProductDateCounts.get(key) || 0) + 1);
      }
    }
  });
  const bookingProductCounts = new Map<string, number>();
  const bookingProductDateCounts = new Map<string, number>();
  (booking.items || []).forEach(bi => {
    if (bi.productId) {
      bookingProductCounts.set(bi.productId, (bookingProductCounts.get(bi.productId) || 0) + 1);
      const bDate = (bi.serviceDate || bi.travelDate || '').slice(0, 10);
      if (bDate) {
        const key = `${bi.productId}__${bDate}`;
        bookingProductDateCounts.set(key, (bookingProductDateCounts.get(key) || 0) + 1);
      }
    }
  });

  const nextItemsRaw = (booking.items || []).map(existingItem => {
    // 1. Exact stable ID match first (authoritative per-activity isolation)
    const refIds = new Set(
      [existingItem.quotationItemId, existingItem.sourceQuoteItemId, existingItem.id].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0
      )
    );
    let matchedQuoteItem = quoteItems.find(
      qi => (qi.id && refIds.has(qi.id)) || (qi.quotationItemId && refIds.has(qi.quotationItemId))
    );

    // 2. Unique (productId + exact serviceDate) match ONLY when unique on both sides (safe for repeated products on different days)
    if (!matchedQuoteItem && existingItem.productId) {
      const bDate = (existingItem.serviceDate || existingItem.travelDate || '').slice(0, 10);
      if (bDate) {
        const key = `${existingItem.productId}__${bDate}`;
        if (quoteProductDateCounts.get(key) === 1 && bookingProductDateCounts.get(key) === 1) {
          matchedQuoteItem = quoteItems.find(
            qi =>
              (qi.product?.id || qi.productId) === existingItem.productId &&
              (qi.travelDate || qi.checkInDate || '').slice(0, 10) === bDate
          );
        }
      }
    }

    // 3. Unique productId match fallback ONLY if unique in both quote & booking (prevents cross-activity leakage)
    if (
      !matchedQuoteItem &&
      existingItem.productId &&
      quoteProductCounts.get(existingItem.productId) === 1 &&
      bookingProductCounts.get(existingItem.productId) === 1
    ) {
      matchedQuoteItem = quoteItems.find(
        qi => (qi.product?.id || qi.productId) === existingItem.productId
      );
    }

    const patched: BookingItem = { ...existingItem };
    let itemChanged = false;

    const fillIfMissing = <K extends keyof BookingItem>(key: K, val: BookingItem[K] | undefined) => {
      if (val === undefined || val === null) return;
      const current = patched[key];
      const isEmptyString = typeof current === 'string' && current.trim().length === 0;
      const isEmptyArray = Array.isArray(current) && current.length === 0;
      if (current === undefined || current === null || isEmptyString || isEmptyArray) {
        if (typeof val === 'string' && val.trim().length === 0) return;
        if (Array.isArray(val) && val.length === 0) return;
        patched[key] = val;
        itemChanged = true;
        backfilledFieldsCount++;
      }
    };

    // Resolve day-wise association & narrative (from matchedQuoteItem if present, else existingItem against quote)
    const dayAssocSource = matchedQuoteItem || existingItem;
    const dayAssoc = resolveQuoteDayAssociation(dayAssocSource, quote);
    const authoritativeDayNarrative = extractQuoteDayNarrativeAndOverview(quote, dayAssoc, dayAssocSource);

    const existingDayNarr = pickNonEmptyString(existingItem.dayNarrativeOverview);
    const existingQuoteNarr = pickNonEmptyString(existingItem.quotationNarrativeOverview);
    const formattedAuthDayNarr = authoritativeDayNarrative
      ? formatRichContentForDisplay(authoritativeDayNarrative)
      : '';
    const existingDayNarrIsJourneyLeak =
      Boolean(existingDayNarr) &&
      journeyTextsNormalized.has(formatRichContentForDisplay(existingDayNarr!)) &&
      (!formattedAuthDayNarr || formattedAuthDayNarr !== formatRichContentForDisplay(existingDayNarr!));
    const existingQuoteNarrIsJourneyLeak =
      Boolean(existingQuoteNarr) &&
      journeyTextsNormalized.has(formatRichContentForDisplay(existingQuoteNarr!)) &&
      (!formattedAuthDayNarr || formattedAuthDayNarr !== formatRichContentForDisplay(existingQuoteNarr!));
    const hasJourneyLeak =
      (existingDayNarrIsJourneyLeak && (!existingQuoteNarr || existingQuoteNarrIsJourneyLeak)) ||
      (existingQuoteNarrIsJourneyLeak && (!existingDayNarr || existingDayNarrIsJourneyLeak));

    if (dayAssoc.reliable) {
      fillIfMissing('dayNumber', dayAssoc.dayNumber);
      fillIfMissing('daySequence', dayAssoc.daySequence ?? dayAssoc.dayNumber);
      fillIfMissing('dayId', dayAssoc.dayId);
      fillIfMissing('itineraryDayId', dayAssoc.itineraryDayId || dayAssoc.dayId);
      fillIfMissing('dayTheme', dayAssoc.dayTheme);

      // Clean up erroneous legacy Journey-level narrative leaks on service items WITHOUT duplicating
      // the parent day's narrative onto every activity (the day narrative lives once on booking.itineraryDays).
      // Preserve any valid non-Journey historical fields intact without overwriting historical data.
      if (hasJourneyLeak) {
        if (existingDayNarrIsJourneyLeak) {
          delete patched.dayNarrativeOverview;
          itemChanged = true;
          backfilledFieldsCount++;
        }
        if (existingQuoteNarrIsJourneyLeak) {
          delete patched.quotationNarrativeOverview;
          itemChanged = true;
          backfilledFieldsCount++;
        }
      } else {
        if (existingDayNarrIsJourneyLeak) {
          delete patched.dayNarrativeOverview;
          itemChanged = true;
          backfilledFieldsCount++;
        }
        if (existingQuoteNarrIsJourneyLeak) {
          delete patched.quotationNarrativeOverview;
          itemChanged = true;
          backfilledFieldsCount++;
        }
      }
      if (patched.narrativeReviewRequired) {
        delete patched.narrativeReviewRequired;
        delete patched.narrativeReviewReason;
        itemChanged = true;
      }
    } else {
      // Unmappable legacy item: NEVER assign wrong day or Journey Narrative — flag for Admin review!
      if (existingDayNarrIsJourneyLeak) {
        delete patched.dayNarrativeOverview;
        itemChanged = true;
        backfilledFieldsCount++;
      }
      if (existingQuoteNarrIsJourneyLeak) {
        delete patched.quotationNarrativeOverview;
        itemChanged = true;
        backfilledFieldsCount++;
      }
      if (!patched.dayNarrativeOverview && !patched.narrativeReviewRequired) {
        patched.narrativeReviewRequired = true;
        patched.narrativeReviewReason = dayAssoc.ambiguousReason;
        itemChanged = true;
        flaggedForReviewCount++;
      }
      if (!patched.sequenceReviewRequired) {
        patched.sequenceReviewRequired = true;
        patched.sequenceReviewReason =
          dayAssoc.ambiguousReason ||
          'Original itinerary day association could not be reliably matched. Admin review required.';
        itemChanged = true;
        flaggedForReviewCount++;
      }
    }

    if (!matchedQuoteItem) {
      // Historical item could not be reliably matched to the linked quotation version -> flag for Admin review (NEVER fabricate an order)
      const missingSeqFields =
        typeof patched.daySequence !== 'number' ||
        patched.daySequence < 1 ||
        typeof patched.dayItemSequence !== 'number' ||
        patched.dayItemSequence < 1 ||
        typeof patched.quotationSequence !== 'number' ||
        patched.quotationSequence < 1;
      if (missingSeqFields && !patched.sequenceReviewRequired) {
        patched.sequenceReviewRequired = true;
        patched.sequenceReviewReason =
          'Original day-wise quotation sequence could not be deterministically matched for this legacy service item. Admin review required.';
        itemChanged = true;
        flaggedForReviewCount++;
      }
      if (itemChanged) {
        changed = true;
        return patched;
      }
      return existingItem;
    }

    const matchedQuoteIdx = quoteItems.indexOf(matchedQuoteItem);
    const seqInfo =
      (matchedQuoteItem.id ? quoteSeqResult.byItemId.get(matchedQuoteItem.id) : undefined) ||
      (matchedQuoteItem.quotationItemId ? quoteSeqResult.byItemId.get(matchedQuoteItem.quotationItemId) : undefined) ||
      (matchedQuoteIdx >= 0 ? quoteSeqResult.byIndex[matchedQuoteIdx] : undefined);

    const masterProduct = matchedQuoteItem.product?.id
      ? productMap.get(matchedQuoteItem.product.id) || matchedQuoteItem.product
      : matchedQuoteItem.product;
    const hotelIdRef = (matchedQuoteItem as any).hotelId || (matchedQuoteItem.product as any)?.hotelId || existingItem.hotelId;
    const masterHotel = hotelIdRef ? hotelMap.get(hotelIdRef) || null : null;

    const mapped = buildBookingItemFromQuoteItem({
      item: matchedQuoteItem,
      quote,
      masterProduct,
      masterHotel,
      finalSellingPrice: existingItem.unitSellingPrice ?? existingItem.totalPrice ?? 0,
      netCost: existingItem.unitNetPrice ?? existingItem.netPrice ?? 0,
      quotationSequence: seqInfo?.reliable ? seqInfo.quotationSequence : undefined,
      daySequence: seqInfo?.reliable ? seqInfo.daySequence : undefined,
      dayItemSequence: seqInfo?.reliable ? seqInfo.dayItemSequence : undefined
    });

    fillIfMissing('serviceItemId', existingItem.id || mapped.serviceItemId);
    fillIfMissing('quotationId', mapped.quotationId);
    fillIfMissing('quotationVersionId', mapped.quotationVersionId);
    fillIfMissing('quotationItemId', mapped.quotationItemId);
    fillIfMissing('sourceQuoteId', mapped.sourceQuoteId);
    fillIfMissing('sourceQuoteVersion', mapped.sourceQuoteVersion);
    fillIfMissing('sourceQuoteItemId', mapped.sourceQuoteItemId);

    const hasAdminArrangement = Boolean(patched.itineraryArrangementUpdatedAt);
    if (seqInfo?.reliable) {
      if (!hasAdminArrangement) {
        fillIfMissing('dayNumber', seqInfo.dayNumber);
        fillIfMissing('daySequence', seqInfo.daySequence);
        fillIfMissing('dayItemSequence', seqInfo.dayItemSequence);
        fillIfMissing('itemSequence', seqInfo.dayItemSequence);
        fillIfMissing('itineraryDayId', seqInfo.itineraryDayId);
        fillIfMissing('dayId', seqInfo.itineraryDayId);
      }
      // Upgrade flat legacy quotationSequence to authoritative day-wise quotationSequence if missing or out-of-sync
      if (
        seqInfo.quotationSequence !== undefined &&
        (patched.quotationSequence === undefined || patched.quotationSequence !== seqInfo.quotationSequence)
      ) {
        patched.quotationSequence = seqInfo.quotationSequence;
        itemChanged = true;
        backfilledFieldsCount++;
      }
      if (patched.sequenceReviewRequired) {
        delete patched.sequenceReviewRequired;
        delete patched.sequenceReviewReason;
        itemChanged = true;
      }
    } else if (!hasAdminArrangement) {
      fillIfMissing('quotationSequence', mapped.quotationSequence);
      if (!patched.sequenceReviewRequired) {
        patched.sequenceReviewRequired = true;
        patched.sequenceReviewReason =
          seqInfo?.ambiguousReason ||
          'Original itinerary day association could not be reliably matched for this item. Admin review required.';
        itemChanged = true;
        flaggedForReviewCount++;
      }
    }

    fillIfMissing('categoryId', mapped.categoryId);
    fillIfMissing('productCategoryEnum', mapped.productCategoryEnum);
    fillIfMissing('sourceCategoryLabel', mapped.sourceCategoryLabel);
    fillIfMissing('originalNetPrice', mapped.originalNetPrice);
    fillIfMissing('originalNetCurrency', mapped.originalNetCurrency);
    fillIfMissing('serviceDescription', mapped.serviceDescription);
    fillIfMissing('serviceNarrative', mapped.serviceNarrative);
    fillIfMissing('serviceOverview', mapped.serviceOverview);
    fillIfMissing('destination', mapped.destination);
    fillIfMissing('destinationName', mapped.destinationName);
    fillIfMissing('hub', mapped.hub);
    fillIfMissing('cityHub', mapped.cityHub);
    fillIfMissing('serviceDate', mapped.serviceDate);
    fillIfMissing('serviceTime', mapped.serviceTime);
    fillIfMissing('startTime', mapped.startTime);
    fillIfMissing('reportingTime', mapped.reportingTime);
    fillIfMissing('meetingPoint', mapped.meetingPoint);
    fillIfMissing('pickupLocation', mapped.pickupLocation);
    fillIfMissing('dropoffLocation', mapped.dropoffLocation);
    fillIfMissing('vehicleType', mapped.vehicleType);
    fillIfMissing('vehicleCategory', mapped.vehicleCategory);
    fillIfMissing('vehicleSeaterCapacity', mapped.vehicleSeaterCapacity);
    fillIfMissing('vehicleCount', mapped.vehicleCount);
    fillIfMissing('luggageCapacity', mapped.luggageCapacity);
    fillIfMissing('ticketTierId', mapped.ticketTierId);
    fillIfMissing('ticketTierName', mapped.ticketTierName);
    fillIfMissing('ticketTierDescription', mapped.ticketTierDescription);
    fillIfMissing('selected_options', mapped.selected_options);
    fillIfMissing('selectedOptions', mapped.selectedOptions);
    fillIfMissing('inclusions', mapped.inclusions);
    fillIfMissing('exclusions', mapped.exclusions);
    fillIfMissing('operationalInstructions', mapped.operationalInstructions);
    fillIfMissing('contentSnapshot', mapped.contentSnapshot);
    fillIfMissing('pricingSnapshotId', mapped.pricingSnapshotId);
    fillIfMissing('pricingSnapshotVersion', mapped.pricingSnapshotVersion);

    if (itemChanged) {
      changed = true;
      return patched;
    }
    return existingItem;
  });

  // Persist items in authoritative day-wise quotation sequence
  const nextItems = sortItemsByQuotationSequence(nextItemsRaw);
  const originalOrderIds = (booking.items || []).map(i => i.id).join('|');
  const nextOrderIds = nextItems.map(i => i.id).join('|');
  if (originalOrderIds !== nextOrderIds) {
    changed = true;
    backfilledFieldsCount++;
  }

  if (!changed) {
    return { changed: false, updatedBooking: booking, backfilledFieldsCount: 0, flaggedForReviewCount };
  }

  return {
    changed: true,
    backfilledFieldsCount,
    flaggedForReviewCount,
    updatedBooking: {
      ...booking,
      ...(nextItineraryOverview ? { itineraryOverview: nextItineraryOverview } : {}),
      ...(nextBookingNarrative ? { bookingNarrative: nextBookingNarrative } : {}),
      ...(nextItineraryDays && nextItineraryDays.length > 0 ? { itineraryDays: nextItineraryDays } : {}),
      ...(nextDayOverviews && Object.keys(nextDayOverviews).length > 0 ? { dayOverviews: nextDayOverviews } : {}),
      ...(nextDayDescriptions && Object.keys(nextDayDescriptions).length > 0 ? { dayDescriptions: nextDayDescriptions } : {}),
      ...(nextDayThemes && Object.keys(nextDayThemes).length > 0 ? { dayThemes: nextDayThemes } : {}),
      ...(nextDayNotes && Object.keys(nextDayNotes).length > 0 ? { dayNotes: nextDayNotes } : {}),
      items: nextItems
    }
  };
}

// ============================================================================
// AUTHORITATIVE SERVICE ITEM ORDERING & ITINERARY DAY MOVE ENGINE
// ============================================================================

export interface ServiceItemDayMoveWarning {
  code: 'SERVICE_DATE_MISMATCH' | 'SUPPLIER_CONFIRMED' | 'CONSOLIDATED_ALLOCATION' | 'ACTIVE_BOOKING_ORDER';
  severity: 'warning' | 'info';
  title: string;
  message: string;
}

export interface ServiceItemArrangementDiff {
  serviceItemId: string;
  serviceItemName: string;
  changeType: 'REORDER' | 'MOVE_DAY';
  previousItineraryDayId?: string;
  newItineraryDayId?: string;
  previousDayNumber?: number;
  newDayNumber?: number;
  previousSequence?: number;
  newSequence: number;
  warnings: ServiceItemDayMoveWarning[];
}

function addDaysToIsoDate(isoDate: string, offsetDays: number): string | undefined {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return undefined;
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Formats an Itinerary Day option label consistently (e.g. "Day 1 – Tokyo").
 */
export function formatItineraryDayOptionLabel(
  day: Pick<ItineraryDayMetadata, 'dayNumber' | 'daySequence' | 'destinationName' | 'hubName' | 'theme' | 'date'>,
  options?: { includeDate?: boolean }
): string {
  const dayNum = day.dayNumber ?? day.daySequence ?? 1;
  const location = firstNonEmpty(day.hubName, day.destinationName, day.theme);
  const base = location ? `Day ${dayNum} – ${location}` : `Day ${dayNum}`;
  if (options?.includeDate && day.date) {
    return `${base} (${formatReadableDate(day.date.slice(0, 10))})`;
  }
  return base;
}

/**
 * Resolves the complete, deterministically ordered list of authoritative itinerary days
 * available in a booking (from `booking.itineraryDays`, merged with item day associations
 * and travel date span when `booking.itineraryDays` is incomplete).
 */
export function resolveBookingItineraryDays(booking: Booking | null | undefined): ItineraryDayMetadata[] {
  if (!booking) return [];

  const byId = new Map<string, ItineraryDayMetadata>();
  const byNumber = new Map<number, ItineraryDayMetadata>();

  const registerDay = (day: ItineraryDayMetadata) => {
    const dayNum =
      typeof day.dayNumber === 'number' && Number.isFinite(day.dayNumber) && day.dayNumber >= 1
        ? Math.floor(day.dayNumber)
        : typeof day.daySequence === 'number' && Number.isFinite(day.daySequence) && day.daySequence >= 1
        ? Math.floor(day.daySequence)
        : 1;
    const daySeq =
      typeof day.daySequence === 'number' && Number.isFinite(day.daySequence) && day.daySequence >= 1
        ? Math.floor(day.daySequence)
        : dayNum;
    const id = firstNonEmpty(day.itineraryDayId, day.dayId, day.id) || `day-${dayNum}`;
    const existing = byId.get(id) || byNumber.get(dayNum);
    const merged: ItineraryDayMetadata = {
      ...(existing || {}),
      ...day,
      id: existing?.id || day.id || id,
      dayId: existing?.dayId || day.dayId || id,
      itineraryDayId: existing?.itineraryDayId || day.itineraryDayId || id,
      dayNumber: existing?.dayNumber ?? dayNum,
      daySequence: existing?.daySequence ?? daySeq,
      date: firstNonEmpty(existing?.date, day.date) || undefined,
      hubName: firstNonEmpty(existing?.hubName, day.hubName) || undefined,
      destinationName: firstNonEmpty(existing?.destinationName, day.destinationName) || undefined,
      theme: firstNonEmpty(existing?.theme, day.theme) || undefined,
      narrativeOverview: firstNonEmpty(existing?.narrativeOverview, day.narrativeOverview, existing?.overview, day.overview) || undefined,
      overview: firstNonEmpty(existing?.overview, day.overview, existing?.narrativeOverview, day.narrativeOverview) || undefined,
      narrativeOverviewHtml: firstNonEmpty(existing?.narrativeOverviewHtml, day.narrativeOverviewHtml) || undefined
    };
    byId.set(merged.itineraryDayId, merged);
    if (merged.dayId) byId.set(merged.dayId, merged);
    byNumber.set(merged.dayNumber, merged);
  };

  if (Array.isArray(booking.itineraryDays)) {
    booking.itineraryDays.forEach(d => {
      if (d) registerDay(d);
    });
  }

  // Merge day metadata from booking dayOverviews/dayDescriptions/dayThemes
  const dayNumKeys = new Set<number>([
    ...Object.keys(booking.dayOverviews || {}).map(Number),
    ...Object.keys(booking.dayDescriptions || {}).map(Number),
    ...Object.keys(booking.dayThemes || {}).map(Number)
  ]);
  dayNumKeys.forEach(num => {
    if (!Number.isInteger(num) || num < 1) return;
    if (!byNumber.has(num)) {
      const startDate = booking.travelStartDate?.slice(0, 10);
      registerDay({
        id: `day-${num}`,
        dayId: `day-${num}`,
        itineraryDayId: `day-${num}`,
        dayNumber: num,
        daySequence: num,
        date: startDate ? addDaysToIsoDate(startDate, num - 1) : undefined,
        destinationName: booking.destinationName || booking.destination,
        theme: booking.dayThemes?.[num],
        narrativeOverview: firstNonEmpty(booking.dayOverviews?.[num], booking.dayDescriptions?.[num]) || undefined,
        overview: firstNonEmpty(booking.dayOverviews?.[num], booking.dayDescriptions?.[num]) || undefined
      });
    }
  });

  // Merge any itineraryDayId / dayNumber referenced on booking items
  (booking.items || []).forEach(it => {
    const rawId = firstNonEmpty(it.itineraryDayId, it.dayId);
    const num =
      typeof it.dayNumber === 'number' && Number.isFinite(it.dayNumber) && it.dayNumber >= 1
        ? Math.floor(it.dayNumber)
        : typeof it.daySequence === 'number' && Number.isFinite(it.daySequence) && it.daySequence >= 1
        ? Math.floor(it.daySequence)
        : undefined;
    if (rawId && byId.has(rawId)) return;
    if (num !== undefined && byNumber.has(num)) return;
    if (rawId || num !== undefined) {
      const resolvedNum = num ?? 1;
      const resolvedId = rawId || `day-${resolvedNum}`;
      registerDay({
        id: resolvedId,
        dayId: resolvedId,
        itineraryDayId: resolvedId,
        dayNumber: resolvedNum,
        daySequence: resolvedNum,
        date: firstNonEmpty(it.serviceDate, it.travelDate)?.slice(0, 10) || undefined,
        hubName: firstNonEmpty(it.hub, it.city) || undefined,
        destinationName: firstNonEmpty(it.destination, it.destinationName, booking.destinationName, booking.destination) || undefined,
        theme: it.dayTheme
      });
    }
  });

  // Ensure full travel date span exists when booking has start/end dates (up to reasonable cap of 60 days)
  const startIso = booking.travelStartDate && /^\d{4}-\d{2}-\d{2}/.test(booking.travelStartDate)
    ? booking.travelStartDate.slice(0, 10)
    : '';
  const endIso = booking.travelEndDate && /^\d{4}-\d{2}-\d{2}/.test(booking.travelEndDate)
    ? booking.travelEndDate.slice(0, 10)
    : '';
  if (startIso && endIso) {
    const sMs = Date.parse(`${startIso}T00:00:00Z`);
    const eMs = Date.parse(`${endIso}T00:00:00Z`);
    if (!Number.isNaN(sMs) && !Number.isNaN(eMs) && eMs >= sMs) {
      const span = Math.min(60, Math.floor((eMs - sMs) / (1000 * 60 * 60 * 24)) + 1);
      for (let dNum = 1; dNum <= span; dNum++) {
        if (!byNumber.has(dNum)) {
          registerDay({
            id: `day-${dNum}`,
            dayId: `day-${dNum}`,
            itineraryDayId: `day-${dNum}`,
            dayNumber: dNum,
            daySequence: dNum,
            date: addDaysToIsoDate(startIso, dNum - 1),
            destinationName: booking.destinationName || booking.destination
          });
        }
      }
    }
  }

  // Deduplicate by itineraryDayId and sort by daySequence / dayNumber
  const unique = new Map<string, ItineraryDayMetadata>();
  byId.forEach(d => {
    unique.set(d.itineraryDayId, d);
  });

  return Array.from(unique.values()).sort((a, b) => {
    const seqA = a.daySequence ?? a.dayNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.daySequence ?? b.dayNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return a.itineraryDayId.localeCompare(b.itineraryDayId);
  });
}

/**
 * Resolves the authoritative itinerary day metadata for a single BookingItem.
 */
function resolveItemDayMetadata(
  item: Pick<BookingItem, 'itineraryDayId' | 'dayId' | 'dayNumber' | 'daySequence'>,
  days: ItineraryDayMetadata[]
): ItineraryDayMetadata | null {
  const rawId = firstNonEmpty(item.itineraryDayId, item.dayId);
  if (rawId) {
    const byId = days.find(d => d.itineraryDayId === rawId || d.dayId === rawId || d.id === rawId);
    if (byId) return byId;
  }
  const dayNum =
    typeof item.daySequence === 'number' && item.daySequence >= 1
      ? Math.floor(item.daySequence)
      : typeof item.dayNumber === 'number' && item.dayNumber >= 1
      ? Math.floor(item.dayNumber)
      : null;
  if (dayNum !== null) {
    const byNum = days.find(d => d.daySequence === dayNum || d.dayNumber === dayNum);
    if (byNum) return byNum;
  }
  return null;
}

/**
 * Sorts booking service items strictly by authoritative itinerary day order
 * (`itineraryDayId` → `daySequence` / `dayNumber`) and within-day saved sequence
 * (`itemSequence` / `dayItemSequence`), falling back to chronological date/time only when
 * items lack explicit itinerary day/sequence metadata.
 */
export function sortBookingItemsByItineraryOrder<T extends Partial<HydratedBookingServiceItem> & BookingItem>(
  items: T[],
  booking?: Booking | null,
  itineraryDaysSnapshot?: ItineraryDayMetadata[]
): T[] {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];

  const days =
    Array.isArray(booking?.itineraryDays) && booking!.itineraryDays.length > 0
      ? booking!.itineraryDays
      : Array.isArray(itineraryDaysSnapshot)
      ? itineraryDaysSnapshot
      : [];
  const dayOrderById = new Map<string, number>();
  days.forEach((d, idx) => {
    const ord = d.daySequence ?? d.dayNumber ?? idx + 1;
    if (d.itineraryDayId) dayOrderById.set(d.itineraryDayId, ord);
    if (d.dayId) dayOrderById.set(d.dayId, ord);
    if (d.id) dayOrderById.set(d.id, ord);
  });

  const getDayOrder = (it: T): number => {
    const id = firstNonEmpty(it.itineraryDayId, it.dayId, (it as any).resolvedItineraryDayId, (it as any).resolvedDayId);
    if (id && dayOrderById.has(id)) return dayOrderById.get(id)!;
    if (typeof it.daySequence === 'number' && Number.isFinite(it.daySequence) && it.daySequence >= 1) {
      return Math.floor(it.daySequence);
    }
    if (typeof it.dayNumber === 'number' && Number.isFinite(it.dayNumber) && it.dayNumber >= 1) {
      return Math.floor(it.dayNumber);
    }
    if (typeof (it as any).resolvedDayNumber === 'number' && (it as any).resolvedDayNumber >= 1) {
      return Math.floor((it as any).resolvedDayNumber);
    }
    return Number.MAX_SAFE_INTEGER;
  };

  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const dayA = getDayOrder(a.item);
      const dayB = getDayOrder(b.item);
      if (dayA !== dayB) return dayA - dayB;

      const seqA = resolveAuthoritativeItemSequence(a.item) ?? (a.item as any).resolvedDayItemSequence;
      const seqB = resolveAuthoritativeItemSequence(b.item) ?? (b.item as any).resolvedDayItemSequence;
      const hasSeqA = typeof seqA === 'number' && Number.isFinite(seqA) && seqA >= 1;
      const hasSeqB = typeof seqB === 'number' && Number.isFinite(seqB) && seqB >= 1;
      if (hasSeqA && hasSeqB && seqA !== seqB) return seqA - seqB;
      if (hasSeqA !== hasSeqB) return hasSeqA ? -1 : 1;

      const dateA = firstNonEmpty(a.item.serviceDate, a.item.travelDate, (a.item as any).resolvedServiceDate);
      const dateB = firstNonEmpty(b.item.serviceDate, b.item.travelDate, (b.item as any).resolvedServiceDate);
      if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);

      const timeA = parseTimeToMinutes(firstNonEmpty(a.item.ticketEntryTime, a.item.pickupTime, a.item.startTime, a.item.serviceTime));
      const timeB = parseTimeToMinutes(firstNonEmpty(b.item.ticketEntryTime, b.item.pickupTime, b.item.startTime, b.item.serviceTime));
      if (timeA !== timeB) return timeA - timeB;

      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

/**
 * Evaluates operational warnings when moving a Service Item to a target Itinerary Day.
 * Never blocks valid day moves or silently modifies confirmed details; surfaces accurate warnings
 * for Admin review (date conflict, supplier confirmation, consolidated allocation, booking orders).
 */
export function evaluateServiceItemDayMoveWarnings(
  item: BookingItem,
  targetDay: ItineraryDayMetadata,
  booking: Booking
): ServiceItemDayMoveWarning[] {
  const warnings: ServiceItemDayMoveWarning[] = [];
  const targetLabel = formatItineraryDayOptionLabel(targetDay);
  const targetDateIso = targetDay.date && /^\d{4}-\d{2}-\d{2}/.test(targetDay.date)
    ? targetDay.date.slice(0, 10)
    : '';

  // 1. Service Date / Ticket Date / Pickup Date conflict check
  const existingServiceDate = firstNonEmpty(item.serviceDate, item.travelDate)?.slice(0, 10) || '';
  const existingTicketDate = item.ticketDate?.slice(0, 10) || '';
  const existingPickupDate = item.pickupDate?.slice(0, 10) || '';
  const mismatchedDates: string[] = [];

  if (targetDateIso) {
    if (existingServiceDate && existingServiceDate !== targetDateIso) {
      mismatchedDates.push(`Service Date (${existingServiceDate})`);
    }
    if (existingTicketDate && existingTicketDate !== targetDateIso) {
      mismatchedDates.push(`Ticket Date (${existingTicketDate})`);
    }
    if (existingPickupDate && existingPickupDate !== targetDateIso) {
      mismatchedDates.push(`Pickup Date (${existingPickupDate})`);
    }
  }

  if (mismatchedDates.length > 0) {
    warnings.push({
      code: 'SERVICE_DATE_MISMATCH',
      severity: 'warning',
      title: 'Service Date Differs from Target Itinerary Day',
      message: `${mismatchedDates.join(', ')} does not match ${targetLabel} (${targetDateIso}). Moving this item will NOT silently change its saved service/ticket date — the item will be flagged for operational review until an authorised date amendment is completed.`
    });
  }

  // 2. Supplier Confirmation warning (preserve confirmation status & ref; flag for review)
  const isConfirmed =
    item.supplierConfirmationStatus === 'Confirmed' ||
    item.supplierStatus === 'CONFIRMED_BY_SUPPLIER' ||
    item.supplierAllocationStatus === 'Supplier Confirmed';
  if (isConfirmed) {
    warnings.push({
      code: 'SUPPLIER_CONFIRMED',
      severity: 'warning',
      title: 'Supplier-Confirmed Service — Amendment Review Required',
      message: `"${item.productName}" is already confirmed by ${item.supplierName || 'the allocated supplier'}${item.supplierConfirmationRef ? ` (Ref: ${item.supplierConfirmationRef})` : ''}. Original confirmed details and supplier confirmation status will be preserved, and this item will be flagged for operational review.`
    });
  }

  // 3. Consolidated Supplier Allocation linkage notice
  if (item.consolidatedAllocationId) {
    const alloc = (booking.consolidatedAllocations || []).find(a => a.id === item.consolidatedAllocationId);
    warnings.push({
      code: 'CONSOLIDATED_ALLOCATION',
      severity: 'info',
      title: 'Linked to Consolidated Supplier Allocation',
      message: `This item remains linked to Consolidated Allocation ${item.consolidatedAllocationId}${alloc?.supplierNameSnapshot ? ` (${alloc.supplierNameSnapshot})` : ''} using the same Service Item ID. Commercial split and nett costs will not be altered.`
    });
  }

  // 4. Active Supplier Booking Order linkage notice
  if (Array.isArray(item.bookingOrderIds) && item.bookingOrderIds.length > 0) {
    warnings.push({
      code: 'ACTIVE_BOOKING_ORDER',
      severity: 'info',
      title: 'Referenced in Supplier Booking Order',
      message: `This item is referenced in ${item.bookingOrderIds.length} Supplier Booking Order(s). Historical orders remain unchanged; review or issue a revised order if supplier scheduling needs updating.`
    });
  }

  return warnings;
}

/**
 * Recalculates contiguous 1-based `itemSequence` & `dayItemSequence` (1, 2, 3...)
 * within every itinerary day bucket without modifying any other service item fields.
 */
export function normalizeDaySequencesForItems(
  items: BookingItem[],
  booking: Booking
): BookingItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const days = resolveBookingItineraryDays(booking);

  // Bucket by authoritative itineraryDayId (or UNASSIGNED)
  const bucketMap = new Map<string, { dayOrder: number; items: BookingItem[] }>();
  items.forEach(it => {
    const meta = resolveItemDayMetadata(it, days);
    const key = meta
      ? meta.itineraryDayId
      : firstNonEmpty(it.itineraryDayId, it.dayId) ||
        (typeof it.dayNumber === 'number' && it.dayNumber >= 1 ? `day-${Math.floor(it.dayNumber)}` : 'UNASSIGNED');
    const dayOrder = meta
      ? (meta.daySequence ?? meta.dayNumber ?? Number.MAX_SAFE_INTEGER)
      : typeof it.daySequence === 'number' && it.daySequence >= 1
      ? Math.floor(it.daySequence)
      : typeof it.dayNumber === 'number' && it.dayNumber >= 1
      ? Math.floor(it.dayNumber)
      : Number.MAX_SAFE_INTEGER;
    const existing = bucketMap.get(key);
    if (existing) {
      existing.items.push(it);
    } else {
      bucketMap.set(key, { dayOrder, items: [it] });
    }
  });

  const sortedBuckets = Array.from(bucketMap.entries()).sort((a, b) => {
    if (a[0] === 'UNASSIGNED' && b[0] !== 'UNASSIGNED') return 1;
    if (b[0] === 'UNASSIGNED' && a[0] !== 'UNASSIGNED') return -1;
    if (a[1].dayOrder !== b[1].dayOrder) return a[1].dayOrder - b[1].dayOrder;
    return a[0].localeCompare(b[0]);
  });

  const result: BookingItem[] = [];
  for (const [, bucket] of sortedBuckets) {
    const orderedDayItems = sortItemsByQuotationSequence(bucket.items);
    orderedDayItems.forEach((it, idx) => {
      const seq = idx + 1;
      result.push({
        ...it,
        itemSequence: seq,
        dayItemSequence: seq
      });
    });
  }

  return result;
}

/**
 * Pure helper: Moves a Service Item one position UP or DOWN within its current itinerary day.
 * Enforces boundary safety (first item cannot move up, last item cannot move down) and recalculates
 * contiguous 1-based `itemSequence` & `dayItemSequence` without mutating any other item fields.
 */
export function reorderServiceItemWithinDay(
  items: BookingItem[],
  serviceItemId: string,
  direction: 'UP' | 'DOWN',
  booking: Booking
): { changed: boolean; items: BookingItem[]; error?: string } {
  const normalized = normalizeDaySequencesForItems(items, booking);
  const target = normalized.find(it => it.id === serviceItemId);
  if (!target) {
    return { changed: false, items: normalized, error: `Service item "${serviceItemId}" not found.` };
  }

  const days = resolveBookingItineraryDays(booking);
  const getDayKey = (it: BookingItem) => {
    const meta = resolveItemDayMetadata(it, days);
    return meta
      ? meta.itineraryDayId
      : firstNonEmpty(it.itineraryDayId, it.dayId) ||
        (typeof it.dayNumber === 'number' && it.dayNumber >= 1 ? `day-${Math.floor(it.dayNumber)}` : 'UNASSIGNED');
  };

  const targetKey = getDayKey(target);
  const daySiblings = normalized.filter(it => getDayKey(it) === targetKey);
  const currentIdx = daySiblings.findIndex(it => it.id === serviceItemId);
  const swapIdx = direction === 'UP' ? currentIdx - 1 : currentIdx + 1;

  if (currentIdx < 0 || swapIdx < 0 || swapIdx >= daySiblings.length) {
    return { changed: false, items: normalized };
  }

  const reorderedSiblings = [...daySiblings];
  const [moved] = reorderedSiblings.splice(currentIdx, 1);
  reorderedSiblings.splice(swapIdx, 0, moved);

  const newSeqById = new Map<string, number>();
  reorderedSiblings.forEach((it, idx) => {
    newSeqById.set(it.id, idx + 1);
  });

  const updated = normalized.map(it => {
    const nextSeq = newSeqById.get(it.id);
    if (nextSeq === undefined) return it;
    return {
      ...it,
      itemSequence: nextSeq,
      dayItemSequence: nextSeq
    };
  });

  return {
    changed: true,
    items: normalizeDaySequencesForItems(updated, booking)
  };
}

/**
 * Pure helper: Moves a Service Item to another valid itinerary day within the same booking.
 * - Updates ONLY `itineraryDayId`, `dayId`, `dayNumber`, `daySequence`, `dayTheme`, `itemSequence`, `dayItemSequence`
 *   (and clears any stale copied `dayNarrativeOverview` so the target day's authoritative narrative is used).
 * - Recalculates contiguous 1-based sequences in BOTH source and target days.
 * - Preserves Service Item ID, Supplier Allocation ID, confirmation status, pricing, dates/times, pax, and configs.
 */
export function moveServiceItemToDay(
  items: BookingItem[],
  serviceItemId: string,
  targetItineraryDayId: string,
  booking: Booking,
  options?: { insertAtSequence?: number; targetPosition?: number }
): {
  changed: boolean;
  items: BookingItem[];
  warnings: ServiceItemDayMoveWarning[];
  sourceDay?: ItineraryDayMetadata;
  targetDay?: ItineraryDayMetadata;
  error?: string;
} {
  const normalized = normalizeDaySequencesForItems(items, booking);
  const days = resolveBookingItineraryDays(booking);
  const targetItem = normalized.find(it => it.id === serviceItemId);
  if (!targetItem) {
    return { changed: false, items: normalized, warnings: [], error: `Service item "${serviceItemId}" not found.` };
  }

  const targetDay = days.find(
    d => d.itineraryDayId === targetItineraryDayId || d.dayId === targetItineraryDayId || d.id === targetItineraryDayId
  );
  if (!targetDay) {
    return {
      changed: false,
      items: normalized,
      warnings: [],
      error: `Target itinerary day "${targetItineraryDayId}" is not valid for this booking.`
    };
  }

  const sourceDay = resolveItemDayMetadata(targetItem, days) || undefined;
  if (sourceDay && sourceDay.itineraryDayId === targetDay.itineraryDayId) {
    return { changed: false, items: normalized, warnings: [], sourceDay, targetDay };
  }

  const warnings = evaluateServiceItemDayMoveWarnings(targetItem, targetDay, booking);

  const getDayKey = (it: BookingItem) => {
    const meta = resolveItemDayMetadata(it, days);
    return meta
      ? meta.itineraryDayId
      : firstNonEmpty(it.itineraryDayId, it.dayId) ||
        (typeof it.dayNumber === 'number' && it.dayNumber >= 1 ? `day-${Math.floor(it.dayNumber)}` : 'UNASSIGNED');
  };

  const sourceKey = getDayKey(targetItem);
  const targetKey = targetDay.itineraryDayId;

  // Build updated item preserving 100% of identity, supplier allocation, confirmation status, dates & pricing
  const movedItem: BookingItem = {
    ...targetItem,
    itineraryDayId: targetDay.itineraryDayId,
    dayId: targetDay.dayId || targetDay.itineraryDayId,
    dayNumber: targetDay.dayNumber,
    daySequence: targetDay.daySequence ?? targetDay.dayNumber,
    dayTheme: targetDay.theme
  };
  // Never keep a stale copied day narrative on the moved item — authoritative source is booking.itineraryDays
  delete movedItem.dayNarrativeOverview;
  delete movedItem.quotationNarrativeOverview;

  const dateWarn = warnings.find(w => w.code === 'SERVICE_DATE_MISMATCH');
  if (dateWarn) {
    movedItem.dayDateConflictFlag = true;
    movedItem.dayDateConflictReason = dateWarn.message;
  } else {
    delete movedItem.dayDateConflictFlag;
    delete movedItem.dayDateConflictReason;
  }

  const confWarn = warnings.find(w => w.code === 'SUPPLIER_CONFIRMED');
  if (confWarn || dateWarn) {
    movedItem.operationalReviewRequired = true;
    movedItem.operationalReviewReason = [confWarn?.message, dateWarn?.message].filter(Boolean).join(' ');
  } else {
    delete movedItem.operationalReviewRequired;
    delete movedItem.operationalReviewReason;
  }

  const sourceRemaining = normalized.filter(it => it.id !== serviceItemId && getDayKey(it) === sourceKey);
  const targetExisting = normalized.filter(it => it.id !== serviceItemId && getDayKey(it) === targetKey);

  const requestedPos = options?.insertAtSequence ?? options?.targetPosition;
  const rawInsertPos =
    typeof requestedPos === 'number' && Number.isFinite(requestedPos)
      ? Math.max(1, Math.min(targetExisting.length + 1, Math.floor(requestedPos)))
      : targetExisting.length + 1;

  const nextTargetList = [...targetExisting];
  nextTargetList.splice(rawInsertPos - 1, 0, movedItem);

  const seqOverride = new Map<string, BookingItem>();
  sourceRemaining.forEach((it, idx) => {
    seqOverride.set(it.id, { ...it, itemSequence: idx + 1, dayItemSequence: idx + 1 });
  });
  nextTargetList.forEach((it, idx) => {
    seqOverride.set(it.id, { ...it, itemSequence: idx + 1, dayItemSequence: idx + 1 });
  });

  const combined = normalized.map(it => seqOverride.get(it.id) || it);

  return {
    changed: true,
    items: normalizeDaySequencesForItems(combined, booking),
    warnings,
    sourceDay,
    targetDay
  };
}

/**
 * Computes exact per-item differences between persisted booking items and proposed working items.
 */
export function computeServiceItemArrangementDiffs(
  originalItems: BookingItem[],
  proposedItems: BookingItem[],
  booking: Booking
): ServiceItemArrangementDiff[] {
  const days = resolveBookingItineraryDays(booking);
  const normOrig = normalizeDaySequencesForItems(originalItems, booking);
  const normNext = normalizeDaySequencesForItems(proposedItems, booking);
  const origById = new Map<string, BookingItem>();
  normOrig.forEach(it => origById.set(it.id, it));

  const diffs: ServiceItemArrangementDiff[] = [];
  for (const nextIt of normNext) {
    const prevIt = origById.get(nextIt.id);
    if (!prevIt) continue;

    const prevMeta = resolveItemDayMetadata(prevIt, days);
    const nextMeta = resolveItemDayMetadata(nextIt, days);

    const prevDayId = prevMeta?.itineraryDayId || firstNonEmpty(prevIt.itineraryDayId, prevIt.dayId) || undefined;
    const nextDayId = nextMeta?.itineraryDayId || firstNonEmpty(nextIt.itineraryDayId, nextIt.dayId) || undefined;
    const prevDayNum = prevMeta?.dayNumber ?? prevIt.dayNumber;
    const nextDayNum = nextMeta?.dayNumber ?? nextIt.dayNumber;
    const prevSeq = resolveAuthoritativeItemSequence(prevIt) ?? undefined;
    const nextSeq = resolveAuthoritativeItemSequence(nextIt) ?? 1;

    const dayChanged = prevDayId !== nextDayId || prevDayNum !== nextDayNum;
    const seqChanged = prevSeq !== nextSeq;

    if (dayChanged || seqChanged) {
      const warnings = dayChanged && nextMeta
        ? evaluateServiceItemDayMoveWarnings(prevIt, nextMeta, booking)
        : [];
      diffs.push({
        serviceItemId: nextIt.id,
        serviceItemName: nextIt.productName || prevIt.productName,
        changeType: dayChanged ? 'MOVE_DAY' : 'REORDER',
        previousItineraryDayId: prevDayId,
        newItineraryDayId: nextDayId,
        previousDayNumber: prevDayNum,
        newDayNumber: nextDayNum,
        previousSequence: prevSeq,
        newSequence: nextSeq,
        warnings
      });
    }
  }

  return diffs;
}

/**
 * Applies a validated Service Item reordering / itinerary-day move arrangement onto a Booking.
 * Guarantees:
 * - Zero missing or duplicated Service Item IDs; zero newly created items.
 * - Zero mutation to pricing, totals, FX, margins, payment schedule, supplier allocations, or confirmed operational fields.
 * - Non-destructive operational review & service-date conflict flags when moving across days.
 * - Preserves all historical issued vouchers' snapshots intact while marking affected active vouchers as outdated.
 * - Generates structured `ServiceItemItineraryChangeRecord[]` audit entries.
 */
export function applyBookingServiceItemArrangement(
  booking: Booking,
  proposedItems: BookingItem[],
  actor: User | null,
  options?: { reason?: string; timestamp?: string }
): {
  success: boolean;
  changed: boolean;
  updatedBooking?: Booking;
  auditRecords: ServiceItemItineraryChangeRecord[];
  warnings: ServiceItemDayMoveWarning[];
  affectedVoucherIds: string[];
  error?: string;
} {
  const existingItems = Array.isArray(booking.items) ? booking.items : [];
  if (!Array.isArray(proposedItems) || proposedItems.length !== existingItems.length) {
    return {
      success: false,
      changed: false,
      auditRecords: [],
      warnings: [],
      affectedVoucherIds: [],
      error: `Integrity check failed: Service item count mismatch (expected ${existingItems.length}, received ${proposedItems?.length ?? 0}).`
    };
  }

  const existingById = new Map<string, BookingItem>();
  for (const it of existingItems) {
    existingById.set(it.id, it);
  }

  const seenIds = new Set<string>();
  const days = resolveBookingItineraryDays(booking);
  const validDayIds = new Set<string>();
  days.forEach(d => {
    if (d.itineraryDayId) validDayIds.add(d.itineraryDayId);
    if (d.dayId) validDayIds.add(d.dayId);
    if (d.id) validDayIds.add(d.id);
  });

  // Merge strictly ONLY arrangement fields from proposedItems onto existing authoritative item records
  // so no pricing, supplier allocation, pax, date, time, or identity field can ever be mutated here.
  const mergedItems: BookingItem[] = [];
  for (const prop of proposedItems) {
    if (!prop?.id || !existingById.has(prop.id)) {
      return {
        success: false,
        changed: false,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        error: `Integrity check failed: Unknown Service Item ID "${prop?.id || ''}".`
      };
    }
    if (seenIds.has(prop.id)) {
      return {
        success: false,
        changed: false,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        error: `Integrity check failed: Duplicate Service Item ID "${prop.id}".`
      };
    }
    seenIds.add(prop.id);

    const orig = existingById.get(prop.id)!;
    const targetDayId = firstNonEmpty(prop.itineraryDayId, prop.dayId);
    if (targetDayId && validDayIds.size > 0 && !validDayIds.has(targetDayId)) {
      const origDayId = firstNonEmpty(orig.itineraryDayId, orig.dayId);
      if (targetDayId !== origDayId) {
        return {
          success: false,
          changed: false,
          auditRecords: [],
          warnings: [],
          affectedVoucherIds: [],
          error: `Integrity check failed: Target itinerary day "${targetDayId}" does not belong to this booking.`
        };
      }
    }

    const targetMeta = resolveItemDayMetadata(prop, days);
    const seq = resolveAuthoritativeItemSequence(prop);

    const safeMerged: BookingItem = {
      ...orig,
      ...(targetMeta
        ? {
            itineraryDayId: targetMeta.itineraryDayId,
            dayId: targetMeta.dayId || targetMeta.itineraryDayId,
            dayNumber: targetMeta.dayNumber,
            daySequence: targetMeta.daySequence ?? targetMeta.dayNumber,
            dayTheme: targetMeta.theme
          }
        : {
            itineraryDayId: prop.itineraryDayId ?? orig.itineraryDayId,
            dayId: prop.dayId ?? orig.dayId,
            dayNumber: prop.dayNumber ?? orig.dayNumber,
            daySequence: prop.daySequence ?? orig.daySequence,
            dayTheme: prop.dayTheme ?? orig.dayTheme
          }),
      ...(seq !== null ? { itemSequence: seq, dayItemSequence: seq } : {})
    };
    mergedItems.push(safeMerged);
  }

  const normalizedNext = normalizeDaySequencesForItems(mergedItems, booking);
  const diffs = computeServiceItemArrangementDiffs(existingItems, normalizedNext, booking);

  if (diffs.length === 0) {
    return {
      success: true,
      changed: false,
      updatedBooking: booking,
      auditRecords: [],
      warnings: [],
      affectedVoucherIds: []
    };
  }

  const nowIso = options?.timestamp || new Date().toISOString();
  const adminUid = actor?.id || 'admin';
  const adminName = actor?.displayName || actor?.name || 'Operations Admin';
  const adminRole = actor?.role || 'ADMIN';
  const diffById = new Map(diffs.map(d => [d.serviceItemId, d]));
  const allWarnings: ServiceItemDayMoveWarning[] = [];

  // Apply non-destructive arrangement timestamps & operational warnings ONLY to modified items
  const finalItems: BookingItem[] = normalizedNext.map(it => {
    const diff = diffById.get(it.id);
    if (!diff) return it;

    const nextItem: BookingItem = {
      ...it,
      itineraryArrangementUpdatedAt: nowIso,
      itineraryArrangementUpdatedBy: adminUid
    };

    if (diff.changeType === 'MOVE_DAY') {
      // Never retain legacy copied day narratives on a moved item
      delete nextItem.dayNarrativeOverview;
      delete nextItem.quotationNarrativeOverview;

      const dateWarn = diff.warnings.find(w => w.code === 'SERVICE_DATE_MISMATCH');
      if (dateWarn) {
        nextItem.dayDateConflictFlag = true;
        nextItem.dayDateConflictReason = dateWarn.message;
      } else {
        delete nextItem.dayDateConflictFlag;
        delete nextItem.dayDateConflictReason;
      }

      const confWarn = diff.warnings.find(w => w.code === 'SUPPLIER_CONFIRMED');
      if (confWarn || dateWarn) {
        nextItem.operationalReviewRequired = true;
        nextItem.operationalReviewReason = [confWarn?.message, dateWarn?.message].filter(Boolean).join(' ');
      } else {
        delete nextItem.operationalReviewRequired;
        delete nextItem.operationalReviewReason;
      }

      diff.warnings.forEach(w => allWarnings.push(w));
    }

    return nextItem;
  });

  // Ensure zero duplicate sequence positions within any day
  const seqGuard = new Set<string>();
  for (const it of finalItems) {
    const dKey = firstNonEmpty(it.itineraryDayId, it.dayId) || `day-${it.dayNumber ?? 'unassigned'}`;
    const pair = `${dKey}::${it.itemSequence}`;
    if (seqGuard.has(pair)) {
      return {
        success: false,
        changed: false,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        error: `Integrity check failed: Duplicate sequence position detected (${pair}).`
      };
    }
    seqGuard.add(pair);
  }

  const auditRecords: ServiceItemItineraryChangeRecord[] = diffs.map((diff, idx) => ({
    id: `si-seq-${Date.now()}-${idx}-${Math.floor(Math.random() * 10000)}`,
    bookingId: booking.id,
    serviceItemId: diff.serviceItemId,
    serviceItemName: diff.serviceItemName,
    changeType: diff.changeType,
    previousItineraryDayId: diff.previousItineraryDayId,
    newItineraryDayId: diff.newItineraryDayId,
    previousDayNumber: diff.previousDayNumber,
    newDayNumber: diff.newDayNumber,
    previousSequence: diff.previousSequence,
    newSequence: diff.newSequence,
    adminUid,
    adminName,
    adminRole,
    timestamp: nowIso,
    reason: options?.reason?.trim() || undefined,
    warnings: diff.warnings.length > 0 ? diff.warnings.map(w => w.message) : undefined
  }));

  // Preserve all historical issued vouchers intact; mark affected active vouchers as outdated
  const changedItemIds = new Set(diffs.map(d => d.serviceItemId));
  const affectedVoucherIds: string[] = [];
  const nextVouchersList = (booking.vouchersList || []).map(v => {
    if (v.status === 'CANCELLED' || v.status === 'OUTDATED') return v;
    const snapIds = Array.isArray(v.serviceItemsSnapshot)
      ? v.serviceItemsSnapshot.map((s: any) => s.itemId || s.id).filter(Boolean)
      : [];
    const affectsVoucher =
      Boolean(v.isCompleteBookingVoucher) ||
      (v.serviceItemId ? changedItemIds.has(v.serviceItemId) : false) ||
      snapIds.some(id => changedItemIds.has(id));
    if (!affectsVoucher) return v;

    affectedVoucherIds.push(v.id);
    const hasDayMove = diffs.some(d => d.changeType === 'MOVE_DAY');
    return {
      ...v,
      isOutdated: true,
      outdatedReason: hasDayMove
        ? `Service item itinerary day or sequence was updated by ${adminName}. Reissue voucher to reflect the latest itinerary arrangement.`
        : `Service item order was updated by ${adminName}. Reissue voucher to reflect the latest sequence.`
    };
  });

  // Preserve booking.itineraryDays cleanly (ensure resolved days are saved if previously empty)
  const nextItineraryDays =
    Array.isArray(booking.itineraryDays) && booking.itineraryDays.length > 0
      ? booking.itineraryDays
      : days;

  const updatedBooking: Booking = {
    ...booking,
    items: finalItems,
    ...(nextItineraryDays.length > 0 ? { itineraryDays: nextItineraryDays } : {}),
    vouchersList: nextVouchersList,
    serviceItemSequenceAuditLog: [
      ...auditRecords,
      ...(booking.serviceItemSequenceAuditLog || [])
    ],
    updatedAt: nowIso
  };

  return {
    success: true,
    changed: true,
    updatedBooking,
    auditRecords,
    warnings: allWarnings,
    affectedVoucherIds
  };
}

// ============================================================================
// DAY-WISE NARRATIVE & OVERVIEW — ADMIN EDITING, OVERRIDE & AUDIT ENGINE
// ============================================================================

export const MAX_DAY_NARRATIVE_HTML_LENGTH = 35000;

/**
 * Authoritative permission check for editing booking Day-Wise Narrative & Overview.
 * Strictly restricted to approved internal Admin / operations staff with `manage_service_items`.
 * NEVER grants access to B2B Agents, Buyers, Viewers, or unauthenticated users.
 */
export function canEditBookingDayNarrative(user: User | null | undefined): boolean {
  if (!user) return false;
  if (
    user.role === 'B2B_AGENT' ||
    user.role === 'BUYER' ||
    (user as any).role === 'AGENT' ||
    user.userType === 'B2B_AGENT' ||
    user.userType === 'BUYER'
  ) {
    return false;
  }
  return isInternalStaff(user) && hasBookingOperationsPermission(user, 'manage_service_items');
}

export interface UpdateBookingDayNarrativeParams {
  itineraryDayId: string;
  dayNumber?: number;
  /** Rich-text HTML or plain text entered by Admin in the Day-Wise Narrative & Overview editor */
  narrativeHtml: string;
  editReason?: string;
}

export interface BookingDayNarrativeUpdateResult {
  success: boolean;
  changed: boolean;
  updatedBooking?: Booking;
  targetDay?: ItineraryDayMetadata;
  auditRecord?: BookingDayNarrativeAuditRecord;
  affectedVoucherIds: string[];
  affectedServiceItemIds: string[];
  code?: 'UNAUTHORIZED' | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'NO_CHANGES';
  error?: string;
}

/**
 * Normalizes and validates rich-text content for an itinerary day's Narrative & Overview.
 * Returns both sanitized rich HTML (preserving paragraphs, headings, lists, bold, italic, breaks)
 * and clean plain text for PDF / Excel / plain-text outputs.
 */
export function normalizeBookingDayNarrativeContent(rawInput: string | null | undefined): {
  sanitizedHtml: string;
  plainText: string;
  isEmpty: boolean;
  error?: string;
} {
  const input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (input.length > MAX_DAY_NARRATIVE_HTML_LENGTH) {
    return {
      sanitizedHtml: '',
      plainText: '',
      isEmpty: true,
      error: `Day-Wise Narrative & Overview exceeds maximum length of ${MAX_DAY_NARRATIVE_HTML_LENGTH.toLocaleString()} characters.`
    };
  }
  if (!input) {
    return { sanitizedHtml: '', plainText: '', isEmpty: true };
  }

  const sanitizedHtml = isHtmlContent(input)
    ? sanitizeRichText(input)
    : sanitizeRichText(convertPlainTextToSemanticHtml(input));
  const plainText = formatRichContentForDisplay(sanitizedHtml || input);

  if (!plainText) {
    return { sanitizedHtml: '', plainText: '', isEmpty: true };
  }

  return {
    sanitizedHtml,
    plainText,
    isEmpty: false
  };
}

/**
 * Pure, deterministic engine that updates ONLY the target itinerary day's Narrative & Overview
 * on a Booking record:
 * - Strictly belongs to the Itinerary Day (`itineraryDayId`), NEVER duplicated per service item.
 * - Preserves original quotation narrative (`originalQuotationNarrativeOverview`) when first overridden.
 * - Never modifies other itinerary days, service item IDs, sequence, supplier allocations,
 *   booking pricing, or original quotation records.
 * - Preserves historical snapshots on previously issued vouchers (`itineraryDaysSnapshot` / `serviceItemsSnapshot`)
 *   and marks affected active issued vouchers as `isOutdated: true` so revised documents pull the new narrative.
 * - Records a complete audit entry in `booking.dayNarrativeAuditLog`.
 */
export function applyBookingDayNarrativeUpdate(
  booking: Booking,
  params: UpdateBookingDayNarrativeParams,
  actor: User | null | undefined,
  options?: { timestamp?: string }
): BookingDayNarrativeUpdateResult {
  if (!canEditBookingDayNarrative(actor) || !actor) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedServiceItemIds: [],
      code: 'UNAUTHORIZED',
      error: 'Only authorized internal Admin staff with booking edit permissions can edit Day-Wise Narrative & Overview.'
    };
  }

  const targetDayId = (params.itineraryDayId || '').trim();
  const explicitDayNum =
    typeof params.dayNumber === 'number' && Number.isInteger(params.dayNumber) && params.dayNumber >= 1
      ? params.dayNumber
      : undefined;

  if (!targetDayId && explicitDayNum === undefined) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedServiceItemIds: [],
      code: 'VALIDATION_ERROR',
      error: 'A valid itineraryDayId or dayNumber is required to update Day-Wise Narrative & Overview.'
    };
  }

  const normalized = normalizeBookingDayNarrativeContent(params.narrativeHtml);
  if (normalized.error) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedServiceItemIds: [],
      code: 'VALIDATION_ERROR',
      error: normalized.error
    };
  }

  const resolvedDays = resolveBookingItineraryDays(booking);
  let targetIdx = targetDayId
    ? resolvedDays.findIndex(
        d => d.itineraryDayId === targetDayId || d.dayId === targetDayId || d.id === targetDayId
      )
    : -1;
  if (targetIdx < 0 && explicitDayNum !== undefined) {
    targetIdx = resolvedDays.findIndex(d => d.dayNumber === explicitDayNum);
  }

  if (targetIdx < 0) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedServiceItemIds: [],
      code: 'NOT_FOUND',
      error: `Itinerary day "${targetDayId || `day-${explicitDayNum}`}" was not found on this booking.`
    };
  }

  const existingDay = resolvedDays[targetIdx];
  const dayNumber = existingDay.dayNumber;
  const canonicalDayId = existingDay.itineraryDayId || existingDay.dayId || existingDay.id || `day-${dayNumber}`;

  const previousRaw =
    firstNonEmpty(
      existingDay.narrativeOverview,
      existingDay.overview,
      booking.dayOverviews?.[dayNumber],
      booking.dayDescriptions?.[dayNumber]
    ) || '';
  const previousPlain = formatRichContentForDisplay(previousRaw);
  const previousHtml = existingDay.narrativeOverviewHtml
    ? sanitizeRichText(existingDay.narrativeOverviewHtml)
    : previousRaw && isHtmlContent(previousRaw)
    ? sanitizeRichText(previousRaw)
    : previousPlain
    ? sanitizeRichText(convertPlainTextToSemanticHtml(previousPlain))
    : '';

  // Check if content actually changed
  if (previousPlain === normalized.plainText && previousHtml === normalized.sanitizedHtml) {
    return {
      success: true,
      changed: false,
      updatedBooking: booking,
      targetDay: existingDay,
      affectedVoucherIds: [],
      affectedServiceItemIds: [],
      code: 'NO_CHANGES'
    };
  }

  const nowIso = options?.timestamp || new Date().toISOString();
  const nextRevisionVersion = (existingDay.narrativeRevisionVersion || (previousPlain ? 1 : 0)) + 1;
  const adminName = actor.name || actor.email || actor.id;

  // Preserve original quotation narrative on the first Admin override
  const preservedOriginalNarrative =
    existingDay.originalQuotationNarrativeOverview !== undefined
      ? existingDay.originalQuotationNarrativeOverview
      : previousPlain || undefined;
  const preservedOriginalNarrativeHtml =
    existingDay.originalQuotationNarrativeOverviewHtml !== undefined
      ? existingDay.originalQuotationNarrativeOverviewHtml
      : previousHtml || undefined;

  const updatedDay: ItineraryDayMetadata = {
    ...existingDay,
    id: existingDay.id || canonicalDayId,
    dayId: existingDay.dayId || canonicalDayId,
    itineraryDayId: canonicalDayId,
    dayNumber,
    daySequence: existingDay.daySequence ?? dayNumber,
    isAdminNarrativeOverride: true,
    narrativeRevisionVersion: nextRevisionVersion,
    narrativeUpdatedAt: nowIso,
    narrativeUpdatedByUid: actor.id,
    narrativeUpdatedByName: adminName,
    ...(preservedOriginalNarrative !== undefined
      ? { originalQuotationNarrativeOverview: preservedOriginalNarrative }
      : {}),
    ...(preservedOriginalNarrativeHtml !== undefined
      ? { originalQuotationNarrativeOverviewHtml: preservedOriginalNarrativeHtml }
      : {})
  };

  if (normalized.isEmpty) {
    delete updatedDay.narrativeOverview;
    delete updatedDay.overview;
    delete updatedDay.narrativeOverviewHtml;
  } else {
    updatedDay.narrativeOverview = normalized.plainText;
    updatedDay.overview = normalized.plainText;
    updatedDay.narrativeOverviewHtml = normalized.sanitizedHtml;
  }

  const nextItineraryDays = resolvedDays.map((d, idx) => (idx === targetIdx ? updatedDay : d));

  // Update dayOverviews map ONLY for this dayNumber; leave all other days strictly untouched
  const nextDayOverviews: Record<number, string> = { ...(booking.dayOverviews || {}) };
  const nextDayDescriptions: Record<number, string> = { ...(booking.dayDescriptions || {}) };
  if (normalized.isEmpty) {
    delete nextDayOverviews[dayNumber];
    delete nextDayDescriptions[dayNumber];
  } else {
    nextDayOverviews[dayNumber] = normalized.plainText;
    // Remove stale legacy dayDescriptions entry for this day if it differed, so dayOverviews + itineraryDays stay authoritative
    if (nextDayDescriptions[dayNumber] !== undefined) {
      nextDayDescriptions[dayNumber] = normalized.plainText;
    }
  }

  // Identify service items belonging to this itinerary day and clear any stale legacy item-level
  // dayNarrativeOverview copies ONLY on items in this day (never touching IDs, sequence, allocations, or prices)
  const affectedServiceItemIds: string[] = [];
  const nextItems = (booking.items || []).map(item => {
    const itemDayId = firstNonEmpty(item.itineraryDayId, item.dayId);
    const matchesById =
      Boolean(itemDayId) &&
      (itemDayId === canonicalDayId || itemDayId === existingDay.dayId || itemDayId === existingDay.id);
    const matchesByNumber = !itemDayId && item.dayNumber === dayNumber;
    if (!matchesById && !matchesByNumber) {
      return item;
    }
    affectedServiceItemIds.push(item.id);
    if (item.dayNarrativeOverview !== undefined || item.quotationNarrativeOverview !== undefined) {
      const cleaned = { ...item };
      delete cleaned.dayNarrativeOverview;
      delete cleaned.quotationNarrativeOverview;
      return cleaned;
    }
    return item;
  });

  const affectedItemIdSet = new Set(affectedServiceItemIds);

  // Preserve historical snapshots on all previously issued vouchers; mark active affected vouchers outdated
  const affectedVoucherIds: string[] = [];
  const nextVouchersList = (booking.vouchersList || []).map(v => {
    if (v.status === 'CANCELLED' || v.status === 'SUPERSEDED') return v;
    const snapItemIds = Array.isArray(v.serviceItemsSnapshot)
      ? v.serviceItemsSnapshot.map((s: any) => s.itemId || s.id).filter(Boolean)
      : [];
    const snapDayIds = Array.isArray(v.itineraryDaysSnapshot)
      ? v.itineraryDaysSnapshot
          .map(d => d.itineraryDayId || d.dayId || d.id)
          .filter((x): x is string => Boolean(x))
      : [];
    const affectsVoucher =
      Boolean(v.isCompleteBookingVoucher) ||
      snapDayIds.includes(canonicalDayId) ||
      (v.serviceItemId ? affectedItemIdSet.has(v.serviceItemId) : false) ||
      snapItemIds.some(id => affectedItemIdSet.has(id));

    if (!affectsVoucher) return v;

    affectedVoucherIds.push(v.id);
    return {
      ...v,
      isOutdated: true,
      outdatedReason: `Day ${dayNumber} Narrative & Overview was updated by ${adminName} (v${nextRevisionVersion}). Previously issued document remains preserved; reissue to include the updated day narrative.`
    };
  });

  const auditRecord: BookingDayNarrativeAuditRecord = {
    id: `dn-audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    bookingId: booking.id,
    itineraryDayId: canonicalDayId,
    dayNumber,
    ...(updatedDay.date ? { dayDate: updatedDay.date } : {}),
    ...(updatedDay.destinationName ? { destinationName: updatedDay.destinationName } : {}),
    ...(updatedDay.hubName ? { hubName: updatedDay.hubName } : {}),
    previousNarrative: previousPlain,
    updatedNarrative: normalized.plainText,
    ...(previousHtml ? { previousNarrativeHtml: previousHtml } : {}),
    ...(normalized.sanitizedHtml ? { updatedNarrativeHtml: normalized.sanitizedHtml } : {}),
    editedByUid: actor.id,
    editedByName: adminName,
    editedByRole: actor.role,
    timestamp: nowIso,
    revisionVersion: nextRevisionVersion,
    ...(params.editReason?.trim() ? { editReason: params.editReason.trim() } : {})
  };

  const updatedBooking: Booking = {
    ...booking,
    items: nextItems,
    itineraryDays: nextItineraryDays,
    dayOverviews: nextDayOverviews,
    ...(Object.keys(nextDayDescriptions).length > 0 ? { dayDescriptions: nextDayDescriptions } : {}),
    vouchersList: nextVouchersList,
    dayNarrativeAuditLog: [auditRecord, ...(booking.dayNarrativeAuditLog || [])],
    updatedAt: nowIso
  };

  return {
    success: true,
    changed: true,
    updatedBooking,
    targetDay: updatedDay,
    auditRecord,
    affectedVoucherIds,
    affectedServiceItemIds
  };
}


