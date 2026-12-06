import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { auth, db as firestoreDb } from './firebase';
import type { CurrencyCode } from '../types';
import {
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  normalizeDashboardAgentActivitySettings,
  type AgentActivityDateRangePreset,
  type AgentBookingSummaryItem,
  type AgentPerformanceSortField,
  type B2BAgentActivitySummaryResponse,
  type B2BPresenceSessionRecord,
  type DashboardAgentActivitySettings,
  type ResolvedAgentActivityDateRange
} from './b2bAgentActivityEngine';

async function getRequiredIdToken(): Promise<string> {
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Authentication required. Please sign in again.');
  }
  return fbUser.getIdToken();
}

export interface FetchB2BAgentActivityParams {
  range: AgentActivityDateRangePreset;
  startDate?: string;
  endDate?: string;
  search?: string;
  sortBy?: AgentPerformanceSortField;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  displayCurrency: CurrencyCode;
}

export async function fetchB2BAgentActivitySummary(
  params: FetchB2BAgentActivityParams
): Promise<B2BAgentActivitySummaryResponse> {
  const idToken = await getRequiredIdToken();
  const qs = new URLSearchParams();
  qs.set('range', params.range);
  if (params.startDate) qs.set('startDate', params.startDate);
  if (params.endDate) qs.set('endDate', params.endDate);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDir) qs.set('sortDir', params.sortDir);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  qs.set('displayCurrency', params.displayCurrency);

  const res = await fetch(`/api/admin/agent-activity/summary?${qs.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`
    }
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to load B2B Agent Activity summary (HTTP ${res.status}).`);
  }
  return payload as B2BAgentActivitySummaryResponse;
}

export interface AgentBookingsDrilldownResponse {
  agent: {
    uid: string;
    name: string;
    agencyName: string;
    email: string | null;
  };
  dateRange: ResolvedAgentActivityDateRange;
  displayCurrency: CurrencyCode;
  canViewFinancials: boolean;
  bookings: AgentBookingSummaryItem[];
}

export async function fetchB2BAgentBookingsDrilldown(
  agentUid: string,
  params: {
    range: AgentActivityDateRangePreset;
    startDate?: string;
    endDate?: string;
    displayCurrency: CurrencyCode;
  }
): Promise<AgentBookingsDrilldownResponse> {
  const idToken = await getRequiredIdToken();
  const qs = new URLSearchParams();
  qs.set('range', params.range);
  if (params.startDate) qs.set('startDate', params.startDate);
  if (params.endDate) qs.set('endDate', params.endDate);
  qs.set('displayCurrency', params.displayCurrency);

  const res = await fetch(
    `/api/admin/agent-activity/agent-bookings/${encodeURIComponent(agentUid)}?${qs.toString()}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`
      }
    }
  );

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to load bookings for this agent (HTTP ${res.status}).`);
  }
  return payload as AgentBookingsDrilldownResponse;
}

export async function fetchDashboardAgentActivitySettings(): Promise<{
  settings: DashboardAgentActivitySettings;
  canEditSettings: boolean;
}> {
  const idToken = await getRequiredIdToken();
  const res = await fetch('/api/admin/agent-activity/settings', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`
    }
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to load Dashboard & Agent Activity settings (HTTP ${res.status}).`);
  }
  return {
    settings: normalizeDashboardAgentActivitySettings(payload.settings),
    canEditSettings: Boolean(payload.canEditSettings)
  };
}

export async function saveDashboardAgentActivitySettings(
  settings: DashboardAgentActivitySettings
): Promise<DashboardAgentActivitySettings> {
  const idToken = await getRequiredIdToken();
  const res = await fetch('/api/admin/agent-activity/settings', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify(settings)
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Failed to save Dashboard & Agent Activity settings (HTTP ${res.status}).`);
  }
  return normalizeDashboardAgentActivitySettings(payload.settings);
}

/**
 * Real-time Firestore listener on active online B2B Agent presence sessions.
 * Updates Admin CMS LIVE USERS automatically as agents connect, disconnect, or expire.
 */
export function subscribeToLivePresenceSessions(
  onUpdate: (sessions: B2BPresenceSessionRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(
    collection(firestoreDb, 'b2b_agent_presence_sessions'),
    where('status', '==', 'ONLINE'),
    limit(500)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: B2BPresenceSessionRecord[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Record<string, any>;
        list.push({
          sessionId: String(data.sessionId || docSnap.id),
          uid: String(data.uid || ''),
          status: data.status === 'ONLINE' ? 'ONLINE' : 'OFFLINE',
          agentName: typeof data.agentName === 'string' ? data.agentName : undefined,
          agencyId: typeof data.agencyId === 'string' ? data.agencyId : undefined,
          agencyName: typeof data.agencyName === 'string' ? data.agencyName : undefined,
          email: typeof data.email === 'string' ? data.email : undefined,
          deviceLabel: typeof data.deviceLabel === 'string' ? data.deviceLabel : undefined,
          browser: typeof data.browser === 'string' ? data.browser : undefined,
          os: typeof data.os === 'string' ? data.os : undefined,
          startedAt: String(data.startedAt || ''),
          lastHeartbeatAt: String(data.lastHeartbeatAt || ''),
          lastActivityAt: String(data.lastActivityAt || ''),
          expiresAt: String(data.expiresAt || ''),
          disconnectedAt: typeof data.disconnectedAt === 'string' ? data.disconnectedAt : null
        });
      });
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * Real-time Firestore listener on Dashboard & Agent Activity System Settings.
 * Ensures System Settings changes apply immediately across Admin CMS without restart.
 */
export function subscribeToDashboardAgentActivitySettings(
  onUpdate: (settings: DashboardAgentActivitySettings) => void
): () => void {
  const ref = doc(firestoreDb, 'system_settings', 'dashboard_agent_activity');
  return onSnapshot(
    ref,
    (docSnap) => {
      if (docSnap.exists()) {
        onUpdate(normalizeDashboardAgentActivitySettings(docSnap.data()));
      } else {
        onUpdate({ ...DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS });
      }
    },
    () => {
      // Keep current settings if transient snapshot error occurs
    }
  );
}
