import type { Quotation, QuoteStatus, TravelLead, User } from '../types';
import { auth } from './firebase';
import { AppDatabase } from './db';
import { canUserViewInternalCostBreakdown } from './permissionEngine';
import { resolveUserAccountManager } from './accountManagerService';

// =========================================================================
// TYPES
// =========================================================================

export type QuotationMasterSortField =
  | 'updatedAt'
  | 'createdAt'
  | 'quoteNumber'
  | 'clientName'
  | 'agencyName'
  | 'destination'
  | 'status'
  | 'finalSellingPrice'
  | 'latestVersion';

export type QuotationMasterSortDirection = 'asc' | 'desc';
export type BookingConversionFilter = 'ALL' | 'CONVERTED' | 'NOT_CONVERTED';

export interface QuotationMasterFilterState {
  search: string;
  status: string;
  agency: string;
  destination: string;
  accountManagerId: string;
  createdFrom: string;
  createdTo: string;
  updatedFrom: string;
  updatedTo: string;
  bookingConversion: BookingConversionFilter;
  leadLink: string;
  sortBy: QuotationMasterSortField;
  sortDir: QuotationMasterSortDirection;
  page: number;
  pageSize: number;
}

export interface QuotationMasterSummary {
  id: string;
  quoteNumber: string;
  title: string;
  clientName: string;
  clientEmail?: string;
  leadId?: string;
  linkedLeadId?: string;
  leadNumber?: string;
  leadContactName?: string;
  agencyName?: string;
  destination: string;
  travelStartDate?: string;
  travelEndDate?: string;
  adultsCount: number;
  childrenCount: number;
  infantsCount: number;
  totalPax: number;
  status: QuoteStatus;
  finalSellingPrice: number;
  currency: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  createdByName?: string;
  createdByUserType?: string;
  agentId?: string;
  agentName?: string;
  assignedAccountManagerId?: string;
  assignedAccountManagerName?: string;
  latestVersion: number;
  versionCount: number;
  isLocked: boolean;
  itemsCount: number;
  bookingId?: string;
  bookingReference?: string;
  bookingConversionStatus: 'CONVERTED' | 'NOT_CONVERTED';
  // Strictly populated ONLY when canViewInternalCosts === true
  totalNetCost?: number;
  totalMargin?: number;
  marginPercent?: number;
}

export interface QuotationMasterPageResponse {
  items: QuotationMasterSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filterOptions: {
    agencies: string[];
    destinations: string[];
    accountManagers: Array<{ id: string; name: string }>;
    statuses: QuoteStatus[];
  };
  summaryMetrics: {
    totalCount: number;
    linkedToLeadCount: number;
    convertedToBookingCount: number;
  };
  canViewInternalCosts: boolean;
  source: 'BACKEND' | 'LOCAL_FALLBACK';
}

// =========================================================================
// AUTHORITATIVE QUOTATION STATUS DISPLAY CONFIGURATION
// Uses the existing QuoteStatus values without altering or inventing statuses.
// =========================================================================

export interface QuotationStatusDisplay {
  value: string;
  label: string;
  dotClass: string;
  textClass: string;
}

const QUOTE_STATUS_DISPLAY_MAP: Record<string, QuotationStatusDisplay> = {
  DRAFT: { value: 'DRAFT', label: 'Draft', dotClass: 'bg-slate-400', textClass: 'text-slate-700' },
  SAVED: { value: 'SAVED', label: 'Saved', dotClass: 'bg-slate-500', textClass: 'text-slate-700' },
  IN_PROGRESS: { value: 'IN_PROGRESS', label: 'In Progress', dotClass: 'bg-sky-500', textClass: 'text-slate-700' },
  PROPOSAL_GENERATED: { value: 'PROPOSAL_GENERATED', label: 'Proposal Generated', dotClass: 'bg-indigo-500', textClass: 'text-slate-700' },
  ISSUED: { value: 'ISSUED', label: 'Issued', dotClass: 'bg-blue-500', textClass: 'text-slate-700' },
  SENT: { value: 'SENT', label: 'Sent', dotClass: 'bg-blue-500', textClass: 'text-slate-700' },
  SENT_TO_CLIENT: { value: 'SENT_TO_CLIENT', label: 'Sent to Client', dotClass: 'bg-blue-500', textClass: 'text-slate-700' },
  VIEWED: { value: 'VIEWED', label: 'Viewed', dotClass: 'bg-violet-500', textClass: 'text-slate-700' },
  VIEWED_BY_CLIENT: { value: 'VIEWED_BY_CLIENT', label: 'Viewed by Client', dotClass: 'bg-violet-500', textClass: 'text-slate-700' },
  DOWNLOADED: { value: 'DOWNLOADED', label: 'Downloaded', dotClass: 'bg-amber-500', textClass: 'text-slate-700' },
  DOWNLOADED_PDF: { value: 'DOWNLOADED_PDF', label: 'PDF Downloaded', dotClass: 'bg-amber-500', textClass: 'text-slate-700' },
  APPROVED: { value: 'APPROVED', label: 'Approved', dotClass: 'bg-emerald-500', textClass: 'text-emerald-800' },
  ACCEPTED: { value: 'ACCEPTED', label: 'Accepted', dotClass: 'bg-emerald-500', textClass: 'text-emerald-800' },
  BOOKING_REQUESTED: { value: 'BOOKING_REQUESTED', label: 'Booking Requested', dotClass: 'bg-teal-500', textClass: 'text-teal-800' },
  BOOKING_SUBMITTED: { value: 'BOOKING_SUBMITTED', label: 'Booking Submitted', dotClass: 'bg-teal-600', textClass: 'text-teal-800' },
  CONFIRMED: { value: 'CONFIRMED', label: 'Confirmed', dotClass: 'bg-emerald-600', textClass: 'text-emerald-800' },
  CONVERTED: { value: 'CONVERTED', label: 'Converted', dotClass: 'bg-emerald-600', textClass: 'text-emerald-800' },
  BOOKED: { value: 'BOOKED', label: 'Booked', dotClass: 'bg-emerald-600', textClass: 'text-emerald-800' },
  EXPIRED: { value: 'EXPIRED', label: 'Expired', dotClass: 'bg-amber-600', textClass: 'text-amber-800' },
  CANCELLED: { value: 'CANCELLED', label: 'Cancelled', dotClass: 'bg-rose-500', textClass: 'text-rose-700' },
  ARCHIVED: { value: 'ARCHIVED', label: 'Archived', dotClass: 'bg-slate-400', textClass: 'text-slate-500' }
};

export const QUOTATION_STATUS_FILTER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SAVED', label: 'Saved' },
  { value: 'PROPOSAL_GENERATED', label: 'Proposal Generated' },
  { value: 'ISSUED', label: 'Issued' },
  { value: 'SENT', label: 'Sent' },
  { value: 'SENT_TO_CLIENT', label: 'Sent to Client' },
  { value: 'VIEWED_BY_CLIENT', label: 'Viewed by Client' },
  { value: 'DOWNLOADED', label: 'Downloaded' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'ACCEPTED', label: 'Accepted' },
  { value: 'BOOKING_REQUESTED', label: 'Booking Requested' },
  { value: 'CONVERTED', label: 'Converted' },
  { value: 'BOOKED', label: 'Booked' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'ARCHIVED', label: 'Archived' }
];

export const EDITABLE_QUOTATION_STATUS_OPTIONS: Array<{ value: QuoteStatus; label: string }> = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SENT_TO_CLIENT', label: 'Sent to Client' },
  { value: 'ACCEPTED', label: 'Accepted' },
  { value: 'CONVERTED', label: 'Converted' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'ARCHIVED', label: 'Archived' }
];

export function getQuotationStatusDisplay(rawStatus?: string | null): QuotationStatusDisplay {
  const key = String(rawStatus || 'DRAFT').trim().toUpperCase();
  if (QUOTE_STATUS_DISPLAY_MAP[key]) {
    return QUOTE_STATUS_DISPLAY_MAP[key];
  }
  const readable = key
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return {
    value: key || 'DRAFT',
    label: readable || 'Draft',
    dotClass: 'bg-slate-400',
    textClass: 'text-slate-700'
  };
}

// =========================================================================
// PERSISTENT VIEW STATE (PRESERVED WHEN NAVIGATING BACK FROM A QUOTE)
// =========================================================================

export const DEFAULT_QUOTATION_MASTER_FILTER_STATE: QuotationMasterFilterState = {
  search: '',
  status: 'ALL',
  agency: 'ALL',
  destination: 'ALL',
  accountManagerId: 'ALL',
  createdFrom: '',
  createdTo: '',
  updatedFrom: '',
  updatedTo: '',
  bookingConversion: 'ALL',
  leadLink: 'ALL',
  sortBy: 'updatedAt',
  sortDir: 'desc',
  page: 1,
  pageSize: 20
};

const STORAGE_KEY_PREFIX = 'theunbound_qmr_state_v1';
const memoryFilterState = new Map<string, QuotationMasterFilterState>();

function getStateKey(userId?: string): string {
  return `${STORAGE_KEY_PREFIX}:${userId || 'anon'}`;
}

export function loadPersistedQuotationMasterState(userId?: string): QuotationMasterFilterState {
  const key = getStateKey(userId);
  const inMem = memoryFilterState.get(key);
  if (inMem) return { ...inMem };

  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const merged: QuotationMasterFilterState = {
            ...DEFAULT_QUOTATION_MASTER_FILTER_STATE,
            ...parsed,
            page: Math.max(1, Number(parsed.page) || 1),
            pageSize: Math.min(100, Math.max(5, Number(parsed.pageSize) || 20))
          };
          memoryFilterState.set(key, merged);
          return merged;
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return { ...DEFAULT_QUOTATION_MASTER_FILTER_STATE };
}

export function savePersistedQuotationMasterState(
  state: QuotationMasterFilterState,
  userId?: string
): void {
  const key = getStateKey(userId);
  const snapshot = { ...state };
  memoryFilterState.set(key, snapshot);
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(snapshot));
    } catch {
      // ignore storage errors
    }
  }
}

export function clearPersistedQuotationMasterState(userId?: string): void {
  const key = getStateKey(userId);
  memoryFilterState.delete(key);
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }
}

// =========================================================================
// LOCAL SUMMARY PROJECTION + FALLBACK ENGINE
// =========================================================================

const BOOKED_STATUSES = new Set(['CONVERTED', 'BOOKED', 'BOOKING_SUBMITTED', 'CONFIRMED']);

export function buildLocalQuotationSummaries(
  quotes: Quotation[],
  leads: TravelLead[],
  user: User | null
): QuotationMasterSummary[] {
  const canViewInternalCosts = canUserViewInternalCostBreakdown(user);
  const leadMap = new Map<string, TravelLead>();
  for (const l of leads) {
    if (l.id) leadMap.set(l.id, l);
    if (l.leadNumber) leadMap.set(l.leadNumber, l);
  }

  return quotes
    .filter((q) => !(q as any).isDeleted)
    .map((q) => {
      const currency = String(q.currency || q.pricingSnapshot?.currency || 'USD').toUpperCase();
      const finalSellingPrice = Number(
        q.pricingSnapshot?.finalCustomerSellingPrice ??
          q.finalCustomerSellingPrice ??
          q.totalSellingPrice ??
          0
      );
      const latestVersion = Math.max(1, Number(q.latestVersion || q.version || q.versionNumber || 1));
      const versionCount = Math.max(
        latestVersion,
        Number(q.versionCount || 0),
        Array.isArray(q.versionHistory) ? q.versionHistory.length : 0
      );

      const rawLeadRef = q.leadId || q.linkedLeadId;
      const linkedLead = rawLeadRef ? leadMap.get(rawLeadRef) : undefined;

      const agentUid = q.agentId || q.b2bAgentId || (q.createdByUserType === 'B2B_AGENT' ? q.createdBy : undefined);
      const resolvedAM = agentUid ? resolveUserAccountManager(agentUid) : null;

      const assignedAccountManagerId =
        q.assignedTeamMemberId ||
        q.assignedTo ||
        linkedLead?.assignedTeamMemberId ||
        (resolvedAM?.isAssigned ? resolvedAM.uid : undefined);
      const assignedAccountManagerName =
        q.assignedToName ||
        linkedLead?.assignedTeamMemberNameSnapshot ||
        linkedLead?.assignedStaffName ||
        (resolvedAM?.isAssigned ? resolvedAM.name : undefined);

      const adultsCount = Number(q.adultsCount ?? q.totalPax ?? 0);
      const childrenCount = Number(q.childrenCount ?? 0);
      const infantsCount = Number(q.infantsCount ?? 0);
      const totalPax = Number(q.totalPax ?? (adultsCount + childrenCount + infantsCount));

      const isConverted =
        Boolean(q.bookingId || q.bookingReference) ||
        (Array.isArray(q.linkedBookingIds) && q.linkedBookingIds.length > 0) ||
        BOOKED_STATUSES.has(String(q.status || '').toUpperCase());

      const summary: QuotationMasterSummary = {
        id: q.id,
        quoteNumber: q.quoteNumber || q.id,
        title: q.title || 'Untitled Quotation',
        clientName: q.clientName || linkedLead?.contactName || 'Unnamed Client',
        clientEmail: q.clientEmail || undefined,
        leadId: q.leadId || q.linkedLeadId || undefined,
        linkedLeadId: q.linkedLeadId || q.leadId || undefined,
        leadNumber: q.leadNumber || linkedLead?.leadNumber || undefined,
        leadContactName: linkedLead?.contactName || undefined,
        agencyName: q.agentAgency || q.agentCompany || linkedLead?.agencyName || undefined,
        destination: q.destination || 'Unspecified',
        travelStartDate: q.travelStartDate || undefined,
        travelEndDate: q.travelEndDate || undefined,
        adultsCount: Number.isFinite(adultsCount) ? adultsCount : 0,
        childrenCount: Number.isFinite(childrenCount) ? childrenCount : 0,
        infantsCount: Number.isFinite(infantsCount) ? infantsCount : 0,
        totalPax: Number.isFinite(totalPax) ? totalPax : 0,
        status: (q.status || 'DRAFT') as QuoteStatus,
        finalSellingPrice: Number.isFinite(finalSellingPrice) ? finalSellingPrice : 0,
        currency,
        createdAt: q.createdAt || new Date(0).toISOString(),
        updatedAt: q.updatedAt || q.lastActivityAt || q.createdAt || new Date(0).toISOString(),
        createdBy: q.createdBy || q.createdByUid || q.agentId || undefined,
        createdByName: q.createdByName || q.agentName || undefined,
        createdByUserType: q.createdByUserType || undefined,
        agentId: q.agentId || undefined,
        agentName: q.agentName || undefined,
        assignedAccountManagerId,
        assignedAccountManagerName,
        latestVersion,
        versionCount,
        isLocked: Boolean(q.isLocked),
        itemsCount: Array.isArray(q.items) ? q.items.length : Number((q as any).itemsCount || 0),
        bookingId: q.bookingId || undefined,
        bookingReference: q.bookingReference || undefined,
        bookingConversionStatus: isConverted ? 'CONVERTED' : 'NOT_CONVERTED'
      };

      if (canViewInternalCosts) {
        const ps = q.pricingSnapshot as any;
        const net = Number(ps?.netCost ?? ps?.totalNetCost ?? q.totalNetCost ?? 0);
        const margin = Number(
          ps?.marginAmount ?? q.totalMargin ?? Math.max(0, finalSellingPrice - net)
        );
        summary.totalNetCost = Number.isFinite(net) ? net : 0;
        summary.totalMargin = Number.isFinite(margin) ? margin : 0;
        summary.marginPercent =
          finalSellingPrice > 0 ? Math.round((summary.totalMargin / finalSellingPrice) * 1000) / 10 : 0;
      }

      return summary;
    });
}

function parseMs(raw?: string): number {
  if (!raw) return 0;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

function inDateRange(isoDate: string | undefined, from?: string, to?: string): boolean {
  if (!from && !to) return true;
  const ts = parseMs(isoDate);
  if (!ts) return false;
  if (from) {
    const f = Date.parse(from.length === 10 ? `${from}T00:00:00.000Z` : from);
    if (Number.isFinite(f) && ts < f) return false;
  }
  if (to) {
    const t = Date.parse(to.length === 10 ? `${to}T23:59:59.999Z` : to);
    if (Number.isFinite(t) && ts > t) return false;
  }
  return true;
}

export function queryLocalQuotationSummaries(
  allSummaries: QuotationMasterSummary[],
  state: QuotationMasterFilterState,
  canViewInternalCosts: boolean
): QuotationMasterPageResponse {
  const agenciesSet = new Set<string>();
  const destinationsSet = new Set<string>();
  const amMap = new Map<string, string>();
  const statusesSet = new Set<QuoteStatus>();

  for (const q of allSummaries) {
    if (q.agencyName?.trim()) agenciesSet.add(q.agencyName.trim());
    if (q.destination?.trim() && q.destination !== 'Unspecified') destinationsSet.add(q.destination.trim());
    if (q.assignedAccountManagerId && q.assignedAccountManagerName) {
      amMap.set(q.assignedAccountManagerId, q.assignedAccountManagerName);
    }
    if (q.status) statusesSet.add(q.status);
  }

  const qClean = (state.search || '').trim().toLowerCase();
  const statusUpper = (state.status || 'ALL').trim().toUpperCase();

  const filtered = allSummaries.filter((q) => {
    if (qClean) {
      const hay = [
        q.id,
        q.quoteNumber,
        q.title,
        q.clientName,
        q.clientEmail,
        q.leadId,
        q.linkedLeadId,
        q.leadNumber,
        q.agencyName,
        q.destination,
        q.createdByName,
        q.assignedAccountManagerName
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(qClean)) return false;
    }

    if (statusUpper !== 'ALL' && String(q.status || '').toUpperCase() !== statusUpper) return false;
    if (state.agency !== 'ALL' && (q.agencyName || '').toLowerCase() !== state.agency.toLowerCase()) return false;
    if (state.destination !== 'ALL' && (q.destination || '').toLowerCase() !== state.destination.toLowerCase()) {
      return false;
    }
    if (state.accountManagerId !== 'ALL') {
      if (state.accountManagerId === 'UNASSIGNED') {
        if (q.assignedAccountManagerId) return false;
      } else if (q.assignedAccountManagerId !== state.accountManagerId) {
        return false;
      }
    }
    if (state.bookingConversion === 'CONVERTED' && q.bookingConversionStatus !== 'CONVERTED') return false;
    if (state.bookingConversion === 'NOT_CONVERTED' && q.bookingConversionStatus !== 'NOT_CONVERTED') return false;

    if (state.leadLink === 'LINKED' && !q.leadId && !q.linkedLeadId) return false;
    if (state.leadLink === 'UNLINKED' && (q.leadId || q.linkedLeadId)) return false;
    if (state.leadLink !== 'ALL' && state.leadLink !== 'LINKED' && state.leadLink !== 'UNLINKED') {
      if (q.leadId !== state.leadLink && q.linkedLeadId !== state.leadLink && q.leadNumber !== state.leadLink) {
        return false;
      }
    }

    if (!inDateRange(q.createdAt, state.createdFrom, state.createdTo)) return false;
    if (!inDateRange(q.updatedAt, state.updatedFrom, state.updatedTo)) return false;

    return true;
  });

  const mult = state.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (state.sortBy) {
      case 'updatedAt':
        cmp = parseMs(a.updatedAt) - parseMs(b.updatedAt);
        break;
      case 'createdAt':
        cmp = parseMs(a.createdAt) - parseMs(b.createdAt);
        break;
      case 'quoteNumber':
        cmp = a.quoteNumber.localeCompare(b.quoteNumber, undefined, { numeric: true, sensitivity: 'base' });
        break;
      case 'clientName':
        cmp = a.clientName.localeCompare(b.clientName, undefined, { sensitivity: 'base' });
        break;
      case 'agencyName':
        cmp = (a.agencyName || '').localeCompare(b.agencyName || '', undefined, { sensitivity: 'base' });
        break;
      case 'destination':
        cmp = a.destination.localeCompare(b.destination, undefined, { sensitivity: 'base' });
        break;
      case 'status':
        cmp = String(a.status).localeCompare(String(b.status));
        break;
      case 'finalSellingPrice':
        cmp = a.finalSellingPrice - b.finalSellingPrice;
        break;
      case 'latestVersion':
        cmp = a.latestVersion - b.latestVersion;
        break;
    }
    if (cmp !== 0) return cmp * mult;
    return a.id.localeCompare(b.id);
  });

  const pageSize = Math.min(100, Math.max(5, Number(state.pageSize) || 20));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(state.page) || 1));
  const start = (page - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
    filterOptions: {
      agencies: Array.from(agenciesSet).sort((a, b) => a.localeCompare(b)),
      destinations: Array.from(destinationsSet).sort((a, b) => a.localeCompare(b)),
      accountManagers: Array.from(amMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      statuses: Array.from(statusesSet)
    },
    summaryMetrics: {
      totalCount: allSummaries.length,
      linkedToLeadCount: allSummaries.filter((q) => Boolean(q.leadId || q.linkedLeadId)).length,
      convertedToBookingCount: allSummaries.filter((q) => q.bookingConversionStatus === 'CONVERTED').length
    },
    canViewInternalCosts,
    source: 'LOCAL_FALLBACK'
  };
}

// =========================================================================
// BACKEND FETCHERS (WITH CLEAN AUTH & LOCAL FALLBACK)
// =========================================================================

async function getAuthHeader(): Promise<Record<string, string> | null> {
  try {
    const fbUser = auth.currentUser;
    if (!fbUser) return null;
    const token = await fbUser.getIdToken();
    if (!token) return null;
    return { Authorization: `Bearer ${token}` };
  } catch {
    return null;
  }
}

export async function fetchQuotationMasterPage(
  state: QuotationMasterFilterState,
  user: User | null,
  signal?: AbortSignal
): Promise<QuotationMasterPageResponse> {
  const db = AppDatabase.getInstance();
  const canViewInternalCosts = canUserViewInternalCostBreakdown(user);

  const authHeader = await getAuthHeader();
  if (authHeader && typeof fetch === 'function') {
    try {
      const qs = new URLSearchParams();
      if (state.search.trim()) qs.set('search', state.search.trim());
      if (state.status !== 'ALL') qs.set('status', state.status);
      if (state.agency !== 'ALL') qs.set('agency', state.agency);
      if (state.destination !== 'ALL') qs.set('destination', state.destination);
      if (state.accountManagerId !== 'ALL') qs.set('accountManagerId', state.accountManagerId);
      if (state.createdFrom) qs.set('createdFrom', state.createdFrom);
      if (state.createdTo) qs.set('createdTo', state.createdTo);
      if (state.updatedFrom) qs.set('updatedFrom', state.updatedFrom);
      if (state.updatedTo) qs.set('updatedTo', state.updatedTo);
      if (state.bookingConversion !== 'ALL') qs.set('bookingConversion', state.bookingConversion);
      if (state.leadLink !== 'ALL') qs.set('leadLink', state.leadLink);
      qs.set('sortBy', state.sortBy);
      qs.set('sortDir', state.sortDir);
      qs.set('page', String(state.page));
      qs.set('pageSize', String(state.pageSize));

      const res = await fetch(`/api/admin/quotations?${qs.toString()}`, {
        method: 'GET',
        headers: authHeader,
        signal
      });
      if (res.ok) {
        const data = await res.json();
        return {
          items: Array.isArray(data.items) ? data.items : [],
          total: Number(data.total || 0),
          page: Number(data.page || state.page || 1),
          pageSize: Number(data.pageSize || state.pageSize || 20),
          totalPages: Math.max(1, Number(data.totalPages || 1)),
          filterOptions: data.filterOptions || { agencies: [], destinations: [], accountManagers: [], statuses: [] },
          summaryMetrics: data.summaryMetrics || { totalCount: 0, linkedToLeadCount: 0, convertedToBookingCount: 0 },
          canViewInternalCosts: Boolean(data.canViewInternalCosts),
          source: 'BACKEND'
        };
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      // Fall back cleanly to authorized local store when backend Firestore REST is unreachable
    }
  }

  const localQuotes = db.getQuotesForUser(user);
  const localLeads = db.getLeadsAuthorized(user);
  const summaries = buildLocalQuotationSummaries(localQuotes, localLeads, user);
  return queryLocalQuotationSummaries(summaries, state, canViewInternalCosts);
}

/**
 * Fetches full quotation details ONLY when the user explicitly requests Open Quote,
 * Preview Proposal, or Download Proposal. Never writes or creates a version.
 */
export async function fetchFullQuotationOnDemand(
  quoteId: string,
  user: User | null
): Promise<Quotation | null> {
  const db = AppDatabase.getInstance();
  const localAuthorized = db.getQuoteByIdAuthorized(quoteId, user);
  if (localAuthorized) return localAuthorized;

  const authHeader = await getAuthHeader();
  if (authHeader && typeof fetch === 'function') {
    try {
      const res = await fetch(`/api/admin/quotations/${encodeURIComponent(quoteId)}`, {
        method: 'GET',
        headers: authHeader
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.quotation) return data.quotation as Quotation;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export async function bulkUpdateQuotationStatus(
  quoteIds: string[],
  status: QuoteStatus,
  user: User | null
): Promise<{ updatedCount: number; skippedIds: string[] }> {
  const db = AppDatabase.getInstance();
  let updatedCount = 0;
  const skippedIds: string[] = [];

  for (const id of quoteIds) {
    const res = db.updateQuotationStatus(id, status, user);
    if (res) updatedCount += 1;
    else skippedIds.push(id);
  }

  const authHeader = await getAuthHeader();
  if (authHeader && typeof fetch === 'function' && quoteIds.length > 0) {
    try {
      await fetch('/api/admin/quotations/bulk-status', {
        method: 'POST',
        headers: {
          ...authHeader,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ quoteIds, status })
      });
    } catch {
      // Local Firestore sync already triggered via db.updateQuotationStatus
    }
  }

  return { updatedCount, skippedIds };
}
