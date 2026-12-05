import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  setDoc,
  where
} from 'firebase/firestore';
import { auth, db as firestoreDb } from './firebase';
import { AppDatabase } from './db';
import {
  canUserAccessLeadRecord,
  canUserManageSharedLeadViews
} from './permissionEngine';
import {
  getLeadStatusLabel,
  normalizeLeadStatus,
  parseApprovedLeadStatusOrNull,
  resolveAuthoritativeLeadStatus
} from './crmOperationsEngine';
import type {
  ApprovedLeadStatusId,
  CalendarTask,
  LeadListColumnKey,
  LeadManagementMetrics,
  LeadSavedView,
  LeadSavedViewFilters,
  LeadSortDirection,
  LeadSortField,
  LeadStatus,
  LeadStatusChangeSource,
  LeadWorkspaceViewMode,
  Quotation,
  TravelLead,
  User
} from '../types';

// =========================================================================
// TYPES & CONSTANTS
// =========================================================================

export interface LeadListColumnDefinition {
  key: LeadListColumnKey;
  label: string;
  shortLabel?: string;
  sortable?: boolean;
  sortField?: LeadSortField;
  defaultVisible: boolean;
  required?: boolean;
}

export const LEAD_LIST_COLUMNS: LeadListColumnDefinition[] = [
  { key: 'leadNumber', label: 'Lead ID', sortable: true, sortField: 'leadNumber', defaultVisible: true, required: true },
  { key: 'clientName', label: 'Lead Title / Client Name', shortLabel: 'Client / Lead', sortable: true, sortField: 'clientName', defaultVisible: true, required: true },
  { key: 'agencyName', label: 'Agency', sortable: true, sortField: 'agencyName', defaultVisible: true },
  { key: 'contactPerson', label: 'Contact Person', defaultVisible: false },
  { key: 'clientEmail', label: 'Email', defaultVisible: false },
  { key: 'clientPhone', label: 'Mobile', defaultVisible: false },
  { key: 'destination', label: 'Destination', sortable: true, sortField: 'destination', defaultVisible: true },
  { key: 'travelDates', label: 'Travel Dates', sortable: true, sortField: 'travelStartDate', defaultVisible: true },
  { key: 'paxDetails', label: 'Passengers', defaultVisible: true },
  { key: 'accountManager', label: 'Assigned Account Manager', shortLabel: 'Account Manager', defaultVisible: true },
  { key: 'source', label: 'Lead Source', defaultVisible: false },
  { key: 'status', label: 'Lead Status', sortable: true, sortField: 'status', defaultVisible: true },
  { key: 'linkedQuotations', label: 'Linked Quotations', shortLabel: 'Quotes', sortable: true, sortField: 'quotationCount', defaultVisible: true },
  { key: 'lastActivityAt', label: 'Last Activity', sortable: true, sortField: 'lastActivityAt', defaultVisible: true },
  { key: 'createdAt', label: 'Created Date', sortable: true, sortField: 'createdAt', defaultVisible: false },
  { key: 'nextFollowUpAt', label: 'Next Follow-up', sortable: true, sortField: 'nextFollowUpAt', defaultVisible: true },
  { key: 'actions', label: 'Actions', defaultVisible: true, required: true }
];

export const DEFAULT_VISIBLE_LEAD_COLUMNS: LeadListColumnKey[] = LEAD_LIST_COLUMNS
  .filter((c) => c.defaultVisible)
  .map((c) => c.key);

export interface LeadPresetView {
  id: string;
  name: string;
  description: string;
  isSystemPreset: true;
  viewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
  filters: LeadSavedViewFilters;
  sortBy: LeadSortField;
  sortDir: LeadSortDirection;
}

/**
 * Built-in operational presets built strictly on top of the exact eight approved Lead Statuses.
 */
export const LEAD_PRESET_VIEWS: LeadPresetView[] = [
  {
    id: 'preset_all_leads',
    name: 'All Leads',
    description: 'Complete list of accessible leads sorted by most recent activity.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: {},
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_my_leads',
    name: 'My Leads',
    description: 'Leads assigned to you directly or through your assigned B2B Agents.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { myLeadsOnly: true },
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_new_leads',
    name: 'New Lead',
    description: 'Fresh enquiries awaiting initial review and outreach.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { statuses: ['NEW_LEAD'] },
    sortBy: 'createdAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_quote_shared',
    name: 'Quote Shared',
    description: 'Leads where a quotation has been shared with the client or partner.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { statuses: ['QUOTE_SHARED'] },
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_customisation_required',
    name: 'Customisation required',
    description: 'Enquiries requiring tailored itinerary customisation and quotation build.',
    isSystemPreset: true,
    viewMode: 'kanban',
    filters: { statuses: ['CUSTOMISATION_REQUIRED'] },
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_quotations_created',
    name: 'Quotations Created',
    description: 'Leads that have one or more quotations or proposals linked.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { hasQuotationsOnly: true },
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_follow_up_due',
    name: 'Following Up',
    description: 'Active leads in follow-up or with follow-ups due today or overdue.',
    isSystemPreset: true,
    viewMode: 'cards',
    filters: { statuses: ['FOLLOWING_UP'] },
    sortBy: 'nextFollowUpAt',
    sortDir: 'asc'
  },
  {
    id: 'preset_converted_leads',
    name: 'Converted',
    description: 'Leads successfully converted into confirmed bookings.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { statuses: ['CONVERTED'] },
    sortBy: 'updatedAt',
    sortDir: 'desc'
  },
  {
    id: 'preset_unassigned_leads',
    name: 'Unassigned Leads',
    description: 'Enquiries without an assigned internal Account Manager.',
    isSystemPreset: true,
    viewMode: 'list',
    filters: { unassignedOnly: true },
    sortBy: 'createdAt',
    sortDir: 'desc'
  }
];

export interface LeadWorkspacePreferences {
  activeViewMode: LeadWorkspaceViewMode;
  activeSavedViewId: string | null;
  visibleColumns: LeadListColumnKey[];
  sortBy: LeadSortField;
  sortDir: LeadSortDirection;
  pageSize: number;
}

export interface LeadWorkspacePageResponse {
  leads: TravelLead[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  metrics: LeadManagementMetrics;
  facets: {
    destinations: string[];
    agencies: string[];
    sources: string[];
    accountManagers: Array<{ id: string; name: string }>;
  };
  source: 'backend' | 'local';
}

export interface LinkedQuotationSummary {
  id: string;
  quoteNumber: string;
  title: string;
  version: number;
  versionCount: number;
  createdAt: string;
  updatedAt: string;
  status: string;
  currency: string;
  totalSellingPrice?: number;
  createdBy: string;
  createdByUid?: string;
  leadId?: string;
  linkedLeadId?: string;
  leadNumber?: string;
  agentId?: string;
  agentName?: string;
  agencyName?: string;
  destination?: string;
  travelStartDate?: string;
  travelEndDate?: string;
}

export interface LeadTransitionResult {
  ok: boolean;
  lead?: TravelLead;
  conflict?: boolean;
  error?: string;
}

// =========================================================================
// LOCAL PREFERENCE PERSISTENCE (PER USER UID)
// =========================================================================

const PREFS_STORAGE_PREFIX = 'theunbound_lead_workspace_prefs_v1_';

export function loadLeadWorkspacePreferences(uid?: string | null): LeadWorkspacePreferences {
  const defaults: LeadWorkspacePreferences = {
    activeViewMode: 'list',
    activeSavedViewId: 'preset_all_leads',
    visibleColumns: [...DEFAULT_VISIBLE_LEAD_COLUMNS],
    sortBy: 'updatedAt',
    sortDir: 'desc',
    pageSize: 25
  };
  if (typeof window === 'undefined' || !uid) return defaults;
  try {
    const raw = window.localStorage.getItem(`${PREFS_STORAGE_PREFIX}${uid}`);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const validCols = Array.isArray(parsed.visibleColumns) && parsed.visibleColumns.length > 0
      ? parsed.visibleColumns
      : defaults.visibleColumns;
    return {
      activeViewMode: ['list', 'kanban', 'cards', 'views'].includes(parsed.activeViewMode)
        ? parsed.activeViewMode
        : 'list',
      activeSavedViewId: typeof parsed.activeSavedViewId === 'string' ? parsed.activeSavedViewId : 'preset_all_leads',
      visibleColumns: validCols,
      sortBy: parsed.sortBy || 'updatedAt',
      sortDir: parsed.sortDir === 'asc' ? 'asc' : 'desc',
      pageSize: typeof parsed.pageSize === 'number' && parsed.pageSize >= 10 && parsed.pageSize <= 100
        ? parsed.pageSize
        : 25
    };
  } catch {
    return defaults;
  }
}

export function saveLeadWorkspacePreferences(uid: string | null | undefined, prefs: Partial<LeadWorkspacePreferences>): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    const current = loadLeadWorkspacePreferences(uid);
    const merged: LeadWorkspacePreferences = { ...current, ...prefs };
    window.localStorage.setItem(`${PREFS_STORAGE_PREFIX}${uid}`, JSON.stringify(merged));
  } catch {
    // Storage quota or restricted iframe — fail silently
  }
}

// =========================================================================
// PURE CRM RESOLUTION & METRIC HELPERS
// =========================================================================

export function getLeadDisplayName(lead: Partial<TravelLead>): string {
  return String(lead.contactName || (lead as any).clientName || 'Unnamed Lead').trim();
}

export function getLeadDestinationLabel(lead: Partial<TravelLead>): string {
  return String(lead.destinationName || (lead as any).destination || 'Not specified').trim();
}

export function getLeadAgencyName(lead: Partial<TravelLead>): string {
  return (
    lead.agencyName ||
    lead.companyName ||
    lead.responsibleAgentAgencySnapshot ||
    lead.responsibleAgencyNameSnapshot ||
    lead.assignedAgentAgencySnapshot ||
    lead.submittingAgentAgencySnapshot ||
    lead.submittingAgencyNameSnapshot ||
    ''
  ).trim();
}

export function getLeadContactPerson(lead: Partial<TravelLead>): string {
  return (
    lead.responsibleAgentNameSnapshot ||
    lead.assignedAgentNameSnapshot ||
    lead.submittingAgentNameSnapshot ||
    lead.contactName ||
    ''
  ).trim();
}

export function formatLeadPaxSummary(lead: Partial<TravelLead>): string {
  const adults = Number(lead.paxAdults || 0);
  const children = Number(lead.paxChildren || 0);
  const infants = Number(lead.paxInfants || 0);
  const parts: string[] = [];
  if (adults > 0) parts.push(`${adults}A`);
  if (children > 0) parts.push(`${children}C`);
  if (infants > 0) parts.push(`${infants}I`);
  if (parts.length > 0) return parts.join(' · ');
  const total = Number(lead.totalPassengers || 0);
  return total > 0 ? `${total} Pax` : '—';
}

/**
 * Resolves the Assigned Account Manager cleanly:
 * 1. Direct internal assignment (`assignedTeamMemberId` / `assignedStaffId` / `accountManagerId`)
 * 2. User-level Account Manager of the responsible/assigned B2B Agent (`agent.accountManagerUid`)
 * Never falls back to broad agency-wide sibling matching.
 */
export function resolveLeadAccountManagerDisplay(
  lead: Partial<TravelLead>,
  allUsers: User[] = []
): { uid: string | null; name: string; email?: string; isUnassigned: boolean } {
  const directUid = lead.assignedTeamMemberId || lead.assignedStaffId || lead.accountManagerId;
  if (directUid) {
    const directUser = allUsers.find((u) => u.id === directUid);
    const name =
      lead.assignedTeamMemberNameSnapshot ||
      lead.assignedStaffName ||
      lead.accountManagerName ||
      directUser?.name ||
      directUser?.email ||
      'Assigned Staff';
    return {
      uid: directUid,
      name,
      email: lead.assignedTeamMemberEmailSnapshot || lead.assignedStaffEmail || directUser?.email,
      isUnassigned: false
    };
  }

  const agentId = lead.responsibleAgentId || lead.assignedAgentId || lead.submittingAgentId;
  if (agentId && allUsers.length > 0) {
    const agent = allUsers.find((u) => u.id === agentId);
    const mgrUid = agent?.accountManagerUid || (agent as any)?.accountManagerId;
    if (mgrUid) {
      const mgr = allUsers.find((u) => u.id === mgrUid);
      return {
        uid: mgrUid,
        name: agent?.accountManagerName || mgr?.name || mgr?.email || 'Account Manager',
        email: agent?.accountManagerEmail || mgr?.email,
        isUnassigned: false
      };
    }
  }

  return { uid: null, name: 'Unassigned', isUnassigned: true };
}

export function computeLeadNextFollowUp(lead: Partial<TravelLead>, calendarTasks: CalendarTask[] = []): string | null {
  const pendingDates: number[] = [];
  const addDate = (iso?: string | null) => {
    if (!iso) return;
    const ts = Date.parse(iso);
    if (Number.isFinite(ts)) pendingDates.push(ts);
  };

  for (const t of calendarTasks) {
    if (t && t.leadId === lead.id && t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && t.dueDate) {
      addDate(t.dueDate);
    }
  }
  if (Array.isArray(lead.followUps)) {
    for (const f of lead.followUps) {
      const dueIso = f?.dueAt || (f as any)?.dueDate;
      if (f && f.status !== 'COMPLETED' && dueIso) {
        addDate(dueIso);
      }
    }
  }
  addDate(lead.nextFollowUpAt);

  if (pendingDates.length === 0) return null;
  pendingDates.sort((a, b) => a - b);
  return new Date(pendingDates[0]).toISOString();
}

export function getLeadLinkedQuotationCount(lead: Partial<TravelLead>, quotes: Quotation[] = []): number {
  const set = new Set<string>();
  const addId = (v?: string | null) => {
    if (typeof v === 'string' && v.trim()) set.add(v.trim());
  };
  if (Array.isArray(lead.linkedQuotationIds)) lead.linkedQuotationIds.forEach(addId);
  if (Array.isArray(lead.quoteIds)) lead.quoteIds.forEach(addId);
  if (Array.isArray(lead.linkedQuoteIds)) lead.linkedQuoteIds.forEach(addId);
  addId(lead.quoteId);
  addId(lead.activeQuoteId);
  addId(lead.latestQuotationId);

  if (lead.id && quotes.length > 0) {
    for (const q of quotes) {
      if ((q as any).isDeleted) continue;
      if (
        q.leadId === lead.id ||
        q.linkedLeadId === lead.id ||
        (lead.leadNumber && q.leadNumber === lead.leadNumber)
      ) {
        if (q.id) set.add(q.id);
      }
    }
  }

  const declared = typeof lead.quotationCount === 'number' && Number.isFinite(lead.quotationCount)
    ? lead.quotationCount
    : 0;
  return Math.max(set.size, declared);
}

export function isLeadFollowUpDueClient(
  lead: Partial<TravelLead>,
  nextFollowUpIso?: string | null,
  nowMs: number = Date.now()
): boolean {
  const resolved = resolveAuthoritativeLeadStatus(lead);
  if (resolved.status && ['CONVERTED', 'CANCELLED', 'BOOKED_OUTSIDE'].includes(resolved.status)) {
    return false;
  }
  const iso = nextFollowUpIso || lead.nextFollowUpAt;
  if (iso) {
    const ts = Date.parse(iso);
    if (Number.isFinite(ts) && ts <= nowMs + 24 * 60 * 60 * 1000) return true;
  }
  return resolved.status === 'FOLLOWING_UP';
}

export function computeClientSideLeadMetrics(
  leads: TravelLead[],
  quotes: Quotation[] = [],
  calendarTasks: CalendarTask[] = [],
  nowMs: number = Date.now()
): LeadManagementMetrics {
  const byStatus: Record<ApprovedLeadStatusId, number> = {
    NEW_LEAD: 0,
    QUOTE_SHARED: 0,
    QUOTE_DOWNLOADED: 0,
    CUSTOMISATION_REQUIRED: 0,
    FOLLOWING_UP: 0,
    CANCELLED: 0,
    BOOKED_OUTSIDE: 0,
    CONVERTED: 0
  };

  let quotationsCreated = 0;
  let followUpDue = 0;
  let bookingRequests = 0;
  let needsReviewCount = 0;

  for (const lead of leads) {
    const resolved = resolveAuthoritativeLeadStatus(lead);
    if (resolved.isAmbiguous || !resolved.status) {
      needsReviewCount += 1;
    } else {
      byStatus[resolved.status] += 1;
    }
    if (
      (resolved.status && (resolved.status === 'QUOTE_SHARED' || resolved.status === 'QUOTE_DOWNLOADED')) ||
      getLeadLinkedQuotationCount(lead, quotes) > 0
    ) {
      quotationsCreated += 1;
    }
    const nextFollowUp = computeLeadNextFollowUp(lead, calendarTasks);
    if (isLeadFollowUpDueClient(lead, nextFollowUp, nowMs)) {
      followUpDue += 1;
    }
    if (Boolean((lead as any).bookingRequestId) || lead.source === 'BOOKING_SUBMISSION') {
      bookingRequests += 1;
    }
  }

  return {
    totalLeads: leads.length,
    newLeads: byStatus.NEW_LEAD,
    quoteShared: byStatus.QUOTE_SHARED,
    quoteDownloaded: byStatus.QUOTE_DOWNLOADED,
    customisationRequired: byStatus.CUSTOMISATION_REQUIRED,
    followingUp: byStatus.FOLLOWING_UP,
    cancelled: byStatus.CANCELLED,
    bookedOutside: byStatus.BOOKED_OUTSIDE,
    quotationsCreated,
    followUpDue,
    bookingRequests,
    convertedLeads: byStatus.CONVERTED,
    needsReviewCount,
    byStatus
  };
}

export function countLeadActiveFilters(filters: LeadSavedViewFilters): number {
  let count = 0;
  if (filters.search && filters.search.trim()) count += 1;
  if (filters.statuses && filters.statuses.length > 0) count += 1;
  if (filters.agency && filters.agency !== 'ALL') count += 1;
  if (filters.accountManagerId && filters.accountManagerId !== 'ALL') count += 1;
  if (filters.destination && filters.destination !== 'ALL') count += 1;
  if (filters.source && filters.source !== 'ALL') count += 1;
  if (filters.dateFrom || filters.dateTo) count += 1;
  if (filters.unassignedOnly) count += 1;
  if (filters.myLeadsOnly) count += 1;
  if (filters.followUpDueOnly) count += 1;
  if (filters.hasQuotationsOnly) count += 1;
  return count;
}

export function applyClientSideLeadFilters(
  leads: TravelLead[],
  filters: LeadSavedViewFilters,
  sortBy: LeadSortField,
  sortDir: LeadSortDirection,
  user: User | null | undefined,
  allUsers: User[] = [],
  quotes: Quotation[] = [],
  calendarTasks: CalendarTask[] = []
): TravelLead[] {
  const dbInstance = AppDatabase.getInstance();
  const assignedAgentIds = user ? dbInstance.getAssignedAgentIdsForAccountManager(user) : new Set<string>();
  const search = (filters.search || '').trim().toLowerCase();
  const statusSet = new Set((filters.statuses || []).map((s) => normalizeLeadStatus(s)));
  const agency = (filters.agency || '').trim().toLowerCase();
  const mgrId = (filters.accountManagerId || '').trim();
  const destination = (filters.destination || '').trim().toLowerCase();
  const source = (filters.source || '').trim().toUpperCase();
  const dateFromMs = filters.dateFrom ? Date.parse(filters.dateFrom) : NaN;
  const dateToMs = filters.dateTo ? Date.parse(filters.dateTo) + 86_399_999 : NaN;
  const nowMs = Date.now();

  const filtered = leads.filter((lead) => {
    if (user && !canUserAccessLeadRecord(user, lead, { assignedAgentIds })) return false;

    if (filters.myLeadsOnly && user) {
      const direct =
        lead.assignedTeamMemberId === user.id ||
        lead.assignedStaffId === user.id ||
        lead.accountManagerId === user.id;
      const viaAgent = [lead.responsibleAgentId, lead.assignedAgentId, lead.submittingAgentId].some(
        (id) => typeof id === 'string' && assignedAgentIds.has(id)
      );
      if (!direct && !viaAgent) return false;
    }

    if (filters.unassignedOnly) {
      const mgr = resolveLeadAccountManagerDisplay(lead, allUsers);
      if (!mgr.isUnassigned) return false;
    }

    if (filters.followUpDueOnly) {
      const nextFollowUp = computeLeadNextFollowUp(lead, calendarTasks);
      if (!isLeadFollowUpDueClient(lead, nextFollowUp, nowMs)) return false;
    }

    if (filters.hasQuotationsOnly) {
      const st = normalizeLeadStatus(lead.status);
      if (
        !['QUOTE_SHARED', 'QUOTE_DOWNLOADED'].includes(st) &&
        getLeadLinkedQuotationCount(lead, quotes) === 0
      ) {
        return false;
      }
    }

    if (statusSet.size > 0 && !statusSet.has(normalizeLeadStatus(lead.status))) {
      return false;
    }

    if (agency && agency !== 'all') {
      if (!getLeadAgencyName(lead).toLowerCase().includes(agency)) return false;
    }

    if (mgrId && mgrId !== 'ALL') {
      const resolvedMgr = resolveLeadAccountManagerDisplay(lead, allUsers);
      if (mgrId === 'UNASSIGNED') {
        if (!resolvedMgr.isUnassigned) return false;
      } else if (resolvedMgr.uid !== mgrId) {
        return false;
      }
    }

    if (destination && destination !== 'all') {
      const destText = getLeadDestinationLabel(lead).toLowerCase();
      if (!destText.includes(destination) && String(lead.destinationId || '').toLowerCase() !== destination) {
        return false;
      }
    }

    if (source && source !== 'ALL') {
      if (String(lead.source || '').toUpperCase() !== source) return false;
    }

    if (Number.isFinite(dateFromMs) || Number.isFinite(dateToMs)) {
      const createdTs = Date.parse(lead.createdAt || lead.updatedAt || '');
      if (!Number.isFinite(createdTs)) return false;
      if (Number.isFinite(dateFromMs) && createdTs < dateFromMs) return false;
      if (Number.isFinite(dateToMs) && createdTs > dateToMs) return false;
    }

    if (search) {
      const mgr = resolveLeadAccountManagerDisplay(lead, allUsers);
      const haystack = [
        lead.id,
        lead.leadNumber,
        lead.contactName,
        lead.email,
        lead.phone,
        getLeadAgencyName(lead),
        getLeadContactPerson(lead),
        mgr.name,
        getLeadDestinationLabel(lead),
        lead.quoteNumber,
        lead.bookingReference,
        getLeadStatusLabel(lead.status)
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  const dir = sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    const cmpStr = (x?: string | null, y?: string | null) =>
      String(x || '').toLowerCase().localeCompare(String(y || '').toLowerCase());
    const cmpDate = (x?: string | null, y?: string | null) =>
      (Date.parse(String(x || '')) || 0) - (Date.parse(String(y || '')) || 0);

    let delta = 0;
    switch (sortBy) {
      case 'createdAt':
        delta = cmpDate(a.createdAt, b.createdAt);
        break;
      case 'travelStartDate':
        delta = cmpDate(a.travelStartDate, b.travelStartDate);
        break;
      case 'lastActivityAt':
        delta = cmpDate(a.lastActivityAt || a.updatedAt, b.lastActivityAt || b.updatedAt);
        break;
      case 'nextFollowUpAt':
        delta = cmpDate(computeLeadNextFollowUp(a, calendarTasks), computeLeadNextFollowUp(b, calendarTasks));
        break;
      case 'leadNumber':
        delta = cmpStr(a.leadNumber || a.id, b.leadNumber || b.id);
        break;
      case 'clientName':
        delta = cmpStr(getLeadDisplayName(a), getLeadDisplayName(b));
        break;
      case 'agencyName':
        delta = cmpStr(getLeadAgencyName(a), getLeadAgencyName(b));
        break;
      case 'destination':
        delta = cmpStr(getLeadDestinationLabel(a), getLeadDestinationLabel(b));
        break;
      case 'status':
        delta = cmpStr(getLeadStatusLabel(a.status), getLeadStatusLabel(b.status));
        break;
      case 'quotationCount':
        delta = getLeadLinkedQuotationCount(a, quotes) - getLeadLinkedQuotationCount(b, quotes);
        break;
      case 'updatedAt':
      default:
        delta = cmpDate(a.updatedAt || a.createdAt, b.updatedAt || b.createdAt);
        break;
    }
    return delta * dir;
  });

  return filtered;
}

// =========================================================================
// AUTHENTICATED API TRANSPORT HELPERS
// =========================================================================

async function getBearerIdToken(): Promise<string | null> {
  try {
    const current = auth?.currentUser;
    if (!current) return null;
    return await current.getIdToken();
  } catch {
    return null;
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string; code?: string }> {
  const token = await getBearerIdToken();
  if (!token) {
    return { ok: false, status: 401, error: 'Not authenticated with Firebase Auth.' };
  }
  try {
    const res = await fetch(path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      }
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: json?.error || `Request failed (${res.status})`,
        code: json?.code
      };
    }
    return { ok: true, data: json as T };
  } catch (err: any) {
    return { ok: false, status: 0, error: err?.message || 'Network unavailable' };
  }
}

// =========================================================================
// LEAD MANAGEMENT API METHODS
// =========================================================================

export async function fetchLeadsWorkspacePage(
  params: {
    filters: LeadSavedViewFilters;
    sortBy: LeadSortField;
    sortDir: LeadSortDirection;
    page: number;
    pageSize: number;
  },
  user: User | null | undefined
): Promise<LeadWorkspacePageResponse> {
  const qs = new URLSearchParams();
  if (params.filters.search) qs.set('search', params.filters.search);
  if (params.filters.statuses && params.filters.statuses.length > 0) {
    qs.set('status', params.filters.statuses.join(','));
  }
  if (params.filters.agency && params.filters.agency !== 'ALL') qs.set('agency', params.filters.agency);
  if (params.filters.accountManagerId && params.filters.accountManagerId !== 'ALL') {
    qs.set('accountManagerId', params.filters.accountManagerId);
  }
  if (params.filters.destination && params.filters.destination !== 'ALL') {
    qs.set('destination', params.filters.destination);
  }
  if (params.filters.source && params.filters.source !== 'ALL') qs.set('source', params.filters.source);
  if (params.filters.dateFrom) qs.set('dateFrom', params.filters.dateFrom);
  if (params.filters.dateTo) qs.set('dateTo', params.filters.dateTo);
  if (params.filters.unassignedOnly) qs.set('unassignedOnly', 'true');
  if (params.filters.myLeadsOnly) qs.set('myLeadsOnly', 'true');
  if (params.filters.followUpDueOnly) qs.set('followUpDueOnly', 'true');
  if (params.filters.hasQuotationsOnly) qs.set('hasQuotationsOnly', 'true');
  qs.set('sortBy', params.sortBy);
  qs.set('sortDir', params.sortDir);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));

  const res = await apiRequest<Omit<LeadWorkspacePageResponse, 'source'>>(`/api/admin/leads?${qs.toString()}`);
  if (res.ok) {
    return { ...res.data, source: 'backend' };
  }

  // Graceful fallback to authorized in-memory/Firestore cache when API is offline
  const dbInstance = AppDatabase.getInstance();
  const authorized = dbInstance.getLeadsAuthorized(user || null);
  const allUsers = dbInstance.getUsers();
  const allQuotes = dbInstance.getAllSavedQuotes();
  const allTasks = dbInstance.getCalendarTasks();
  const filtered = applyClientSideLeadFilters(
    authorized,
    params.filters,
    params.sortBy,
    params.sortDir,
    user,
    allUsers,
    allQuotes,
    allTasks
  );
  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
  const safePage = Math.min(Math.max(1, params.page), totalPages);
  const start = (safePage - 1) * params.pageSize;

  const destinations = Array.from(new Set(authorized.map((l) => getLeadDestinationLabel(l)).filter((d) => d && d !== 'Not specified'))).sort();
  const agencies = Array.from(new Set(authorized.map((l) => getLeadAgencyName(l)).filter(Boolean))).sort();
  const sources = Array.from(new Set(authorized.map((l) => l.source).filter(Boolean) as string[])).sort();
  const mgrMap = new Map<string, string>();
  for (const l of authorized) {
    const m = resolveLeadAccountManagerDisplay(l, allUsers);
    if (m.uid) mgrMap.set(m.uid, m.name);
  }

  return {
    leads: filtered.slice(start, start + params.pageSize),
    page: safePage,
    pageSize: params.pageSize,
    totalCount,
    totalPages,
    metrics: computeClientSideLeadMetrics(authorized, allQuotes, allTasks),
    facets: {
      destinations,
      agencies,
      sources,
      accountManagers: Array.from(mgrMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    source: 'local'
  };
}

export async function fetchLeadDetailsWithQuoteSummaries(
  leadId: string,
  user: User | null | undefined
): Promise<{
  lead: TravelLead | null;
  linkedQuotations: LinkedQuotationSummary[];
  ambiguousUnlinkedQuotesCount: number;
}> {
  const res = await apiRequest<{
    lead: TravelLead;
    linkedQuotations: LinkedQuotationSummary[];
    ambiguousUnlinkedQuotesCount: number;
  }>(`/api/admin/leads/${encodeURIComponent(leadId)}`);

  if (res.ok) {
    return res.data;
  }

  const dbInstance = AppDatabase.getInstance();
  const localLead = dbInstance.getLeadById(leadId) || null;
  const localQuotes = localLead ? dbInstance.getQuotesForLead(leadId, user || null) : [];
  return {
    lead: localLead,
    linkedQuotations: localQuotes.map((q) => ({
      id: q.id,
      quoteNumber: q.quoteNumber || q.id,
      title: q.title || q.clientName || q.destination || 'Untitled Quotation',
      version: Number(q.version || 1),
      versionCount: Math.max(Array.isArray(q.versionHistory) ? q.versionHistory.length : 0, Number(q.version || 1)),
      createdAt: q.createdAt || q.updatedAt || '',
      updatedAt: q.updatedAt || q.createdAt || '',
      status: q.status || 'DRAFT',
      currency: q.currency || 'USD',
      totalSellingPrice: q.finalCustomerSellingPrice ?? q.totalSellingPrice,
      createdBy: q.createdByName || q.agentName || 'Internal Team',
      createdByUid: q.createdByUid,
      leadId: q.leadId,
      linkedLeadId: q.linkedLeadId,
      leadNumber: q.leadNumber,
      agentId: q.agentId,
      agentName: q.agentName,
      agencyName: q.clientCompany,
      destination: q.destination,
      travelStartDate: q.travelStartDate,
      travelEndDate: q.travelEndDate
    })),
    ambiguousUnlinkedQuotesCount: 0
  };
}

export async function transitionLeadViaBackend(
  leadId: string,
  payload: {
    status?: LeadStatus | ApprovedLeadStatusId;
    stageId?: string;
    source?: LeadStatusChangeSource;
    note?: string;
    expectedUpdatedAt?: string;
  },
  user: User | null | undefined
): Promise<LeadTransitionResult> {
  const targetStatus = parseApprovedLeadStatusOrNull(payload.status || payload.stageId);
  if (!targetStatus) {
    return {
      ok: false,
      error: `Invalid Lead Status "${String(payload.status || payload.stageId || '')}". Must be one of the eight approved statuses.`
    };
  }

  const normalizedPayload = {
    status: targetStatus,
    stageId: targetStatus,
    source: payload.source || (payload.stageId && !payload.status ? 'KANBAN' : 'LIST_VIEW'),
    note: payload.note,
    expectedUpdatedAt: payload.expectedUpdatedAt
  };

  const res = await apiRequest<{ lead: TravelLead }>(
    `/api/admin/leads/${encodeURIComponent(leadId)}/transition`,
    {
      method: 'POST',
      body: JSON.stringify(normalizedPayload)
    }
  );

  const dbInstance = AppDatabase.getInstance();
  if (res.ok) {
    if (res.data.lead) {
      const allLeads = dbInstance.getLeads();
      const idx = allLeads.findIndex((l) => l.id === leadId);
      if (idx >= 0) {
        allLeads[idx] = { ...allLeads[idx], ...res.data.lead };
        (dbInstance as any).setItem('leads', allLeads);
      }
    }
    return { ok: true, lead: res.data.lead };
  }

  // Never mask server rejection (4xx/5xx) with a silent local override — propagate so UI rolls back!
  if (res.ok === false) {
    if (res.status === 409) {
      return { ok: false, conflict: true, error: res.error };
    }
    if (res.status >= 400 && res.status !== 401) {
      return { ok: false, error: res.error };
    }
  }

  // Only fall back to local DB workflow when backend is unreachable (status 0) or Firebase Auth is absent in local mode (401)
  try {
    const updated = dbInstance.updateLeadStatus(
      leadId,
      targetStatus,
      user || null,
      normalizedPayload.note,
      normalizedPayload.source
    );
    if (!updated) {
      return { ok: false, error: 'You do not have permission to update this lead status.' };
    }
    return { ok: true, lead: updated };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to update lead status.' };
  }
}

export async function linkQuotationToLeadBackend(
  leadId: string,
  quotationId: string,
  _user?: User | null
): Promise<{ ok: boolean; quotationCount?: number; error?: string }> {
  if (!leadId || !quotationId) return { ok: false, error: 'Missing leadId or quotationId' };
  const res = await apiRequest<{ linked: boolean; quotationCount: number }>(
    `/api/admin/leads/${encodeURIComponent(leadId)}/link-quotation`,
    {
      method: 'POST',
      body: JSON.stringify({ quotationId })
    }
  );
  if (res.ok) {
    return { ok: true, quotationCount: res.data.quotationCount };
  }
  return { ok: false, error: res.ok === false ? res.error : 'Unable to link quotation.' };
}

// =========================================================================
// SAVED VIEWS CRUD (BACKEND + FIRESTORE FALLBACK)
// =========================================================================

export async function fetchLeadSavedViews(
  user: User | null | undefined
): Promise<{ views: LeadSavedView[]; canManageSharedViews: boolean }> {
  const canManage = canUserManageSharedLeadViews(user);
  const res = await apiRequest<{ views: LeadSavedView[]; canManageSharedViews: boolean }>(
    '/api/admin/leads/views'
  );
  if (res.ok) {
    return res.data;
  }

  if (!user?.id || !firestoreDb) {
    return { views: [], canManageSharedViews: canManage };
  }
  try {
    const colRef = collection(firestoreDb, 'lead_saved_views');
    const [personalSnap, sharedSnap] = await Promise.all([
      getDocs(query(colRef, where('ownerUid', '==', user.id))).catch(() => null),
      getDocs(query(colRef, where('visibility', '==', 'SHARED'))).catch(() => null)
    ]);
    const map = new Map<string, LeadSavedView>();
    personalSnap?.forEach((d) => map.set(d.id, d.data() as LeadSavedView));
    sharedSnap?.forEach((d) => map.set(d.id, d.data() as LeadSavedView));
    return {
      views: Array.from(map.values()).sort(
        (a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0)
      ),
      canManageSharedViews: canManage
    };
  } catch {
    return { views: [], canManageSharedViews: canManage };
  }
}

export async function createLeadSavedView(
  payload: {
    name: string;
    description?: string;
    visibility: 'PERSONAL' | 'SHARED';
    viewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
    filters: LeadSavedViewFilters;
    sortBy: LeadSortField;
    sortDir: LeadSortDirection;
    visibleColumns?: LeadListColumnKey[];
    isDefault?: boolean;
  },
  user: User | null | undefined
): Promise<{ ok: true; view: LeadSavedView } | { ok: false; error: string }> {
  if (payload.visibility === 'SHARED' && !canUserManageSharedLeadViews(user)) {
    return { ok: false, error: 'Only Administrators can create Shared Lead Views.' };
  }

  const res = await apiRequest<{ view: LeadSavedView }>('/api/admin/leads/views', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (res.ok) {
    return { ok: true, view: res.data.view };
  }
  if (res.ok === false && (res.status === 400 || res.status === 403)) {
    return { ok: false, error: res.error };
  }

  if (!user?.id || !firestoreDb) {
    return { ok: false, error: (res.ok === false ? res.error : undefined) || 'Unable to save view.' };
  }
  try {
    const now = new Date().toISOString();
    const id = `lview_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const view: LeadSavedView = {
      id,
      name: payload.name.trim(),
      description: (payload.description || '').trim(),
      visibility: payload.visibility,
      ownerUid: user.id,
      ownerName: user.name || user.email || 'Staff',
      ownerEmail: user.email || '',
      viewMode: payload.viewMode,
      filters: payload.filters || {},
      sortBy: payload.sortBy || 'updatedAt',
      sortDir: payload.sortDir || 'desc',
      visibleColumns: payload.visibleColumns,
      isDefault: Boolean(payload.isDefault),
      createdAt: now,
      updatedAt: now
    };
    await setDoc(doc(firestoreDb, 'lead_saved_views', id), view);
    return { ok: true, view };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to save view.' };
  }
}

export async function updateLeadSavedView(
  viewId: string,
  patch: Partial<{
    name: string;
    description: string;
    visibility: 'PERSONAL' | 'SHARED';
    viewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
    filters: LeadSavedViewFilters;
    sortBy: LeadSortField;
    sortDir: LeadSortDirection;
    visibleColumns: LeadListColumnKey[];
    isDefault: boolean;
  }>,
  user: User | null | undefined
): Promise<{ ok: true; view: LeadSavedView } | { ok: false; error: string }> {
  if (patch.visibility === 'SHARED' && !canUserManageSharedLeadViews(user)) {
    return { ok: false, error: 'Only Administrators can manage Shared Lead Views.' };
  }

  const res = await apiRequest<{ view: LeadSavedView }>(
    `/api/admin/leads/views/${encodeURIComponent(viewId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch)
    }
  );
  if (res.ok) {
    return { ok: true, view: res.data.view };
  }
  if (res.ok === false && (res.status === 400 || res.status === 403 || res.status === 404)) {
    return { ok: false, error: res.error };
  }

  if (!firestoreDb) return { ok: false, error: (res.ok === false ? res.error : undefined) || 'Unable to update saved view.' };
  try {
    const updatedAt = new Date().toISOString();
    await setDoc(doc(firestoreDb, 'lead_saved_views', viewId), { ...patch, updatedAt }, { merge: true });
    return { ok: true, view: { id: viewId, ...patch, updatedAt } as LeadSavedView };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to update saved view.' };
  }
}

export async function deleteLeadSavedView(
  viewId: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiRequest<{ deleted: boolean }>(
    `/api/admin/leads/views/${encodeURIComponent(viewId)}`,
    { method: 'DELETE' }
  );
  if (res.ok) return { ok: true };
  if (res.ok === false && (res.status === 403 || res.status === 404)) return { ok: false, error: res.error };

  if (!firestoreDb) return { ok: false, error: (res.ok === false ? res.error : undefined) || 'Unable to delete saved view.' };
  try {
    await deleteDoc(doc(firestoreDb, 'lead_saved_views', viewId));
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to delete saved view.' };
  }
}
