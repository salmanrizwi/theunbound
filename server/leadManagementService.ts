import { Router, Request, Response } from 'express';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';
import {
  fromFirestoreDocument,
  toFirestoreFields,
  toFirestoreValue
} from './marginGovernanceService';
import {
  APPROVED_LEAD_STATUSES,
  LEAD_STATUS_CONFIG_MAP,
  buildLeadStatusHistoryEntry,
  formatLeadStageDisplayName,
  getLeadStatusLabel,
  migrateLeadRecordStatus,
  normalizeLeadStatus,
  parseApprovedLeadStatusOrNull,
  resolveAuthoritativeLeadStatus
} from '../src/services/crmOperationsEngine';
import type {
  ApprovedLeadStatusId,
  LeadListColumnKey,
  LeadManagementMetrics,
  LeadSavedView,
  LeadSavedViewFilters,
  LeadSortDirection,
  LeadSortField,
  LeadStatusChangeSource,
  LeadWorkspaceViewMode,
  TravelLead
} from '../src/types';

// =========================================================================
// TYPES & CONSTANTS
// =========================================================================

export interface VerifiedLeadCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  approvalStatus: string;
  permissions?: Record<string, any>;
  idToken: string;
}

export interface LeadQueryParams {
  search?: string;
  statuses?: string[];
  agency?: string;
  accountManagerId?: string;
  destination?: string;
  source?: string;
  dateFrom?: string;
  dateTo?: string;
  unassignedOnly?: boolean;
  myLeadsOnly?: boolean;
  followUpDueOnly?: boolean;
  hasQuotationsOnly?: boolean;
  sortBy?: LeadSortField;
  sortDir?: LeadSortDirection;
  page?: number;
  pageSize?: number;
}

export interface LinkedQuotationSummaryDTO {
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

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

const ALLOWED_VIEW_MODES = new Set<LeadWorkspaceViewMode>(['list', 'kanban', 'cards', 'views']);

const ALLOWED_SORT_FIELDS = new Set<LeadSortField>([
  'updatedAt',
  'createdAt',
  'travelStartDate',
  'leadNumber',
  'clientName',
  'agencyName',
  'destination',
  'status',
  'lastActivityAt',
  'nextFollowUpAt',
  'quotationCount'
]);

const ALLOWED_COLUMNS = new Set<LeadListColumnKey>([
  'leadNumber',
  'clientName',
  'agencyName',
  'contactPerson',
  'clientEmail',
  'clientPhone',
  'destination',
  'travelDates',
  'paxDetails',
  'accountManager',
  'source',
  'status',
  'linkedQuotations',
  'lastActivityAt',
  'createdAt',
  'nextFollowUpAt',
  'actions'
]);

const QUOTATION_CREATED_STATUSES = new Set<ApprovedLeadStatusId>([
  'QUOTE_SHARED',
  'QUOTE_DOWNLOADED'
]);

const CONVERTED_STATUSES = new Set<ApprovedLeadStatusId>([
  'CONVERTED'
]);

const CLOSED_LOST_STATUSES = new Set<ApprovedLeadStatusId>([
  'CANCELLED',
  'BOOKED_OUTSIDE'
]);

const VALID_CHANGE_SOURCES = new Set<LeadStatusChangeSource>([
  'KANBAN',
  'LIST_VIEW',
  'CARDS_VIEW',
  'LEAD_DETAILS',
  'EDIT_MODAL',
  'BULK_ACTION',
  'MIGRATION',
  'SYSTEM'
]);

const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

// =========================================================================
// AUTHORIZATION & RBAC HELPERS (EXPORTED FOR AUTOMATED AUDITS)
// =========================================================================

export function isBootstrapSuperAdminEmail(email?: string | null): boolean {
  return Boolean(email && BOOTSTRAP_SUPER_ADMIN_EMAILS.has(String(email).trim().toLowerCase()));
}

export function isCallerAdminOrSuperAdmin(caller: Pick<VerifiedLeadCaller, 'role' | 'email' | 'approvalStatus'>): boolean {
  if (isBootstrapSuperAdminEmail(caller.email)) return true;
  const role = String(caller.role || '').toUpperCase();
  if (role === 'SUPER_ADMIN') return true;
  if (role === 'ADMIN' && String(caller.approvalStatus || 'APPROVED').toUpperCase() === 'APPROVED') {
    return true;
  }
  return false;
}

export function isCallerInternalStaff(caller: Pick<VerifiedLeadCaller, 'role' | 'email' | 'approvalStatus'>): boolean {
  if (isCallerAdminOrSuperAdmin(caller)) return true;
  const role = String(caller.role || '').toUpperCase();
  const approved = String(caller.approvalStatus || 'APPROVED').toUpperCase() === 'APPROVED';
  return approved && (role === 'TEAM_MEMBER' || role === 'DMC_STAFF');
}

export function canCallerManageSharedViews(caller: Pick<VerifiedLeadCaller, 'role' | 'email' | 'approvalStatus'>): boolean {
  return isCallerAdminOrSuperAdmin(caller);
}

export function canCallerSeeInternalCosts(caller: Pick<VerifiedLeadCaller, 'role' | 'email' | 'approvalStatus' | 'permissions'>): boolean {
  if (isBootstrapSuperAdminEmail(caller.email)) return true;
  const role = String(caller.role || '').toUpperCase();
  if (role === 'SUPER_ADMIN') return true;
  if (String(caller.approvalStatus || 'APPROVED').toUpperCase() !== 'APPROVED') return false;
  const perms = caller.permissions || {};
  if (role === 'ADMIN') {
    if (perms.canAccessFinancials === false) return false;
    if (perms.cmsFinance && perms.cmsFinance.enabled === false) return false;
    if (perms.bookingOperations && perms.bookingOperations.view_internal_margin === false) return false;
    return true;
  }
  if (role === 'TEAM_MEMBER' || role === 'DMC_STAFF') {
    return Boolean(
      perms.canAccessFinancials === true ||
      perms.cmsFinance?.enabled === true ||
      perms.bookingOperations?.view_internal_margin === true ||
      perms.bookingOperations?.view_internal_financials === true
    );
  }
  return false;
}

/**
 * Enforces strict lead visibility scope:
 * - SUPER_ADMIN / ADMIN: all non-deleted leads.
 * - TEAM_MEMBER / DMC_STAFF: ONLY leads directly assigned to them OR belonging to their
 *   explicitly assigned B2B Agent accounts (user-level Account Manager relationship).
 *   Never grants broad agency-level access across sibling agents.
 */
export function canCallerAccessLead(
  caller: Pick<VerifiedLeadCaller, 'uid' | 'role' | 'email' | 'approvalStatus'>,
  lead: Partial<TravelLead> | null | undefined,
  assignedAgentIds: Set<string> = new Set()
): boolean {
  if (!lead) return false;
  if ((lead as any).isDeleted) return false;
  if (isCallerAdminOrSuperAdmin(caller)) return true;
  if (!isCallerInternalStaff(caller)) return false;

  const uid = String(caller.uid || '').trim();
  if (!uid) return false;

  if (
    lead.assignedTeamMemberId === uid ||
    lead.assignedStaffId === uid ||
    lead.accountManagerId === uid ||
    (lead as any).assignedTo === uid
  ) {
    return true;
  }

  const leadAgentIds = [
    lead.responsibleAgentId,
    lead.assignedAgentId,
    lead.submittingAgentId
  ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

  return leadAgentIds.some((agentId) => assignedAgentIds.has(agentId));
}

export function sanitizeLeadForCaller(lead: Record<string, any>, includeInternalCosts: boolean): Record<string, any> {
  const sanitized: Record<string, any> = { ...lead };
  const resolved = resolveAuthoritativeLeadStatus(lead);
  if (resolved.isAmbiguous || !resolved.status) {
    sanitized.statusReviewRequired = true;
    sanitized.legacyStatusRaw = lead.legacyStatusRaw || resolved.rawValue;
  } else {
    sanitized.status = resolved.status;
    sanitized.stageId = resolved.status;
    sanitized.stageName = resolved.label;
    sanitized.statusReviewRequired = false;
  }
  sanitized.statusHistory = Array.isArray(lead.statusHistory) ? lead.statusHistory : [];
  if (!includeInternalCosts) {
    delete sanitized.expectedMargin;
    delete sanitized.internalNettCost;
    delete sanitized.supplierCost;
    delete sanitized.internalMarkup;
    delete sanitized.internalProfit;
    delete sanitized.dmcMarginAmount;
    delete sanitized.totalNetCost;
  }
  return sanitized;
}

export function sanitizeQuotationSummaryForCaller(
  quote: Record<string, any>,
  includeSellingPrice: boolean
): LinkedQuotationSummaryDTO {
  const versionHistory = Array.isArray(quote.versionHistory) ? quote.versionHistory : [];
  const versionNum = Number(quote.version || quote.latestVersionNumber || 1);
  const versionCount = Math.max(
    versionHistory.length,
    Number(quote.versionCount || 0),
    Number.isFinite(versionNum) && versionNum >= 1 ? versionNum : 1
  );

  const sellingPriceRaw =
    quote.totalSellingPrice ??
    quote.totalAgentPrice ??
    quote.totalPrice ??
    quote.grandTotal;
  const numericPrice = typeof sellingPriceRaw === 'number' && Number.isFinite(sellingPriceRaw)
    ? sellingPriceRaw
    : undefined;

  const summary: LinkedQuotationSummaryDTO = {
    id: String(quote.id || ''),
    quoteNumber: String(quote.quoteNumber || quote.id || ''),
    title: String(quote.title || quote.name || quote.clientName || quote.destination || 'Untitled Quotation'),
    version: Number.isFinite(versionNum) && versionNum >= 1 ? versionNum : 1,
    versionCount,
    createdAt: String(quote.createdAt || quote.updatedAt || ''),
    updatedAt: String(quote.updatedAt || quote.createdAt || ''),
    status: String(quote.status || 'DRAFT'),
    currency: String(quote.currency || quote.displayCurrency || 'USD'),
    createdBy: String(quote.createdByName || quote.agentName || quote.createdBy || 'Internal Team'),
    createdByUid: quote.createdByUid ? String(quote.createdByUid) : undefined,
    leadId: quote.leadId ? String(quote.leadId) : undefined,
    linkedLeadId: quote.linkedLeadId ? String(quote.linkedLeadId) : undefined,
    leadNumber: quote.leadNumber ? String(quote.leadNumber) : undefined,
    agentId: quote.agentId ? String(quote.agentId) : undefined,
    agentName: quote.agentName ? String(quote.agentName) : undefined,
    agencyName: quote.clientCompany || quote.agencyName ? String(quote.clientCompany || quote.agencyName) : undefined,
    destination: quote.destination ? String(quote.destination) : undefined,
    travelStartDate: quote.startDate || quote.travelStartDate ? String(quote.startDate || quote.travelStartDate) : undefined,
    travelEndDate: quote.endDate || quote.travelEndDate ? String(quote.endDate || quote.travelEndDate) : undefined
  };

  if (includeSellingPrice && numericPrice !== undefined) {
    summary.totalSellingPrice = numericPrice;
  }

  return summary;
}

// =========================================================================
// PURE FILTERING, SORTING, METRICS & VALIDATION HELPERS
// =========================================================================

export function getLeadLinkedQuotationIds(lead: Partial<TravelLead> | Record<string, any>): string[] {
  const set = new Set<string>();
  const addId = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) set.add(val.trim());
  };
  if (Array.isArray(lead.linkedQuotationIds)) lead.linkedQuotationIds.forEach(addId);
  if (Array.isArray(lead.quoteIds)) lead.quoteIds.forEach(addId);
  if (Array.isArray(lead.linkedQuoteIds)) lead.linkedQuoteIds.forEach(addId);
  addId(lead.quoteId);
  addId(lead.activeQuoteId);
  addId(lead.latestQuotationId);
  return Array.from(set);
}

export function getLeadEffectiveQuotationCount(lead: Partial<TravelLead> | Record<string, any>): number {
  const linkedCount = getLeadLinkedQuotationIds(lead).length;
  const declaredCount = typeof lead.quotationCount === 'number' && Number.isFinite(lead.quotationCount)
    ? lead.quotationCount
    : 0;
  return Math.max(linkedCount, declaredCount);
}

export function isLeadFollowUpDue(lead: Partial<TravelLead> | Record<string, any>, nowMs: number = Date.now()): boolean {
  const resolved = resolveAuthoritativeLeadStatus(lead);
  if (resolved.status && (CONVERTED_STATUSES.has(resolved.status) || CLOSED_LOST_STATUSES.has(resolved.status))) {
    return false;
  }
  const followUpIso = lead.nextFollowUpAt || (lead as any).followUpDate;
  if (followUpIso) {
    const ts = Date.parse(String(followUpIso));
    if (Number.isFinite(ts) && ts <= nowMs + 24 * 60 * 60 * 1000) {
      return true;
    }
  }
  if (Array.isArray(lead.followUps)) {
    for (const f of lead.followUps) {
      if (f && f.status !== 'COMPLETED' && f.dueDate) {
        const ts = Date.parse(String(f.dueDate));
        if (Number.isFinite(ts) && ts <= nowMs + 24 * 60 * 60 * 1000) {
          return true;
        }
      }
    }
  }
  return resolved.status === 'FOLLOWING_UP';
}

export function computeLeadManagementMetrics(
  leads: Array<Partial<TravelLead> | Record<string, any>>,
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
    if ((resolved.status && QUOTATION_CREATED_STATUSES.has(resolved.status)) || getLeadEffectiveQuotationCount(lead) > 0) {
      quotationsCreated += 1;
    }
    if (isLeadFollowUpDue(lead, nowMs)) {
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

export function filterAndSortLeads(
  leads: Array<Record<string, any>>,
  params: LeadQueryParams,
  caller: Pick<VerifiedLeadCaller, 'uid' | 'role' | 'email' | 'approvalStatus'>,
  assignedAgentIds: Set<string> = new Set(),
  nowMs: number = Date.now()
): Array<Record<string, any>> {
  const search = (params.search || '').trim().toLowerCase();
  const statusSet = new Set(
    (params.statuses || [])
      .filter((s) => s && s !== 'ALL')
      .map((s) => normalizeLeadStatus(s))
  );
  const agency = (params.agency || '').trim().toLowerCase();
  const accountManagerId = (params.accountManagerId || '').trim();
  const destination = (params.destination || '').trim().toLowerCase();
  const source = (params.source || '').trim().toUpperCase();
  const dateFromMs = params.dateFrom ? Date.parse(params.dateFrom) : NaN;
  const dateToMs = params.dateTo ? Date.parse(params.dateTo) + 86_399_999 : NaN;

  const filtered = leads.filter((lead) => {
    if (!canCallerAccessLead(caller, lead, assignedAgentIds)) return false;

    if (params.myLeadsOnly) {
      const uid = caller.uid;
      const isDirect =
        lead.assignedTeamMemberId === uid ||
        lead.assignedStaffId === uid ||
        lead.assignedTo === uid;
      const isViaAgent = [lead.responsibleAgentId, lead.assignedAgentId, lead.submittingAgentId].some(
        (id) => typeof id === 'string' && assignedAgentIds.has(id)
      );
      if (!isDirect && !isViaAgent) return false;
    }

    if (params.unassignedOnly) {
      const hasAssignee = Boolean(
        lead.assignedTeamMemberId || lead.assignedStaffId || lead.assignedTo
      );
      if (hasAssignee) return false;
    }

    if (params.followUpDueOnly && !isLeadFollowUpDue(lead, nowMs)) {
      return false;
    }

    if (params.hasQuotationsOnly) {
      const st = normalizeLeadStatus(lead.status);
      if (!QUOTATION_CREATED_STATUSES.has(st) && getLeadEffectiveQuotationCount(lead) === 0) {
        return false;
      }
    }

    if (statusSet.size > 0) {
      const st = normalizeLeadStatus(lead.status);
      if (!statusSet.has(st)) return false;
    }

    if (agency && agency !== 'all') {
      const leadAgency = String(
        lead.agencyName ||
        lead.responsibleAgentAgencySnapshot ||
        lead.assignedAgentAgencySnapshot ||
        lead.submittingAgentAgencySnapshot ||
        ''
      ).toLowerCase();
      if (!leadAgency.includes(agency)) return false;
    }

    if (accountManagerId && accountManagerId !== 'ALL') {
      if (accountManagerId === 'UNASSIGNED') {
        if (lead.assignedTeamMemberId || lead.assignedStaffId || lead.assignedTo) return false;
      } else {
        const matchesManager =
          lead.assignedTeamMemberId === accountManagerId ||
          lead.assignedStaffId === accountManagerId ||
          lead.assignedTo === accountManagerId;
        if (!matchesManager) return false;
      }
    }

    if (destination && destination !== 'all') {
      const leadDest = String(lead.destinationName || lead.destination || '').toLowerCase();
      const leadDestId = String(lead.destinationId || '').toLowerCase();
      if (!leadDest.includes(destination) && leadDestId !== destination) return false;
    }

    if (source && source !== 'ALL') {
      const leadSource = String(lead.source || '').toUpperCase();
      if (leadSource !== source) return false;
    }

    if (Number.isFinite(dateFromMs) || Number.isFinite(dateToMs)) {
      const createdTs = Date.parse(String(lead.createdAt || lead.updatedAt || ''));
      if (!Number.isFinite(createdTs)) return false;
      if (Number.isFinite(dateFromMs) && createdTs < dateFromMs) return false;
      if (Number.isFinite(dateToMs) && createdTs > dateToMs) return false;
    }

    if (search) {
      const haystack = [
        lead.id,
        lead.leadNumber,
        lead.contactName,
        lead.clientName,
        lead.email,
        lead.clientEmail,
        lead.phone,
        lead.clientPhone,
        lead.agencyName,
        lead.responsibleAgentAgencySnapshot,
        lead.assignedAgentAgencySnapshot,
        lead.submittingAgentAgencySnapshot,
        lead.responsibleAgentNameSnapshot,
        lead.assignedAgentNameSnapshot,
        lead.assignedTeamMemberNameSnapshot,
        lead.assignedStaffName,
        lead.destinationName,
        lead.destination,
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

  const sortBy: LeadSortField = params.sortBy && ALLOWED_SORT_FIELDS.has(params.sortBy)
    ? params.sortBy
    : 'updatedAt';
  const dir = params.sortDir === 'asc' ? 1 : -1;

  filtered.sort((a, b) => {
    const compareStrings = (va: unknown, vb: unknown) =>
      String(va || '').toLowerCase().localeCompare(String(vb || '').toLowerCase());
    const compareDates = (va: unknown, vb: unknown) => {
      const ta = Date.parse(String(va || '')) || 0;
      const tb = Date.parse(String(vb || '')) || 0;
      return ta - tb;
    };

    let delta = 0;
    switch (sortBy) {
      case 'createdAt':
        delta = compareDates(a.createdAt, b.createdAt);
        break;
      case 'travelStartDate':
        delta = compareDates(a.travelStartDate, b.travelStartDate);
        break;
      case 'lastActivityAt':
        delta = compareDates(a.lastActivityAt || a.updatedAt, b.lastActivityAt || b.updatedAt);
        break;
      case 'nextFollowUpAt':
        delta = compareDates(a.nextFollowUpAt || a.followUpDate, b.nextFollowUpAt || b.followUpDate);
        break;
      case 'leadNumber':
        delta = compareStrings(a.leadNumber || a.id, b.leadNumber || b.id);
        break;
      case 'clientName':
        delta = compareStrings(a.contactName || a.clientName, b.contactName || b.clientName);
        break;
      case 'agencyName':
        delta = compareStrings(
          a.agencyName || a.responsibleAgentAgencySnapshot || a.assignedAgentAgencySnapshot,
          b.agencyName || b.responsibleAgentAgencySnapshot || b.assignedAgentAgencySnapshot
        );
        break;
      case 'destination':
        delta = compareStrings(a.destinationName || a.destination, b.destinationName || b.destination);
        break;
      case 'status':
        delta = compareStrings(getLeadStatusLabel(a.status), getLeadStatusLabel(b.status));
        break;
      case 'quotationCount':
        delta = getLeadEffectiveQuotationCount(a) - getLeadEffectiveQuotationCount(b);
        break;
      case 'updatedAt':
      default:
        delta = compareDates(a.updatedAt || a.createdAt, b.updatedAt || b.createdAt);
        break;
    }
    return delta * dir;
  });

  return filtered;
}

export function validateLeadTransitionPayload(body: any): {
  valid: boolean;
  error?: string;
  targetStatus?: ApprovedLeadStatusId;
  targetStageId?: ApprovedLeadStatusId;
  targetStageName?: string;
  source?: LeadStatusChangeSource;
  note?: string;
  expectedUpdatedAt?: string;
} {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Transition payload is required.' };
  }

  const rawStatus = typeof body.status === 'string' && body.status.trim() ? body.status.trim() : null;
  const rawStage = typeof body.stageId === 'string' && body.stageId.trim() ? body.stageId.trim() : null;

  if (!rawStatus && !rawStage) {
    return { valid: false, error: 'Target Lead Status must be provided.' };
  }

  const parsedStatus = rawStatus ? parseApprovedLeadStatusOrNull(rawStatus) : null;
  const parsedStage = rawStage ? parseApprovedLeadStatusOrNull(rawStage) : null;

  if (rawStatus && !parsedStatus) {
    return {
      valid: false,
      error: `Invalid Lead Status "${rawStatus}". Must be one of the eight approved statuses.`
    };
  }
  if (rawStage && !parsedStage) {
    return {
      valid: false,
      error: `Invalid Kanban stage "${rawStage}". Must match one of the eight approved statuses.`
    };
  }
  if (parsedStatus && parsedStage && parsedStatus !== parsedStage) {
    return {
      valid: false,
      error: `Conflicting status ("${parsedStatus}") and stage ("${parsedStage}") in transition request.`
    };
  }

  const resolvedStatus = (parsedStatus || parsedStage)!;
  const cfg = LEAD_STATUS_CONFIG_MAP[resolvedStatus];

  const rawSource = typeof body.source === 'string' ? body.source.trim().toUpperCase() : '';
  const source: LeadStatusChangeSource = VALID_CHANGE_SOURCES.has(rawSource as LeadStatusChangeSource)
    ? (rawSource as LeadStatusChangeSource)
    : rawStage && !rawStatus
      ? 'KANBAN'
      : 'LIST_VIEW';

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : undefined;
  const expectedUpdatedAt =
    typeof body.expectedUpdatedAt === 'string' && body.expectedUpdatedAt.trim()
      ? body.expectedUpdatedAt.trim()
      : undefined;

  return {
    valid: true,
    targetStatus: cfg.id,
    targetStageId: cfg.id,
    targetStageName: cfg.label,
    source,
    note,
    expectedUpdatedAt
  };
}

export function validateSavedViewPayload(
  body: any,
  isUpdate: boolean = false
): {
  valid: boolean;
  error?: string;
  normalized?: {
    name?: string;
    description?: string;
    visibility?: 'PERSONAL' | 'SHARED';
    viewMode?: LeadWorkspaceViewMode;
    filters?: LeadSavedViewFilters;
    sortBy?: LeadSortField;
    sortDir?: LeadSortDirection;
    visibleColumns?: LeadListColumnKey[];
    isDefault?: boolean;
  };
} {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Saved view payload is required.' };
  }

  const out: {
    name?: string;
    description?: string;
    visibility?: 'PERSONAL' | 'SHARED';
    viewMode?: LeadWorkspaceViewMode;
    filters?: LeadSavedViewFilters;
    sortBy?: LeadSortField;
    sortDir?: LeadSortDirection;
    visibleColumns?: LeadListColumnKey[];
    isDefault?: boolean;
  } = {};

  if (!isUpdate || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 80) {
      return { valid: false, error: 'View name must be between 1 and 80 characters.' };
    }
    out.name = name;
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.trim().length > 240) {
      return { valid: false, error: 'Description must be a string up to 240 characters.' };
    }
    out.description = body.description.trim();
  }

  if (!isUpdate || body.visibility !== undefined) {
    const vis = body.visibility === 'SHARED' ? 'SHARED' : 'PERSONAL';
    if (body.visibility !== undefined && body.visibility !== 'PERSONAL' && body.visibility !== 'SHARED') {
      return { valid: false, error: 'Visibility must be PERSONAL or SHARED.' };
    }
    out.visibility = vis;
  }

  if (!isUpdate || body.viewMode !== undefined) {
    const mode = (body.viewMode || 'list') as LeadWorkspaceViewMode;
    if (!ALLOWED_VIEW_MODES.has(mode) || mode === 'views') {
      return { valid: false, error: 'Saved view mode must be list, kanban, or cards.' };
    }
    out.viewMode = mode;
  }

  if (body.sortBy !== undefined) {
    if (!ALLOWED_SORT_FIELDS.has(body.sortBy)) {
      return { valid: false, error: `Unsupported sort field "${String(body.sortBy)}".` };
    }
    out.sortBy = body.sortBy;
  } else if (!isUpdate) {
    out.sortBy = 'updatedAt';
  }

  if (body.sortDir !== undefined) {
    if (body.sortDir !== 'asc' && body.sortDir !== 'desc') {
      return { valid: false, error: 'sortDir must be asc or desc.' };
    }
    out.sortDir = body.sortDir;
  } else if (!isUpdate) {
    out.sortDir = 'desc';
  }

  if (body.visibleColumns !== undefined) {
    if (!Array.isArray(body.visibleColumns) || body.visibleColumns.length === 0 || body.visibleColumns.length > 20) {
      return { valid: false, error: 'visibleColumns must be a non-empty array of supported column keys.' };
    }
    const cleanCols: LeadListColumnKey[] = Array.from(
      new Set<LeadListColumnKey>(
        (body.visibleColumns as unknown[]).filter((c): c is LeadListColumnKey =>
          typeof c === 'string' && ALLOWED_COLUMNS.has(c as LeadListColumnKey)
        )
      )
    );
    if (cleanCols.length === 0) {
      return { valid: false, error: 'At least one valid column key is required.' };
    }
    out.visibleColumns = cleanCols;
  }

  if (body.filters !== undefined) {
    if (typeof body.filters !== 'object' || body.filters === null || Array.isArray(body.filters)) {
      return { valid: false, error: 'filters must be an object.' };
    }
    const f = body.filters as Record<string, any>;
    const cleanFilters: LeadSavedViewFilters = {};
    if (typeof f.search === 'string' && f.search.trim()) cleanFilters.search = f.search.trim().slice(0, 120);
    if (Array.isArray(f.statuses) && f.statuses.length > 0) {
      cleanFilters.statuses = f.statuses.slice(0, 20).map((s: any) => normalizeLeadStatus(String(s)));
    }
    if (typeof f.agency === 'string' && f.agency.trim()) cleanFilters.agency = f.agency.trim().slice(0, 120);
    if (typeof f.accountManagerId === 'string' && f.accountManagerId.trim()) {
      cleanFilters.accountManagerId = f.accountManagerId.trim().slice(0, 128);
    }
    if (typeof f.destination === 'string' && f.destination.trim()) {
      cleanFilters.destination = f.destination.trim().slice(0, 120);
    }
    if (typeof f.source === 'string' && f.source.trim()) {
      cleanFilters.source = f.source.trim().slice(0, 64);
    }
    if (typeof f.dateFrom === 'string' && f.dateFrom.trim()) cleanFilters.dateFrom = f.dateFrom.trim().slice(0, 32);
    if (typeof f.dateTo === 'string' && f.dateTo.trim()) cleanFilters.dateTo = f.dateTo.trim().slice(0, 32);
    if (f.unassignedOnly === true) cleanFilters.unassignedOnly = true;
    if (f.myLeadsOnly === true) cleanFilters.myLeadsOnly = true;
    if (f.followUpDueOnly === true) cleanFilters.followUpDueOnly = true;
    if (f.hasQuotationsOnly === true) cleanFilters.hasQuotationsOnly = true;
    out.filters = cleanFilters;
  } else if (!isUpdate) {
    out.filters = {};
  }

  if (body.isDefault !== undefined) {
    out.isDefault = Boolean(body.isDefault);
  }

  return { valid: true, normalized: out };
}

// =========================================================================
// FIRESTORE REST HELPERS
// =========================================================================

async function firestoreGetDoc(
  collectionPath: string,
  docId: string,
  idToken: string
): Promise<Record<string, any> | null> {
  const url = `${getServerFirestoreBaseUrl()}/${collectionPath}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` }
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore GET ${collectionPath}/${docId} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const json = await res.json();
  return fromFirestoreDocument(json);
}

async function firestoreRunQuery(
  structuredQuery: Record<string, any>,
  idToken: string
): Promise<Array<Record<string, any>>> {
  const url = `${getServerFirestoreBaseUrl()}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ structuredQuery })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore runQuery failed (${res.status}): ${errText.slice(0, 240)}`);
  }
  const rows = (await res.json()) as Array<{ document?: any }>;
  const docs: Array<Record<string, any>> = [];
  for (const row of rows) {
    if (row && row.document) {
      const parsed = fromFirestoreDocument(row.document);
      if (parsed) docs.push(parsed);
    }
  }
  return docs;
}

async function firestorePatchDoc(
  collectionPath: string,
  docId: string,
  fieldsObj: Record<string, any>,
  idToken: string
): Promise<Record<string, any>> {
  const fieldPaths = Object.keys(fieldsObj).filter((k) => fieldsObj[k] !== undefined);
  const maskQuery = fieldPaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join('&');
  const url = `${getServerFirestoreBaseUrl()}/${collectionPath}/${encodeURIComponent(docId)}?${maskQuery}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields: toFirestoreFields(fieldsObj) })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore PATCH ${collectionPath}/${docId} failed (${res.status}): ${errText.slice(0, 240)}`);
  }
  const json = await res.json();
  return fromFirestoreDocument(json) || fieldsObj;
}

async function firestoreDeleteDoc(
  collectionPath: string,
  docId: string,
  idToken: string
): Promise<void> {
  const url = `${getServerFirestoreBaseUrl()}/${collectionPath}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` }
  });
  if (!res.ok && res.status !== 404) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore DELETE ${collectionPath}/${docId} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function verifyInternalLeadCaller(
  req: Request
): Promise<
  | { ok: true; caller: VerifiedLeadCaller }
  | { ok: false; status: number; error: string }
> {
  const bearer = extractBearerToken(req);
  if (bearer.ok === false) return bearer;

  const verified = await verifyServerFirebaseIdToken(bearer.idToken);
  if (verified.ok === false) return verified;

  const { uid, email, displayName } = verified.token;
  let userDoc: Record<string, any> | null = null;
  try {
    userDoc = await firestoreGetDoc('users', uid, bearer.idToken);
  } catch (err) {
    console.warn('[LEAD-API] Unable to load caller user profile:', (err as any)?.message);
  }

  const role = isBootstrapSuperAdminEmail(email)
    ? 'SUPER_ADMIN'
    : String(userDoc?.role || userDoc?.userType || '').toUpperCase();
  const approvalStatus = isBootstrapSuperAdminEmail(email)
    ? 'APPROVED'
    : String(userDoc?.approvalStatus || 'APPROVED').toUpperCase();

  const caller: VerifiedLeadCaller = {
    uid,
    email,
    name: String(userDoc?.name || displayName || email || 'Internal Staff'),
    role,
    approvalStatus,
    permissions: userDoc?.permissions && typeof userDoc.permissions === 'object' ? userDoc.permissions : undefined,
    idToken: bearer.idToken
  };

  if (!isCallerInternalStaff(caller)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: authorized internal staff account is required for Lead Management.'
    };
  }

  return { ok: true, caller };
}

async function loadAssignedAgentIdsForCaller(caller: VerifiedLeadCaller): Promise<Set<string>> {
  if (isCallerAdminOrSuperAdmin(caller)) return new Set();
  const agentIds = new Set<string>();
  const runForField = async (fieldPath: string) => {
    try {
      const docs = await firestoreRunQuery(
        {
          from: [{ collectionId: 'users' }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op: 'EQUAL',
              value: toFirestoreValue(caller.uid)
            }
          },
          limit: 500
        },
        caller.idToken
      );
      for (const doc of docs) {
        const role = String(doc.role || doc.userType || '').toUpperCase();
        if (role === 'B2B_AGENT' && doc.id) {
          agentIds.add(String(doc.id));
        }
      }
    } catch {
      // Ignore index miss on secondary field
    }
  };
  await Promise.all([runForField('accountManagerUid'), runForField('accountManagerId')]);
  return agentIds;
}

async function fetchAuthorizedLeadsFromFirestore(
  caller: VerifiedLeadCaller,
  assignedAgentIds: Set<string>
): Promise<Array<Record<string, any>>> {
  // Use indexed ordered query (bounded to 500 most recent leads)
  let rawLeads: Array<Record<string, any>> = [];
  try {
    rawLeads = await firestoreRunQuery(
      {
        from: [{ collectionId: 'leads' }],
        orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' }],
        limit: 500
      },
      caller.idToken
    );
  } catch {
    rawLeads = await firestoreRunQuery(
      {
        from: [{ collectionId: 'leads' }],
        limit: 500
      },
      caller.idToken
    );
  }

  return rawLeads.filter((lead) => canCallerAccessLead(caller, lead, assignedAgentIds));
}

async function fetchLinkedQuotationsForLead(
  lead: Record<string, any>,
  caller: VerifiedLeadCaller
): Promise<{
  quotations: LinkedQuotationSummaryDTO[];
  ambiguousUnlinkedQuotesCount: number;
}> {
  const leadId = String(lead.id || '');
  const includeSellingPrice = true; // Internal staff can see selling prices; nett/margin are never included in summary DTO
  const quoteMap = new Map<string, Record<string, any>>();

  const queryByField = async (fieldPath: string, value: string) => {
    if (!value) return;
    try {
      const docs = await firestoreRunQuery(
        {
          from: [{ collectionId: 'quotations' }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op: 'EQUAL',
              value: toFirestoreValue(value)
            }
          },
          limit: 100
        },
        caller.idToken
      );
      for (const d of docs) {
        if (d.id && !d.isDeleted) quoteMap.set(String(d.id), d);
      }
    } catch {
      // Non-fatal if field has no matching docs
    }
  };

  await Promise.all([
    queryByField('leadId', leadId),
    queryByField('linkedLeadId', leadId),
    lead.leadNumber ? queryByField('leadNumber', String(lead.leadNumber)) : Promise.resolve()
  ]);

  // Also fetch any explicitly linked quotation IDs stored on the lead record
  const explicitIds = getLeadLinkedQuotationIds(lead).filter((id) => !quoteMap.has(id) && VALID_DOC_ID_RE.test(id));
  await Promise.all(
    explicitIds.slice(0, 50).map(async (qId) => {
      try {
        const doc = await firestoreGetDoc('quotations', qId, caller.idToken);
        if (doc && !doc.isDeleted) {
          quoteMap.set(String(doc.id || qId), doc);
        }
      } catch {
        // Ignore missing/inaccessible legacy reference
      }
    })
  );

  // Check for ambiguous unlinked quotes matching exact client email ONLY as a flag for Admin review (NEVER auto-attach)
  let ambiguousUnlinkedQuotesCount = 0;
  const email = typeof (lead.email || lead.clientEmail) === 'string'
    ? String(lead.email || lead.clientEmail).trim()
    : '';
  if (email && isCallerAdminOrSuperAdmin(caller)) {
    try {
      const emailMatches = await firestoreRunQuery(
        {
          from: [{ collectionId: 'quotations' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'clientEmail' },
              op: 'EQUAL',
              value: toFirestoreValue(email)
            }
          },
          limit: 20
        },
        caller.idToken
      );
      ambiguousUnlinkedQuotesCount = emailMatches.filter(
        (q) => !q.isDeleted && !q.leadId && !q.linkedLeadId && !quoteMap.has(String(q.id))
      ).length;
    } catch {
      ambiguousUnlinkedQuotesCount = 0;
    }
  }

  const quotations = Array.from(quoteMap.values())
    .sort((a, b) => (Date.parse(String(b.updatedAt || b.createdAt || '')) || 0) - (Date.parse(String(a.updatedAt || a.createdAt || '')) || 0))
    .map((q) => sanitizeQuotationSummaryForCaller(q, includeSellingPrice));

  return { quotations, ambiguousUnlinkedQuotesCount };
}

// =========================================================================
// EXPRESS ROUTER: /api/admin/leads
// =========================================================================

export function createAdminLeadManagementRouter(): Router {
  const router = Router();

  // GET /api/admin/leads - Paginated, filtered, sorted leads + real KPIs + facets
  router.get('/', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const assignedAgentIds = await loadAssignedAgentIdsForCaller(caller);
      const authorizedLeads = await fetchAuthorizedLeadsFromFirestore(caller, assignedAgentIds);

      const rawStatuses = typeof req.query.status === 'string'
        ? req.query.status.split(',').map((s) => s.trim()).filter(Boolean)
        : Array.isArray(req.query.status)
          ? req.query.status.map((s) => String(s).trim()).filter(Boolean)
          : [];

      const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(5, Number.parseInt(String(req.query.pageSize || '25'), 10) || 25));

      const params: LeadQueryParams = {
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        statuses: rawStatuses,
        agency: typeof req.query.agency === 'string' ? req.query.agency : undefined,
        accountManagerId: typeof req.query.accountManagerId === 'string' ? req.query.accountManagerId : undefined,
        destination: typeof req.query.destination === 'string' ? req.query.destination : undefined,
        source: typeof req.query.source === 'string' ? req.query.source : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        unassignedOnly: req.query.unassignedOnly === 'true',
        myLeadsOnly: req.query.myLeadsOnly === 'true',
        followUpDueOnly: req.query.followUpDueOnly === 'true',
        hasQuotationsOnly: req.query.hasQuotationsOnly === 'true',
        sortBy: (typeof req.query.sortBy === 'string' ? req.query.sortBy : 'updatedAt') as LeadSortField,
        sortDir: (req.query.sortDir === 'asc' ? 'asc' : 'desc') as LeadSortDirection,
        page,
        pageSize
      };

      // Metrics computed over the caller's authorized scope
      const metrics = computeLeadManagementMetrics(authorizedLeads);

      // Build facets over caller's authorized scope
      const destinationsSet = new Set<string>();
      const agenciesSet = new Set<string>();
      const sourcesSet = new Set<string>();
      const accountManagersMap = new Map<string, string>();
      for (const l of authorizedLeads) {
        const destVal = l.destinationName || l.destination;
        if (destVal) destinationsSet.add(String(destVal));
        const ag = l.agencyName || l.responsibleAgentAgencySnapshot || l.assignedAgentAgencySnapshot || l.submittingAgentAgencySnapshot;
        if (ag) agenciesSet.add(String(ag));
        if (l.source) sourcesSet.add(String(l.source));
        const mgrId = l.assignedTeamMemberId || l.assignedStaffId || l.accountManagerId || l.assignedTo;
        const mgrName = l.assignedTeamMemberNameSnapshot || l.assignedStaffName || l.accountManagerName;
        if (mgrId && mgrName) accountManagersMap.set(String(mgrId), String(mgrName));
      }

      const filtered = filterAndSortLeads(authorizedLeads, params, caller, assignedAgentIds);
      const totalCount = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const safePage = Math.min(page, totalPages);
      const startIdx = (safePage - 1) * pageSize;
      const includeInternalCosts = canCallerSeeInternalCosts(caller);
      const pageItems = filtered
        .slice(startIdx, startIdx + pageSize)
        .map((lead) => sanitizeLeadForCaller(lead, includeInternalCosts));

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        leads: pageItems,
        page: safePage,
        pageSize,
        totalCount,
        totalPages,
        metrics,
        facets: {
          destinations: Array.from(destinationsSet).sort(),
          agencies: Array.from(agenciesSet).sort(),
          sources: Array.from(sourcesSet).sort(),
          accountManagers: Array.from(accountManagersMap.entries())
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name))
        }
      });
    } catch (err: any) {
      console.error('[LEAD-API] GET /api/admin/leads failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to load leads. Please try again.' });
    }
  });

  // GET /api/admin/leads/views - Fetch personal & shared saved views
  router.get('/views', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;

      const [personalDocs, sharedDocs] = await Promise.all([
        firestoreRunQuery(
          {
            from: [{ collectionId: 'lead_saved_views' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'ownerUid' },
                op: 'EQUAL',
                value: toFirestoreValue(caller.uid)
              }
            },
            limit: 100
          },
          caller.idToken
        ).catch(() => []),
        firestoreRunQuery(
          {
            from: [{ collectionId: 'lead_saved_views' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'visibility' },
                op: 'EQUAL',
                value: toFirestoreValue('SHARED')
              }
            },
            limit: 100
          },
          caller.idToken
        ).catch(() => [])
      ]);

      const merged = new Map<string, LeadSavedView>();
      for (const d of [...sharedDocs, ...personalDocs]) {
        if (d.id) merged.set(String(d.id), d as LeadSavedView);
      }

      const views = Array.from(merged.values()).sort(
        (a, b) => (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0)
      );

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        views,
        canManageSharedViews: canCallerManageSharedViews(caller)
      });
    } catch (err: any) {
      console.error('[LEAD-API] GET /api/admin/leads/views failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to load saved views.' });
    }
  });

  // POST /api/admin/leads/views - Create personal or (Admin-only) shared view
  router.post('/views', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;

      const validation = validateSavedViewPayload(req.body, false);
      if (!validation.valid || !validation.normalized) {
        return res.status(400).json({ error: validation.error || 'Invalid saved view payload.' });
      }

      if (validation.normalized.visibility === 'SHARED' && !canCallerManageSharedViews(caller)) {
        return res.status(403).json({ error: 'Only Administrators can create Shared Lead Views.' });
      }

      const now = new Date().toISOString();
      const viewId = `lview_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const docData: LeadSavedView = {
        id: viewId,
        name: validation.normalized.name!,
        description: validation.normalized.description || '',
        visibility: validation.normalized.visibility || 'PERSONAL',
        ownerUid: caller.uid,
        ownerName: caller.name,
        ownerEmail: caller.email,
        viewMode: validation.normalized.viewMode || 'list',
        filters: validation.normalized.filters || {},
        sortBy: validation.normalized.sortBy || 'updatedAt',
        sortDir: validation.normalized.sortDir || 'desc',
        visibleColumns: validation.normalized.visibleColumns,
        isDefault: Boolean(validation.normalized.isDefault),
        createdAt: now,
        updatedAt: now
      };

      const saved = await firestorePatchDoc('lead_saved_views', viewId, docData, caller.idToken);
      return res.status(201).json({ view: saved });
    } catch (err: any) {
      console.error('[LEAD-API] POST /api/admin/leads/views failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to save custom view.' });
    }
  });

  // PUT /api/admin/leads/views/:viewId - Update saved view
  router.put('/views/:viewId', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const viewId = String(req.params.viewId || '').trim();
      if (!VALID_DOC_ID_RE.test(viewId)) {
        return res.status(400).json({ error: 'Invalid view ID.' });
      }

      const existing = await firestoreGetDoc('lead_saved_views', viewId, caller.idToken);
      if (!existing) {
        return res.status(404).json({ error: 'Saved view not found.' });
      }

      const existingIsShared = existing.visibility === 'SHARED';
      if (existingIsShared) {
        if (!canCallerManageSharedViews(caller)) {
          return res.status(403).json({ error: 'Only Administrators can modify Shared Lead Views.' });
        }
      } else if (existing.ownerUid !== caller.uid && !canCallerManageSharedViews(caller)) {
        return res.status(403).json({ error: 'You do not have permission to edit this personal view.' });
      }

      const validation = validateSavedViewPayload(req.body, true);
      if (!validation.valid || !validation.normalized) {
        return res.status(400).json({ error: validation.error || 'Invalid saved view update.' });
      }

      if (validation.normalized.visibility === 'SHARED' && !canCallerManageSharedViews(caller)) {
        return res.status(403).json({ error: 'Only Administrators can publish Shared Lead Views.' });
      }

      const patch: Record<string, any> = {
        ...validation.normalized,
        updatedAt: new Date().toISOString()
      };
      const updated = await firestorePatchDoc('lead_saved_views', viewId, patch, caller.idToken);
      return res.json({ view: updated });
    } catch (err: any) {
      console.error('[LEAD-API] PUT /api/admin/leads/views/:viewId failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to update saved view.' });
    }
  });

  // DELETE /api/admin/leads/views/:viewId - Delete saved view
  router.delete('/views/:viewId', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const viewId = String(req.params.viewId || '').trim();
      if (!VALID_DOC_ID_RE.test(viewId)) {
        return res.status(400).json({ error: 'Invalid view ID.' });
      }

      const existing = await firestoreGetDoc('lead_saved_views', viewId, caller.idToken);
      if (!existing) {
        return res.status(404).json({ error: 'Saved view not found.' });
      }

      if (existing.visibility === 'SHARED') {
        if (!canCallerManageSharedViews(caller)) {
          return res.status(403).json({ error: 'Only Administrators can delete Shared Lead Views.' });
        }
      } else if (existing.ownerUid !== caller.uid && !canCallerManageSharedViews(caller)) {
        return res.status(403).json({ error: 'You do not have permission to delete this personal view.' });
      }

      await firestoreDeleteDoc('lead_saved_views', viewId, caller.idToken);
      return res.json({ deleted: true, viewId });
    } catch (err: any) {
      console.error('[LEAD-API] DELETE /api/admin/leads/views/:viewId failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to delete saved view.' });
    }
  });

  // GET /api/admin/leads/:leadId - Authoritative lead details + lazy-loaded linked quotation summaries
  router.get('/:leadId', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const leadId = String(req.params.leadId || '').trim();
      if (!VALID_DOC_ID_RE.test(leadId)) {
        return res.status(400).json({ error: 'Invalid lead ID.' });
      }

      const lead = await firestoreGetDoc('leads', leadId, caller.idToken);
      if (!lead || lead.isDeleted) {
        return res.status(404).json({ error: 'Lead not found.' });
      }

      const assignedAgentIds = await loadAssignedAgentIdsForCaller(caller);
      if (!canCallerAccessLead(caller, lead, assignedAgentIds)) {
        return res.status(403).json({ error: 'Forbidden: you are not assigned to this lead.' });
      }

      const { quotations, ambiguousUnlinkedQuotesCount } = await fetchLinkedQuotationsForLead(lead, caller);
      const includeInternalCosts = canCallerSeeInternalCosts(caller);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        lead: sanitizeLeadForCaller(lead, includeInternalCosts),
        linkedQuotations: quotations,
        ambiguousUnlinkedQuotesCount
      });
    } catch (err: any) {
      console.error('[LEAD-API] GET /api/admin/leads/:leadId failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to load lead details.' });
    }
  });

  // POST /api/admin/leads/migrate-statuses - Admin-only idempotent non-destructive legacy status migration
  router.post('/migrate-statuses', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      if (!isCallerAdminOrSuperAdmin(caller)) {
        return res.status(403).json({ error: 'Only Administrators can run Lead Status migration.' });
      }

      const rawLeads = await firestoreRunQuery(
        {
          from: [{ collectionId: 'leads' }],
          limit: 1000
        },
        caller.idToken
      );
      let migrated = 0;
      let flaggedForReview = 0;
      let unchanged = 0;

      for (const leadDoc of rawLeads) {
        if (!leadDoc?.id || leadDoc.isDeleted) continue;
        const result = migrateLeadRecordStatus(leadDoc as TravelLead, {
          uid: caller.uid,
          name: caller.name,
          role: caller.role
        });
        if (!result.changed) {
          unchanged += 1;
          continue;
        }
        if (result.action === 'MIGRATED') {
          migrated += 1;
          await firestorePatchDoc(
            'leads',
            leadDoc.id,
            {
              status: result.lead.status,
              stageId: result.lead.stageId,
              stageName: result.lead.stageName,
              conversionStatus: result.lead.conversionStatus,
              legacyStatusBeforeMigration: result.lead.legacyStatusBeforeMigration,
              statusReviewRequired: false,
              statusHistory: result.lead.statusHistory || []
            },
            caller.idToken
          );
        } else if (result.action === 'FLAGGED_FOR_REVIEW') {
          flaggedForReview += 1;
          await firestorePatchDoc(
            'leads',
            leadDoc.id,
            {
              legacyStatusRaw: result.lead.legacyStatusRaw,
              statusReviewRequired: true,
              statusReviewReason: result.lead.statusReviewReason
            },
            caller.idToken
          );
        }
      }

      return res.json({
        totalScanned: rawLeads.length,
        migrated,
        flaggedForReview,
        unchanged,
        approvedStatuses: APPROVED_LEAD_STATUSES.map((s) => ({ id: s.id, label: s.label }))
      });
    } catch (err: any) {
      console.error('[LEAD-API] POST /api/admin/leads/migrate-statuses failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to migrate legacy lead statuses.' });
    }
  });

  // POST /api/admin/leads/:leadId/transition - Backend-validated status transition with optimistic concurrency guard & statusHistory
  router.post('/:leadId/transition', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const leadId = String(req.params.leadId || '').trim();
      if (!VALID_DOC_ID_RE.test(leadId)) {
        return res.status(400).json({ error: 'Invalid lead ID.' });
      }

      const validation = validateLeadTransitionPayload(req.body);
      if (!validation.valid || !validation.targetStatus) {
        return res.status(400).json({ error: validation.error || 'Invalid status transition payload.' });
      }

      const existing = await firestoreGetDoc('leads', leadId, caller.idToken);
      if (!existing || existing.isDeleted) {
        return res.status(404).json({ error: 'Lead not found.' });
      }

      const assignedAgentIds = await loadAssignedAgentIdsForCaller(caller);
      if (!canCallerAccessLead(caller, existing, assignedAgentIds)) {
        return res.status(403).json({ error: 'Forbidden: you cannot update a lead outside your assigned scope.' });
      }

      // Optimistic concurrency guard: reject stale updates cleanly with 409 Conflict
      if (
        validation.expectedUpdatedAt &&
        existing.updatedAt &&
        String(existing.updatedAt) !== validation.expectedUpdatedAt
      ) {
        return res.status(409).json({
          error: 'This lead was updated by another user. Refreshing latest state.',
          code: 'CONCURRENT_MODIFICATION',
          currentUpdatedAt: existing.updatedAt,
          currentStatus: normalizeLeadStatus(existing.status),
          currentStageId: normalizeLeadStatus(existing.status)
        });
      }

      const prevResolved = resolveAuthoritativeLeadStatus(existing);
      const nextStatus = validation.targetStatus;
      const nextCfg = LEAD_STATUS_CONFIG_MAP[nextStatus];

      // Deduplicate no-op transitions cleanly without appending redundant history
      if (
        !prevResolved.isAmbiguous &&
        prevResolved.status === nextStatus &&
        existing.stageId === nextStatus &&
        existing.stageName === nextCfg.label &&
        !validation.note
      ) {
        return res.json({
          lead: sanitizeLeadForCaller(existing, canCallerSeeInternalCosts(caller)),
          deduplicated: true
        });
      }

      const now = new Date().toISOString();
      const prevStatusCode = prevResolved.isAmbiguous
        ? prevResolved.rawValue
        : (prevResolved.status || 'NEW_LEAD');
      const prevLabel = prevResolved.label;
      const nextLabel = nextCfg.label;
      const changeSource: LeadStatusChangeSource = validation.source || 'LIST_VIEW';

      const summary = validation.note
        ? `Status updated from ${prevLabel} to ${nextLabel} (${validation.note})`
        : `Status updated from ${prevLabel} to ${nextLabel}`;

      const statusHistory = Array.isArray(existing.statusHistory) ? [...existing.statusHistory] : [];
      statusHistory.push(
        buildLeadStatusHistoryEntry({
          leadId,
          previousStatus: prevStatusCode,
          newStatus: nextStatus,
          changedByUid: caller.uid,
          changedByName: caller.name,
          changedByRole: caller.role,
          timestamp: now,
          source: changeSource,
          note: validation.note
        })
      );

      const timeline = Array.isArray(existing.timeline) ? [...existing.timeline] : [];
      timeline.push({
        id: `tl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: now,
        type: 'STATUS_CHANGED',
        title: `Status Changed to ${nextLabel}`,
        description: summary,
        performedBy: caller.name,
        performedByUserType: caller.role,
        actor: caller.name,
        actorRole: caller.role,
        metadata: {
          actorUid: caller.uid,
          source: changeSource,
          previousStatus: prevStatusCode,
          newStatus: nextStatus,
          previousStageId: prevStatusCode,
          newStageId: nextStatus
        }
      });

      const patch: Record<string, any> = {
        status: nextStatus,
        stageId: nextStatus,
        stageName: nextLabel,
        conversionStatus: nextCfg.isWon ? 'CONVERTED' : nextCfg.isLost ? 'LOST' : 'IN_PROGRESS',
        statusReviewRequired: false,
        statusHistory,
        updatedAt: now,
        lastActivityAt: now,
        lastActivitySummary: summary,
        lastStatusChangedByUid: caller.uid,
        stageEnteredAt: now,
        timeline
      };

      const updated = await firestorePatchDoc('leads', leadId, patch, caller.idToken);
      const includeInternalCosts = canCallerSeeInternalCosts(caller);
      return res.json({
        lead: sanitizeLeadForCaller(updated, includeInternalCosts)
      });
    } catch (err: any) {
      console.error('[LEAD-API] POST /api/admin/leads/:leadId/transition failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to update lead status.' });
    }
  });

  // POST /api/admin/leads/:leadId/link-quotation - Authoritative bidirectional Lead <-> Quotation linkage
  router.post('/:leadId/link-quotation', async (req: Request, res: Response) => {
    try {
      const auth = await verifyInternalLeadCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const leadId = String(req.params.leadId || '').trim();
      const quotationId = String(req.body?.quotationId || '').trim();

      if (!VALID_DOC_ID_RE.test(leadId) || !VALID_DOC_ID_RE.test(quotationId)) {
        return res.status(400).json({ error: 'Valid leadId and quotationId are required.' });
      }

      const [lead, quote] = await Promise.all([
        firestoreGetDoc('leads', leadId, caller.idToken),
        firestoreGetDoc('quotations', quotationId, caller.idToken)
      ]);

      if (!lead || lead.isDeleted) {
        return res.status(404).json({ error: 'Lead not found.' });
      }
      if (!quote || quote.isDeleted) {
        return res.status(404).json({ error: 'Quotation not found.' });
      }

      const assignedAgentIds = await loadAssignedAgentIdsForCaller(caller);
      if (!canCallerAccessLead(caller, lead, assignedAgentIds)) {
        return res.status(403).json({ error: 'Forbidden: you cannot link quotations to a lead outside your scope.' });
      }

      const now = new Date().toISOString();
      const linkedSet = new Set<string>(getLeadLinkedQuotationIds(lead));
      const alreadyLinked = linkedSet.has(quotationId);
      linkedSet.add(quotationId);
      const linkedIds = Array.from(linkedSet);

      const timeline = Array.isArray(lead.timeline) ? [...lead.timeline] : [];
      if (!alreadyLinked) {
        timeline.push({
          id: `tl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          type: 'QUOTE_CREATED',
          title: `Quotation ${quote.quoteNumber || quotationId} Linked`,
          description: `Quotation "${quote.title || quote.quoteNumber || quotationId}" linked to Lead ${lead.leadNumber || leadId}.`,
          actor: caller.name,
          actorRole: caller.role,
          metadata: {
            actorUid: caller.uid,
            quotationId,
            quoteNumber: quote.quoteNumber || quotationId
          }
        });
      }

      const leadPatch: Record<string, any> = {
        linkedQuotationIds: linkedIds,
        quoteIds: linkedIds,
        linkedQuoteIds: linkedIds,
        latestQuotationId: quotationId,
        activeQuoteId: quotationId,
        quoteId: quotationId,
        quoteNumber: quote.quoteNumber || lead.quoteNumber || quotationId,
        quotationCount: linkedIds.length,
        updatedAt: now,
        lastActivityAt: now,
        lastActivitySummary: `Linked quotation ${quote.quoteNumber || quotationId}`,
        timeline
      };

      const quotePatch: Record<string, any> = {
        leadId,
        linkedLeadId: leadId,
        leadNumber: lead.leadNumber || leadId,
        updatedAt: now
      };

      const [updatedLead] = await Promise.all([
        firestorePatchDoc('leads', leadId, leadPatch, caller.idToken),
        firestorePatchDoc('quotations', quotationId, quotePatch, caller.idToken)
      ]);

      return res.json({
        linked: true,
        quotationCount: linkedIds.length,
        linkedQuotationIds: linkedIds,
        lead: sanitizeLeadForCaller(updatedLead, canCallerSeeInternalCosts(caller))
      });
    } catch (err: any) {
      console.error('[LEAD-API] POST /api/admin/leads/:leadId/link-quotation failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to link quotation to lead.' });
    }
  });

  return router;
}
