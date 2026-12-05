import { Router, Request, Response } from 'express';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';
import {
  fromFirestoreDocument,
  toFirestoreValue
} from './marginGovernanceService';
import type { Quotation, QuoteStatus } from '../src/types';

// =========================================================================
// TYPES & CONSTANTS
// =========================================================================

export interface VerifiedQuotationCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  approvalStatus: string;
  permissions?: Record<string, any>;
  idToken: string;
}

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

export interface QuotationMasterQueryParams {
  search?: string;
  status?: string;
  agency?: string;
  destination?: string;
  accountManagerId?: string;
  createdFrom?: string;
  createdTo?: string;
  updatedFrom?: string;
  updatedTo?: string;
  bookingConversion?: BookingConversionFilter;
  leadLink?: string;
  sortBy?: QuotationMasterSortField;
  sortDir?: QuotationMasterSortDirection;
  page?: number;
  pageSize?: number;
}

export interface QuotationMasterSummaryDTO {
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
  // Strictly included ONLY for callers authorized to inspect internal cost breakdowns
  totalNetCost?: number;
  totalMargin?: number;
  marginPercent?: number;
}

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

export const AUTHORITATIVE_QUOTE_STATUSES: QuoteStatus[] = [
  'DRAFT',
  'SAVED',
  'PROPOSAL_GENERATED',
  'SENT',
  'SENT_TO_CLIENT',
  'VIEWED',
  'VIEWED_BY_CLIENT',
  'APPROVED',
  'ACCEPTED',
  'DOWNLOADED',
  'DOWNLOADED_PDF',
  'BOOKING_REQUESTED',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
  'IN_PROGRESS',
  'CONVERTED',
  'BOOKED',
  'BOOKING_SUBMITTED',
  'ARCHIVED'
];

const ALLOWED_QUOTE_STATUS_SET = new Set<string>([
  ...AUTHORITATIVE_QUOTE_STATUSES,
  'ISSUED' // Preserved legacy runtime status used in existing records
]);

const ALLOWED_SORT_FIELDS = new Set<QuotationMasterSortField>([
  'updatedAt',
  'createdAt',
  'quoteNumber',
  'clientName',
  'agencyName',
  'destination',
  'status',
  'finalSellingPrice',
  'latestVersion'
]);

const BOOKED_STATUS_SET = new Set<string>([
  'CONVERTED',
  'BOOKED',
  'BOOKING_SUBMITTED',
  'CONFIRMED'
]);

// =========================================================================
// ROLE & PERMISSION HELPERS
// =========================================================================

function normalizeRole(raw: any): string {
  return String(raw || '').trim().toUpperCase();
}

export function isQuotationCallerSuperAdmin(caller: VerifiedQuotationCaller): boolean {
  const r = normalizeRole(caller.role);
  return r === 'SUPER_ADMIN' || BOOTSTRAP_SUPER_ADMIN_EMAILS.has(caller.email.toLowerCase());
}

export function isQuotationCallerAdminOrSuperAdmin(caller: VerifiedQuotationCaller): boolean {
  const r = normalizeRole(caller.role);
  return r === 'ADMIN' || r === 'SUPER_ADMIN' || isQuotationCallerSuperAdmin(caller);
}

export function isQuotationCallerInternalStaff(caller: VerifiedQuotationCaller): boolean {
  const r = normalizeRole(caller.role);
  return (
    isQuotationCallerAdminOrSuperAdmin(caller) ||
    r === 'TEAM_MEMBER' ||
    r === 'DMC_STAFF' ||
    r === 'STAFF'
  );
}

/**
 * Mirrors src/services/permissionEngine.ts -> canUserViewInternalCostBreakdown
 * so server-side DTO redaction matches client permissions strictly.
 */
export function canQuotationCallerViewInternalCosts(caller: VerifiedQuotationCaller): boolean {
  if (isQuotationCallerAdminOrSuperAdmin(caller)) return true;
  const r = normalizeRole(caller.role);
  if (r === 'B2B_AGENT' || r === 'BUYER' || r === 'AGENT') return false;
  const perms = caller.permissions || {};
  return Boolean(
    perms.viewInternalCostBreakdown === true ||
    perms.canViewSupplierNettCost === true ||
    perms.viewNetCosts === true ||
    perms.manageMargins === true
  );
}

export function isQuotationConvertedToBooking(quote: Partial<Quotation>): boolean {
  if (quote.bookingId || quote.bookingReference) return true;
  if (Array.isArray(quote.linkedBookingIds) && quote.linkedBookingIds.length > 0) return true;
  const st = String(quote.status || '').toUpperCase();
  return BOOKED_STATUS_SET.has(st);
}

export function getAuthoritativeFinalSellingPrice(quote: Partial<Quotation>): number {
  const val =
    quote.pricingSnapshot?.finalCustomerSellingPrice ??
    quote.finalCustomerSellingPrice ??
    quote.totalSellingPrice ??
    0;
  return Number.isFinite(Number(val)) ? Number(val) : 0;
}

/**
 * Strips all internal supplier nett costs, Product-Level Margins, and internal
 * Agent-Level Margins from a full Quotation document when caller is unauthorized.
 */
export function sanitizeFullQuotationForCaller(
  quote: Quotation,
  canViewInternalCosts: boolean
): Quotation {
  if (canViewInternalCosts) return quote;

  const clone: any = { ...quote };
  delete clone.totalNetCost;
  delete clone.internalNettCost;
  delete clone.supplierCost;
  delete clone.totalMargin;
  delete clone.overallMarkupPercent;
  delete clone.productLevelMarginEnabled;
  delete clone.activeMarginMode;
  delete clone.agentLevelMarginPercent;
  delete clone.adminManualMarginType;
  delete clone.adminManualMarginValue;
  delete clone.adminManualMarginAmount;
  delete clone.adminMarginMode;

  if (clone.pricingSnapshot && typeof clone.pricingSnapshot === 'object') {
    const ps = { ...clone.pricingSnapshot };
    delete ps.netCost;
    delete ps.totalNetCost;
    delete ps.marginAmount;
    delete ps.marginPercent;
    delete ps.productLevelMarginEnabled;
    delete ps.activeMarginMode;
    delete ps.agentLevelMarginPercent;
    delete ps.adminManualMarginAmount;
    delete ps.adminManualMarginValue;
    clone.pricingSnapshot = ps;
  }

  if (Array.isArray(clone.items)) {
    clone.items = clone.items.map((item: any) => {
      if (!item || typeof item !== 'object') return item;
      const cleanItem = { ...item };
      delete cleanItem.totalNetCost;
      delete cleanItem.netCost;
      delete cleanItem.supplierCost;
      if (cleanItem.calculation && typeof cleanItem.calculation === 'object') {
        const calc = { ...cleanItem.calculation };
        delete calc.totalNetCost;
        delete calc.netCost;
        delete calc.supplierNettCost;
        delete calc.marginAmount;
        delete calc.marginPercent;
        delete calc.productLevelMarginAmount;
        delete calc.productLevelMarginPercent;
        delete calc.agentLevelMarginAmount;
        delete calc.agentLevelMarginPercent;
        cleanItem.calculation = calc;
      }
      return cleanItem;
    });
  }

  return clone as Quotation;
}

/**
 * Projects a raw Quotation record into a lightweight summary DTO for the master table.
 * Never embeds line items, version arrays, or unauthorized internal cost/margin fields.
 */
export function projectQuotationSummaryDTO(
  quote: Partial<Quotation>,
  options: {
    canViewInternalCosts: boolean;
    leadLookup?: Map<string, { id: string; leadNumber?: string; contactName?: string; agencyName?: string; assignedTeamMemberId?: string; assignedTeamMemberName?: string }>;
    userAccountManagerLookup?: Map<string, { id: string; name: string }>;
  }
): QuotationMasterSummaryDTO {
  const currency = String(quote.currency || quote.pricingSnapshot?.currency || 'USD').toUpperCase();
  const finalSellingPrice = getAuthoritativeFinalSellingPrice(quote);
  const latestVersion = Math.max(1, Number(quote.latestVersion || quote.version || quote.versionNumber || 1));
  const versionCount = Math.max(
    latestVersion,
    Number(quote.versionCount || 0),
    Array.isArray(quote.versionHistory) ? quote.versionHistory.length : 0
  );

  const rawLeadRef = quote.leadId || quote.linkedLeadId;
  const linkedLead = rawLeadRef && options.leadLookup ? options.leadLookup.get(rawLeadRef) : undefined;

  const creatorAgentUid = quote.agentId || (quote as any).b2bAgentId || quote.createdBy || quote.createdByUid;
  const resolvedAM =
    creatorAgentUid && options.userAccountManagerLookup
      ? options.userAccountManagerLookup.get(creatorAgentUid)
      : undefined;

  const assignedAccountManagerId =
    quote.assignedTeamMemberId ||
    quote.assignedTo ||
    linkedLead?.assignedTeamMemberId ||
    resolvedAM?.id ||
    undefined;

  const assignedAccountManagerName =
    quote.assignedToName ||
    linkedLead?.assignedTeamMemberName ||
    resolvedAM?.name ||
    undefined;

  const adultsCount = Number(quote.adultsCount ?? quote.totalPax ?? 0);
  const childrenCount = Number(quote.childrenCount ?? 0);
  const infantsCount = Number(quote.infantsCount ?? 0);
  const totalPax = Number(quote.totalPax ?? (adultsCount + childrenCount + infantsCount));

  const agencyName =
    quote.agentAgency ||
    quote.agentCompany ||
    linkedLead?.agencyName ||
    undefined;

  const converted = isQuotationConvertedToBooking(quote);

  const summary: QuotationMasterSummaryDTO = {
    id: String(quote.id || ''),
    quoteNumber: String(quote.quoteNumber || quote.id || ''),
    title: String(quote.title || 'Untitled Quotation'),
    clientName: String(quote.clientName || linkedLead?.contactName || 'Unnamed Client'),
    clientEmail: quote.clientEmail || undefined,
    leadId: quote.leadId || quote.linkedLeadId || undefined,
    linkedLeadId: quote.linkedLeadId || quote.leadId || undefined,
    leadNumber: quote.leadNumber || linkedLead?.leadNumber || undefined,
    leadContactName: linkedLead?.contactName || undefined,
    agencyName,
    destination: String(quote.destination || 'Unspecified'),
    travelStartDate: quote.travelStartDate || undefined,
    travelEndDate: quote.travelEndDate || undefined,
    adultsCount: Number.isFinite(adultsCount) ? adultsCount : 0,
    childrenCount: Number.isFinite(childrenCount) ? childrenCount : 0,
    infantsCount: Number.isFinite(infantsCount) ? infantsCount : 0,
    totalPax: Number.isFinite(totalPax) ? totalPax : 0,
    status: (quote.status || 'DRAFT') as QuoteStatus,
    finalSellingPrice,
    currency,
    createdAt: quote.createdAt || new Date(0).toISOString(),
    updatedAt: quote.updatedAt || quote.lastActivityAt || quote.createdAt || new Date(0).toISOString(),
    createdBy: quote.createdBy || quote.createdByUid || quote.agentId || undefined,
    createdByName: quote.createdByName || quote.agentName || undefined,
    createdByUserType: quote.createdByUserType || undefined,
    agentId: quote.agentId || undefined,
    agentName: quote.agentName || undefined,
    assignedAccountManagerId,
    assignedAccountManagerName,
    latestVersion,
    versionCount,
    isLocked: Boolean(quote.isLocked),
    itemsCount: Array.isArray(quote.items) ? quote.items.length : Number((quote as any).itemsCount || 0),
    bookingId: quote.bookingId || undefined,
    bookingReference: quote.bookingReference || undefined,
    bookingConversionStatus: converted ? 'CONVERTED' : 'NOT_CONVERTED'
  };

  if (options.canViewInternalCosts) {
    const ps = quote.pricingSnapshot as any;
    const netCost = Number(ps?.netCost ?? ps?.totalNetCost ?? quote.totalNetCost ?? 0);
    const margin = Number(
      ps?.marginAmount ??
      quote.totalMargin ??
      Math.max(0, finalSellingPrice - netCost)
    );
    summary.totalNetCost = Number.isFinite(netCost) ? netCost : 0;
    summary.totalMargin = Number.isFinite(margin) ? margin : 0;
    summary.marginPercent =
      finalSellingPrice > 0 ? Math.round((summary.totalMargin / finalSellingPrice) * 1000) / 10 : 0;
  }

  return summary;
}

// =========================================================================
// SCOPING, FILTERING, SORTING & PAGINATION ENGINE (PURE + TESTABLE)
// =========================================================================

export function isQuotationVisibleToCaller(
  quote: Partial<Quotation>,
  caller: VerifiedQuotationCaller,
  assignedAgentUids?: Set<string>
): boolean {
  if ((quote as any).isDeleted) return false;
  if (isQuotationCallerAdminOrSuperAdmin(caller)) return true;

  const uid = caller.uid;
  const emailLower = caller.email.toLowerCase();
  const matchesDirectOwner =
    quote.createdBy === uid ||
    quote.createdByUid === uid ||
    quote.agentId === uid ||
    quote.b2bAgentId === uid ||
    (quote as any).userId === uid ||
    quote.assignedTeamMemberId === uid ||
    quote.assignedTo === uid ||
    (quote.agentEmail && quote.agentEmail.toLowerCase() === emailLower);

  if (matchesDirectOwner) return true;

  if (isQuotationCallerInternalStaff(caller) && assignedAgentUids && assignedAgentUids.size > 0) {
    const quoteAgentUid = quote.agentId || quote.b2bAgentId || quote.createdBy || quote.createdByUid;
    if (quoteAgentUid && assignedAgentUids.has(quoteAgentUid)) return true;
  }

  return false;
}

function parseIsoTimeMs(raw?: string): number {
  if (!raw) return 0;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

function matchesDateRange(isoDate: string | undefined, from?: string, to?: string): boolean {
  if (!from && !to) return true;
  const ts = parseIsoTimeMs(isoDate);
  if (!ts) return false;
  if (from) {
    const fromMs = Date.parse(from.length === 10 ? `${from}T00:00:00.000Z` : from);
    if (Number.isFinite(fromMs) && ts < fromMs) return false;
  }
  if (to) {
    const toMs = Date.parse(to.length === 10 ? `${to}T23:59:59.999Z` : to);
    if (Number.isFinite(toMs) && ts > toMs) return false;
  }
  return true;
}

export function queryQuotationSummaries(
  allSummaries: QuotationMasterSummaryDTO[],
  params: QuotationMasterQueryParams
): {
  items: QuotationMasterSummaryDTO[];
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
} {
  // Collect distinct filter options from authorized pool before applying filters
  const agenciesSet = new Set<string>();
  const destinationsSet = new Set<string>();
  const amMap = new Map<string, string>();
  const statusesSet = new Set<QuoteStatus>();

  for (const q of allSummaries) {
    if (q.agencyName && q.agencyName.trim()) agenciesSet.add(q.agencyName.trim());
    if (q.destination && q.destination.trim() && q.destination !== 'Unspecified') {
      destinationsSet.add(q.destination.trim());
    }
    if (q.assignedAccountManagerId && q.assignedAccountManagerName) {
      amMap.set(q.assignedAccountManagerId, q.assignedAccountManagerName);
    }
    if (q.status) statusesSet.add(q.status);
  }

  const searchClean = String(params.search || '').trim().toLowerCase();
  const statusFilter = String(params.status || 'ALL').trim().toUpperCase();
  const agencyFilter = String(params.agency || 'ALL').trim();
  const destinationFilter = String(params.destination || 'ALL').trim();
  const amFilter = String(params.accountManagerId || 'ALL').trim();
  const bookingConv = (params.bookingConversion || 'ALL').toUpperCase() as BookingConversionFilter;
  const leadLinkFilter = String(params.leadLink || 'ALL').trim();

  const filtered = allSummaries.filter((q) => {
    if (searchClean) {
      const haystack = [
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
      if (!haystack.includes(searchClean)) return false;
    }

    if (statusFilter && statusFilter !== 'ALL') {
      if (String(q.status || '').toUpperCase() !== statusFilter) return false;
    }

    if (agencyFilter && agencyFilter !== 'ALL') {
      if ((q.agencyName || '').toLowerCase() !== agencyFilter.toLowerCase()) return false;
    }

    if (destinationFilter && destinationFilter !== 'ALL') {
      if ((q.destination || '').toLowerCase() !== destinationFilter.toLowerCase()) return false;
    }

    if (amFilter && amFilter !== 'ALL') {
      if (amFilter === 'UNASSIGNED') {
        if (q.assignedAccountManagerId) return false;
      } else if (q.assignedAccountManagerId !== amFilter) {
        return false;
      }
    }

    if (bookingConv === 'CONVERTED' && q.bookingConversionStatus !== 'CONVERTED') return false;
    if (bookingConv === 'NOT_CONVERTED' && q.bookingConversionStatus !== 'NOT_CONVERTED') return false;

    if (leadLinkFilter === 'LINKED' && !q.leadId && !q.linkedLeadId) return false;
    if (leadLinkFilter === 'UNLINKED' && (q.leadId || q.linkedLeadId)) return false;
    if (leadLinkFilter && leadLinkFilter !== 'ALL' && leadLinkFilter !== 'LINKED' && leadLinkFilter !== 'UNLINKED') {
      if (q.leadId !== leadLinkFilter && q.linkedLeadId !== leadLinkFilter && q.leadNumber !== leadLinkFilter) {
        return false;
      }
    }

    if (!matchesDateRange(q.createdAt, params.createdFrom, params.createdTo)) return false;
    if (!matchesDateRange(q.updatedAt, params.updatedFrom, params.updatedTo)) return false;

    return true;
  });

  const sortBy: QuotationMasterSortField =
    params.sortBy && ALLOWED_SORT_FIELDS.has(params.sortBy) ? params.sortBy : 'updatedAt';
  const sortDir: QuotationMasterSortDirection = params.sortDir === 'asc' ? 'asc' : 'desc';
  const mult = sortDir === 'asc' ? 1 : -1;

  filtered.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'updatedAt':
        cmp = parseIsoTimeMs(a.updatedAt) - parseIsoTimeMs(b.updatedAt);
        break;
      case 'createdAt':
        cmp = parseIsoTimeMs(a.createdAt) - parseIsoTimeMs(b.createdAt);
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
      default:
        cmp = parseIsoTimeMs(a.updatedAt) - parseIsoTimeMs(b.updatedAt);
    }
    if (cmp !== 0) return cmp * mult;
    return a.id.localeCompare(b.id);
  });

  const pageSize = Math.min(100, Math.max(5, Number(params.pageSize) || 20));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(params.page) || 1));
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  return {
    items,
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
    }
  };
}

export function validateQuoteStatusUpdate(rawStatus: any): QuoteStatus | null {
  const clean = String(rawStatus || '').trim().toUpperCase();
  if (!clean || !ALLOWED_QUOTE_STATUS_SET.has(clean)) return null;
  return clean as QuoteStatus;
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
    throw new Error(`Firestore runQuery failed (${res.status}): ${errText.slice(0, 200)}`);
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
  const fields: Record<string, any> = {};
  for (const key of fieldPaths) {
    fields[key] = toFirestoreValue(fieldsObj[key]);
  }
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore PATCH ${collectionPath}/${docId} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const json = await res.json();
  return fromFirestoreDocument(json) || { id: docId, ...fieldsObj };
}

async function verifyQuotationCaller(
  req: Request
): Promise<{ ok: true; caller: VerifiedQuotationCaller } | { ok: false; status: number; error: string }> {
  const bearer = extractBearerToken(req);
  if (bearer.ok === false) {
    return bearer;
  }

  const verified = await verifyServerFirebaseIdToken(bearer.idToken);
  if (verified.ok === false) {
    return verified;
  }

  const { uid: rawUid, email: rawEmail, displayName } = verified.token;
  const email = String(rawEmail || '').trim().toLowerCase();
  const uid = String(rawUid || '').trim();
  if (!uid) {
    return { ok: false, status: 401, error: 'Invalid user session.' };
  }

  let profile: Record<string, any> | null = null;
  try {
    profile = await firestoreGetDoc('users', uid, bearer.idToken);
  } catch {
    profile = null;
  }

  const role = normalizeRole(
    profile?.role ||
      profile?.userType ||
      (BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email) ? 'SUPER_ADMIN' : '')
  );
  const approvalStatus = normalizeRole(
    profile?.approvalStatus || (BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email) ? 'APPROVED' : 'APPROVED')
  );

  if (!role || (approvalStatus && approvalStatus !== 'APPROVED' && !BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email))) {
    return { ok: false, status: 403, error: 'Your account is not authorized to access Quotation Master Records.' };
  }

  const allowedRoles = new Set(['SUPER_ADMIN', 'ADMIN', 'TEAM_MEMBER', 'DMC_STAFF', 'STAFF', 'B2B_AGENT']);
  if (!allowedRoles.has(role)) {
    return { ok: false, status: 403, error: 'Insufficient permissions for Quotation Master Records.' };
  }

  return {
    ok: true,
    caller: {
      uid,
      email,
      name: String(profile?.name || displayName || email || 'User'),
      role,
      approvalStatus,
      permissions: profile?.permissions && typeof profile.permissions === 'object' ? profile.permissions : undefined,
      idToken: bearer.idToken
    }
  };
}

// =========================================================================
// EXPRESS ROUTER
// =========================================================================

export function createAdminQuotationMasterRouter(): Router {
  const router = Router();

  // GET /api/admin/quotations - Server-side filtered, sorted, paginated quotation summaries
  // Never fetches /versions/* subcollections and never returns internal cost fields to unauthorized callers.
  router.get('/', async (req: Request, res: Response) => {
    try {
      const auth = await verifyQuotationCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const canViewInternalCosts = canQuotationCallerViewInternalCosts(caller);

      // Build bounded query — for B2B Agents, filter server-side by agentId/userId;
      // for internal staff, request only summary-relevant fields via Firestore field projection (select)
      // so full line-item arrays and embedded histories are not pulled over the wire.
      const summaryFieldMask = [
        'id', 'quoteNumber', 'title', 'clientName', 'clientEmail',
        'leadId', 'linkedLeadId', 'leadNumber',
        'agentId', 'agentName', 'agentEmail', 'agentAgency', 'agentCompany', 'b2bAgentId',
        'createdBy', 'createdByUid', 'createdByName', 'createdByUserType',
        'assignedTeamMemberId', 'assignedTo', 'assignedToName',
        'destination', 'travelStartDate', 'travelEndDate',
        'adultsCount', 'childrenCount', 'infantsCount', 'totalPax',
        'status', 'currency', 'totalSellingPrice', 'finalCustomerSellingPrice',
        'pricingSnapshot', 'createdAt', 'updatedAt', 'lastActivityAt',
        'version', 'versionNumber', 'latestVersion', 'versionCount',
        'isLocked', 'isDeleted', 'bookingId', 'bookingReference', 'linkedBookingIds',
        'itemsCount',
        ...(canViewInternalCosts ? ['totalNetCost', 'totalMargin'] : [])
      ];

      const isAgentOnly = normalizeRole(caller.role) === 'B2B_AGENT';

      const quoteQuery: Record<string, any> = {
        from: [{ collectionId: 'quotations' }],
        select: {
          fields: summaryFieldMask.map((fieldPath) => ({ fieldPath }))
        },
        limit: 500
      };

      if (isAgentOnly) {
        quoteQuery.where = {
          fieldFilter: {
            field: { fieldPath: 'agentId' },
            op: 'EQUAL',
            value: toFirestoreValue(caller.uid)
          }
        };
      }

      const [rawQuotes, rawLeads, rawUsers] = await Promise.all([
        firestoreRunQuery(quoteQuery, caller.idToken),
        isAgentOnly
          ? Promise.resolve([])
          : firestoreRunQuery(
              {
                from: [{ collectionId: 'leads' }],
                select: {
                  fields: [
                    { fieldPath: 'id' },
                    { fieldPath: 'leadNumber' },
                    { fieldPath: 'contactName' },
                    { fieldPath: 'agencyName' },
                    { fieldPath: 'assignedTeamMemberId' },
                    { fieldPath: 'assignedTeamMemberNameSnapshot' },
                    { fieldPath: 'assignedStaffName' }
                  ]
                },
                limit: 500
              },
              caller.idToken
            ).catch(() => []),
        isAgentOnly
          ? Promise.resolve([])
          : firestoreRunQuery(
              {
                from: [{ collectionId: 'users' }],
                select: {
                  fields: [
                    { fieldPath: 'id' },
                    { fieldPath: 'firebaseUid' },
                    { fieldPath: 'name' },
                    { fieldPath: 'role' },
                    { fieldPath: 'assignedAccountManagerId' },
                    { fieldPath: 'assignedAccountManagerName' }
                  ]
                },
                limit: 500
              },
              caller.idToken
            ).catch(() => [])
      ]);

      const leadLookup = new Map<
        string,
        { id: string; leadNumber?: string; contactName?: string; agencyName?: string; assignedTeamMemberId?: string; assignedTeamMemberName?: string }
      >();
      for (const l of rawLeads) {
        const entry = {
          id: String(l.id || ''),
          leadNumber: l.leadNumber,
          contactName: l.contactName,
          agencyName: l.agencyName,
          assignedTeamMemberId: l.assignedTeamMemberId,
          assignedTeamMemberName: l.assignedTeamMemberNameSnapshot || l.assignedStaffName
        };
        if (entry.id) leadLookup.set(entry.id, entry);
        if (entry.leadNumber) leadLookup.set(entry.leadNumber, entry);
      }

      const userAccountManagerLookup = new Map<string, { id: string; name: string }>();
      const assignedAgentUids = new Set<string>();
      for (const u of rawUsers) {
        const uKey = String(u.firebaseUid || u.id || '');
        if (uKey && u.assignedAccountManagerId) {
          userAccountManagerLookup.set(uKey, {
            id: String(u.assignedAccountManagerId),
            name: String(u.assignedAccountManagerName || 'Account Manager')
          });
          if (u.assignedAccountManagerId === caller.uid) {
            assignedAgentUids.add(uKey);
            if (u.id) assignedAgentUids.add(String(u.id));
          }
        }
      }

      const visibleSummaries = rawQuotes
        .filter((q) => isQuotationVisibleToCaller(q as Partial<Quotation>, caller, assignedAgentUids))
        .map((q) =>
          projectQuotationSummaryDTO(q as Partial<Quotation>, {
            canViewInternalCosts,
            leadLookup,
            userAccountManagerLookup
          })
        );

      const queryParams: QuotationMasterQueryParams = {
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        agency: typeof req.query.agency === 'string' ? req.query.agency : undefined,
        destination: typeof req.query.destination === 'string' ? req.query.destination : undefined,
        accountManagerId: typeof req.query.accountManagerId === 'string' ? req.query.accountManagerId : undefined,
        createdFrom: typeof req.query.createdFrom === 'string' ? req.query.createdFrom : undefined,
        createdTo: typeof req.query.createdTo === 'string' ? req.query.createdTo : undefined,
        updatedFrom: typeof req.query.updatedFrom === 'string' ? req.query.updatedFrom : undefined,
        updatedTo: typeof req.query.updatedTo === 'string' ? req.query.updatedTo : undefined,
        bookingConversion: (typeof req.query.bookingConversion === 'string'
          ? req.query.bookingConversion
          : 'ALL') as BookingConversionFilter,
        leadLink: typeof req.query.leadLink === 'string' ? req.query.leadLink : undefined,
        sortBy: (typeof req.query.sortBy === 'string' ? req.query.sortBy : 'updatedAt') as QuotationMasterSortField,
        sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20
      };

      const paged = queryQuotationSummaries(visibleSummaries, queryParams);

      const totalCount = visibleSummaries.length;
      const linkedToLeadCount = visibleSummaries.filter((q) => Boolean(q.leadId || q.linkedLeadId)).length;
      const convertedToBookingCount = visibleSummaries.filter((q) => q.bookingConversionStatus === 'CONVERTED').length;

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        items: paged.items,
        total: paged.total,
        page: paged.page,
        pageSize: paged.pageSize,
        totalPages: paged.totalPages,
        filterOptions: paged.filterOptions,
        summaryMetrics: {
          totalCount,
          linkedToLeadCount,
          convertedToBookingCount
        },
        canViewInternalCosts
      });
    } catch (err: any) {
      console.error('[QUOTATION-MASTER-API] GET /api/admin/quotations failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to load quotation records.' });
    }
  });

  // GET /api/admin/quotations/:quoteId - Fetch full quotation ONLY on explicit user Open / Preview
  router.get('/:quoteId', async (req: Request, res: Response) => {
    try {
      const auth = await verifyQuotationCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const quoteId = String(req.params.quoteId || '').trim();
      if (!quoteId || quoteId.length > 160) {
        return res.status(400).json({ error: 'Invalid quotation ID.' });
      }

      const rawDoc = await firestoreGetDoc('quotations', quoteId, caller.idToken);
      if (!rawDoc || rawDoc.isDeleted) {
        return res.status(404).json({ error: 'Quotation record not found.' });
      }

      if (!isQuotationVisibleToCaller(rawDoc as Partial<Quotation>, caller)) {
        return res.status(403).json({ error: 'You do not have permission to view this quotation.' });
      }

      const canViewInternalCosts = canQuotationCallerViewInternalCosts(caller);
      const sanitized = sanitizeFullQuotationForCaller(rawDoc as Quotation, canViewInternalCosts);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        quotation: sanitized,
        canViewInternalCosts
      });
    } catch (err: any) {
      console.error('[QUOTATION-MASTER-API] GET /api/admin/quotations/:quoteId failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to load quotation details.' });
    }
  });

  // PATCH /api/admin/quotations/:quoteId/status - Update status only (never creates a version)
  router.patch('/:quoteId/status', async (req: Request, res: Response) => {
    try {
      const auth = await verifyQuotationCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      const quoteId = String(req.params.quoteId || '').trim();
      if (!quoteId || quoteId.length > 160) {
        return res.status(400).json({ error: 'Invalid quotation ID.' });
      }

      const validatedStatus = validateQuoteStatusUpdate(req.body?.status);
      if (!validatedStatus) {
        return res.status(400).json({ error: 'Invalid quotation status value.' });
      }

      const existing = await firestoreGetDoc('quotations', quoteId, caller.idToken);
      if (!existing || existing.isDeleted) {
        return res.status(404).json({ error: 'Quotation record not found.' });
      }
      if (!isQuotationVisibleToCaller(existing as Partial<Quotation>, caller)) {
        return res.status(403).json({ error: 'You do not have permission to update this quotation.' });
      }
      if (existing.isLocked && normalizeRole(caller.role) === 'B2B_AGENT') {
        return res.status(403).json({ error: 'Locked quotations cannot be modified by agents.' });
      }

      const timestamp = new Date().toISOString();
      await firestorePatchDoc(
        'quotations',
        quoteId,
        {
          status: validatedStatus,
          updatedAt: timestamp,
          lastActivityAt: timestamp
        },
        caller.idToken
      );

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        id: quoteId,
        status: validatedStatus,
        updatedAt: timestamp
      });
    } catch (err: any) {
      console.error('[QUOTATION-MASTER-API] PATCH status failed:', err?.message || err);
      return res.status(500).json({ error: 'Unable to update quotation status.' });
    }
  });

  // POST /api/admin/quotations/bulk-status - Bulk status update for selected rows
  router.post('/bulk-status', async (req: Request, res: Response) => {
    try {
      const auth = await verifyQuotationCaller(req);
      if (auth.ok === false) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const { caller } = auth;
      if (!isQuotationCallerInternalStaff(caller)) {
        return res.status(403).json({ error: 'Bulk status updates are restricted to internal staff.' });
      }

      const quoteIds = Array.isArray(req.body?.quoteIds)
        ? req.body.quoteIds.map((x: any) => String(x || '').trim()).filter(Boolean).slice(0, 50)
        : [];
      const validatedStatus = validateQuoteStatusUpdate(req.body?.status);
      if (quoteIds.length === 0 || !validatedStatus) {
        return res.status(400).json({ error: 'Provide at least one quotation ID and a valid status.' });
      }

      const timestamp = new Date().toISOString();
      let updatedCount = 0;
      const skippedIds: string[] = [];

      for (const id of quoteIds) {
        try {
          const existing = await firestoreGetDoc('quotations', id, caller.idToken);
          if (!existing || existing.isDeleted || !isQuotationVisibleToCaller(existing as Partial<Quotation>, caller)) {
            skippedIds.push(id);
            continue;
          }
          await firestorePatchDoc(
            'quotations',
            id,
            { status: validatedStatus, updatedAt: timestamp, lastActivityAt: timestamp },
            caller.idToken
          );
          updatedCount += 1;
        } catch {
          skippedIds.push(id);
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        updatedCount,
        skippedIds,
        status: validatedStatus,
        updatedAt: timestamp
      });
    } catch (err: any) {
      console.error('[QUOTATION-MASTER-API] POST bulk-status failed:', err?.message || err);
      return res.status(500).json({ error: 'Bulk status update failed.' });
    }
  });

  return router;
}
