import { Router, type Request, type Response } from 'express';
import type { AuditLog, Booking, CurrencyCode, User } from '../src/types';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';
import { fromFirestoreDocument, toFirestoreFields } from './marginGovernanceService';
import {
  computeActiveB2BAgents,
  computeBookingsByAgentMetrics,
  computeRegisteredB2BAgents,
  deduplicateLivePresenceSessions,
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  getDeduplicatedB2BAgents,
  INTERNAL_ALLOWED_ROLES,
  isB2BAgentCurrentlyActive,
  normalizeDashboardAgentActivitySettings,
  resolveAgentActivityDateRange,
  validateDashboardAgentActivitySettingsInput,
  type AgentActivityDateRangePreset,
  type AgentPerformanceSortField,
  type B2BPresenceSessionRecord,
  type DashboardAgentActivitySettings
} from '../src/services/b2bAgentActivityEngine';

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

const INTERNAL_STAFF_ROLE_SET = new Set<string>(INTERNAL_ALLOWED_ROLES);

const SETTINGS_DOC_PATH = 'system_settings/dashboard_agent_activity';
const PRESENCE_COLLECTION = 'b2b_agent_presence_sessions';

const VALID_CURRENCIES = new Set<string>([
  'GBP',
  'EUR',
  'USD',
  'CHF',
  'INR',
  'AED',
  'SGD',
  'AUD',
  'CAD',
  'JPY',
  'THB',
  'TRY',
  'ZAR',
  'NZD',
  'SAR',
  'QAR',
  'MYR',
  'IDR',
  'VND',
  'HKD',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'MXN',
  'BRL'
]);

interface VerifiedCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  idToken: string;
  userDoc: Record<string, any> | null;
  isInternal: boolean;
  isAdmin: boolean;
  canViewFinancials: boolean;
  canViewAgentEmails: boolean;
  canEditSettings: boolean;
}

type CallerAuthResult =
  | { ok: true; caller: VerifiedCaller }
  | { ok: false; status: number; error: string };

async function fetchFirestoreDocument(
  docPath: string,
  idToken: string
): Promise<{ ok: true; exists: boolean; data: Record<string, any> | null } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`${getServerFirestoreBaseUrl()}/${docPath}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(7000)
    });
    if (res.status === 404) {
      return { ok: true, exists: false, data: null };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        error: `Firestore read failed for ${docPath} (HTTP ${res.status})${text ? `: ${text.slice(0, 180)}` : ''}`
      };
    }
    const json = await res.json();
    return { ok: true, exists: true, data: fromFirestoreDocument(json) };
  } catch (err: any) {
    return { ok: false, status: 503, error: err?.message || `Failed to read ${docPath}` };
  }
}

async function fetchFirestoreCollectionAll(
  collectionName: string,
  idToken: string,
  maxDocs = 4000
): Promise<Array<Record<string, any>>> {
  const results: Array<Record<string, any>> = [];
  let pageToken: string | undefined;
  const baseUrl = getServerFirestoreBaseUrl();

  while (results.length < maxDocs) {
    const pageSize = Math.min(300, maxDocs - results.length);
    const qs = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) qs.set('pageToken', pageToken);

    const res = await fetch(`${baseUrl}/${encodeURIComponent(collectionName)}?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(10000)
    });

    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore collection read failed for "${collectionName}" (HTTP ${res.status}): ${text.slice(0, 180)}`);
    }

    const payload = await res.json();
    const docs = Array.isArray(payload.documents) ? payload.documents : [];
    for (const rawDoc of docs) {
      const parsed = fromFirestoreDocument(rawDoc);
      if (parsed && parsed.id) {
        results.push(parsed);
      }
    }

    if (!payload.nextPageToken || docs.length === 0) break;
    pageToken = payload.nextPageToken;
  }

  return results;
}

async function patchFirestoreDocument(
  docPath: string,
  data: Record<string, any>,
  idToken: string,
  updateMaskFields?: string[]
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  try {
    const fields = toFirestoreFields(data);
    let url = `${getServerFirestoreBaseUrl()}/${docPath}`;
    if (updateMaskFields && updateMaskFields.length > 0) {
      const params = new URLSearchParams();
      for (const f of updateMaskFields) {
        params.append('updateMask.fieldPaths', f);
      }
      url = `${url}?${params.toString()}`;
    }

    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(7000)
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        error: `Firestore write failed for ${docPath} (HTTP ${res.status}): ${text.slice(0, 200)}`
      };
    }

    return { ok: true };
  } catch (err: any) {
    return { ok: false, status: 503, error: err?.message || `Failed to write ${docPath}` };
  }
}

async function verifyCaller(req: Request, allowBodyTokenForBeacon = false): Promise<CallerAuthResult> {
  let idToken = '';
  const bearer = extractBearerToken(req);
  if (bearer.ok) {
    idToken = bearer.idToken;
  } else if (allowBodyTokenForBeacon && typeof req.body?.idToken === 'string' && req.body.idToken.trim()) {
    idToken = req.body.idToken.trim();
  } else {
    return { ok: false, status: 401, error: bearer.ok === false ? bearer.error : 'Missing authentication token.' };
  }

  const verified = await verifyServerFirebaseIdToken(idToken);
  if (verified.ok === false) {
    return verified;
  }

  const { uid, email, displayName } = verified.token;
  const emailLower = (email || '').trim().toLowerCase();
  const profileResult = await fetchFirestoreDocument(`users/${encodeURIComponent(uid)}`, idToken);
  const userDoc = profileResult.ok && profileResult.exists ? profileResult.data : null;

  const isMasterEmail = MASTER_ADMIN_EMAILS.has(emailLower);
  const resolvedRole = String(
    userDoc?.role ||
      userDoc?.userType ||
      (isMasterEmail ? 'SUPER_ADMIN' : 'B2B_AGENT')
  ).trim().toUpperCase();

  const isAdmin = isMasterEmail || resolvedRole === 'SUPER_ADMIN' || resolvedRole === 'ADMIN';
  const isInternal = isAdmin || INTERNAL_STAFF_ROLE_SET.has(resolvedRole);

  const canViewFinancials =
    isAdmin ||
    resolvedRole === 'FINANCE' ||
    userDoc?.permissions?.canAccessFinancials === true ||
    userDoc?.permissions?.cmsFinance?.enabled === true;

  const canViewAgentEmails =
    isInternal &&
    (isAdmin ||
      resolvedRole === 'ACCOUNT_MANAGER' ||
      resolvedRole === 'TEAM_MEMBER' ||
      resolvedRole === 'DMC_STAFF' ||
      resolvedRole === 'OPS_MANAGER' ||
      resolvedRole === 'OPERATIONS_MANAGER' ||
      resolvedRole === 'FINANCE' ||
      userDoc?.permissions?.canManageUsers === true);

  const canEditSettings =
    isAdmin ||
    userDoc?.permissions?.cmsSystem?.enabled === true;

  return {
    ok: true,
    caller: {
      uid,
      email: emailLower || String(userDoc?.email || '').trim().toLowerCase(),
      name: String(userDoc?.name || userDoc?.displayName || displayName || email || 'User'),
      role: resolvedRole,
      idToken,
      userDoc,
      isInternal,
      isAdmin,
      canViewFinancials,
      canViewAgentEmails,
      canEditSettings
    }
  };
}

async function loadSettingsFromFirestore(idToken: string): Promise<DashboardAgentActivitySettings> {
  const res = await fetchFirestoreDocument(SETTINGS_DOC_PATH, idToken);
  if (!res.ok || !res.exists || !res.data) {
    return { ...DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS };
  }
  return normalizeDashboardAgentActivitySettings(res.data);
}

function sanitizePresenceDocId(uid: string, rawSessionId: unknown): string {
  const cleanedTab = String(rawSessionId || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48) || 'default';
  const cleanedUid = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  // Deterministic UID-prefixed ID guarantees strict ownership isolation per authenticated UID
  return `${cleanedUid}__${cleanedTab}`;
}

function sanitizeShortString(value: unknown, maxLen = 96): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

// ============================================================================
// 1. REAL-TIME PRESENCE ROUTER (/api/presence)
// ============================================================================

export function createPresenceRouter(): Router {
  const router = Router();

  /**
   * POST /api/presence/heartbeat
   * Authenticated B2B Agent heartbeat. Validates eligibility server-side against
   * /users/{uid} and stamps server UTC timestamps (never trusts client UIDs or future clocks).
   */
  router.post('/heartbeat', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, false);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      const { caller } = authResult;
      const settings = await loadSettingsFromFirestore(caller.idToken);

      if (!settings.presenceEnabled) {
        return res.json({
          ok: true,
          tracked: false,
          reason: 'PRESENCE_DISABLED',
          heartbeatIntervalSeconds: settings.heartbeatIntervalSeconds
        });
      }

      // Strictly verify caller is an ACTIVE individual B2B Agent (never internal staff, buyers, suspended, deleted, pending)
      const profileWithId: Record<string, any> | null = caller.userDoc ? { ...caller.userDoc, id: caller.uid } : null;
      if (!profileWithId || !isB2BAgentCurrentlyActive(profileWithId)) {
        return res.json({
          ok: true,
          tracked: false,
          reason: 'NOT_ELIGIBLE_B2B_AGENT',
          heartbeatIntervalSeconds: settings.heartbeatIntervalSeconds
        });
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresIso = new Date(nowMs + settings.staleSessionExpiryMinutes * 60_000).toISOString();

      // Clamp client-reported lastActivityAt so it cannot exceed server clock or predate 24h ago
      const clientActivityMs = typeof req.body?.lastActivityAt === 'string' ? Date.parse(req.body.lastActivityAt) : NaN;
      const safeActivityMs =
        Number.isFinite(clientActivityMs) && clientActivityMs <= nowMs && clientActivityMs >= nowMs - 24 * 60 * 60_000
          ? clientActivityMs
          : nowMs;
      const safeActivityIso = new Date(safeActivityMs).toISOString();

      const clientStartedMs = typeof req.body?.startedAt === 'string' ? Date.parse(req.body.startedAt) : NaN;
      const safeStartedIso =
        Number.isFinite(clientStartedMs) && clientStartedMs <= nowMs && clientStartedMs >= nowMs - 30 * 24 * 60 * 60_000
          ? new Date(clientStartedMs).toISOString()
          : nowIso;

      const docId = sanitizePresenceDocId(caller.uid, req.body?.sessionId);
      const browser = sanitizeShortString(req.body?.browser, 48) || 'Browser';
      const os = sanitizeShortString(req.body?.os, 48) || 'Device';
      const deviceLabel = sanitizeShortString(req.body?.deviceLabel, 96) || `${browser} · ${os}`;

      // Zero sensitive tokens or credentials stored
      const presenceDoc: Record<string, any> = {
        id: docId,
        sessionId: docId,
        uid: caller.uid,
        status: 'ONLINE',
        agentName: sanitizeShortString(profileWithId.name || caller.name, 120) || 'B2B Agent',
        agencyId: sanitizeShortString(profileWithId.companyId || profileWithId.agencyId || '', 96),
        agencyName: sanitizeShortString(profileWithId.agencyName || profileWithId.companyName || 'Independent Agency', 140),
        email: sanitizeShortString(profileWithId.email || caller.email, 160),
        deviceLabel,
        browser,
        os,
        startedAt: safeStartedIso,
        lastHeartbeatAt: nowIso,
        lastActivityAt: safeActivityIso,
        expiresAt: expiresIso,
        disconnectedAt: null
      };

      const writeRes = await patchFirestoreDocument(
        `${PRESENCE_COLLECTION}/${encodeURIComponent(docId)}`,
        presenceDoc,
        caller.idToken
      );

      if (writeRes.ok === false) {
        return res.status(writeRes.status).json({ error: writeRes.error });
      }

      return res.json({
        ok: true,
        tracked: true,
        sessionId: docId,
        serverTime: nowIso,
        expiresAt: expiresIso,
        heartbeatIntervalSeconds: settings.heartbeatIntervalSeconds,
        inactivityTimeoutMinutes: settings.inactivityTimeoutMinutes,
        staleSessionExpiryMinutes: settings.staleSessionExpiryMinutes
      });
    } catch (err: any) {
      console.error('[PRESENCE] Heartbeat error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to record presence heartbeat.' });
    }
  });

  /**
   * POST /api/presence/disconnect
   * Immediately marks the authenticated user's session OFFLINE on logout or browser close.
   */
  router.post('/disconnect', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, true);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      const { caller } = authResult;
      const docId = sanitizePresenceDocId(caller.uid, req.body?.sessionId);
      const nowIso = new Date().toISOString();

      const writeRes = await patchFirestoreDocument(
        `${PRESENCE_COLLECTION}/${encodeURIComponent(docId)}`,
        {
          id: docId,
          sessionId: docId,
          uid: caller.uid,
          status: 'OFFLINE',
          lastHeartbeatAt: nowIso,
          expiresAt: nowIso,
          disconnectedAt: nowIso
        },
        caller.idToken,
        ['id', 'sessionId', 'uid', 'status', 'lastHeartbeatAt', 'expiresAt', 'disconnectedAt']
      );

      if (writeRes.ok === false) {
        return res.status(writeRes.status).json({ error: writeRes.error });
      }

      return res.json({ ok: true, disconnected: true, sessionId: docId });
    } catch (err: any) {
      console.error('[PRESENCE] Disconnect error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to mark session offline.' });
    }
  });

  return router;
}

// ============================================================================
// 2. ADMIN B2B AGENT ACTIVITY & PERFORMANCE ROUTER (/api/admin/agent-activity)
// ============================================================================

export function createAdminB2BAgentActivityRouter(): Router {
  const router = Router();

  /**
   * GET /api/admin/agent-activity/settings
   */
  router.get('/settings', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, false);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      if (!authResult.caller.isInternal) {
        return res.status(403).json({ error: 'Forbidden: Internal Admin CMS access required.' });
      }

      const settings = await loadSettingsFromFirestore(authResult.caller.idToken);
      return res.json({
        settings,
        canEditSettings: authResult.caller.canEditSettings
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load Dashboard & Agent Activity settings.' });
    }
  });

  /**
   * PUT /api/admin/agent-activity/settings
   * Validates and persists Dashboard & Agent Activity settings to Firestore + audit_logs.
   */
  router.put('/settings', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, false);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      const { caller } = authResult;
      if (!caller.isInternal || !caller.canEditSettings) {
        return res.status(403).json({
          error: 'Forbidden: Only authorized Admin CMS System administrators can modify Dashboard & Agent Activity settings.'
        });
      }

      const validated = validateDashboardAgentActivitySettingsInput(req.body || {});
      if (validated.ok === false) {
        return res.status(400).json({ error: validated.error });
      }

      const nowIso = new Date().toISOString();
      const toSave: DashboardAgentActivitySettings = {
        ...validated.settings,
        updatedAt: nowIso,
        updatedByUid: caller.uid,
        updatedByName: caller.name
      };

      const writeRes = await patchFirestoreDocument(SETTINGS_DOC_PATH, toSave as Record<string, any>, caller.idToken);
      if (writeRes.ok === false) {
        return res.status(writeRes.status).json({ error: writeRes.error });
      }

      // Append structured audit log entry (non-blocking if audit write encounters transient error)
      const auditId = `audit_agent_act_cfg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await patchFirestoreDocument(
        `audit_logs/${encodeURIComponent(auditId)}`,
        {
          id: auditId,
          timestamp: nowIso,
          action: 'DASHBOARD_AGENT_ACTIVITY_SETTINGS_UPDATED',
          userId: caller.uid,
          userName: caller.name,
          userRole: caller.role,
          targetId: 'dashboard_agent_activity',
          details: `Updated Dashboard & Agent Activity settings (presence=${toSave.presenceEnabled}, heartbeat=${toSave.heartbeatIntervalSeconds}s, inactivity=${toSave.inactivityTimeoutMinutes}m, stale=${toSave.staleSessionExpiryMinutes}m, tz=${toSave.businessTimezone}, defaultRange=${toSave.defaultDateRange}, bookingBasis=${toSave.bookingDateBasis}, includeCancelled=${toSave.includeCancelledBookings}).`
        },
        caller.idToken
      ).catch(() => {});

      return res.json({
        ok: true,
        settings: toSave
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save Dashboard & Agent Activity settings.' });
    }
  });

  /**
   * GET /api/admin/agent-activity/summary
   * Server-side aggregated B2B Agent Activity & Performance metrics with per-metric error isolation,
   * role/financial permission enforcement, search, sorting, and pagination.
   */
  router.get('/summary', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, false);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      const { caller } = authResult;
      if (!caller.isInternal) {
        return res.status(403).json({ error: 'Forbidden: B2B Agent Activity analytics are restricted to internal staff.' });
      }

      const settings = await loadSettingsFromFirestore(caller.idToken);
      const canViewLiveUsers =
        caller.isAdmin || settings.liveUserVisibilityRoles.includes(caller.role);
      const canViewMetrics =
        caller.isAdmin || settings.metricVisibilityRoles.includes(caller.role);

      if (!canViewMetrics && !canViewLiveUsers) {
        return res.status(403).json({
          error: 'Forbidden: Your role does not have permission to view B2B Agent Activity metrics.'
        });
      }

      const rawRange = String(req.query.range || settings.defaultDateRange).toUpperCase();
      const preset: AgentActivityDateRangePreset =
        rawRange === 'TODAY' || rawRange === 'THIS_WEEK' || rawRange === 'THIS_MONTH' || rawRange === 'CUSTOM'
          ? rawRange
          : settings.defaultDateRange;

      const customStartDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
      const customEndDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;

      const dateRange = resolveAgentActivityDateRange({
        preset,
        customStartDate,
        customEndDate,
        timezone: settings.businessTimezone
      });

      if (!dateRange.isValid) {
        return res.status(400).json({ error: dateRange.validationError || 'Invalid date range.' });
      }

      const rawCurrency = String(req.query.displayCurrency || 'GBP').toUpperCase() as CurrencyCode;
      const displayCurrency: CurrencyCode = VALID_CURRENCIES.has(rawCurrency) ? rawCurrency : 'GBP';
      const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : '';
      const rawSortBy = String(req.query.sortBy || 'bookingCount');
      const sortBy: AgentPerformanceSortField =
        rawSortBy === 'bookingCount' ||
        rawSortBy === 'bookingValue' ||
        rawSortBy === 'agentName' ||
        rawSortBy === 'agencyName' ||
        rawSortBy === 'lastBookingAt'
          ? rawSortBy
          : 'bookingCount';
      const sortDir: 'asc' | 'desc' = String(req.query.sortDir || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
      const page = Math.max(1, Number(req.query.page || 1) || 1);
      const pageSize = Math.max(1, Math.min(50, Number(req.query.pageSize || 10) || 10));

      // Fetch authoritative collections independently so a failure in one never breaks the others
      const [usersRes, bookingsRes, presenceRes, auditLogsRes] = await Promise.allSettled([
        fetchFirestoreCollectionAll('users', caller.idToken, 4000),
        canViewMetrics ? fetchFirestoreCollectionAll('bookings', caller.idToken, 4000) : Promise.resolve([]),
        canViewLiveUsers && settings.presenceEnabled
          ? fetchFirestoreCollectionAll(PRESENCE_COLLECTION, caller.idToken, 1000)
          : Promise.resolve([]),
        canViewMetrics ? fetchFirestoreCollectionAll('audit_logs', caller.idToken, 1500) : Promise.resolve([])
      ]);

      const usersOk = usersRes.status === 'fulfilled';
      const b2bAgents = usersOk ? getDeduplicatedB2BAgents(usersRes.value as User[]) : [];
      const usersErrMsg = usersRes.status === 'rejected'
        ? (usersRes.reason?.message || 'Unable to read users collection.')
        : undefined;

      // 1. LIVE USERS (NEVER affected by date selector)
      let liveUsersBlock: {
        status: 'OK' | 'DISABLED' | 'RESTRICTED' | 'ERROR';
        count: number;
        agents: ReturnType<typeof deduplicateLivePresenceSessions>;
        error?: string;
      };

      if (!canViewLiveUsers) {
        liveUsersBlock = { status: 'RESTRICTED', count: 0, agents: [] };
      } else if (!settings.presenceEnabled) {
        liveUsersBlock = { status: 'DISABLED', count: 0, agents: [] };
      } else if (!usersOk) {
        liveUsersBlock = { status: 'ERROR', count: 0, agents: [], error: usersErrMsg };
      } else if (presenceRes.status === 'rejected') {
        liveUsersBlock = {
          status: 'ERROR',
          count: 0,
          agents: [],
          error: presenceRes.reason?.message || 'Unable to query real-time presence sessions.'
        };
      } else {
        const liveAgents = deduplicateLivePresenceSessions({
          sessions: presenceRes.value as unknown as B2BPresenceSessionRecord[],
          b2bAgents,
          settings,
          canViewAgentEmails: caller.canViewAgentEmails
        });
        liveUsersBlock = {
          status: 'OK',
          count: liveAgents.length,
          agents: liveAgents
        };
      }

      // 2. REGISTERED B2B AGENTS
      const registeredAgents = !canViewMetrics
        ? { status: 'ERROR' as const, count: 0, approvedCount: 0, pendingCount: 0, rejectedCount: 0, deactivatedCount: 0, error: 'Restricted by role permissions.' }
        : !usersOk
          ? { status: 'ERROR' as const, count: 0, approvedCount: 0, pendingCount: 0, rejectedCount: 0, deactivatedCount: 0, error: usersErrMsg }
          : computeRegisteredB2BAgents(b2bAgents, dateRange);

      // 3. ACTIVE B2B AGENTS
      const auditLogs = auditLogsRes.status === 'fulfilled' ? (auditLogsRes.value as AuditLog[]) : [];
      const activeAgents = !canViewMetrics
        ? {
            status: 'ERROR' as const,
            periodActiveCount: 0,
            currentActiveCount: 0,
            newlyActivatedInPeriodCount: 0,
            historicalAccuracy: 'CURRENT_SNAPSHOT_ONLY' as const,
            accuracyNote: 'Restricted by role permissions.',
            error: 'Restricted by role permissions.'
          }
        : !usersOk
          ? {
              status: 'ERROR' as const,
              periodActiveCount: 0,
              currentActiveCount: 0,
              newlyActivatedInPeriodCount: 0,
              historicalAccuracy: 'CURRENT_SNAPSHOT_ONLY' as const,
              accuracyNote: 'Unable to load user records.',
              error: usersErrMsg
            }
          : computeActiveB2BAgents({
              b2bAgents,
              auditLogs,
              dateRange
            });

      // 4. BOOKINGS BY AGENT (Server-side aggregated, permission-gated financials, paginated)
      let bookingsByAgent;
      if (!canViewMetrics) {
        bookingsByAgent = {
          status: 'ERROR' as const,
          totalBookings: 0,
          confirmedBookings: 0,
          pendingBookings: 0,
          cancelledBookings: 0,
          agentsWithBookingsCount: 0,
          totalB2BAgentsInScope: 0,
          totalBookingValue: null,
          displayCurrency,
          bookingDateBasis: settings.bookingDateBasis,
          includeCancelledBookings: settings.includeCancelledBookings,
          rows: [],
          totalFilteredRows: 0,
          page: 1,
          pageSize,
          totalPages: 1,
          error: 'Restricted by role permissions.'
        };
      } else if (!usersOk || bookingsRes.status === 'rejected') {
        const errMessage = !usersOk
          ? usersErrMsg
          : bookingsRes.status === 'rejected'
            ? (bookingsRes.reason?.message || 'Unable to query bookings collection.')
            : 'Unable to load booking performance.';
        bookingsByAgent = {
          status: 'ERROR' as const,
          totalBookings: 0,
          confirmedBookings: 0,
          pendingBookings: 0,
          cancelledBookings: 0,
          agentsWithBookingsCount: 0,
          totalB2BAgentsInScope: 0,
          totalBookingValue: null,
          displayCurrency,
          bookingDateBasis: settings.bookingDateBasis,
          includeCancelledBookings: settings.includeCancelledBookings,
          rows: [],
          totalFilteredRows: 0,
          page: 1,
          pageSize,
          totalPages: 1,
          error: errMessage
        };
      } else {
        const computed = computeBookingsByAgentMetrics({
          bookings: bookingsRes.value as Booking[],
          b2bAgents,
          dateRange,
          settings,
          displayCurrency,
          canViewFinancials: caller.canViewFinancials,
          canViewAgentEmails: caller.canViewAgentEmails,
          search,
          sortBy,
          sortDir,
          page,
          pageSize
        });
        bookingsByAgent = computed.metric;
      }

      return res.json({
        generatedAt: new Date().toISOString(),
        dateRange,
        settings,
        permissions: {
          canViewLiveUsers,
          canViewMetrics,
          canViewFinancials: caller.canViewFinancials && settings.showBookingValueColumn,
          canViewAgentEmails: caller.canViewAgentEmails,
          canEditSettings: caller.canEditSettings
        },
        liveUsers: liveUsersBlock,
        registeredAgents,
        activeAgents,
        bookingsByAgent
      });
    } catch (err: any) {
      console.error('[AGENT_ACTIVITY] Summary query failed:', err);
      return res.status(500).json({ error: err?.message || 'Failed to compute B2B Agent Activity summary.' });
    }
  });

  /**
   * GET /api/admin/agent-activity/agent-bookings/:agentUid
   * Returns exact matched bookings for a single B2B Agent within the selected date range.
   */
  router.get('/agent-bookings/:agentUid', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authResult = await verifyCaller(req, false);
      if (authResult.ok === false) {
        return res.status(authResult.status).json({ error: authResult.error });
      }
      const { caller } = authResult;
      if (!caller.isInternal) {
        return res.status(403).json({ error: 'Forbidden: Internal Admin CMS access required.' });
      }

      const agentUid = String(req.params.agentUid || '').trim();
      if (!agentUid) {
        return res.status(400).json({ error: 'Missing agentUid parameter.' });
      }

      const settings = await loadSettingsFromFirestore(caller.idToken);
      const rawRange = String(req.query.range || settings.defaultDateRange).toUpperCase();
      const preset: AgentActivityDateRangePreset =
        rawRange === 'TODAY' || rawRange === 'THIS_WEEK' || rawRange === 'THIS_MONTH' || rawRange === 'CUSTOM'
          ? rawRange
          : settings.defaultDateRange;

      const dateRange = resolveAgentActivityDateRange({
        preset,
        customStartDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        customEndDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        timezone: settings.businessTimezone
      });

      if (!dateRange.isValid) {
        return res.status(400).json({ error: dateRange.validationError || 'Invalid date range.' });
      }

      const rawCurrency = String(req.query.displayCurrency || 'GBP').toUpperCase() as CurrencyCode;
      const displayCurrency: CurrencyCode = VALID_CURRENCIES.has(rawCurrency) ? rawCurrency : 'GBP';

      const [rawUsers, rawBookings] = await Promise.all([
        fetchFirestoreCollectionAll('users', caller.idToken, 4000),
        fetchFirestoreCollectionAll('bookings', caller.idToken, 4000)
      ]);

      const b2bAgents = getDeduplicatedB2BAgents(rawUsers as User[]);
      const targetAgent = b2bAgents.find((a) => a.id === agentUid);
      if (!targetAgent) {
        return res.status(404).json({ error: 'B2B Agent account not found.' });
      }

      const computed = computeBookingsByAgentMetrics({
        bookings: rawBookings as Booking[],
        b2bAgents,
        dateRange,
        settings,
        displayCurrency,
        canViewFinancials: caller.canViewFinancials,
        canViewAgentEmails: caller.canViewAgentEmails,
        page: 1,
        pageSize: 100
      });

      const bookings = computed.bookingsByAgentUid.get(agentUid) || [];
      return res.json({
        agent: {
          uid: targetAgent.id,
          name: targetAgent.name || targetAgent.email || 'B2B Agent',
          agencyName: targetAgent.agencyName || targetAgent.companyName || 'Independent Agency',
          email: caller.canViewAgentEmails ? (targetAgent.email || null) : null
        },
        dateRange,
        displayCurrency,
        canViewFinancials: caller.canViewFinancials && settings.showBookingValueColumn,
        bookings
      });
    } catch (err: any) {
      console.error('[AGENT_ACTIVITY] Agent bookings drilldown failed:', err);
      return res.status(500).json({ error: err?.message || 'Failed to load agent bookings.' });
    }
  });

  return router;
}
