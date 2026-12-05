import type { Booking, CalendarTask, CurrencyCode, Hotel, Product } from '../types';
import {
  addDaysToIsoDate,
  calculateDailyMetrics,
  normalizeDate,
  resolveOperationalItems
} from '../components/Bookings/horizon/horizonUtils';
import type {
  HorizonDailyMetrics,
  HorizonDatePreset,
  OperationalItem
} from '../components/Bookings/horizon/horizonTypes';
import {
  buildAuthoritativeProductCategoryFilterOptions,
  matchesAuthoritativeCategoryFilter,
  resolveStrictProductCategory,
  type AuthoritativeCategoryFilterOption
} from './productCategorySyncService';

// ============================================================================
// LIGHTWEIGHT BOOKING PIPELINE SUMMARY & SERVER/CLIENT QUERY ENGINE
// ============================================================================

export type BookingPipelineBucket = 'ACTIVE' | 'ARCHIVED' | 'DELETED';
export type SupplierAllocationFilter =
  | 'ALL'
  | 'FULLY_ALLOCATED'
  | 'PARTIAL'
  | 'UNALLOCATED'
  | 'RECONFIRMATION_REQUIRED';

export type BookingPipelineSortField =
  | 'updatedAt'
  | 'travelStartDate'
  | 'bookingReference'
  | 'clientName'
  | 'status'
  | 'totalAmount';

export interface BookingPipelineSummary {
  id: string;
  bookingReference: string;
  quoteNumber?: string;
  leadId?: string;
  clientName: string;
  clientEmail?: string;
  agencyName: string;
  destination: string;
  hub?: string;
  travelStartDate: string;
  travelEndDate?: string;
  adults: number;
  children: number;
  infants: number;
  totalPax: number;
  serviceItemsCount: number;
  allocatedItemsCount: number;
  confirmedItemsCount: number;
  unallocatedItemsCount: number;
  reconfirmationRequiredCount: number;
  categoryReviewCount: number;
  supplierAllocationStatus: 'ALLOCATED' | 'PARTIAL' | 'UNALLOCATED' | 'RECONFIRMATION_REQUIRED' | 'NO_SERVICES';
  supplierAllocationLabel: string;
  bookingStatus: string;
  statusMode?: string;
  paymentStatus?: string;
  accountManagerName: string;
  accountManagerId?: string;
  operationalOwnerName?: string;
  currency: CurrencyCode;
  totalAmount: number;
  /** Stripped (undefined) for callers without internal supplier-cost permission */
  supplierNetTotal?: number;
  /** Stripped (undefined) for callers without internal supplier-cost permission */
  estimatedMarginAmount?: number;
  isArchived: boolean;
  isDeleted: boolean;
  archiveReason?: string;
  deletionReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BookingPipelineQueryParams {
  bucket?: BookingPipelineBucket;
  search?: string;
  status?: string;
  destination?: string;
  agency?: string;
  accountManager?: string;
  supplierAllocation?: SupplierAllocationFilter;
  travelDateFrom?: string;
  travelDateTo?: string;
  sortBy?: BookingPipelineSortField;
  sortDir?: 'asc' | 'desc';
  pageSize?: number;
  cursor?: string | null;
}

export interface BookingPipelineMetrics {
  totalBookings: number;
  activeBookings: number;
  confirmedBookings: number;
  pendingBookings: number;
  pendingAllocationCount: number;
  reconfirmationRequiredCount: number;
  unassignedManagerCount: number;
  categoryReviewCount: number;
}

export interface BookingPipelineFacets {
  destinations: string[];
  agencies: string[];
  accountManagers: string[];
  statuses: string[];
}

export interface BookingPipelineQueryResult {
  items: BookingPipelineSummary[];
  totalCount: number;
  pageSize: number;
  nextCursor: string | null;
  hasMore: boolean;
  metrics: BookingPipelineMetrics;
  facets: BookingPipelineFacets;
}

export function encodeOffsetCursor(offset: number): string {
  return `off_${Math.max(0, Math.floor(offset))}`;
}

export function decodeOffsetCursor(cursor?: string | null): number {
  if (!cursor) return 0;
  const match = /^off_(\d+)$/.exec(String(cursor).trim());
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Safely coerces ISO strings, epoch numbers, Date instances, or Firestore Timestamp-like
 * objects (`{ seconds, nanoseconds }` / `{ _seconds }`) into a sortable ISO string.
 */
function coerceIsoTimestamp(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d.toISOString();
      } catch {
        return '';
      }
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : typeof obj._seconds === 'number' ? obj._seconds : null;
    if (secs !== null && Number.isFinite(secs)) {
      const d = new Date(secs * 1000);
      return Number.isNaN(d.getTime()) ? '' : d.toISOString();
    }
  }
  return '';
}

/**
 * Projects a full Booking document into a lightweight 12-column summary row.
 * Never leaks full Service Item payloads or internal supplier nett costs /
 * margins unless `canViewInternalCosts` is explicitly true.
 */
export function buildBookingPipelineSummary(
  booking: Booking,
  options?: {
    canViewInternalCosts?: boolean;
    productMap?: Map<string, Product>;
    hotelMap?: Map<string, Hotel>;
  }
): BookingPipelineSummary {
  const canViewCosts = Boolean(options?.canViewInternalCosts);
  const rawItems = Array.isArray(booking.items) ? booking.items : [];
  const items = rawItems.filter(it => it && it.isCancelled !== true);

  let allocatedCount = 0;
  let confirmedCount = 0;
  let reconfirmCount = 0;
  let categoryReviewCount = 0;
  let netTotal = 0;

  for (const it of items) {
    const hasSupplier = Boolean(it.supplierId || it.supplierName);
    if (hasSupplier) allocatedCount += 1;
    if (it.supplierConfirmationStatus === 'Confirmed') confirmedCount += 1;
    if (it.supplierConfirmationStatus === 'Supplier Reconfirmation Required') {
      reconfirmCount += 1;
    }
    if (canViewCosts && typeof it.supplierPrice === 'number' && Number.isFinite(it.supplierPrice)) {
      netTotal += it.supplierPrice;
    }
    try {
      const prod = it.productId && options?.productMap ? options.productMap.get(it.productId) || null : null;
      const hotel = (it.hotelId || it.productId) && options?.hotelMap
        ? options.hotelMap.get(it.hotelId || it.productId || '') || null
        : null;
      const strictCat = resolveStrictProductCategory(it, prod, hotel, {
        bookingStatus: booking.status,
        respectConfirmedSnapshot: true
      });
      if (strictCat.categoryReviewRequired) {
        categoryReviewCount += 1;
      }
    } catch {
      // Never allow an optional category lookup failure to hide or drop a booking record
    }
  }

  const unallocatedCount = Math.max(0, items.length - allocatedCount);
  let supplierAllocationStatus: BookingPipelineSummary['supplierAllocationStatus'] = 'NO_SERVICES';
  let supplierAllocationLabel = 'No Services';

  if (items.length > 0) {
    if (reconfirmCount > 0) {
      supplierAllocationStatus = 'RECONFIRMATION_REQUIRED';
      supplierAllocationLabel = `Reconfirm (${reconfirmCount})`;
    } else if (allocatedCount === 0) {
      supplierAllocationStatus = 'UNALLOCATED';
      supplierAllocationLabel = 'Unallocated';
    } else if (allocatedCount < items.length) {
      supplierAllocationStatus = 'PARTIAL';
      supplierAllocationLabel = `${allocatedCount}/${items.length} Allocated`;
    } else {
      supplierAllocationStatus = 'ALLOCATED';
      supplierAllocationLabel =
        confirmedCount === items.length
          ? `${confirmedCount}/${items.length} Confirmed`
          : `${allocatedCount}/${items.length} Allocated`;
    }
  }

  const bookingAny = booking as any;

  const clientName = String(
    booking.customer?.leadTravelerName ||
      booking.customer?.name ||
      bookingAny.customerName ||
      bookingAny.clientName ||
      'Guest'
  );

  const agencyName = String(
    booking.agencyName ||
      booking.customer?.agencyName ||
      booking.agentAgencySnapshot ||
      booking.b2bAgentName ||
      booking.agentNameSnapshot ||
      'Direct Client'
  );

  const accountManagerName = String(
    bookingAny.accountManagerNameSnapshot ||
      booking.operationalOwnerName ||
      booking.assignedTeamMemberNameSnapshot ||
      'Unassigned'
  );

  const adults = Number(booking.customer?.totalAdults ?? 0) || 0;
  const children = Number(booking.customer?.totalChildren ?? 0) || 0;
  const infants = Number(booking.customer?.totalInfants ?? 0) || 0;
  const totalPax =
    Number(booking.customer?.totalPax || 0) ||
    adults + children + infants ||
    items.reduce((max, it) => Math.max(max, Number(it.totalPax || 0)), 0) ||
    1;

  const totalAmount = Number(
    bookingAny.finalBookingAmount ?? booking.totalAmount ?? 0
  ) || 0;

  const createdAt = coerceIsoTimestamp(booking.createdAt);
  const updatedAt = coerceIsoTimestamp(booking.updatedAt) || createdAt;
  const travelStartRaw = coerceIsoTimestamp(booking.travelStartDate) || String(booking.travelStartDate || '');
  const travelEndRaw = coerceIsoTimestamp(booking.travelEndDate) || String(booking.travelEndDate || '');

  const summary: BookingPipelineSummary = {
    id: String(booking.id || ''),
    bookingReference: String(booking.bookingReference || bookingAny.reference || booking.id || ''),
    quoteNumber: booking.quoteNumber ? String(booking.quoteNumber) : undefined,
    leadId: bookingAny.leadId || bookingAny.linkedLeadId ? String(bookingAny.leadId || bookingAny.linkedLeadId) : undefined,
    clientName,
    clientEmail: booking.customer?.email ? String(booking.customer.email) : undefined,
    agencyName,
    destination: String(booking.destinationName || booking.destination || bookingAny.country || '—'),
    hub: booking.hubName ? String(booking.hubName) : undefined,
    travelStartDate: normalizeDate(travelStartRaw) || '',
    travelEndDate: normalizeDate(travelEndRaw) || undefined,
    adults,
    children,
    infants,
    totalPax,
    serviceItemsCount: items.length,
    allocatedItemsCount: allocatedCount,
    confirmedItemsCount: confirmedCount,
    unallocatedItemsCount: unallocatedCount,
    reconfirmationRequiredCount: reconfirmCount,
    categoryReviewCount,
    supplierAllocationStatus,
    supplierAllocationLabel,
    bookingStatus: String(booking.status || 'PENDING_CONFIRMATION'),
    statusMode: bookingAny.statusMode || booking.statusManagementMode,
    paymentStatus: booking.paymentStatus,
    accountManagerName,
    accountManagerId:
      bookingAny.accountManagerId || booking.assignedTeamMemberId || bookingAny.operationalOwnerId,
    operationalOwnerName: booking.operationalOwnerName || booking.assignedTeamMemberNameSnapshot,
    currency: (booking.currency || 'USD') as CurrencyCode,
    totalAmount,
    isArchived: booking.isArchived === true,
    isDeleted: booking.isDeleted === true,
    archiveReason: booking.archiveReason,
    deletionReason: booking.deletionReason,
    createdAt,
    updatedAt
  };

  if (canViewCosts) {
    summary.supplierNetTotal = Number(netTotal.toFixed(2));
    summary.estimatedMarginAmount = Number((totalAmount - netTotal).toFixed(2));
  }

  return summary;
}

/**
 * Pure server & client query executor for Booking Pipeline & Supplier Allocation.
 */
export function executeBookingPipelineQuery(
  allBookings: Booking[],
  params: BookingPipelineQueryParams,
  options?: {
    canViewInternalCosts?: boolean;
    canViewArchived?: boolean;
    canViewDeleted?: boolean;
    products?: Product[];
    hotels?: Hotel[];
  }
): BookingPipelineQueryResult {
  const bucket: BookingPipelineBucket = params.bucket || 'ACTIVE';
  const productMap = new Map<string, Product>();
  (options?.products || []).forEach(p => { if (p?.id) productMap.set(p.id, p); });
  const hotelMap = new Map<string, Hotel>();
  (options?.hotels || []).forEach(h => { if (h?.id) hotelMap.set(h.id, h); });

  // 1. Filter by lifecycle bucket with RBAC enforcement
  // Strict boolean checks ensure missing/null/undefined optional lifecycle flags are never excluded.
  const bucketed = (allBookings || []).filter(b => {
    if (!b) return false;
    if (bucket === 'DELETED') {
      return Boolean(options?.canViewDeleted && b.isDeleted === true);
    }
    if (bucket === 'ARCHIVED') {
      return Boolean(options?.canViewArchived && b.isArchived === true && b.isDeleted !== true);
    }
    return b.isDeleted !== true && b.isArchived !== true;
  });

  const summaries = bucketed.map(b =>
    buildBookingPipelineSummary(b, {
      canViewInternalCosts: options?.canViewInternalCosts,
      productMap,
      hotelMap
    })
  );

  // 2. Compute metrics & facets across the active bucket
  const destSet = new Set<string>();
  const agencySet = new Set<string>();
  const mgrSet = new Set<string>();
  const statusSet = new Set<string>();

  const metrics: BookingPipelineMetrics = {
    totalBookings: summaries.length,
    activeBookings: summaries.filter(s => !s.isArchived && !s.isDeleted).length,
    confirmedBookings: 0,
    pendingBookings: 0,
    pendingAllocationCount: 0,
    reconfirmationRequiredCount: 0,
    unassignedManagerCount: 0,
    categoryReviewCount: 0
  };

  for (const s of summaries) {
    if (s.destination && s.destination !== '—') destSet.add(s.destination);
    if (s.agencyName) agencySet.add(s.agencyName);
    if (s.accountManagerName && s.accountManagerName !== 'Unassigned') {
      mgrSet.add(s.accountManagerName);
    } else {
      metrics.unassignedManagerCount += 1;
    }
    if (s.bookingStatus) statusSet.add(s.bookingStatus);

    const st = String(s.bookingStatus || '').toUpperCase();
    if (st === 'CONFIRMED' || st === 'COMPLETED' || st === 'IN_PROGRESS') {
      metrics.confirmedBookings += 1;
    } else if (st !== 'CANCELLED') {
      metrics.pendingBookings += 1;
    }
    if (s.supplierAllocationStatus === 'UNALLOCATED' || s.supplierAllocationStatus === 'PARTIAL') {
      metrics.pendingAllocationCount += 1;
    }
    if (s.reconfirmationRequiredCount > 0) {
      metrics.reconfirmationRequiredCount += 1;
    }
    if (s.categoryReviewCount > 0) {
      metrics.categoryReviewCount += s.categoryReviewCount;
    }
  }

  // 3. Apply filters
  const q = String(params.search || '').trim().toLowerCase();
  const statusFilter = String(params.status || 'ALL').trim();
  const destFilter = String(params.destination || 'ALL').trim();
  const agencyFilter = String(params.agency || 'ALL').trim();
  const mgrFilter = String(params.accountManager || 'ALL').trim();
  const allocFilter: SupplierAllocationFilter = params.supplierAllocation || 'ALL';
  const dateFrom = normalizeDate(params.travelDateFrom);
  const dateTo = normalizeDate(params.travelDateTo);

  const filtered = summaries.filter(s => {
    if (q) {
      const hay = [
        s.id,
        s.bookingReference,
        s.quoteNumber,
        s.leadId,
        s.clientName,
        s.clientEmail,
        s.agencyName,
        s.destination,
        s.hub,
        s.accountManagerName,
        s.bookingStatus
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    if (statusFilter && statusFilter !== 'ALL' && s.bookingStatus !== statusFilter) {
      return false;
    }
    if (destFilter && destFilter !== 'ALL' && s.destination !== destFilter) {
      return false;
    }
    if (agencyFilter && agencyFilter !== 'ALL' && s.agencyName !== agencyFilter) {
      return false;
    }
    if (mgrFilter && mgrFilter !== 'ALL') {
      if (mgrFilter === 'UNASSIGNED' && s.accountManagerName !== 'Unassigned') return false;
      if (mgrFilter !== 'UNASSIGNED' && s.accountManagerName !== mgrFilter) return false;
    }
    if (allocFilter && allocFilter !== 'ALL') {
      if (allocFilter === 'FULLY_ALLOCATED' && s.supplierAllocationStatus !== 'ALLOCATED') return false;
      if (allocFilter === 'PARTIAL' && s.supplierAllocationStatus !== 'PARTIAL') return false;
      if (allocFilter === 'UNALLOCATED' && s.supplierAllocationStatus !== 'UNALLOCATED') return false;
      if (allocFilter === 'RECONFIRMATION_REQUIRED' && s.reconfirmationRequiredCount === 0) return false;
    }
    if (dateFrom && s.travelStartDate && s.travelStartDate < dateFrom) return false;
    if (dateTo && s.travelStartDate && s.travelStartDate > dateTo) return false;

    return true;
  });

  // 4. Sort
  const sortBy: BookingPipelineSortField = params.sortBy || 'updatedAt';
  const sortDir = params.sortDir === 'asc' ? 1 : -1;

  filtered.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'bookingReference':
        cmp = String(a.bookingReference || '').localeCompare(String(b.bookingReference || ''));
        break;
      case 'clientName':
        cmp = String(a.clientName || '').localeCompare(String(b.clientName || ''));
        break;
      case 'travelStartDate':
        cmp = String(a.travelStartDate || '').localeCompare(String(b.travelStartDate || ''));
        break;
      case 'status':
        cmp = String(a.bookingStatus || '').localeCompare(String(b.bookingStatus || ''));
        break;
      case 'totalAmount':
        cmp = (Number(a.totalAmount) || 0) - (Number(b.totalAmount) || 0);
        break;
      case 'updatedAt':
      default:
        cmp = String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''));
        break;
    }
    if (cmp === 0) {
      return String(a.bookingReference || a.id || '').localeCompare(String(b.bookingReference || b.id || ''));
    }
    return cmp * sortDir;
  });

  // 5. Cursor / offset pagination
  const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
  const offset = decodeOffsetCursor(params.cursor);
  const pageItems = filtered.slice(offset, offset + pageSize);
  const nextOffset = offset + pageItems.length;
  const hasMore = nextOffset < filtered.length;

  return {
    items: pageItems,
    totalCount: filtered.length,
    pageSize,
    nextCursor: hasMore ? encodeOffsetCursor(nextOffset) : null,
    hasMore,
    metrics,
    facets: {
      destinations: Array.from(destSet).sort(),
      agencies: Array.from(agencySet).sort(),
      accountManagers: Array.from(mgrSet).sort(),
      statuses: Array.from(statusSet).sort()
    }
  };
}

// ============================================================================
// OPERATIONAL HORIZON & GROUND DISPATCH QUERY ENGINE
// ============================================================================

export interface HorizonScheduledItemSummary {
  id: string;
  scheduleId: string;
  serviceItemId?: string;
  productId?: string;
  bookingId: string;
  bookingReference: string;
  bookingStatus: string;
  serviceDate: string;
  time: string;
  clientName: string;
  agencyName?: string;
  productName: string;
  /** Exact authoritative Product Management category label */
  productCategoryLabel: string;
  productCategoryId?: string;
  categoryReviewRequired: boolean;
  categoryReviewReason?: string;
  categoryDriftDetected: boolean;
  liveProductCategory?: string;
  destination: string;
  hub: string;
  adults: number;
  children: number;
  infants: number;
  totalPax: number;
  supplierId?: string;
  supplierName: string;
  supplierConfirmationRef?: string;
  confirmationStatus: string;
  operationalStatus: string;
  voucherStatus: string;
  voucherCode?: string;
  assignedTeamMember?: string;
  pickupLocation?: string;
  dropoffLocation?: string;
  ticketCount: number;
  attentionCount: number;
  conflictCount: number;
  /** Stripped (undefined) for callers without supplier-cost permission */
  supplierPrice?: number;
  supplierCurrency?: CurrencyCode;
}

export interface OperationalHorizonQueryParams {
  datePreset?: HorizonDatePreset;
  dateFrom?: string;
  dateTo?: string;
  productCategory?: string;
  destination?: string;
  hub?: string;
  supplierId?: string;
  bookingStatus?: string;
  confirmationStatus?: string;
  operationalStatus?: string;
  assignedTeamMember?: string;
  quickFilter?: string;
  search?: string;
  sortBy?: 'serviceDate' | 'time' | 'bookingReference' | 'productCategory' | 'supplier' | 'operationalStatus';
  sortDir?: 'asc' | 'desc';
  pageSize?: number;
  cursor?: string | null;
}

export interface OperationalHorizonQueryResult {
  items: HorizonScheduledItemSummary[];
  totalCount: number;
  pageSize: number;
  nextCursor: string | null;
  hasMore: boolean;
  resolvedDateFrom: string;
  resolvedDateTo: string;
  metrics: HorizonDailyMetrics;
  categoryOptions: AuthoritativeCategoryFilterOption[];
  facets: {
    destinations: string[];
    hubs: string[];
    suppliers: Array<{ id: string; name: string }>;
    bookingStatuses: string[];
    confirmationStatuses: string[];
    operationalStatuses: string[];
    assignedTeamMembers: string[];
  };
}

export function resolveHorizonDateWindow(
  preset: HorizonDatePreset | undefined,
  dateFrom?: string,
  dateTo?: string,
  todayOverride?: string
): { from: string; to: string; includeAllUpcoming: boolean } {
  const now = new Date();
  const today =
    normalizeDate(todayOverride) ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  switch (preset) {
    case 'TODAY':
      return { from: today, to: today, includeAllUpcoming: false };
    case 'TOMORROW': {
      const tmr = addDaysToIsoDate(today, 1) || today;
      return { from: tmr, to: tmr, includeAllUpcoming: false };
    }
    case 'NEXT_7_DAYS': {
      const end7 = addDaysToIsoDate(today, 6) || today;
      return { from: today, to: end7, includeAllUpcoming: false };
    }
    case 'UPCOMING':
      return { from: today, to: '9999-12-31', includeAllUpcoming: true };
    case 'CUSTOM':
    default: {
      const from = normalizeDate(dateFrom) || today;
      const to = normalizeDate(dateTo) || from;
      return {
        from: from <= to ? from : to,
        to: from <= to ? to : from,
        includeAllUpcoming: false
      };
    }
  }
}

export function toHorizonScheduledItemSummary(
  op: OperationalItem,
  canViewInternalCosts: boolean
): HorizonScheduledItemSummary {
  const summary: HorizonScheduledItemSummary = {
    id: op.id,
    scheduleId: op.scheduleId,
    serviceItemId: op.serviceItemId,
    productId: op.productId,
    bookingId: op.bookingId,
    bookingReference: op.bookingReference,
    bookingStatus: op.bookingStatus,
    serviceDate: op.serviceDate,
    time: op.reportingTime || op.startTime || 'Flexible',
    clientName: op.leadPassengerName || op.customerName,
    agencyName: op.agencyName,
    productName: op.title,
    productCategoryLabel: op.productCategoryLabel,
    productCategoryId: op.productCategoryId,
    categoryReviewRequired: Boolean(op.categoryReviewRequired),
    categoryReviewReason: op.categoryReviewReason,
    categoryDriftDetected: Boolean(op.categoryDriftDetected),
    liveProductCategory: op.liveProductCategory,
    destination: op.destination,
    hub: op.hub,
    adults: op.adults,
    children: op.children,
    infants: op.infants,
    totalPax: op.totalPax,
    supplierId: op.supplierId,
    supplierName: op.supplierName || 'Unallocated',
    supplierConfirmationRef: op.supplierConfirmationRef,
    confirmationStatus: op.supplierConfirmationStatus || 'Pending',
    operationalStatus: op.operationalStatus || 'Confirmed',
    voucherStatus: op.voucherStatus || 'Not Ready',
    voucherCode: op.voucherCode,
    assignedTeamMember: op.assignedTeamMember,
    pickupLocation: op.pickupLocation,
    dropoffLocation: op.dropoffLocation,
    ticketCount: op.ticketCount || 0,
    attentionCount: op.attentionFlags.length,
    conflictCount: op.conflicts.length
  };

  if (canViewInternalCosts && op.supplierPrice !== undefined) {
    summary.supplierPrice = op.supplierPrice;
    summary.supplierCurrency = op.supplierCurrency;
  }

  return summary;
}

/**
 * Pure server & client query executor for Operational Horizon & Ground Dispatch.
 */
export function executeOperationalHorizonQuery(
  bookings: Booking[],
  calendarTasks: CalendarTask[],
  products: Product[],
  hotels: Hotel[],
  params: OperationalHorizonQueryParams,
  options?: {
    canViewInternalCosts?: boolean;
    todayOverride?: string;
    ticketCountByServiceItemId?: Map<string, number>;
  }
): OperationalHorizonQueryResult {
  const window = resolveHorizonDateWindow(
    params.datePreset,
    params.dateFrom,
    params.dateTo,
    options?.todayOverride
  );

  const resolvedAll = resolveOperationalItems(
    bookings,
    calendarTasks,
    window.from,
    window.from !== window.to,
    window.to,
    {
      products,
      hotels,
      includeAllUpcoming: window.includeAllUpcoming,
      ticketCountByServiceItemId: options?.ticketCountByServiceItemId
    }
  );

  const metrics = calculateDailyMetrics(resolvedAll);

  const productMap = new Map<string, Product>();
  products.forEach(p => { if (p?.id) productMap.set(p.id, p); });
  const hotelMap = new Map<string, Hotel>();
  hotels.forEach(h => { if (h?.id) hotelMap.set(h.id, h); });

  // Build authoritative Product Management category filter options
  const serviceItemInputs = resolvedAll
    .filter(op => op.rawItem)
    .map(op => ({ ...(op.rawItem as any), bookingStatus: op.bookingStatus }));
  const categoryOptions = buildAuthoritativeProductCategoryFilterOptions(
    serviceItemInputs,
    productMap,
    hotelMap,
    products
  );

  // Facets
  const destSet = new Set<string>();
  const hubSet = new Set<string>();
  const supplierMap = new Map<string, string>();
  const bookingStatusSet = new Set<string>();
  const confStatusSet = new Set<string>();
  const opStatusSet = new Set<string>();
  const teamMemberSet = new Set<string>();

  for (const op of resolvedAll) {
    if (op.destination) destSet.add(op.destination);
    if (op.hub && op.hub !== '—') hubSet.add(op.hub);
    if (op.supplierId && op.supplierName) supplierMap.set(op.supplierId, op.supplierName);
    if (op.bookingStatus) bookingStatusSet.add(op.bookingStatus);
    if (op.supplierConfirmationStatus) confStatusSet.add(op.supplierConfirmationStatus);
    if (op.operationalStatus) opStatusSet.add(op.operationalStatus);
    if (op.assignedTeamMember) teamMemberSet.add(op.assignedTeamMember);
  }

  // Filter
  const q = String(params.search || '').trim().toLowerCase();
  const catFilter = String(params.productCategory || 'ALL').trim();
  const destFilter = String(params.destination || 'ALL').trim();
  const hubFilter = String(params.hub || 'ALL').trim();
  const supFilter = String(params.supplierId || 'ALL').trim();
  const bkStatusFilter = String(params.bookingStatus || 'ALL').trim();
  const confFilter = String(params.confirmationStatus || 'ALL').trim();
  const opFilter = String(params.operationalStatus || 'ALL').trim();
  const teamFilter = String(params.assignedTeamMember || 'ALL').trim();
  const quickFilter = String(params.quickFilter || 'ALL').trim();

  const filtered = resolvedAll.filter(op => {
    if (catFilter && catFilter !== 'ALL') {
      if (
        !matchesAuthoritativeCategoryFilter(
          {
            productCategoryLabel: op.productCategoryLabel,
            productCategoryId: op.productCategoryId as any,
            categoryReviewRequired: Boolean(op.categoryReviewRequired)
          },
          catFilter
        )
      ) {
        return false;
      }
    }
    if (destFilter !== 'ALL' && op.destination !== destFilter) return false;
    if (hubFilter !== 'ALL' && op.hub !== hubFilter) return false;
    if (supFilter !== 'ALL') {
      if (supFilter === 'UNALLOCATED' && (op.supplierId || op.supplierName)) return false;
      if (supFilter !== 'UNALLOCATED' && op.supplierId !== supFilter) return false;
    }
    if (bkStatusFilter !== 'ALL' && op.bookingStatus !== bkStatusFilter) return false;
    if (confFilter !== 'ALL' && (op.supplierConfirmationStatus || 'Pending') !== confFilter) return false;
    if (opFilter !== 'ALL' && op.operationalStatus !== opFilter) return false;
    if (teamFilter !== 'ALL') {
      if (teamFilter === 'UNASSIGNED' && op.assignedTeamMember) return false;
      if (teamFilter !== 'UNASSIGNED' && op.assignedTeamMember !== teamFilter) return false;
    }

    if (quickFilter === 'NEEDS_ATTENTION' && op.attentionFlags.length === 0 && op.conflicts.length === 0) return false;
    if (quickFilter === 'MISSING_SUPPLIER' && (op.supplierId || op.supplierName)) return false;
    if (quickFilter === 'AWAITING_CONFIRMATION' && op.supplierConfirmationStatus === 'Confirmed') return false;
    if (quickFilter === 'READY_DISPATCH' && !op.operationalStatus.toLowerCase().includes('ready') && !op.operationalStatus.toLowerCase().includes('dispatch')) return false;
    if (quickFilter === 'HAS_CONFLICTS' && op.conflicts.length === 0) return false;

    if (q) {
      const hay = [
        op.scheduleId,
        op.bookingReference,
        op.title,
        op.productCategoryLabel,
        op.leadPassengerName,
        op.agencyName,
        op.destination,
        op.hub,
        op.supplierName,
        op.assignedTeamMember,
        op.pickupLocation,
        op.dropoffLocation
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  // Sort
  const sortBy = params.sortBy || 'serviceDate';
  const sortDir = params.sortDir === 'desc' ? -1 : 1;

  filtered.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'time':
        cmp = (a.reportingTime || a.startTime || '99:99').localeCompare(b.reportingTime || b.startTime || '99:99');
        break;
      case 'bookingReference':
        cmp = a.bookingReference.localeCompare(b.bookingReference);
        break;
      case 'productCategory':
        cmp = a.productCategoryLabel.localeCompare(b.productCategoryLabel);
        break;
      case 'supplier':
        cmp = (a.supplierName || 'ZZZ').localeCompare(b.supplierName || 'ZZZ');
        break;
      case 'operationalStatus':
        cmp = a.operationalStatus.localeCompare(b.operationalStatus);
        break;
      case 'serviceDate':
      default:
        cmp = a.serviceDate.localeCompare(b.serviceDate);
        if (cmp === 0) {
          cmp = (a.reportingTime || a.startTime || '99:99').localeCompare(b.reportingTime || b.startTime || '99:99');
        }
        break;
    }
    if (cmp === 0) return a.scheduleId.localeCompare(b.scheduleId);
    return cmp * sortDir;
  });

  // Cursor pagination
  const pageSize = Math.min(100, Math.max(5, Number(params.pageSize) || 25));
  const offset = decodeOffsetCursor(params.cursor);
  const pageItems = filtered
    .slice(offset, offset + pageSize)
    .map(op => toHorizonScheduledItemSummary(op, Boolean(options?.canViewInternalCosts)));
  const nextOffset = offset + pageItems.length;
  const hasMore = nextOffset < filtered.length;

  return {
    items: pageItems,
    totalCount: filtered.length,
    pageSize,
    nextCursor: hasMore ? encodeOffsetCursor(nextOffset) : null,
    hasMore,
    resolvedDateFrom: window.from,
    resolvedDateTo: window.includeAllUpcoming ? '' : window.to,
    metrics,
    categoryOptions,
    facets: {
      destinations: Array.from(destSet).sort(),
      hubs: Array.from(hubSet).sort(),
      suppliers: Array.from(supplierMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      bookingStatuses: Array.from(bookingStatusSet).sort(),
      confirmationStatuses: Array.from(confStatusSet).sort(),
      operationalStatuses: Array.from(opStatusSet).sort(),
      assignedTeamMembers: Array.from(teamMemberSet).sort()
    }
  };
}
