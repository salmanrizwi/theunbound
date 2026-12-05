import { 
  ApprovedLeadStatusId,
  LeadStatusChangeSource,
  LeadStatusConfig,
  LeadStatusHistoryEntry,
  LeadStageConfig, 
  LeadPipelineStageId, 
  LeadStatus,
  TravelLead, 
  LeadScoreFactor, 
  Booking, 
  BookingProgressStage, 
  OperationsCalendarEvent, 
  PaymentSchedule, 
  BookingFinancialProfitability,
  Supplier,
  SupplierRequest
} from '../types';
import {
  getLatestBookingPricingSnapshot,
  resolveAuthoritativeBookingFinancials,
  roundMoney
} from './bookingManualDiscountEngine';

/**
 * SINGLE AUTHORITATIVE LEAD STATUS CONFIGURATION
 * Exactly eight approved Lead Statuses used identically across List View, Kanban View,
 * Cards View, Saved Views, Lead Details, Lead Edit, Dashboard Metrics, Notifications,
 * Activity Timeline, Reports/Analytics, and B2B Portal.
 *
 * Exact labels (spelling, spacing & capitalisation preserved):
 * 1. New Lead
 * 2. Quote Shared
 * 3. Quote Downloaded
 * 4. Customisation required
 * 5. Following Up
 * 6. Cancelled
 * 7. Booked Outside
 * 8. Converted
 */
export const APPROVED_LEAD_STATUSES: ReadonlyArray<LeadStatusConfig> = Object.freeze([
  {
    id: 'NEW_LEAD',
    label: 'New Lead',
    description: 'Fresh enquiries awaiting initial review and outreach.',
    color: '#2563EB',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
    dotClass: 'bg-blue-600',
    order: 1,
    isActive: true,
    isOpen: true,
    probability: 10,
    slaDurationHours: 4,
    autoTaskOnEnter: 'Contact new enquiry',
    autoTaskHours: 2
  },
  {
    id: 'QUOTE_SHARED',
    label: 'Quote Shared',
    description: 'Quotation or proposal has been created and shared with the client or agent.',
    color: '#7C3AED',
    badgeClass: 'bg-violet-50 text-violet-800 border-violet-200',
    dotClass: 'bg-violet-600',
    order: 2,
    isActive: true,
    isOpen: true,
    probability: 35,
    slaDurationHours: 24
  },
  {
    id: 'QUOTE_DOWNLOADED',
    label: 'Quote Downloaded',
    description: 'Client or agent has downloaded the proposal PDF.',
    color: '#D97706',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
    order: 3,
    isActive: true,
    isOpen: true,
    probability: 50,
    slaDurationHours: 24
  },
  {
    id: 'CUSTOMISATION_REQUIRED',
    label: 'Customisation required',
    description: 'Client requested tailored itinerary adjustments, dates, hotels, or bespoke pricing.',
    color: '#0891B2',
    badgeClass: 'bg-cyan-50 text-cyan-800 border-cyan-200',
    dotClass: 'bg-cyan-600',
    order: 4,
    isActive: true,
    isOpen: true,
    probability: 60,
    slaDurationHours: 24,
    autoTaskOnEnter: 'Prepare customised itinerary options',
    autoTaskHours: 4
  },
  {
    id: 'FOLLOWING_UP',
    label: 'Following Up',
    description: 'Active follow-up and negotiation in progress with client or agency.',
    color: '#EA580C',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-200',
    dotClass: 'bg-orange-600',
    order: 5,
    isActive: true,
    isOpen: true,
    probability: 70,
    slaDurationHours: 48,
    autoTaskOnEnter: 'Follow up on quotation',
    autoTaskHours: 24
  },
  {
    id: 'CANCELLED',
    label: 'Cancelled',
    description: 'Enquiry cancelled, declined, postponed indefinitely, or closed without booking.',
    color: '#64748B',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
    dotClass: 'bg-slate-500',
    order: 6,
    isActive: true,
    isOpen: false,
    isLost: true,
    probability: 0,
    slaDurationHours: 0
  },
  {
    id: 'BOOKED_OUTSIDE',
    label: 'Booked Outside',
    description: 'Client confirmed their travel arrangements through an external provider.',
    color: '#E11D48',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    dotClass: 'bg-rose-600',
    order: 7,
    isActive: true,
    isOpen: false,
    isLost: true,
    probability: 0,
    slaDurationHours: 0
  },
  {
    id: 'CONVERTED',
    label: 'Converted',
    description: 'Booking confirmed and converted into an active operational booking.',
    color: '#059669',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dotClass: 'bg-emerald-600',
    order: 8,
    isActive: true,
    isOpen: false,
    isWon: true,
    probability: 100,
    slaDurationHours: 12,
    autoTaskOnEnter: 'Complete booking handover',
    autoTaskHours: 12
  }
]);

export const LEAD_STATUS_CONFIG_MAP: Record<ApprovedLeadStatusId, LeadStatusConfig> =
  APPROVED_LEAD_STATUSES.reduce((acc, cfg) => {
    acc[cfg.id] = cfg;
    return acc;
  }, {} as Record<ApprovedLeadStatusId, LeadStatusConfig>);

export const LEAD_STATUS_LABELS: Record<ApprovedLeadStatusId, string> =
  APPROVED_LEAD_STATUSES.reduce((acc, cfg) => {
    acc[cfg.id] = cfg.label;
    return acc;
  }, {} as Record<ApprovedLeadStatusId, string>);

export const LEAD_STATUS_OPTIONS: Array<{
  value: ApprovedLeadStatusId;
  label: string;
  color: string;
  order: number;
}> = APPROVED_LEAD_STATUSES.filter((s) => s.isActive).map((s) => ({
  value: s.id,
  label: s.label,
  color: s.color,
  order: s.order
}));

const APPROVED_LEAD_STATUS_SET = new Set<string>(APPROVED_LEAD_STATUSES.map((s) => s.id));

/**
 * Unambiguous legacy status & stage ID mappings to the eight approved Lead Status IDs.
 * Any value outside this map is treated as ambiguous and flagged for Admin review
 * without silently guessing or deleting data.
 */
const LEGACY_LEAD_STATUS_MAP: Record<string, ApprovedLeadStatusId> = {
  // 1. New Lead
  NEW_LEAD: 'NEW_LEAD',
  NEW: 'NEW_LEAD',
  NEW_ENQUIRY: 'NEW_LEAD',
  NEW_INQUIRY: 'NEW_LEAD',
  OPEN: 'NEW_LEAD',

  // 2. Quote Shared
  QUOTE_SHARED: 'QUOTE_SHARED',
  QUOTED: 'QUOTE_SHARED',
  PROPOSAL_SAVED: 'QUOTE_SHARED',
  QUOTE_CREATED: 'QUOTE_SHARED',
  QUOTE_SENT: 'QUOTE_SHARED',
  QUOTE_DRAFTED: 'QUOTE_SHARED',
  PLANNING_IN_PROGRESS: 'QUOTE_SHARED',

  // 3. Quote Downloaded
  QUOTE_DOWNLOADED: 'QUOTE_DOWNLOADED',
  PROPOSAL_DOWNLOADED: 'QUOTE_DOWNLOADED',

  // 4. Customisation required
  CUSTOMISATION_REQUIRED: 'CUSTOMISATION_REQUIRED',
  CUSTOMIZATION_REQUIRED: 'CUSTOMISATION_REQUIRED',
  QUALIFIED: 'CUSTOMISATION_REQUIRED',
  QUALIFICATION_REQUIRED: 'CUSTOMISATION_REQUIRED',
  REQUIREMENTS_COLLECTED: 'CUSTOMISATION_REQUIRED',

  // 5. Following Up
  FOLLOWING_UP: 'FOLLOWING_UP',
  FOLLOW_UP: 'FOLLOWING_UP',
  FOLLOW_UP_REQUIRED: 'FOLLOWING_UP',
  CONTACTED: 'FOLLOWING_UP',
  NEGOTIATION: 'FOLLOWING_UP',
  IN_PROGRESS: 'FOLLOWING_UP',

  // 6. Cancelled
  CANCELLED: 'CANCELLED',
  CANCELED: 'CANCELLED',
  LOST: 'CANCELLED',
  ARCHIVED: 'CANCELLED',
  CLOSED: 'CANCELLED',
  INVALID_OR_DUPLICATE: 'CANCELLED',

  // 7. Booked Outside
  BOOKED_OUTSIDE: 'BOOKED_OUTSIDE',

  // 8. Converted
  CONVERTED: 'CONVERTED',
  WON: 'CONVERTED',
  WON_CONVERTED: 'CONVERTED',
  BOOKED: 'CONVERTED',
  CONFIRMED: 'CONVERTED',
  COMPLETED: 'CONVERTED',
  BOOKING_SUBMITTED: 'CONVERTED',
  BOOKING_SUBMISSION: 'CONVERTED',
  BOOKING_EXPECTED: 'CONVERTED',
  BOOKING_CONFIRMED: 'CONVERTED'
};

export function isApprovedLeadStatus(value?: string | null): value is ApprovedLeadStatusId {
  return typeof value === 'string' && APPROVED_LEAD_STATUS_SET.has(value);
}

/**
 * Deterministically maps any approved or known legacy Lead Status/Stage string.
 * Returns isAmbiguous=true and status=null for unknown/custom values so callers
 * can flag records for Admin review instead of silently guessing.
 */
export function mapLegacyLeadStatus(raw?: string | null): {
  status: ApprovedLeadStatusId | null;
  mappedFromLegacy: boolean;
  isAmbiguous: boolean;
  rawValue: string;
} {
  if (raw === undefined || raw === null) {
    return { status: 'NEW_LEAD', mappedFromLegacy: false, isAmbiguous: false, rawValue: '' };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) {
    return { status: 'NEW_LEAD', mappedFromLegacy: false, isAmbiguous: false, rawValue: '' };
  }

  if (APPROVED_LEAD_STATUS_SET.has(trimmed)) {
    return {
      status: trimmed as ApprovedLeadStatusId,
      mappedFromLegacy: false,
      isAmbiguous: false,
      rawValue: trimmed
    };
  }

  const key = trimmed
    .toUpperCase()
    .replace(/[()]/g, '')
    .replace(/[\s/-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

  if (key in LEGACY_LEAD_STATUS_MAP) {
    const mapped = LEGACY_LEAD_STATUS_MAP[key];
    return {
      status: mapped,
      mappedFromLegacy: mapped !== trimmed,
      isAmbiguous: false,
      rawValue: trimmed
    };
  }

  // Also check exact case-insensitive display label match
  const lower = trimmed.toLowerCase();
  const byLabel = APPROVED_LEAD_STATUSES.find((s) => s.label.toLowerCase() === lower);
  if (byLabel) {
    return {
      status: byLabel.id,
      mappedFromLegacy: byLabel.id !== trimmed,
      isAmbiguous: false,
      rawValue: trimmed
    };
  }

  return {
    status: null,
    mappedFromLegacy: false,
    isAmbiguous: true,
    rawValue: trimmed
  };
}

/**
 * Strictly parses an approved Lead Status ID or exact display label.
 * Rejects unknown/invalid strings by returning null.
 */
export function parseApprovedLeadStatusOrNull(raw?: string | null): ApprovedLeadStatusId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (APPROVED_LEAD_STATUS_SET.has(trimmed)) {
    return trimmed as ApprovedLeadStatusId;
  }
  const lower = trimmed.toLowerCase();
  const byLabel = APPROVED_LEAD_STATUSES.find((s) => s.label.toLowerCase() === lower);
  if (byLabel) return byLabel.id;
  const mapped = mapLegacyLeadStatus(trimmed);
  return mapped.isAmbiguous ? null : mapped.status;
}

/**
 * Normalizes any status value to one of the 8 approved Lead Status IDs.
 * Unambiguous legacy values map cleanly; empty defaults to NEW_LEAD.
 */
export function normalizeLeadStatus(status?: string | null): ApprovedLeadStatusId {
  const mapped = mapLegacyLeadStatus(status);
  return mapped.status || 'NEW_LEAD';
}

/**
 * Resolves the single authoritative Lead Status for a TravelLead record or status string,
 * while surfacing ambiguous/unrecognised legacy values explicitly for Admin review.
 */
export function resolveAuthoritativeLeadStatus(
  leadOrStatus?: Partial<TravelLead> | string | null
): {
  status: ApprovedLeadStatusId | null;
  label: string;
  config: LeadStatusConfig | null;
  isAmbiguous: boolean;
  rawValue: string;
  mappedFromLegacy: boolean;
} {
  if (typeof leadOrStatus === 'string' || leadOrStatus === null || leadOrStatus === undefined) {
    const mapped = mapLegacyLeadStatus(typeof leadOrStatus === 'string' ? leadOrStatus : undefined);
    if (mapped.isAmbiguous || !mapped.status) {
      return {
        status: null,
        label: mapped.rawValue || 'Review Required',
        config: null,
        isAmbiguous: true,
        rawValue: mapped.rawValue,
        mappedFromLegacy: false
      };
    }
    const cfg = LEAD_STATUS_CONFIG_MAP[mapped.status];
    return {
      status: cfg.id,
      label: cfg.label,
      config: cfg,
      isAmbiguous: false,
      rawValue: mapped.rawValue,
      mappedFromLegacy: mapped.mappedFromLegacy
    };
  }

  if (leadOrStatus.statusReviewRequired && leadOrStatus.legacyStatusRaw && !isApprovedLeadStatus(leadOrStatus.status)) {
    return {
      status: null,
      label: leadOrStatus.legacyStatusRaw,
      config: null,
      isAmbiguous: true,
      rawValue: leadOrStatus.legacyStatusRaw,
      mappedFromLegacy: false
    };
  }

  const mapped = mapLegacyLeadStatus(leadOrStatus.status);
  if (mapped.isAmbiguous || !mapped.status) {
    return {
      status: null,
      label: mapped.rawValue || 'Review Required',
      config: null,
      isAmbiguous: true,
      rawValue: mapped.rawValue,
      mappedFromLegacy: false
    };
  }
  const cfg = LEAD_STATUS_CONFIG_MAP[mapped.status];
  return {
    status: cfg.id,
    label: cfg.label,
    config: cfg,
    isAmbiguous: false,
    rawValue: mapped.rawValue,
    mappedFromLegacy: mapped.mappedFromLegacy
  };
}

export function getLeadStatusConfig(status?: string | null): LeadStatusConfig {
  const normalized = normalizeLeadStatus(status);
  return LEAD_STATUS_CONFIG_MAP[normalized];
}

export function getLeadStatusBadgeClasses(status?: string | null): string {
  const resolved = resolveAuthoritativeLeadStatus(status);
  if (resolved.isAmbiguous || !resolved.config) {
    return 'bg-amber-50 text-amber-800 border-amber-300';
  }
  return resolved.config.badgeClass;
}

/**
 * Returns the exact authoritative user-facing display label for any LeadStatus.
 */
export function getLeadStatusLabel(status?: string | null): string {
  const resolved = resolveAuthoritativeLeadStatus(status);
  if (resolved.isAmbiguous) {
    return resolved.rawValue || 'Review Required';
  }
  return resolved.label;
}

/**
 * Ensures stage display names always reflect the exact authoritative 8-status labels.
 */
export function formatLeadStageDisplayName(stageName?: string | null): string {
  if (!stageName || typeof stageName !== 'string') return '';
  const trimmed = stageName.trim();
  if (!trimmed) return '';
  const mapped = mapLegacyLeadStatus(trimmed);
  if (!mapped.isAmbiguous && mapped.status) {
    return LEAD_STATUS_CONFIG_MAP[mapped.status].label;
  }
  if (/^qualified(\s*&\s*in\s*progress)?$/i.test(trimmed)) {
    return LEAD_STATUS_CONFIG_MAP.CUSTOMISATION_REQUIRED.label;
  }
  return trimmed.replace(/\bQualified\b/gi, LEAD_STATUS_CONFIG_MAP.CUSTOMISATION_REQUIRED.label);
}

/**
 * Safely replaces legacy 'QUALIFIED' / 'Qualified' / 'Customisation Required' status tokens in
 * historical activity strings for consistent display without mutating immutable records.
 */
export function replaceLegacyQualifiedStatusText(text?: string | null): string {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\bQUALIFIED\b/g, 'Customisation required')
    .replace(/\bQualified\b/g, 'Customisation required')
    .replace(/\bCustomisation Required\b/g, 'Customisation required');
}

/**
 * Builds a structured chronological statusHistory entry for every status change.
 */
export function buildLeadStatusHistoryEntry(params: {
  leadId: string;
  previousStatus: string;
  newStatus: ApprovedLeadStatusId;
  changedByUid: string;
  changedByName: string;
  changedByRole?: string;
  timestamp?: string;
  source: LeadStatusChangeSource;
  note?: string;
}): LeadStatusHistoryEntry {
  const timestamp = params.timestamp || new Date().toISOString();
  const prevResolved = resolveAuthoritativeLeadStatus(params.previousStatus);
  const nextConfig = LEAD_STATUS_CONFIG_MAP[params.newStatus];

  return {
    id: `lsh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    leadId: params.leadId,
    previousStatus: prevResolved.isAmbiguous ? prevResolved.rawValue : (prevResolved.status || params.previousStatus),
    previousStatusLabel: prevResolved.isAmbiguous ? prevResolved.rawValue : prevResolved.label,
    newStatus: nextConfig.id,
    newStatusLabel: nextConfig.label,
    changedByUid: params.changedByUid || 'system',
    changedByName: params.changedByName || 'System',
    changedByRole: params.changedByRole,
    timestamp,
    source: params.source,
    note: params.note
  };
}

/**
 * Non-destructive, idempotent migration helper for an existing TravelLead record.
 * - Maps unambiguous legacy statuses to the exact 8 approved statuses.
 * - Synchronises stageId and stageName with the authoritative status.
 * - Preserves all existing timeline/statusHistory entries and timestamps.
 * - Flags unrecognised/ambiguous legacy statuses for Admin review without deleting or guessing.
 */
export function migrateLeadRecordStatus(
  lead: TravelLead,
  actor?: { uid?: string; name?: string; role?: string } | null
): {
  lead: TravelLead;
  changed: boolean;
  action: 'UNCHANGED' | 'MIGRATED' | 'FLAGGED_FOR_REVIEW';
} {
  const rawStatus = lead.status;
  const mapped = mapLegacyLeadStatus(rawStatus);

  // Ambiguous / unrecognised legacy status -> preserve raw value & flag for Admin review
  if (mapped.isAmbiguous || !mapped.status) {
    const alreadyFlagged =
      lead.statusReviewRequired === true &&
      lead.legacyStatusRaw === mapped.rawValue;
    if (alreadyFlagged) {
      return { lead, changed: false, action: 'UNCHANGED' };
    }
    return {
      lead: {
        ...lead,
        legacyStatusRaw: mapped.rawValue,
        statusReviewRequired: true,
        statusReviewReason: `Unrecognised legacy lead status "${mapped.rawValue}" requires Admin assignment to one of the eight approved statuses.`,
        statusHistory: Array.isArray(lead.statusHistory) ? lead.statusHistory : []
      },
      changed: true,
      action: 'FLAGGED_FOR_REVIEW'
    };
  }

  const targetCfg = LEAD_STATUS_CONFIG_MAP[mapped.status];
  const targetConversionStatus: TravelLead['conversionStatus'] = targetCfg.isWon
    ? 'CONVERTED'
    : targetCfg.isLost
      ? 'LOST'
      : 'IN_PROGRESS';

  const needsStatusUpdate = lead.status !== targetCfg.id;
  const needsStageSync = lead.stageId !== targetCfg.id || lead.stageName !== targetCfg.label;
  const needsReviewClear = lead.statusReviewRequired === true;

  if (!needsStatusUpdate && !needsStageSync && !needsReviewClear) {
    return { lead, changed: false, action: 'UNCHANGED' };
  }

  const now = new Date().toISOString();
  const existingHistory = Array.isArray(lead.statusHistory) ? [...lead.statusHistory] : [];

  if (needsStatusUpdate) {
    existingHistory.push(
      buildLeadStatusHistoryEntry({
        leadId: lead.id,
        previousStatus: String(rawStatus || 'NEW'),
        newStatus: targetCfg.id,
        changedByUid: actor?.uid || 'system-migration',
        changedByName: actor?.name || 'Lead Status Migration',
        changedByRole: actor?.role || 'SYSTEM',
        timestamp: now,
        source: 'MIGRATION',
        note: `Mapped legacy status "${String(rawStatus)}" to "${targetCfg.label}"`
      })
    );
  }

  return {
    lead: {
      ...lead,
      status: targetCfg.id,
      stageId: targetCfg.id,
      stageName: targetCfg.label,
      conversionStatus: targetConversionStatus,
      legacyStatusBeforeMigration: needsStatusUpdate
        ? lead.legacyStatusBeforeMigration || String(rawStatus || '')
        : lead.legacyStatusBeforeMigration,
      statusReviewRequired: false,
      statusReviewReason: undefined,
      statusHistory: existingHistory
    },
    changed: true,
    action: 'MIGRATED'
  };
}

/**
 * Authoritative Pipeline Stages derived 1-to-1 from APPROVED_LEAD_STATUSES.
 * Kanban columns and Lead Status values are permanently synchronised.
 */
export const DEFAULT_LEAD_STAGES: LeadStageConfig[] = APPROVED_LEAD_STATUSES.map((cfg) => ({
  id: cfg.id,
  name: cfg.label,
  description: cfg.description,
  order: cfg.order,
  color: cfg.color,
  probability: cfg.probability,
  slaDurationHours: cfg.slaDurationHours || undefined,
  isActive: cfg.isActive,
  isOpen: cfg.isOpen,
  isWon: cfg.isWon,
  isLost: cfg.isLost,
  autoTaskOnEnter: cfg.autoTaskOnEnter,
  autoTaskHours: cfg.autoTaskHours,
  defaultLeadStatus: cfg.id
}));

/**
 * 15 Customer-Facing Booking Progress Stages
 */
export interface CustomerProgressStageDef {
  stage: BookingProgressStage;
  stepNumber: number;
  label: string;
  customerTitle: string;
  customerDescription: string;
  color: string;
  isTerminal?: boolean;
}

export const CUSTOMER_PROGRESS_STAGES: CustomerProgressStageDef[] = [
  {
    stage: 'ENQUIRY_RECEIVED',
    stepNumber: 1,
    label: 'Enquiry Received',
    customerTitle: 'Enquiry Received & Logged',
    customerDescription: 'Your travel inquiry has been received and entered into our itinerary planning system.',
    color: '#6366F1'
  },
  {
    stage: 'REQUIREMENTS_REVIEW',
    stepNumber: 2,
    label: 'Under Review',
    customerTitle: 'Requirements Under Specialist Review',
    customerDescription: 'A destination specialist is reviewing your travel dates, passenger requirements, and hotel tier.',
    color: '#3B82F6'
  },
  {
    stage: 'PROPOSAL_PREPARING',
    stepNumber: 3,
    label: 'Proposal Preparing',
    customerTitle: 'Crafting Custom Proposal',
    customerDescription: 'We are assembling the ideal hotels, transfers, and sightseeing options with ground partners.',
    color: '#8B5CF6'
  },
  {
    stage: 'PROPOSAL_SENT',
    stepNumber: 4,
    label: 'Proposal Sent',
    customerTitle: 'Quotation Proposal Shared',
    customerDescription: 'Your custom itinerary proposal with transparent price breakdowns is available for review.',
    color: '#0EA5E9'
  },
  {
    stage: 'BOOKING_REQUEST_RECEIVED',
    stepNumber: 5,
    label: 'Booking Requested',
    customerTitle: 'Booking Request Received',
    customerDescription: 'Your booking request has been confirmed by your travel advisor and dispatched to operations.',
    color: '#06B6D4'
  },
  {
    stage: 'BOOKING_PROCESSING',
    stepNumber: 6,
    label: 'Under Processing',
    customerTitle: 'Booking Under Processing',
    customerDescription: 'Operations team has initiated allotment locks and reservation matching across destinations.',
    color: '#14B8A6'
  },
  {
    stage: 'SUPPLIER_CONFIRMATION_IN_PROGRESS',
    stepNumber: 7,
    label: 'Supplier Confirmations',
    customerTitle: 'Securing Ground Partners',
    customerDescription: 'Contracted hotels, licensed transport providers, and activity curators are securing allocations.',
    color: '#F59E0B'
  },
  {
    stage: 'PAYMENT_PENDING',
    stepNumber: 8,
    label: 'Payment Pending',
    customerTitle: 'Payment Schedule Active',
    customerDescription: 'Deposit or invoice settlement requested to guarantee supplier allotments and ticket issuance.',
    color: '#EAB308'
  },
  {
    stage: 'DOCUMENTS_PENDING',
    stepNumber: 9,
    label: 'Documents Pending',
    customerTitle: 'Passenger Documentation Required',
    customerDescription: 'Please ensure passport copies, visa documents, and passenger manifests are fully uploaded.',
    color: '#D97706'
  },
  {
    stage: 'PARTIALLY_CONFIRMED',
    stepNumber: 10,
    label: 'Partially Confirmed',
    customerTitle: 'Key Services Confirmed',
    customerDescription: 'Major elements (hotels/flights) confirmed; final vouchers and local transfers being finalized.',
    color: '#84CC16'
  },
  {
    stage: 'BOOKING_CONFIRMED',
    stepNumber: 11,
    label: 'Booking Confirmed',
    customerTitle: '100% Confirmed by Operations',
    customerDescription: 'All hotels, ground transport, activities, and logistics are fully confirmed and guaranteed.',
    color: '#10B981'
  },
  {
    stage: 'VOUCHERS_READY',
    stepNumber: 12,
    label: 'Vouchers Ready',
    customerTitle: 'Vouchers & Travel Docs Ready',
    customerDescription: 'Official hotel vouchers, tour passes, transfer details, and emergency contacts are ready to download.',
    color: '#059669'
  },
  {
    stage: 'TRAVEL_SUPPORT_ACTIVE',
    stepNumber: 13,
    label: 'Travel Support Active',
    customerTitle: 'Active Trip & 24/7 Concierge',
    customerDescription: 'Our on-ground operations desk and 24/7 traveler support line are live for your journey.',
    color: '#047857'
  },
  {
    stage: 'TRIP_COMPLETED',
    stepNumber: 14,
    label: 'Trip Completed',
    customerTitle: 'Journey Completed',
    customerDescription: 'Thank you for traveling with us. We hope your travel memories were unforgettable.',
    color: '#0F766E',
    isTerminal: true
  },
  {
    stage: 'CANCELLED',
    stepNumber: 15,
    label: 'Cancelled',
    customerTitle: 'Booking Cancelled',
    customerDescription: 'This reservation has been cancelled. Any eligible refund is processed per policy.',
    color: '#EF4444',
    isTerminal: true
  }
];

/**
 * Transparent Multi-Factor Lead Scoring Algorithm
 * Returns score (0 - 100) and clear factor breakdown
 */
export function calculateTransparentLeadScore(lead: Partial<TravelLead>): {
  totalScore: number;
  factors: LeadScoreFactor[];
} {
  const factors: LeadScoreFactor[] = [];

  // Factor 1: Destination Relevance (Max 20 pts)
  if (lead.destinationId && lead.destinationName) {
    factors.push({
      factor: 'Target Destination Defined',
      points: 20,
      maxPoints: 20,
      explanation: `Explicit destination specified: ${lead.destinationName}`
    });
  } else {
    factors.push({
      factor: 'Target Destination Defined',
      points: 5,
      maxPoints: 20,
      explanation: 'Open or unspecified destination inquiry'
    });
  }

  // Factor 2: Travel Dates Proximity & Completeness (Max 20 pts)
  if (lead.travelStartDate || (lead.travelDates && !lead.travelDates.includes('Flexible'))) {
    factors.push({
      factor: 'Concrete Travel Dates',
      points: 20,
      maxPoints: 20,
      explanation: `Specific dates scheduled: ${lead.travelDates || lead.travelStartDate}`
    });
  } else if (lead.travelDates) {
    factors.push({
      factor: 'Concrete Travel Dates',
      points: 10,
      maxPoints: 20,
      explanation: 'Flexible travel timeframe indicated'
    });
  } else {
    factors.push({
      factor: 'Concrete Travel Dates',
      points: 0,
      maxPoints: 20,
      explanation: 'No travel dates provided yet'
    });
  }

  // Factor 3: Passenger Count & Volume (Max 20 pts)
  const totalPax = (lead.paxAdults || 0) + (lead.paxChildren || 0);
  if (totalPax >= 8) {
    factors.push({
      factor: 'Party Size / High-Yield Group',
      points: 20,
      maxPoints: 20,
      explanation: `Large group of ${totalPax} travelers (high yield potential)`
    });
  } else if (totalPax >= 2) {
    factors.push({
      factor: 'Party Size / Standard FIT',
      points: 15,
      maxPoints: 20,
      explanation: `Standard travel party of ${totalPax} passengers`
    });
  } else if (totalPax === 1) {
    factors.push({
      factor: 'Party Size / Solo Traveler',
      points: 10,
      maxPoints: 20,
      explanation: 'Single traveler booking inquiry'
    });
  } else {
    factors.push({
      factor: 'Party Size / Not Specified',
      points: 5,
      maxPoints: 20,
      explanation: 'Passenger headcount not specified'
    });
  }

  // Factor 4: Budget Clarity & Commercial Value (Max 20 pts)
  if ((lead.estimatedBudget && lead.estimatedBudget > 0) || (lead.expectedRevenue && lead.expectedRevenue > 0)) {
    const val = lead.expectedRevenue || lead.estimatedBudget || 0;
    const pts = val > 5000 ? 20 : val > 2000 ? 15 : 10;
    factors.push({
      factor: 'Budget & Commercial Clarity',
      points: pts,
      maxPoints: 20,
      explanation: `Clear budget defined (${lead.currency || 'EUR'} ${val.toLocaleString()})`
    });
  } else {
    factors.push({
      factor: 'Budget & Commercial Clarity',
      points: 5,
      maxPoints: 20,
      explanation: 'Budget has not been stated yet'
    });
  }

  // Factor 5: Channel Quality & Account Trust (Max 20 pts)
  if (lead.b2bAgentId || lead.userType === 'B2B_AGENT') {
    factors.push({
      factor: 'Verified B2B Partner Agency',
      points: 20,
      maxPoints: 20,
      explanation: `Verified contracted agency partner (${lead.agencyName || 'Contracted Partner'})`
    });
  } else if (lead.source === 'BOOKING_SUBMISSION' || lead.source === 'QUOTATION_SAVED') {
    factors.push({
      factor: 'High-Intent Digital Funnel',
      points: 18,
      maxPoints: 20,
      explanation: 'Generated via quotation configuration / booking flow'
    });
  } else if (lead.phone && lead.email) {
    factors.push({
      factor: 'Complete Contact Details',
      points: 12,
      maxPoints: 20,
      explanation: 'Both valid phone and email provided'
    });
  } else {
    factors.push({
      factor: 'Incomplete Contact Channel',
      points: 5,
      maxPoints: 20,
      explanation: 'Partial contact information'
    });
  }

  const totalScore = Math.min(100, factors.reduce((sum, f) => sum + f.points, 0));
  return { totalScore, factors };
}

/**
 * Calculates financial profitability & margin for a booking
 */
export function calculateBookingProfitability(booking: Booking): BookingFinancialProfitability {
  const latestSnapshot = getLatestBookingPricingSnapshot(booking);
  const sellingPrice = latestSnapshot.revisedCustomerSellingPrice;

  // Supplier Nett Cost is strictly preserved from the authoritative baseline snapshot
  let totalSupplierCost = latestSnapshot.supplierNettCost;
  if (totalSupplierCost <= 0 && sellingPrice > 0 && !booking.pricingSnapshotHistory?.length) {
    // Legacy booking without recorded supplier nett cost fallback
    totalSupplierCost = Math.round(sellingPrice * 0.8);
  }

  const grossMarginAmount =
    booking.pricingSnapshotHistory && booking.pricingSnapshotHistory.length > 0
      ? latestSnapshot.remainingTheUnboundMargin
      : roundMoney(sellingPrice - totalSupplierCost);

  const grossMarginPercent =
    sellingPrice > 0 ? roundMoney((grossMarginAmount / sellingPrice) * 100) : 0;

  // Agency commission if booked by B2B agent (only when no explicit agent additional markup model is used)
  const agencyCommissionAmount =
    latestSnapshot.agentAdditionalMarkupAmount > 0
      ? 0
      : booking.customer?.agencyName
        ? Math.round(sellingPrice * 0.05)
        : 0;
  const netProfitAmount = roundMoney(grossMarginAmount - agencyCommissionAmount);
  const netProfitMarginPercent =
    sellingPrice > 0 ? roundMoney((netProfitAmount / sellingPrice) * 100) : 0;

  return {
    bookingId: booking.id,
    bookingReference: booking.bookingReference,
    sellingPrice,
    totalSupplierCost,
    grossMarginAmount,
    grossMarginPercent,
    agencyCommissionAmount,
    netProfitAmount,
    netProfitMarginPercent,
    currency: booking.currency || 'EUR',
    originalSellingPrice: latestSnapshot.originalCustomerSellingPrice,
    b2bPromotionDiscountAmount: latestSnapshot.b2bPromotionDiscountAmount,
    adminManualDiscountTotal: latestSnapshot.cumulativeAdminManualDiscount,
    originalTheUnboundMargin: latestSnapshot.originalTheUnboundMargin,
    remainingTheUnboundMargin: latestSnapshot.remainingTheUnboundMargin,
    isLossMakingOverride: latestSnapshot.isLossMaking
  };
}

/**
 * Generates operations calendar events across all bookings
 */
export function generateOperationsCalendarEvents(bookings: Booking[]): OperationsCalendarEvent[] {
  const events: OperationsCalendarEvent[] = [];

  bookings.forEach(b => {
    const custName = b.customer?.leadTravelerName || b.customer?.bookerName || 'Guest';
    const destination = b.items?.[0]?.destinationName || 'Destination';

    // 1. Check-In / Trip Start
    if (b.travelStartDate) {
      events.push({
        id: `evt-start-${b.id}`,
        type: 'CHECK_IN',
        title: `Trip Check-in: ${b.bookingReference}`,
        description: `Arrival of ${custName} (${b.passengers?.length || b.items?.[0]?.totalPax || 2} Pax) in ${destination}`,
        bookingId: b.id,
        bookingReference: b.bookingReference,
        customerName: custName,
        destination,
        date: b.travelStartDate,
        status: new Date(b.travelStartDate) < new Date() ? 'COMPLETED' : 'UPCOMING',
        priority: b.status === 'CONFIRMED' ? 'NORMAL' : 'HIGH',
        assignedStaffName: b.assignedTeamMemberName
      });
    }

    // 2. Check-Out / Trip End
    if (b.travelEndDate) {
      events.push({
        id: `evt-end-${b.id}`,
        type: 'CHECK_OUT',
        title: `Trip Departure: ${b.bookingReference}`,
        description: `Departure / check-out of ${custName} from ${destination}`,
        bookingId: b.id,
        bookingReference: b.bookingReference,
        customerName: custName,
        destination,
        date: b.travelEndDate,
        status: new Date(b.travelEndDate) < new Date() ? 'COMPLETED' : 'UPCOMING',
        priority: 'NORMAL',
        assignedStaffName: b.assignedTeamMemberName
      });
    }

    // 3. Payment Cutoff Date
    if (b.paymentCutoffDate) {
      const fin = resolveAuthoritativeBookingFinancials(b);
      const isPast = new Date(b.paymentCutoffDate) < new Date();
      const isPaid = fin.paymentStatus === 'PAID';
      events.push({
        id: `evt-pay-${b.id}`,
        type: 'PAYMENT_CUTOFF',
        title: `Payment Cutoff: ${b.bookingReference}`,
        description: `Payment cutoff for ${b.bookingReference} (${fin.currency} ${fin.outstandingBalance > 0 ? fin.outstandingBalance : fin.revisedBookingAmount})`,
        bookingId: b.id,
        bookingReference: b.bookingReference,
        customerName: custName,
        destination,
        date: b.paymentCutoffDate,
        status: isPaid ? 'COMPLETED' : isPast ? 'OVERDUE' : 'DUE_SOON',
        priority: isPaid ? 'LOW' : isPast ? 'URGENT' : 'HIGH',
        assignedStaffName: b.assignedTeamMemberName
      });
    }

    // 4. Item-level service events (Flights, Hotels, Visas, Sightseeing)
    if (b.items) {
      b.items.forEach((item, idx) => {
        // Flight
        if (item.category?.toUpperCase() === 'FLIGHT' || item.serviceFlightDetails?.flightNumber) {
          events.push({
            id: `evt-flt-${b.id}-${idx}`,
            type: 'FLIGHT',
            title: `Flight: ${item.serviceFlightDetails?.airline || ''} ${item.serviceFlightDetails?.flightNumber || item.productName}`,
            description: `Flight for ${custName}: ${item.serviceFlightDetails?.departureAirport || 'DEP'} → ${item.serviceFlightDetails?.arrivalAirport || 'ARR'}`,
            bookingId: b.id,
            bookingReference: b.bookingReference,
            customerName: custName,
            destination: item.destinationName || destination,
            date: item.travelDate || b.travelStartDate,
            time: item.serviceFlightDetails?.departureTime,
            status: 'UPCOMING',
            priority: 'HIGH',
            assignedStaffName: b.assignedTeamMemberName
          });
        }

        // Visa Deadline
        if (item.category?.toUpperCase() === 'VISA' || item.serviceVisaDetails?.submissionDate) {
          const vDate = item.serviceVisaDetails?.appointmentDate || item.serviceVisaDetails?.submissionDate || item.travelDate;
          if (vDate) {
            events.push({
              id: `evt-vsa-${b.id}-${idx}`,
              type: 'VISA_DEADLINE',
              title: `Visa Appointment/Deadline: ${item.serviceVisaDetails?.country || destination}`,
              description: `Visa documentation for ${custName} (${item.serviceVisaDetails?.visaType || 'Tourist'})`,
              bookingId: b.id,
              bookingReference: b.bookingReference,
              customerName: custName,
              destination: item.destinationName || destination,
              date: vDate,
              status: item.serviceVisaDetails?.approvalStatus === 'APPROVED' ? 'COMPLETED' : 'DUE_SOON',
              priority: 'URGENT',
              assignedStaffName: b.assignedTeamMemberName
            });
          }
        }

        // Sightseeing / Transfer
        if (item.category?.toUpperCase() === 'TRANSFER' || item.category?.toUpperCase() === 'SIGHTSEEING') {
          events.push({
            id: `evt-act-${b.id}-${idx}`,
            type: item.category?.toUpperCase() === 'TRANSFER' ? 'TRANSFER' : 'SIGHTSEEING',
            title: `${item.category}: ${item.productName}`,
            description: `Service for ${custName} in ${item.city || destination}`,
            bookingId: b.id,
            bookingReference: b.bookingReference,
            customerName: custName,
            destination: item.destinationName || destination,
            date: item.travelDate || b.travelStartDate,
            time: item.serviceTime,
            status: item.supplierStatus === 'CONFIRMED_BY_SUPPLIER' ? 'COMPLETED' : 'UPCOMING',
            priority: 'NORMAL',
            assignedStaffName: b.assignedTeamMemberName
          });
        }
      });
    }
  });

  return events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}
