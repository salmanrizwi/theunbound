import type { AuditLog, Booking, CurrencyCode, User } from '../types';
import { CurrencyEngine } from './currencyEngine';
import { resolveAuthoritativeBookingFinancials } from './bookingManualDiscountEngine';

// ============================================================================
// B2B AGENT ACTIVITY & PERFORMANCE — AUTHORITATIVE DOMAIN ENGINE
// ============================================================================
// Shared pure calculation layer used by the Express backend API, live client
// presence evaluator, Admin CMS dashboard, and automated audit tests.
// Zero mock data. Zero silent fallbacks. Strict role & permission boundaries.
// ============================================================================

export type AgentActivityDateRangePreset = 'TODAY' | 'THIS_WEEK' | 'THIS_MONTH' | 'CUSTOM';
export type AgentActivityBookingDateBasis = 'CREATED_AT' | 'CONFIRMED_AT';
export type AgentPerformanceSortField = 'bookingCount' | 'bookingValue' | 'agentName' | 'agencyName' | 'lastBookingAt';
export type HistoricalAccuracyMode = 'HISTORICAL_VERIFIED' | 'PARTIAL_HISTORY' | 'CURRENT_SNAPSHOT_ONLY';

export interface DashboardAgentActivitySettings {
  // Presence Settings
  presenceEnabled: boolean;
  heartbeatIntervalSeconds: number;
  inactivityTimeoutMinutes: number;
  staleSessionExpiryMinutes: number;
  liveUserVisibilityRoles: string[];

  // Reporting Settings
  defaultDateRange: Exclude<AgentActivityDateRangePreset, 'CUSTOM'>;
  businessTimezone: string;
  bookingDateBasis: AgentActivityBookingDateBasis;
  includeCancelledBookings: boolean;
  showBookingValueColumn: boolean;
  metricVisibilityRoles: string[];

  // Dashboard Display Settings
  sectionEnabled: boolean;
  defaultExpanded: boolean;
  defaultColumnSpan: 'full' | 'half';

  // Audit metadata
  updatedAt?: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export const INTERNAL_ALLOWED_ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'OPS_MANAGER',
  'OPERATIONS_MANAGER',
  'TEAM_MEMBER',
  'DMC_STAFF',
  'ACCOUNT_MANAGER',
  'FINANCE'
] as const;

const INTERNAL_ROLE_SET = new Set<string>(INTERNAL_ALLOWED_ROLES);

export const DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS: DashboardAgentActivitySettings = {
  presenceEnabled: true,
  heartbeatIntervalSeconds: 30,
  inactivityTimeoutMinutes: 15,
  staleSessionExpiryMinutes: 3,
  liveUserVisibilityRoles: [...INTERNAL_ALLOWED_ROLES],

  defaultDateRange: 'THIS_MONTH',
  businessTimezone: 'Asia/Kolkata',
  bookingDateBasis: 'CREATED_AT',
  includeCancelledBookings: false,
  showBookingValueColumn: true,
  metricVisibilityRoles: [...INTERNAL_ALLOWED_ROLES],

  sectionEnabled: true,
  defaultExpanded: true,
  defaultColumnSpan: 'full'
};

export interface ResolvedAgentActivityDateRange {
  preset: AgentActivityDateRangePreset;
  timezone: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
  startDateStr: string;
  endDateStr: string;
  label: string;
  isValid: boolean;
  validationError?: string;
}

export interface B2BPresenceSessionRecord {
  sessionId: string;
  uid: string;
  status: 'ONLINE' | 'OFFLINE';
  agentName?: string;
  agencyId?: string;
  agencyName?: string;
  email?: string;
  deviceLabel?: string;
  browser?: string;
  os?: string;
  startedAt: string;
  lastHeartbeatAt: string;
  lastActivityAt: string;
  expiresAt: string;
  disconnectedAt?: string | null;
}

export interface LiveOnlineB2BAgent {
  uid: string;
  agentName: string;
  agencyName: string;
  email: string | null;
  activeSessionCount: number;
  devices: string[];
  lastActivityAt: string;
  lastHeartbeatAt: string;
  onlineSince: string;
  status: 'ONLINE' | 'IDLE_WARNING';
}

export interface RegisteredAgentsMetricResult {
  status: 'OK' | 'ERROR';
  count: number;
  approvedCount: number;
  pendingCount: number;
  rejectedCount: number;
  deactivatedCount: number;
  error?: string;
}

export interface ActiveAgentsMetricResult {
  status: 'OK' | 'ERROR';
  periodActiveCount: number;
  currentActiveCount: number;
  newlyActivatedInPeriodCount: number;
  historicalAccuracy: HistoricalAccuracyMode;
  accuracyNote: string;
  error?: string;
}

export interface AgentPerformanceRow {
  agentUid: string;
  agentName: string;
  agencyName: string;
  email: string | null;
  accountStatus: 'ACTIVE' | 'PENDING' | 'SUSPENDED' | 'DEACTIVATED' | 'REJECTED';
  totalBookings: number;
  confirmedBookings: number;
  pendingBookings: number;
  cancelledBookings: number;
  /** Strictly null when caller lacks finance permission or setting hides booking value */
  bookingValue: number | null;
  currency: CurrencyCode;
  lastBookingAt: string | null;
  lastBookingReference: string | null;
}

export interface AgentBookingSummaryItem {
  id: string;
  bookingReference: string;
  clientName: string;
  destination: string;
  status: string;
  createdAt: string;
  travelStartDate: string | null;
  /** Strictly null when caller lacks finance permission */
  bookingValue: number | null;
  currency: CurrencyCode;
  originalCurrency: CurrencyCode;
  originalAmount: number | null;
  paymentStatus: string | null;
}

export interface AgentBookingsMetricResult {
  status: 'OK' | 'ERROR';
  totalBookings: number;
  confirmedBookings: number;
  pendingBookings: number;
  cancelledBookings: number;
  agentsWithBookingsCount: number;
  totalB2BAgentsInScope: number;
  /** Strictly null when caller lacks finance permission */
  totalBookingValue: number | null;
  displayCurrency: CurrencyCode;
  bookingDateBasis: AgentActivityBookingDateBasis;
  includeCancelledBookings: boolean;
  rows: AgentPerformanceRow[];
  totalFilteredRows: number;
  page: number;
  pageSize: number;
  totalPages: number;
  error?: string;
}

export interface B2BAgentActivitySummaryResponse {
  generatedAt: string;
  dateRange: ResolvedAgentActivityDateRange;
  settings: DashboardAgentActivitySettings;
  permissions: {
    canViewLiveUsers: boolean;
    canViewMetrics: boolean;
    canViewFinancials: boolean;
    canViewAgentEmails: boolean;
    canEditSettings: boolean;
  };
  liveUsers: {
    status: 'OK' | 'DISABLED' | 'RESTRICTED' | 'ERROR';
    count: number;
    agents: LiveOnlineB2BAgent[];
    error?: string;
  };
  registeredAgents: RegisteredAgentsMetricResult;
  activeAgents: ActiveAgentsMetricResult;
  bookingsByAgent: AgentBookingsMetricResult;
}

// ============================================================================
// 1. SETTINGS VALIDATION & NORMALIZATION
// ============================================================================

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeRoleList(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const valid = raw
    .map((r) => String(r || '').trim().toUpperCase())
    .filter((r) => INTERNAL_ROLE_SET.has(r));
  // Master admin roles must always retain visibility
  const set = new Set<string>(['SUPER_ADMIN', 'ADMIN', ...valid]);
  return Array.from(set);
}

export function normalizeDashboardAgentActivitySettings(
  raw?: Partial<DashboardAgentActivitySettings> | Record<string, unknown> | null
): DashboardAgentActivitySettings {
  const src = (raw || {}) as Record<string, unknown>;
  const defaults = DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS;

  const defaultDateRangeRaw = String(src.defaultDateRange || defaults.defaultDateRange).toUpperCase();
  const defaultDateRange: DashboardAgentActivitySettings['defaultDateRange'] =
    defaultDateRangeRaw === 'TODAY' || defaultDateRangeRaw === 'THIS_WEEK' || defaultDateRangeRaw === 'THIS_MONTH'
      ? defaultDateRangeRaw
      : defaults.defaultDateRange;

  const bookingDateBasisRaw = String(src.bookingDateBasis || defaults.bookingDateBasis).toUpperCase();
  const bookingDateBasis: AgentActivityBookingDateBasis =
    bookingDateBasisRaw === 'CONFIRMED_AT' ? 'CONFIRMED_AT' : 'CREATED_AT';

  const tzCandidate = typeof src.businessTimezone === 'string' ? src.businessTimezone.trim() : defaults.businessTimezone;
  const businessTimezone = isValidIanaTimezone(tzCandidate) ? tzCandidate : defaults.businessTimezone;

  const defaultColumnSpan: 'full' | 'half' = src.defaultColumnSpan === 'half' ? 'half' : 'full';

  const heartbeatIntervalSeconds = clampInteger(src.heartbeatIntervalSeconds, defaults.heartbeatIntervalSeconds, 15, 300);
  // Stale session expiry must always exceed heartbeat interval (at least 1 minute)
  const minStaleMinutes = Math.max(1, Math.ceil((heartbeatIntervalSeconds * 2) / 60));
  const staleSessionExpiryMinutes = Math.max(
    minStaleMinutes,
    clampInteger(src.staleSessionExpiryMinutes, defaults.staleSessionExpiryMinutes, 1, 60)
  );

  return {
    presenceEnabled: typeof src.presenceEnabled === 'boolean' ? src.presenceEnabled : defaults.presenceEnabled,
    heartbeatIntervalSeconds,
    inactivityTimeoutMinutes: clampInteger(src.inactivityTimeoutMinutes, defaults.inactivityTimeoutMinutes, 2, 240),
    staleSessionExpiryMinutes,
    liveUserVisibilityRoles: sanitizeRoleList(src.liveUserVisibilityRoles, defaults.liveUserVisibilityRoles),

    defaultDateRange,
    businessTimezone,
    bookingDateBasis,
    includeCancelledBookings:
      typeof src.includeCancelledBookings === 'boolean'
        ? src.includeCancelledBookings
        : defaults.includeCancelledBookings,
    showBookingValueColumn:
      typeof src.showBookingValueColumn === 'boolean'
        ? src.showBookingValueColumn
        : defaults.showBookingValueColumn,
    metricVisibilityRoles: sanitizeRoleList(src.metricVisibilityRoles, defaults.metricVisibilityRoles),

    sectionEnabled: typeof src.sectionEnabled === 'boolean' ? src.sectionEnabled : defaults.sectionEnabled,
    defaultExpanded: typeof src.defaultExpanded === 'boolean' ? src.defaultExpanded : defaults.defaultExpanded,
    defaultColumnSpan,

    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : undefined,
    updatedByUid: typeof src.updatedByUid === 'string' ? src.updatedByUid : undefined,
    updatedByName: typeof src.updatedByName === 'string' ? src.updatedByName : undefined
  };
}

export function validateDashboardAgentActivitySettingsInput(
  payload: Record<string, unknown>
): { ok: true; settings: DashboardAgentActivitySettings } | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Settings payload must be a JSON object.' };
  }

  if (payload.businessTimezone !== undefined) {
    if (typeof payload.businessTimezone !== 'string' || !isValidIanaTimezone(payload.businessTimezone)) {
      return { ok: false, error: `Invalid business timezone "${String(payload.businessTimezone)}". Provide a valid IANA timezone (e.g. Asia/Kolkata, Europe/London, UTC).` };
    }
  }

  if (payload.heartbeatIntervalSeconds !== undefined) {
    const hb = Number(payload.heartbeatIntervalSeconds);
    if (!Number.isFinite(hb) || hb < 15 || hb > 300) {
      return { ok: false, error: 'Heartbeat interval must be between 15 and 300 seconds.' };
    }
  }

  if (payload.inactivityTimeoutMinutes !== undefined) {
    const idle = Number(payload.inactivityTimeoutMinutes);
    if (!Number.isFinite(idle) || idle < 2 || idle > 240) {
      return { ok: false, error: 'Inactivity timeout must be between 2 and 240 minutes.' };
    }
  }

  if (payload.staleSessionExpiryMinutes !== undefined) {
    const stale = Number(payload.staleSessionExpiryMinutes);
    if (!Number.isFinite(stale) || stale < 1 || stale > 60) {
      return { ok: false, error: 'Stale session expiry must be between 1 and 60 minutes.' };
    }
  }

  if (payload.defaultDateRange !== undefined) {
    const dr = String(payload.defaultDateRange).toUpperCase();
    if (!['TODAY', 'THIS_WEEK', 'THIS_MONTH'].includes(dr)) {
      return { ok: false, error: 'Default reporting interval must be TODAY, THIS_WEEK, or THIS_MONTH.' };
    }
  }

  if (payload.bookingDateBasis !== undefined) {
    const bdb = String(payload.bookingDateBasis).toUpperCase();
    if (!['CREATED_AT', 'CONFIRMED_AT'].includes(bdb)) {
      return { ok: false, error: 'Booking date basis must be CREATED_AT or CONFIRMED_AT.' };
    }
  }

  return { ok: true, settings: normalizeDashboardAgentActivitySettings(payload) };
}

// ============================================================================
// 2. TIMESTAMP COERCION & TIMEZONE-AWARE DATE RANGE CALCULATOR
// ============================================================================

export function parseTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    // Pure YYYY-MM-DD date string -> UTC noon to prevent timezone boundary drift
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const parsed = Date.parse(`${trimmed}T12:00:00.000Z`);
      return Number.isNaN(parsed) ? null : parsed;
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      try {
        const d = (obj.toDate as () => Date)();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null;
      } catch {
        return null;
      }
    }
    const secs =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (secs !== null && Number.isFinite(secs)) {
      return secs * 1000;
    }
  }
  return null;
}

function getZonedDateParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sun ... 6 = Sat
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23'
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
  };
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: weekdayMap[map.weekday] ?? 0
  };
}

/**
 * Computes the exact UTC epoch ms corresponding to a wall-clock date/time in `timeZone`.
 * Accurate across standard offsets and DST transitions.
 */
function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  // Two-pass fixed-point adjustment handles half-hour zones (IST +05:30) and DST transitions
  let guess = targetAsUtc;
  for (let i = 0; i < 2; i++) {
    const actual = getZonedDateParts(new Date(guess), timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0
    );
    const diff = targetAsUtc - actualAsUtc;
    guess += diff;
    if (diff === 0) break;
  }
  return guess + ms;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate()
  };
}

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseYmdString(raw?: string | null): { year: number; month: number; day: number } | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInCalendarMonth(year, month)) {
    return null;
  }
  return { year, month, day };
}

export function resolveAgentActivityDateRange(params: {
  preset: AgentActivityDateRangePreset;
  customStartDate?: string | null;
  customEndDate?: string | null;
  timezone?: string | null;
  now?: Date;
}): ResolvedAgentActivityDateRange {
  const tz = params.timezone && isValidIanaTimezone(params.timezone)
    ? params.timezone.trim()
    : DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS.businessTimezone;
  const now = params.now || new Date();
  const today = getZonedDateParts(now, tz);

  let startCal = { year: today.year, month: today.month, day: today.day };
  let endCal = { year: today.year, month: today.month, day: today.day };
  let label = 'Today';

  if (params.preset === 'TODAY') {
    label = `Today (${formatYmd(startCal.year, startCal.month, startCal.day)})`;
  } else if (params.preset === 'THIS_WEEK') {
    // Business week: Monday 00:00:00.000 through Sunday 23:59:59.999 in business TZ
    const offsetFromMonday = today.weekday === 0 ? 6 : today.weekday - 1;
    startCal = addCalendarDays(today.year, today.month, today.day, -offsetFromMonday);
    endCal = addCalendarDays(startCal.year, startCal.month, startCal.day, 6);
    label = `This Week (${formatYmd(startCal.year, startCal.month, startCal.day)} to ${formatYmd(endCal.year, endCal.month, endCal.day)})`;
  } else if (params.preset === 'THIS_MONTH') {
    startCal = { year: today.year, month: today.month, day: 1 };
    endCal = { year: today.year, month: today.month, day: daysInCalendarMonth(today.year, today.month) };
    label = `This Month (${formatYmd(startCal.year, startCal.month, startCal.day)} to ${formatYmd(endCal.year, endCal.month, endCal.day)})`;
  } else if (params.preset === 'CUSTOM') {
    const parsedStart = parseYmdString(params.customStartDate);
    const parsedEnd = parseYmdString(params.customEndDate);
    if (!parsedStart || !parsedEnd) {
      return {
        preset: 'CUSTOM',
        timezone: tz,
        startMs: 0,
        endMs: 0,
        startIso: '',
        endIso: '',
        startDateStr: params.customStartDate || '',
        endDateStr: params.customEndDate || '',
        label: 'Invalid Custom Date Range',
        isValid: false,
        validationError: 'Please provide both valid Start Date and End Date (YYYY-MM-DD).'
      };
    }
    startCal = parsedStart;
    endCal = parsedEnd;
    const startStr = formatYmd(startCal.year, startCal.month, startCal.day);
    const endStr = formatYmd(endCal.year, endCal.month, endCal.day);
    if (startStr > endStr) {
      return {
        preset: 'CUSTOM',
        timezone: tz,
        startMs: 0,
        endMs: 0,
        startIso: '',
        endIso: '',
        startDateStr: startStr,
        endDateStr: endStr,
        label: 'Invalid Custom Date Range',
        isValid: false,
        validationError: 'Start Date cannot be after End Date.'
      };
    }
    label = `Custom (${startStr} to ${endStr})`;
  }

  const startMs = zonedWallClockToUtcMs(startCal.year, startCal.month, startCal.day, 0, 0, 0, 0, tz);
  const endMs = zonedWallClockToUtcMs(endCal.year, endCal.month, endCal.day, 23, 59, 59, 999, tz);

  return {
    preset: params.preset,
    timezone: tz,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    startDateStr: formatYmd(startCal.year, startCal.month, startCal.day),
    endDateStr: formatYmd(endCal.year, endCal.month, endCal.day),
    label,
    isValid: true
  };
}

// ============================================================================
// 3. STRICT B2B AGENT CLASSIFICATION (ZERO ROLE LEAKAGE)
// ============================================================================

/**
 * Classifies whether a Firestore user document is strictly an individual B2B Agent account.
 * Excludes:
 * - Internal staff (ADMIN, SUPER_ADMIN, TEAM_MEMBER, DMC_STAFF, FINANCE, OPS_MANAGER, ACCOUNT_MANAGER)
 * - Direct Buyers / Public accounts
 * - Agency Owner accounts (distinct role `AGENCY_OWNER` in TheUnbound role model)
 * - Unconverted registration requests
 */
export function isStrictB2BAgentUser(user: User | Record<string, any> | null | undefined): boolean {
  if (!user || !user.id) return false;

  const roleUpper = String(user.role || '').trim().toUpperCase();
  const categoryUpper = String((user as any).category || '').trim().toUpperCase();
  const userTypeUpper = String((user as any).userType || '').trim().toUpperCase();

  // Strictly exclude internal staff, buyers, public users, and separate Agency Owner role
  if (
    INTERNAL_ROLE_SET.has(roleUpper) ||
    categoryUpper === 'INTERNAL' ||
    roleUpper === 'BUYER' ||
    roleUpper === 'PUBLIC' ||
    roleUpper === 'AGENCY_OWNER' ||
    userTypeUpper === 'BUYER' ||
    userTypeUpper === 'PUBLIC' ||
    (user as any).isRegistrationRequest === true ||
    (user as any).recordType === 'REGISTRATION_REQUEST'
  ) {
    return false;
  }

  return (
    roleUpper === 'B2B_AGENT' ||
    roleUpper === 'AGENT' ||
    (!roleUpper && userTypeUpper === 'B2B_AGENT')
  );
}

export function isUserDeleted(user: User | Record<string, any> | null | undefined): boolean {
  if (!user) return true;
  const statusUpper = String((user as any).status || '').trim().toUpperCase();
  return (user as any).isDeleted === true || statusUpper === 'DELETED';
}

export function resolveB2BAgentAccountStatus(
  user: User | Record<string, any>
): 'ACTIVE' | 'PENDING' | 'SUSPENDED' | 'DEACTIVATED' | 'REJECTED' {
  const statusUpper = String((user as any).status || '').trim().toUpperCase();
  const approvalUpper = String(user.approvalStatus || '').trim().toUpperCase();

  if (
    (user as any).isDeactivated === true ||
    (user as any).disabled === true ||
    (user as any).isActive === false ||
    statusUpper === 'DISABLED' ||
    statusUpper === 'INACTIVE' ||
    statusUpper === 'DEACTIVATED'
  ) {
    return 'DEACTIVATED';
  }
  if (statusUpper === 'SUSPENDED' || approvalUpper === 'SUSPENDED') {
    return 'SUSPENDED';
  }
  if (approvalUpper === 'REJECTED' || statusUpper === 'REJECTED') {
    return 'REJECTED';
  }
  if (approvalUpper === 'PENDING' || statusUpper === 'PENDING') {
    return 'PENDING';
  }
  // APPROVED or legacy approved without explicit approvalStatus
  return 'ACTIVE';
}

export function isB2BAgentCurrentlyActive(user: User | Record<string, any> | null | undefined): boolean {
  if (!isStrictB2BAgentUser(user)) return false;
  if (isUserDeleted(user)) return false;
  return resolveB2BAgentAccountStatus(user as User) === 'ACTIVE';
}

/**
 * Deduplicates B2B Agent user documents by UID (authoritative) and excludes deleted records.
 */
export function getDeduplicatedB2BAgents(rawUsers: Array<User | Record<string, any>>): User[] {
  const byUid = new Map<string, User>();
  for (const raw of rawUsers || []) {
    if (!raw || !raw.id) continue;
    const uid = String(raw.id).trim();
    if (!uid) continue;
    if (!isStrictB2BAgentUser(raw)) continue;
    if (isUserDeleted(raw)) continue;
    if (!byUid.has(uid)) {
      byUid.set(uid, raw as User);
    }
  }
  return Array.from(byUid.values());
}

// ============================================================================
// 4. REGISTERED & ACTIVE B2B AGENTS CALCULATIONS (WITH HISTORICAL HONESTY)
// ============================================================================

export function computeRegisteredB2BAgents(
  b2bAgents: User[],
  dateRange: ResolvedAgentActivityDateRange
): RegisteredAgentsMetricResult {
  let count = 0;
  let approvedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let deactivatedCount = 0;

  for (const agent of b2bAgents) {
    // Strictly use registration creation timestamp — never updatedAt
    const createdMs = parseTimestampMs(agent.createdAt || (agent as any).registeredAt);
    if (createdMs === null) continue;
    if (createdMs >= dateRange.startMs && createdMs <= dateRange.endMs) {
      count += 1;
      const status = resolveB2BAgentAccountStatus(agent);
      if (status === 'ACTIVE') approvedCount += 1;
      else if (status === 'PENDING') pendingCount += 1;
      else if (status === 'REJECTED') rejectedCount += 1;
      else deactivatedCount += 1;
    }
  }

  return {
    status: 'OK',
    count,
    approvedCount,
    pendingCount,
    rejectedCount,
    deactivatedCount
  };
}

/**
 * Evaluates Active B2B Agents with strict historical honesty.
 * Never fabricates historical active status when legacy records lack approval/deactivation history.
 */
export function computeActiveB2BAgents(params: {
  b2bAgents: User[];
  auditLogs?: AuditLog[];
  dateRange: ResolvedAgentActivityDateRange;
  nowMs?: number;
}): ActiveAgentsMetricResult {
  const { b2bAgents, auditLogs = [], dateRange, nowMs = Date.now() } = params;

  // Build per-user lifecycle event map from audit logs when present
  const approvalLogTimeByUid = new Map<string, number>();
  const deactivationLogTimeByUid = new Map<string, number>();

  for (const log of auditLogs) {
    if (!log) continue;
    const actionUpper = String(log.action || '').toUpperCase();
    const targetId = String((log as any).targetId || (log as any).entityId || (log as any).metadata?.targetUserId || '').trim();
    if (!targetId) continue;
    const ts = parseTimestampMs(log.timestamp);
    if (ts === null) continue;

    if (actionUpper.includes('USER_APPROVED') || actionUpper.includes('USER_REACTIVATED')) {
      const existing = approvalLogTimeByUid.get(targetId);
      if (existing === undefined || ts < existing) {
        approvalLogTimeByUid.set(targetId, ts);
      }
    } else if (
      actionUpper.includes('USER_DEACTIVATED') ||
      actionUpper.includes('USER_SUSPENDED') ||
      actionUpper.includes('USER_DELETED')
    ) {
      const existing = deactivationLogTimeByUid.get(targetId);
      if (existing === undefined || ts > existing) {
        deactivationLogTimeByUid.set(targetId, ts);
      }
    }
  }

  let currentActiveCount = 0;
  let periodActiveCount = 0;
  let newlyActivatedInPeriodCount = 0;
  let missingHistoricalTimestamps = 0;

  const rangeIncludesNow = nowMs >= dateRange.startMs && nowMs <= dateRange.endMs;

  for (const agent of b2bAgents) {
    const status = resolveB2BAgentAccountStatus(agent);
    if (status === 'ACTIVE') {
      currentActiveCount += 1;
    }

    // Pending or Rejected accounts were never Active
    if (status === 'PENDING' || status === 'REJECTED') {
      continue;
    }

    const createdMs = parseTimestampMs(agent.createdAt || (agent as any).registeredAt);
    const verifiedMs = parseTimestampMs(agent.verifiedAt) ?? approvalLogTimeByUid.get(agent.id) ?? null;
    const deactivatedMs = parseTimestampMs(agent.deactivatedAt) ?? deactivationLogTimeByUid.get(agent.id) ?? null;

    const effectiveActivationMs = verifiedMs ?? createdMs;

    if (effectiveActivationMs === null) {
      missingHistoricalTimestamps += 1;
      // Only include in period count when viewing the current period and account is currently active
      if (rangeIncludesNow && status === 'ACTIVE') {
        periodActiveCount += 1;
      }
      continue;
    }

    if (verifiedMs === null && (status === 'ACTIVE' || status === 'DEACTIVATED' || status === 'SUSPENDED')) {
      missingHistoricalTimestamps += 1;
    }

    if ((status === 'DEACTIVATED' || status === 'SUSPENDED') && deactivatedMs === null) {
      // Deactivated/suspended without a deactivation timestamp — cannot prove historical active window
      missingHistoricalTimestamps += 1;
      continue;
    }

    const wasActivatedByEndOfPeriod = effectiveActivationMs <= dateRange.endMs;
    const notDeactivatedBeforeStartOfPeriod =
      status === 'ACTIVE' || (deactivatedMs !== null && deactivatedMs >= dateRange.startMs);

    if (wasActivatedByEndOfPeriod && notDeactivatedBeforeStartOfPeriod) {
      periodActiveCount += 1;
    }

    if (effectiveActivationMs >= dateRange.startMs && effectiveActivationMs <= dateRange.endMs) {
      newlyActivatedInPeriodCount += 1;
    }
  }

  let historicalAccuracy: HistoricalAccuracyMode = 'HISTORICAL_VERIFIED';
  let accuracyNote = 'Derived from account activation and deactivation timestamps for the selected date range.';

  if (missingHistoricalTimestamps > 0) {
    if (rangeIncludesNow) {
      historicalAccuracy = 'PARTIAL_HISTORY';
      accuracyNote = `${currentActiveCount} currently active B2B Agent accounts (${missingHistoricalTimestamps} legacy account(s) without explicit approval timestamps use creation date).`;
    } else {
      historicalAccuracy = 'PARTIAL_HISTORY';
      accuracyNote = `Historical estimate based on available lifecycle timestamps; ${missingHistoricalTimestamps} legacy account(s) lack full historical status-change logs. Current active total: ${currentActiveCount}.`;
    }
  } else if (rangeIncludesNow) {
    accuracyNote = `Active B2B Agent accounts with Active status in this period (${newlyActivatedInPeriodCount} newly activated in range).`;
  }

  return {
    status: 'OK',
    periodActiveCount,
    currentActiveCount,
    newlyActivatedInPeriodCount,
    historicalAccuracy,
    accuracyNote
  };
}

// ============================================================================
// 5. LIVE USERS — REAL-TIME ONLINE B2B AGENT DEDUPLICATION
// ============================================================================

export function deduplicateLivePresenceSessions(params: {
  sessions: B2BPresenceSessionRecord[];
  b2bAgents: User[];
  settings: DashboardAgentActivitySettings;
  canViewAgentEmails: boolean;
  nowMs?: number;
}): LiveOnlineB2BAgent[] {
  const { sessions, b2bAgents, settings, canViewAgentEmails, nowMs = Date.now() } = params;
  if (!settings.presenceEnabled) return [];

  // Only CURRENTLY ACTIVE B2B Agents can appear as LIVE USERS
  const activeAgentByUid = new Map<string, User>();
  for (const agent of b2bAgents) {
    if (isB2BAgentCurrentlyActive(agent)) {
      activeAgentByUid.set(agent.id, agent);
    }
  }

  const staleThresholdMs = settings.staleSessionExpiryMinutes * 60_000;
  const inactivityThresholdMs = settings.inactivityTimeoutMinutes * 60_000;

  const grouped = new Map<
    string,
    {
      agent: User;
      sessionIds: Set<string>;
      devices: Set<string>;
      latestActivityMs: number;
      latestHeartbeatMs: number;
      earliestStartMs: number;
    }
  >();

  for (const session of sessions || []) {
    if (!session || !session.uid || !session.sessionId) continue;
    if (String(session.status || '').toUpperCase() !== 'ONLINE') continue;
    if (session.disconnectedAt) continue;

    const uid = String(session.uid).trim();
    const agent = activeAgentByUid.get(uid);
    // Rejects Admins, internal staff, Buyers, Agency Owners, suspended, deleted, pending accounts
    if (!agent) continue;

    const heartbeatMs = parseTimestampMs(session.lastHeartbeatAt);
    const activityMs = parseTimestampMs(session.lastActivityAt) ?? heartbeatMs;
    const expiresMs = parseTimestampMs(session.expiresAt);
    const startedMs = parseTimestampMs(session.startedAt) ?? heartbeatMs ?? nowMs;

    if (heartbeatMs === null || activityMs === null) continue;

    // Expire stale heartbeats (browser crash / abrupt network drop)
    if (nowMs - heartbeatMs > staleThresholdMs) continue;
    if (expiresMs !== null && nowMs > expiresMs) continue;

    // Expire idle/inactive sessions beyond configured inactivity threshold
    if (nowMs - activityMs > inactivityThresholdMs) continue;

    const deviceLabel = String(
      session.deviceLabel ||
        [session.browser, session.os].filter(Boolean).join(' · ') ||
        'Web Session'
    ).trim();

    const existing = grouped.get(uid);
    if (!existing) {
      grouped.set(uid, {
        agent,
        sessionIds: new Set([session.sessionId]),
        devices: new Set([deviceLabel]),
        latestActivityMs: activityMs,
        latestHeartbeatMs: heartbeatMs,
        earliestStartMs: startedMs
      });
    } else {
      existing.sessionIds.add(session.sessionId);
      existing.devices.add(deviceLabel);
      if (activityMs > existing.latestActivityMs) existing.latestActivityMs = activityMs;
      if (heartbeatMs > existing.latestHeartbeatMs) existing.latestHeartbeatMs = heartbeatMs;
      if (startedMs < existing.earliestStartMs) existing.earliestStartMs = startedMs;
    }
  }

  const idleWarningThresholdMs = Math.max(60_000, Math.round(inactivityThresholdMs * 0.7));

  return Array.from(grouped.entries())
    .map(([uid, entry]) => {
      const idleDuration = nowMs - entry.latestActivityMs;
      return {
        uid,
        agentName: entry.agent.name || entry.agent.email || 'B2B Agent',
        agencyName: entry.agent.agencyName || entry.agent.companyName || 'Independent Agency',
        email: canViewAgentEmails ? (entry.agent.email || null) : null,
        activeSessionCount: entry.sessionIds.size,
        devices: Array.from(entry.devices),
        lastActivityAt: new Date(entry.latestActivityMs).toISOString(),
        lastHeartbeatAt: new Date(entry.latestHeartbeatMs).toISOString(),
        onlineSince: new Date(entry.earliestStartMs).toISOString(),
        status: idleDuration >= idleWarningThresholdMs ? ('IDLE_WARNING' as const) : ('ONLINE' as const)
      };
    })
    .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
}

// ============================================================================
// 6. AUTHORITATIVE BOOKING-TO-AGENT ATTRIBUTION & AGGREGATION
// ============================================================================

export function isCancelledBookingStatus(status?: string | null): boolean {
  const s = String(status || '').trim().toUpperCase();
  return s === 'CANCELLED' || s === 'CANCELED';
}

export function isConfirmedBookingStatus(status?: string | null): boolean {
  const s = String(status || '').trim().toUpperCase();
  return s === 'CONFIRMED' || s === 'COMPLETED' || s === 'IN_PROGRESS' || s === 'PROCESSING';
}

/**
 * Resolves the authoritative B2B Agent UID for a booking record.
 * Strictly validates that the referenced UID belongs to a registered B2B Agent.
 * NEVER infers ownership from agency name, customer name, email text, or unrelated quote creator.
 */
export function resolveAuthoritativeBookingAgentUid(
  booking: Booking | Record<string, any>,
  b2bAgentByUid: Map<string, User>
): { agentUid: string; matchedField: string } | null {
  if (!booking) return null;

  const directAgentFields: Array<[string, unknown]> = [
    ['assignedAgentId', (booking as any).assignedAgentId],
    ['b2bAgentId', (booking as any).b2bAgentId],
    ['agentId', (booking as any).agentId],
    ['submittingAgentId', (booking as any).submittingAgentId]
  ];

  for (const [field, rawVal] of directAgentFields) {
    const candidate = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (candidate && b2bAgentByUid.has(candidate)) {
      return { agentUid: candidate, matchedField: field };
    }
  }

  // Fallback to submittedByUserId ONLY when that UID is an actual B2B Agent (never internal staff)
  const submittedByRole = String((booking as any).submittedByUserRole || '').trim().toUpperCase();
  const submittedByUid = typeof (booking as any).submittedByUserId === 'string'
    ? (booking as any).submittedByUserId.trim()
    : '';
  if (
    submittedByUid &&
    !INTERNAL_ROLE_SET.has(submittedByRole) &&
    b2bAgentByUid.has(submittedByUid)
  ) {
    return { agentUid: submittedByUid, matchedField: 'submittedByUserId' };
  }

  return null;
}

export function resolveBookingDateForReporting(
  booking: Booking | Record<string, any>,
  basis: AgentActivityBookingDateBasis
): number | null {
  if (!booking) return null;
  if (basis === 'CONFIRMED_AT') {
    const confirmedMs = parseTimestampMs((booking as any).confirmedAt);
    if (confirmedMs !== null) return confirmedMs;
    if (isConfirmedBookingStatus(booking.status)) {
      return parseTimestampMs((booking as any).statusUpdatedAt || booking.createdAt || booking.submittedAt);
    }
    return null;
  }
  // CREATED_AT (default): strictly creation / submission date — never travelStartDate
  return parseTimestampMs(booking.createdAt || booking.submittedAt);
}

/**
 * Extracts authoritative booking value from the committed booking financial snapshot.
 * Strictly uses `resolveAuthoritativeBookingFinancials(booking)` (never quotation totals
 * or internal supplier nett costs).
 */
export function resolveAuthoritativeBookingDisplayValue(
  booking: Booking,
  displayCurrency: CurrencyCode
): { amount: number; originalAmount: number; originalCurrency: CurrencyCode } {
  const snapshot = resolveAuthoritativeBookingFinancials(booking);
  const originalCurrency = (snapshot.currency || booking.currency || 'GBP') as CurrencyCode;
  const authoritativeAmount =
    typeof snapshot.revisedBookingAmount === 'number' && Number.isFinite(snapshot.revisedBookingAmount)
      ? snapshot.revisedBookingAmount
      : typeof snapshot.current_selling_price === 'number' && Number.isFinite(snapshot.current_selling_price)
        ? snapshot.current_selling_price
        : 0;
  const originalAmount = Math.max(0, authoritativeAmount);
  const converted =
    originalCurrency === displayCurrency
      ? originalAmount
      : CurrencyEngine.getInstance().convert(originalAmount, originalCurrency, displayCurrency);
  return {
    amount: Math.round((Number.isFinite(converted) ? converted : 0) * 100) / 100,
    originalAmount: Math.round(originalAmount * 100) / 100,
    originalCurrency
  };
}

export function computeBookingsByAgentMetrics(params: {
  bookings: Booking[];
  b2bAgents: User[];
  dateRange: ResolvedAgentActivityDateRange;
  settings: DashboardAgentActivitySettings;
  displayCurrency: CurrencyCode;
  canViewFinancials: boolean;
  canViewAgentEmails: boolean;
  search?: string;
  sortBy?: AgentPerformanceSortField;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): {
  metric: AgentBookingsMetricResult;
  bookingsByAgentUid: Map<string, AgentBookingSummaryItem[]>;
} {
  const {
    bookings: rawBookings,
    b2bAgents,
    dateRange,
    settings,
    displayCurrency,
    canViewFinancials,
    canViewAgentEmails,
    search = '',
    sortBy = 'bookingCount',
    sortDir = 'desc',
    page = 1,
    pageSize = 10
  } = params;

  const exposeFinancials = Boolean(canViewFinancials && settings.showBookingValueColumn);

  const b2bAgentByUid = new Map<string, User>();
  for (const agent of b2bAgents) {
    b2bAgentByUid.set(agent.id, agent);
  }

  // Deduplicate bookings strictly by booking.id and exclude deleted/archived records
  const uniqueBookings = new Map<string, Booking>();
  for (const b of rawBookings || []) {
    if (!b || !b.id) continue;
    if (b.isDeleted === true || b.isArchived === true) continue;
    if (!uniqueBookings.has(b.id)) {
      uniqueBookings.set(b.id, b);
    }
  }

  // Seed rows for all active B2B Agents in scope so 0-booking agents are accurately represented
  const statsByAgentUid = new Map<
    string,
    {
      agent: User;
      totalBookings: number;
      confirmedBookings: number;
      pendingBookings: number;
      cancelledBookings: number;
      bookingValue: number;
      lastBookingMs: number | null;
      lastBookingRef: string | null;
    }
  >();

  for (const agent of b2bAgents) {
    if (isB2BAgentCurrentlyActive(agent)) {
      statsByAgentUid.set(agent.id, {
        agent,
        totalBookings: 0,
        confirmedBookings: 0,
        pendingBookings: 0,
        cancelledBookings: 0,
        bookingValue: 0,
        lastBookingMs: null,
        lastBookingRef: null
      });
    }
  }

  const bookingsByAgentUid = new Map<string, AgentBookingSummaryItem[]>();

  let totalBookings = 0;
  let totalConfirmed = 0;
  let totalPending = 0;
  let totalCancelled = 0;
  let totalBookingValueSum = 0;

  for (const booking of uniqueBookings.values()) {
    const resolvedOwner = resolveAuthoritativeBookingAgentUid(booking, b2bAgentByUid);
    if (!resolvedOwner) continue;

    const reportingDateMs = resolveBookingDateForReporting(booking, settings.bookingDateBasis);
    if (reportingDateMs === null) continue;
    if (reportingDateMs < dateRange.startMs || reportingDateMs > dateRange.endMs) continue;

    const cancelled = isCancelledBookingStatus(booking.status);
    if (cancelled && !settings.includeCancelledBookings) {
      continue;
    }

    const agent = b2bAgentByUid.get(resolvedOwner.agentUid)!;
    let bucket = statsByAgentUid.get(agent.id);
    if (!bucket) {
      // Agent was later deactivated/suspended but has valid bookings in the reporting range
      bucket = {
        agent,
        totalBookings: 0,
        confirmedBookings: 0,
        pendingBookings: 0,
        cancelledBookings: 0,
        bookingValue: 0,
        lastBookingMs: null,
        lastBookingRef: null
      };
      statsByAgentUid.set(agent.id, bucket);
    }

    const confirmed = isConfirmedBookingStatus(booking.status);
    bucket.totalBookings += 1;
    totalBookings += 1;

    if (cancelled) {
      bucket.cancelledBookings += 1;
      totalCancelled += 1;
    } else if (confirmed) {
      bucket.confirmedBookings += 1;
      totalConfirmed += 1;
    } else {
      bucket.pendingBookings += 1;
      totalPending += 1;
    }

    let bookingValConverted: number | null = null;
    let originalAmount: number | null = null;
    let originalCurrency: CurrencyCode = (booking.currency || displayCurrency) as CurrencyCode;

    if (exposeFinancials) {
      const val = resolveAuthoritativeBookingDisplayValue(booking, displayCurrency);
      bookingValConverted = val.amount;
      originalAmount = val.originalAmount;
      originalCurrency = val.originalCurrency;
      bucket.bookingValue = Math.round((bucket.bookingValue + val.amount) * 100) / 100;
      totalBookingValueSum = Math.round((totalBookingValueSum + val.amount) * 100) / 100;
    }

    const ref = String(booking.bookingId || booking.bookingReference || booking.id);
    if (bucket.lastBookingMs === null || reportingDateMs > bucket.lastBookingMs) {
      bucket.lastBookingMs = reportingDateMs;
      bucket.lastBookingRef = ref;
    }

    const clientName = String(
      booking.customer?.leadTravelerName ||
        booking.customer?.name ||
        (booking as any).customerName ||
        'Guest'
    );
    const destination = String(
      booking.destination ||
        booking.items?.[0]?.destination ||
        booking.items?.[0]?.city ||
        'Multi-Destination'
    );

    const summaryItem: AgentBookingSummaryItem = {
      id: booking.id,
      bookingReference: ref,
      clientName,
      destination,
      status: String(booking.status || 'PENDING_CONFIRMATION'),
      createdAt: new Date(reportingDateMs).toISOString(),
      travelStartDate:
        booking.travelStartDate ||
        (booking.items?.[0] as any)?.date ||
        (booking.items?.[0] as any)?.startDate ||
        null,
      bookingValue: bookingValConverted,
      currency: displayCurrency,
      originalCurrency,
      originalAmount,
      paymentStatus: booking.paymentStatus || null
    };

    const list = bookingsByAgentUid.get(agent.id) || [];
    list.push(summaryItem);
    bookingsByAgentUid.set(agent.id, list);
  }

  // Sort each agent's drilldown bookings newest first
  for (const list of bookingsByAgentUid.values()) {
    list.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  let allRows: AgentPerformanceRow[] = Array.from(statsByAgentUid.values()).map((entry) => ({
    agentUid: entry.agent.id,
    agentName: entry.agent.name || entry.agent.email || 'B2B Agent',
    agencyName: entry.agent.agencyName || entry.agent.companyName || 'Independent Agency',
    email: canViewAgentEmails ? (entry.agent.email || null) : null,
    accountStatus: resolveB2BAgentAccountStatus(entry.agent),
    totalBookings: entry.totalBookings,
    confirmedBookings: entry.confirmedBookings,
    pendingBookings: entry.pendingBookings,
    cancelledBookings: entry.cancelledBookings,
    bookingValue: exposeFinancials ? entry.bookingValue : null,
    currency: displayCurrency,
    lastBookingAt: entry.lastBookingMs !== null ? new Date(entry.lastBookingMs).toISOString() : null,
    lastBookingReference: entry.lastBookingRef
  }));

  const agentsWithBookingsCount = allRows.filter((r) => r.totalBookings > 0).length;
  const totalB2BAgentsInScope = allRows.length;

  // Search filter by Agent Name, Agency Name, or (when permitted) Email
  const query = search.trim().toLowerCase();
  if (query) {
    allRows = allRows.filter(
      (r) =>
        r.agentName.toLowerCase().includes(query) ||
        r.agencyName.toLowerCase().includes(query) ||
        (r.email ? r.email.toLowerCase().includes(query) : false)
    );
  }

  // Sort rows deterministically
  const dir = sortDir === 'asc' ? 1 : -1;
  allRows.sort((a, b) => {
    let cmp = 0;
    if (sortBy === 'bookingCount') {
      cmp = a.totalBookings - b.totalBookings;
      if (cmp === 0 && exposeFinancials) {
        cmp = (a.bookingValue ?? 0) - (b.bookingValue ?? 0);
      }
      if (cmp === 0) cmp = b.agentName.localeCompare(a.agentName); // tie-breaker A->Z when desc
    } else if (sortBy === 'bookingValue') {
      cmp = (a.bookingValue ?? -1) - (b.bookingValue ?? -1);
      if (cmp === 0) cmp = a.totalBookings - b.totalBookings;
    } else if (sortBy === 'agentName') {
      cmp = a.agentName.localeCompare(b.agentName);
    } else if (sortBy === 'agencyName') {
      cmp = a.agencyName.localeCompare(b.agencyName);
    } else if (sortBy === 'lastBookingAt') {
      const aMs = a.lastBookingAt ? Date.parse(a.lastBookingAt) : 0;
      const bMs = b.lastBookingAt ? Date.parse(b.lastBookingAt) : 0;
      cmp = aMs - bMs;
    }
    return cmp * dir;
  });

  const safePageSize = Math.max(1, Math.min(100, Math.floor(pageSize)));
  const totalFilteredRows = allRows.length;
  const totalPages = Math.max(1, Math.ceil(totalFilteredRows / safePageSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(page)));
  const startIdx = (safePage - 1) * safePageSize;
  const pagedRows = allRows.slice(startIdx, startIdx + safePageSize);

  return {
    metric: {
      status: 'OK',
      totalBookings,
      confirmedBookings: totalConfirmed,
      pendingBookings: totalPending,
      cancelledBookings: totalCancelled,
      agentsWithBookingsCount,
      totalB2BAgentsInScope,
      totalBookingValue: exposeFinancials ? totalBookingValueSum : null,
      displayCurrency,
      bookingDateBasis: settings.bookingDateBasis,
      includeCancelledBookings: settings.includeCancelledBookings,
      rows: pagedRows,
      totalFilteredRows,
      page: safePage,
      pageSize: safePageSize,
      totalPages
    },
    bookingsByAgentUid
  };
}
