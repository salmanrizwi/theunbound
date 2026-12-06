import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  FileText,
  Globe2,
  Info,
  Laptop,
  Lock,
  RefreshCw,
  Search,
  Settings,
  UserCheck,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import type { CurrencyCode, User } from '../../../types';
import type { DashboardColumnSpan } from '../../../services/dashboardLayoutService';
import type { DashboardNavigationFilter } from '../../../services/dashboardMetricsService';
import { formatDisplayMoney } from '../../../services/displayCurrencyService';
import {
  deduplicateLivePresenceSessions,
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  getDeduplicatedB2BAgents,
  type AgentActivityDateRangePreset,
  type AgentPerformanceRow,
  type AgentPerformanceSortField,
  type B2BAgentActivitySummaryResponse,
  type B2BPresenceSessionRecord,
  type DashboardAgentActivitySettings,
  type LiveOnlineB2BAgent
} from '../../../services/b2bAgentActivityEngine';
import {
  fetchB2BAgentActivitySummary,
  fetchB2BAgentBookingsDrilldown,
  subscribeToLivePresenceSessions,
  type AgentBookingsDrilldownResponse
} from '../../../services/b2bAgentActivityApiService';

interface B2BAgentActivitySectionProps {
  currentUser: User | null;
  allUsers: User[];
  displayCurrency: CurrencyCode;
  settings: DashboardAgentActivitySettings;
  columnSpan: DashboardColumnSpan;
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
  onSummarySnapshot?: (summaryText: string) => void;
}

function formatDateTimeShort(iso?: string | null, timeZone?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: timeZone || undefined
    });
  } catch {
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }
}

function formatRelativeTime(iso?: string | null, nowMs?: number): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const diffSec = Math.max(0, Math.floor(((nowMs ?? Date.now()) - ms) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ${diffMin % 60}m ago`;
}

function formatBookingStatusBadge(status?: string): { label: string; className: string } {
  const s = String(status || 'PENDING_CONFIRMATION').toUpperCase();
  if (s === 'CONFIRMED' || s === 'COMPLETED') {
    return { label: s.replace(/_/g, ' '), className: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  }
  if (s === 'IN_PROGRESS' || s === 'PROCESSING') {
    return { label: s.replace(/_/g, ' '), className: 'bg-teal-50 text-teal-700 border-teal-200' };
  }
  if (s === 'CANCELLED' || s === 'CANCELED') {
    return { label: 'CANCELLED', className: 'bg-rose-50 text-rose-700 border-rose-200' };
  }
  return { label: s.replace(/_/g, ' '), className: 'bg-amber-50 text-amber-700 border-amber-200' };
}

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const B2BAgentActivitySection: React.FC<B2BAgentActivitySectionProps> = ({
  allUsers,
  displayCurrency,
  settings,
  columnSpan,
  onNavigate,
  onSummarySnapshot
}) => {
  const effectiveSettings = settings || DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS;
  const isCompact = columnSpan === 'half';

  // Date range controls (independent of LIVE USERS)
  const [datePreset, setDatePreset] = useState<AgentActivityDateRangePreset>(
    effectiveSettings.defaultDateRange || 'THIS_MONTH'
  );
  const [customStartDate, setCustomStartDate] = useState<string>(() => getTodayYmd());
  const [customEndDate, setCustomEndDate] = useState<string>(() => getTodayYmd());
  const [appliedCustomRange, setAppliedCustomRange] = useState<{ start: string; end: string }>({
    start: getTodayYmd(),
    end: getTodayYmd()
  });
  const [customRangeError, setCustomRangeError] = useState<string | null>(null);
  const hasUserChosenPresetRef = useRef(false);

  // Sync default range when settings hydrate (if admin hasn't manually switched yet)
  useEffect(() => {
    if (!hasUserChosenPresetRef.current && effectiveSettings.defaultDateRange) {
      setDatePreset(effectiveSettings.defaultDateRange);
    }
  }, [effectiveSettings.defaultDateRange]);

  // Table search, sort & pagination state
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState<AgentPerformanceSortField>('bookingCount');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Server summary state
  const [summary, setSummary] = useState<B2BAgentActivitySummaryResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Real-time LIVE USERS snapshot state (independent of date selector!)
  const [livePresenceSessions, setLivePresenceSessions] = useState<B2BPresenceSessionRecord[] | null>(null);
  const [livePresenceError, setLivePresenceError] = useState<string | null>(null);
  const [liveClockTick, setLiveClockTick] = useState<number>(() => Date.now());

  // Drawers
  const [isLiveDrawerOpen, setIsLiveDrawerOpen] = useState(false);
  const [liveDrawerSearch, setLiveDrawerSearch] = useState('');

  const [selectedAgentRow, setSelectedAgentRow] = useState<AgentPerformanceRow | null>(null);
  const [agentBookingsData, setAgentBookingsData] = useState<AgentBookingsDrilldownResponse | null>(null);
  const [isAgentBookingsLoading, setIsAgentBookingsLoading] = useState(false);
  const [agentBookingsError, setAgentBookingsError] = useState<string | null>(null);

  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  // Debounce table search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput);
      setPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Real-time Firestore listener for online B2B Agent presence sessions
  useEffect(() => {
    if (!effectiveSettings.presenceEnabled) {
      setLivePresenceSessions([]);
      setLivePresenceError(null);
      return;
    }

    const unsubscribe = subscribeToLivePresenceSessions(
      (sessions) => {
        setLivePresenceSessions(sessions);
        setLivePresenceError(null);
      },
      (err) => {
        setLivePresenceError(err?.message || 'Unable to listen to live presence updates.');
      }
    );

    // Re-evaluate expiry/inactivity thresholds every 15 seconds so stale tabs disappear automatically
    const expiryTimer = setInterval(() => {
      setLiveClockTick(Date.now());
    }, 15_000);

    return () => {
      unsubscribe();
      clearInterval(expiryTimer);
    };
  }, [effectiveSettings.presenceEnabled]);

  // Fetch server-side aggregated metrics whenever date range, currency, search, sort, page, or settings change
  const loadSummary = useCallback(async () => {
    if (datePreset === 'CUSTOM') {
      if (!appliedCustomRange.start || !appliedCustomRange.end) {
        setCustomRangeError('Select both Start Date and End Date.');
        return;
      }
      if (appliedCustomRange.start > appliedCustomRange.end) {
        setCustomRangeError('Start Date cannot be after End Date.');
        return;
      }
    }

    setIsLoading(true);
    setFetchError(null);
    try {
      const data = await fetchB2BAgentActivitySummary({
        range: datePreset,
        startDate: datePreset === 'CUSTOM' ? appliedCustomRange.start : undefined,
        endDate: datePreset === 'CUSTOM' ? appliedCustomRange.end : undefined,
        search: debouncedSearch,
        sortBy,
        sortDir,
        page,
        pageSize,
        displayCurrency
      });
      setSummary(data);
    } catch (err: any) {
      setFetchError(err?.message || 'Unable to load B2B Agent Activity & Performance metrics.');
    } finally {
      setIsLoading(false);
    }
  }, [
    datePreset,
    appliedCustomRange.start,
    appliedCustomRange.end,
    debouncedSearch,
    sortBy,
    sortDir,
    page,
    pageSize,
    displayCurrency,
    refreshNonce,
    effectiveSettings.businessTimezone,
    effectiveSettings.bookingDateBasis,
    effectiveSettings.includeCancelledBookings,
    effectiveSettings.showBookingValueColumn,
    effectiveSettings.presenceEnabled,
    effectiveSettings.inactivityTimeoutMinutes,
    effectiveSettings.staleSessionExpiryMinutes
  ]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  // Compute live online B2B Agents in real time (combining Firestore onSnapshot + server-backed fallback)
  const b2bAgentsPool = useMemo(() => getDeduplicatedB2BAgents(allUsers), [allUsers]);

  const liveOnlineState = useMemo<{
    status: 'OK' | 'DISABLED' | 'RESTRICTED' | 'ERROR' | 'LOADING';
    count: number;
    agents: LiveOnlineB2BAgent[];
    error?: string;
  }>(() => {
    const canViewLive = summary ? summary.permissions.canViewLiveUsers : true;
    const canViewEmails = summary ? summary.permissions.canViewAgentEmails : false;

    if (!canViewLive) {
      return { status: 'RESTRICTED', count: 0, agents: [] };
    }
    if (!effectiveSettings.presenceEnabled) {
      return { status: 'DISABLED', count: 0, agents: [] };
    }

    // Prefer real-time Firestore snapshot when active and b2bAgentsPool is populated
    if (livePresenceSessions !== null && b2bAgentsPool.length > 0) {
      const liveAgents = deduplicateLivePresenceSessions({
        sessions: livePresenceSessions,
        b2bAgents: b2bAgentsPool,
        settings: effectiveSettings,
        canViewAgentEmails: canViewEmails,
        nowMs: liveClockTick
      });
      return {
        status: 'OK',
        count: liveAgents.length,
        agents: liveAgents
      };
    }

    // Fallback to server summary response while snapshot warms up
    if (summary?.liveUsers) {
      return summary.liveUsers;
    }

    if (livePresenceError) {
      return { status: 'ERROR', count: 0, agents: [], error: livePresenceError };
    }

    return { status: isLoading ? 'LOADING' : 'OK', count: 0, agents: [] };
  }, [
    summary,
    effectiveSettings,
    livePresenceSessions,
    b2bAgentsPool,
    liveClockTick,
    livePresenceError,
    isLoading
  ]);

  // Push concise summary back to DashboardSectionShell collapsed pill
  useEffect(() => {
    if (!onSummarySnapshot) return;
    const liveStr =
      liveOnlineState.status === 'OK'
        ? `${liveOnlineState.count} live now`
        : liveOnlineState.status === 'DISABLED'
          ? 'Presence paused'
          : 'Live unavailable';
    const regStr =
      summary?.registeredAgents.status === 'OK'
        ? `${summary.registeredAgents.count} registered`
        : '—';
    const bkgStr =
      summary?.bookingsByAgent.status === 'OK'
        ? `${summary.bookingsByAgent.totalBookings} agent bookings`
        : '—';
    onSummarySnapshot(`${liveStr} · ${regStr} · ${bkgStr}`);
  }, [liveOnlineState.status, liveOnlineState.count, summary, onSummarySnapshot]);

  // Handlers
  const handleSelectDatePreset = (preset: AgentActivityDateRangePreset) => {
    hasUserChosenPresetRef.current = true;
    setCustomRangeError(null);
    setDatePreset(preset);
    setPage(1);
  };

  const handleApplyCustomDate = () => {
    if (!customStartDate || !customEndDate) {
      setCustomRangeError('Please select both Start Date and End Date.');
      return;
    }
    if (customStartDate > customEndDate) {
      setCustomRangeError('Start Date cannot be after End Date.');
      return;
    }
    setCustomRangeError(null);
    setAppliedCustomRange({ start: customStartDate, end: customEndDate });
    setDatePreset('CUSTOM');
    setPage(1);
  };

  const handleSortColumn = (field: AgentPerformanceSortField) => {
    if (sortBy === field) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(field);
      setSortDir(field === 'agentName' || field === 'agencyName' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  const handleOpenAgentBookings = async (row: AgentPerformanceRow) => {
    setSelectedAgentRow(row);
    setAgentBookingsData(null);
    setAgentBookingsError(null);
    setIsAgentBookingsLoading(true);

    try {
      const res = await fetchB2BAgentBookingsDrilldown(row.agentUid, {
        range: datePreset,
        startDate: datePreset === 'CUSTOM' ? appliedCustomRange.start : undefined,
        endDate: datePreset === 'CUSTOM' ? appliedCustomRange.end : undefined,
        displayCurrency
      });
      setAgentBookingsData(res);
    } catch (err: any) {
      setAgentBookingsError(err?.message || 'Unable to load bookings for this agent.');
    } finally {
      setIsAgentBookingsLoading(false);
    }
  };

  const handleClickRegisteredAgents = () => {
    onNavigate('ACCOUNT_MANAGEMENT', 'USERS_ACCESS', undefined, {
      userRoleFilter: 'B2B_AGENT',
      userStatusFilter: 'ALL',
      userCreatedFrom: summary?.dateRange.startDateStr,
      userCreatedTo: summary?.dateRange.endDateStr
    });
  };

  const handleClickActiveAgents = () => {
    onNavigate('ACCOUNT_MANAGEMENT', 'USERS_ACCESS', undefined, {
      userRoleFilter: 'B2B_AGENT',
      userStatusFilter: 'APPROVED'
    });
  };

  const handleClickBookingsMetric = () => {
    if (tableContainerRef.current) {
      tableContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const canViewFinancials = Boolean(summary?.permissions.canViewFinancials);
  const canEditSettings = Boolean(summary?.permissions.canEditSettings);

  const filteredLiveAgents = useMemo(() => {
    const q = liveDrawerSearch.trim().toLowerCase();
    if (!q) return liveOnlineState.agents;
    return liveOnlineState.agents.filter(
      (a) =>
        a.agentName.toLowerCase().includes(q) ||
        a.agencyName.toLowerCase().includes(q) ||
        (a.email ? a.email.toLowerCase().includes(q) : false)
    );
  }, [liveOnlineState.agents, liveDrawerSearch]);

  const renderSortIcon = (field: AgentPerformanceSortField) => {
    if (sortBy !== field) return <ArrowUpDown className="w-3 h-3 text-slate-400" />;
    return sortDir === 'desc' ? (
      <ArrowDown className="w-3 h-3 text-[#00A88D]" />
    ) : (
      <ArrowUp className="w-3 h-3 text-[#00A88D]" />
    );
  };

  return (
    <div id="b2b-agent-activity-section" className="space-y-5">
      {/* Section Header Bar: Supporting Context + Date Range Selector */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-500">
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-bold">
              <Globe2 className="w-3.5 h-3.5 text-[#00C6A6]" />
              {summary?.dateRange.timezone || effectiveSettings.businessTimezone}
            </span>
            <span className="text-slate-300">•</span>
            <span>
              Basis:{' '}
              <strong className="text-slate-700">
                {effectiveSettings.bookingDateBasis === 'CONFIRMED_AT'
                  ? 'Booking Confirmed Date'
                  : 'Booking Created Date'}
              </strong>
            </span>
            <span className="text-slate-300">•</span>
            <span>
              {effectiveSettings.includeCancelledBookings
                ? 'Includes cancelled bookings'
                : 'Excludes cancelled bookings'}
            </span>
          </div>
          {summary?.dateRange.label && (
            <p className="text-[11px] text-slate-400">
              Reporting window: <span className="font-semibold text-slate-600">{summary.dateRange.label}</span>
              {' · '}LIVE USERS always reflects real-time active sessions.
            </p>
          )}
        </div>

        {/* Date Range Selector (Top-Right) */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="B2B Agent Activity date range"
            className="inline-flex items-center p-1 bg-slate-100/90 border border-slate-200 rounded-xl"
          >
            {(
              [
                { id: 'TODAY', label: 'Today' },
                { id: 'THIS_WEEK', label: 'This Week' },
                { id: 'THIS_MONTH', label: 'This Month' },
                { id: 'CUSTOM', label: 'Custom Date' }
              ] as Array<{ id: AgentActivityDateRangePreset; label: string }>
            ).map((opt) => {
              const active = datePreset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`agent-activity-range-${opt.id.toLowerCase()}`}
                  onClick={() => handleSelectDatePreset(opt.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            disabled={isLoading}
            title="Refresh B2B Agent Activity metrics"
            className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-[#00C6A6]' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {canEditSettings && (
            <button
              type="button"
              onClick={() => onNavigate('INTEGRATIONS_DB', 'DASHBOARD_ACTIVITY')}
              title="Configure in System Settings → Dashboard & Agent Activity"
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-slate-200 bg-white hover:border-[#00C6A6] hover:text-[#008C75] text-slate-600 text-[11px] font-bold transition-colors cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Settings</span>
            </button>
          )}
        </div>
      </div>

      {/* Custom Date Picker Bar */}
      {datePreset === 'CUSTOM' && (
        <div className="flex flex-wrap items-end gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-700 self-center mr-1">
            <Calendar className="w-4 h-4 text-[#00C6A6]" />
            <span>Custom Range:</span>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Start Date
            </label>
            <input
              type="date"
              value={customStartDate}
              onChange={(e) => {
                setCustomStartDate(e.target.value);
                setCustomRangeError(null);
              }}
              className="px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              End Date
            </label>
            <input
              type="date"
              value={customEndDate}
              onChange={(e) => {
                setCustomEndDate(e.target.value);
                setCustomRangeError(null);
              }}
              className="px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            />
          </div>
          <button
            type="button"
            onClick={handleApplyCustomDate}
            className="px-3.5 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00A88D] text-white text-xs font-bold transition-colors cursor-pointer"
          >
            Apply Range
          </button>
          {customRangeError && (
            <span className="text-xs font-semibold text-rose-600 flex items-center gap-1 self-center">
              <AlertTriangle className="w-3.5 h-3.5" />
              {customRangeError}
            </span>
          )}
        </div>
      )}

      {/* Top-Level API Error Banner (never masks errors with zeros) */}
      {fetchError && (
        <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <div>
              <p className="font-bold">Unable to load date-filtered B2B Agent metrics</p>
              <p className="text-rose-700 mt-0.5">{fetchError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            className="px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-rose-700 font-bold hover:bg-rose-100 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* 4 KPI Summary Cards */}
      <div
        className={`grid gap-3.5 ${
          isCompact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
        }`}
      >
        {/* CARD 1: LIVE USERS (Real-Time, Independent of Date Filter) */}
        <button
          type="button"
          id="kpi-card-live-b2b-users"
          onClick={() => {
            if (liveOnlineState.status === 'OK') setIsLiveDrawerOpen(true);
          }}
          disabled={liveOnlineState.status !== 'OK'}
          className={`group text-left p-4 rounded-xl border transition-all flex flex-col justify-between ${
            liveOnlineState.status === 'OK'
              ? 'bg-white border-slate-200 hover:border-[#00C6A6] hover:shadow-sm cursor-pointer'
              : 'bg-slate-50/70 border-slate-200 cursor-default'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200/80 flex items-center justify-center">
                <Activity className="w-4 h-4 text-emerald-600" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                    LIVE USERS
                  </span>
                  {liveOnlineState.status === 'OK' && (
                    <span className="relative flex h-2 w-2" title="Real-time presence stream active">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">Currently online B2B Agents</p>
              </div>
            </div>
            {liveOnlineState.status === 'OK' && (
              <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-[#00C6A6] transition-colors shrink-0 mt-0.5" />
            )}
          </div>

          <div className="mt-4">
            {liveOnlineState.status === 'LOADING' ? (
              <div className="h-8 w-20 bg-slate-100 rounded-md animate-pulse" />
            ) : liveOnlineState.status === 'OK' ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-3xl font-extrabold text-slate-900 tabular-nums tracking-tight">
                  {liveOnlineState.count}
                </span>
                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                  Real-time
                </span>
              </div>
            ) : liveOnlineState.status === 'DISABLED' ? (
              <span className="text-xs font-bold text-slate-500">Tracking paused in System Settings</span>
            ) : liveOnlineState.status === 'RESTRICTED' ? (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-500">
                <Lock className="w-3.5 h-3.5" /> Restricted by role
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-600">
                <AlertTriangle className="w-3.5 h-3.5" /> Live presence unavailable
              </span>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>Independent of date filter</span>
            {liveOnlineState.status === 'OK' && (
              <span className="font-bold text-[#009980] group-hover:underline">View online</span>
            )}
          </div>
        </button>

        {/* CARD 2: REGISTERED B2B AGENTS */}
        <button
          type="button"
          id="kpi-card-registered-b2b-agents"
          onClick={handleClickRegisteredAgents}
          className="group text-left p-4 rounded-xl bg-white border border-slate-200 hover:border-[#00C6A6] hover:shadow-sm transition-all flex flex-col justify-between cursor-pointer"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-200/80 flex items-center justify-center">
                <UserPlus className="w-4 h-4 text-[#00A88D]" />
              </div>
              <div>
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 block">
                  REGISTERED B2B AGENTS
                </span>
                <p className="text-[11px] text-slate-500">New accounts in selected period</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-[#00C6A6] transition-colors shrink-0 mt-0.5" />
          </div>

          <div className="mt-4">
            {isLoading && !summary ? (
              <div className="h-8 w-20 bg-slate-100 rounded-md animate-pulse" />
            ) : summary?.registeredAgents.status === 'OK' ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-3xl font-extrabold text-slate-900 tabular-nums tracking-tight">
                  {summary.registeredAgents.count}
                </span>
                <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                  {summary.registeredAgents.approvedCount} approved · {summary.registeredAgents.pendingCount} pending
                </span>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-600">
                <AlertTriangle className="w-3.5 h-3.5" /> Unavailable
              </span>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>Individual B2B Agent accounts</span>
            <span className="font-bold text-[#009980] group-hover:underline">Open directory</span>
          </div>
        </button>

        {/* CARD 3: ACTIVE B2B AGENTS */}
        <button
          type="button"
          id="kpi-card-active-b2b-agents"
          onClick={handleClickActiveAgents}
          className="group text-left p-4 rounded-xl bg-white border border-slate-200 hover:border-[#00C6A6] hover:shadow-sm transition-all flex flex-col justify-between cursor-pointer"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200/80 flex items-center justify-center">
                <UserCheck className="w-4 h-4 text-sky-600" />
              </div>
              <div>
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 block">
                  ACTIVE B2B AGENTS
                </span>
                <p className="text-[11px] text-slate-500">Approved &amp; active accounts</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-[#00C6A6] transition-colors shrink-0 mt-0.5" />
          </div>

          <div className="mt-4">
            {isLoading && !summary ? (
              <div className="h-8 w-20 bg-slate-100 rounded-md animate-pulse" />
            ) : summary?.activeAgents.status === 'OK' ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-3xl font-extrabold text-slate-900 tabular-nums tracking-tight">
                  {summary.activeAgents.periodActiveCount}
                </span>
                <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                  Current active: {summary.activeAgents.currentActiveCount}
                </span>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-600">
                <AlertTriangle className="w-3.5 h-3.5" /> Unavailable
              </span>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span
              className="truncate"
              title={summary?.activeAgents.accuracyNote || 'Active account status (distinct from online Live Users)'}
            >
              {summary?.activeAgents.historicalAccuracy === 'PARTIAL_HISTORY'
                ? 'Active status (partial history)'
                : 'Active status (not online count)'}
            </span>
            <span className="font-bold text-[#009980] group-hover:underline shrink-0">View active</span>
          </div>
        </button>

        {/* CARD 4: BOOKINGS BY AGENT */}
        <button
          type="button"
          id="kpi-card-bookings-by-agent"
          onClick={handleClickBookingsMetric}
          className="group text-left p-4 rounded-xl bg-white border border-slate-200 hover:border-[#00C6A6] hover:shadow-sm transition-all flex flex-col justify-between cursor-pointer"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center">
                <FileText className="w-4 h-4 text-slate-700" />
              </div>
              <div>
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 block">
                  BOOKINGS BY AGENT
                </span>
                <p className="text-[11px] text-slate-500">Unique B2B bookings in period</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-[#00C6A6] transition-colors shrink-0 mt-0.5" />
          </div>

          <div className="mt-4">
            {isLoading && !summary ? (
              <div className="h-8 w-20 bg-slate-100 rounded-md animate-pulse" />
            ) : summary?.bookingsByAgent.status === 'OK' ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-3xl font-extrabold text-slate-900 tabular-nums tracking-tight">
                  {summary.bookingsByAgent.totalBookings}
                </span>
                {canViewFinancials && summary.bookingsByAgent.totalBookingValue !== null ? (
                  <span className="text-xs font-extrabold text-slate-800 tabular-nums">
                    {formatDisplayMoney(summary.bookingsByAgent.totalBookingValue, summary.bookingsByAgent.displayCurrency)}
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                    {summary.bookingsByAgent.agentsWithBookingsCount} active bookers
                  </span>
                )}
              </div>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-600">
                <AlertTriangle className="w-3.5 h-3.5" /> Unavailable
              </span>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span className="tabular-nums">
              {summary?.bookingsByAgent.status === 'OK'
                ? `${summary.bookingsByAgent.confirmedBookings} confirmed · ${summary.bookingsByAgent.pendingBookings} pending`
                : 'Authoritative agent attribution'}
            </span>
            <span className="font-bold text-[#009980] group-hover:underline">Breakdown</span>
          </div>
        </button>
      </div>

      {/* Historical Accuracy Transparency Note (when legacy records lack full status change logs) */}
      {summary?.activeAgents.status === 'OK' &&
        summary.activeAgents.historicalAccuracy === 'PARTIAL_HISTORY' && (
          <div className="flex items-start gap-2 px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600">
            <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
            <span>{summary.activeAgents.accuracyNote}</span>
          </div>
        )}

      {/* Agent-Wise Booking Performance Table */}
      <div
        ref={tableContainerRef}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
          <div>
            <h4 className="text-sm font-bold text-slate-900">Agent-Wise Booking Performance</h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Authoritative unique booking counts per individual B2B Agent
              {canViewFinancials ? ` · Committed booking totals in ${displayCurrency}` : ' · Booking values restricted to Finance/Admin'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search agent or agency..."
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#00C6A6]"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Table Body */}
        {summary?.bookingsByAgent.status === 'ERROR' ? (
          <div className="p-8 text-center">
            <AlertTriangle className="w-6 h-6 text-rose-500 mx-auto mb-2" />
            <p className="text-xs font-bold text-slate-900">Unable to load Agent Booking Performance</p>
            <p className="text-xs text-slate-500 mt-1">{summary.bookingsByAgent.error}</p>
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="mt-3 px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-[#00C6A6] cursor-pointer"
            >
              Retry Query
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-4">
                    <button
                      type="button"
                      onClick={() => handleSortColumn('agentName')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      <span>B2B Agent</span>
                      {renderSortIcon('agentName')}
                    </button>
                  </th>
                  <th className="py-2.5 px-4">
                    <button
                      type="button"
                      onClick={() => handleSortColumn('agencyName')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      <span>Agency</span>
                      {renderSortIcon('agencyName')}
                    </button>
                  </th>
                  <th className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortColumn('bookingCount')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                    >
                      <span>Total Bookings</span>
                      {renderSortIcon('bookingCount')}
                    </button>
                  </th>
                  {canViewFinancials && (
                    <th className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleSortColumn('bookingValue')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                      >
                        <span>Booking Value</span>
                        {renderSortIcon('bookingValue')}
                      </button>
                    </th>
                  )}
                  <th className="py-2.5 px-4">
                    <button
                      type="button"
                      onClick={() => handleSortColumn('lastBookingAt')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      <span>Last Booking</span>
                      {renderSortIcon('lastBookingAt')}
                    </button>
                  </th>
                  <th className="py-2.5 px-4 text-right">View</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100 text-xs">
                {isLoading && !summary ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <tr key={`skeleton-${i}`} className="animate-pulse">
                      <td className="py-3 px-4"><div className="h-4 w-32 bg-slate-100 rounded" /></td>
                      <td className="py-3 px-4"><div className="h-4 w-28 bg-slate-100 rounded" /></td>
                      <td className="py-3 px-4"><div className="h-4 w-12 bg-slate-100 rounded ml-auto" /></td>
                      {canViewFinancials && <td className="py-3 px-4"><div className="h-4 w-20 bg-slate-100 rounded ml-auto" /></td>}
                      <td className="py-3 px-4"><div className="h-4 w-24 bg-slate-100 rounded" /></td>
                      <td className="py-3 px-4"><div className="h-4 w-12 bg-slate-100 rounded ml-auto" /></td>
                    </tr>
                  ))
                ) : !summary || summary.bookingsByAgent.rows.length === 0 ? (
                  <tr>
                    <td colSpan={canViewFinancials ? 6 : 5} className="py-10 px-4 text-center text-slate-500">
                      <Users className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                      <p className="font-bold text-slate-700">
                        {debouncedSearch
                          ? `No B2B Agents matched "${debouncedSearch}".`
                          : 'No B2B Agents found in the selected reporting scope.'}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {debouncedSearch
                          ? 'Try clearing the search query or adjusting the date range.'
                          : 'Active B2B Agent accounts and bookings in this period will appear here automatically.'}
                      </p>
                    </td>
                  </tr>
                ) : (
                  summary.bookingsByAgent.rows.map((row) => {
                    const isOnlineNow = liveOnlineState.agents.some((a) => a.uid === row.agentUid);
                    return (
                      <tr key={row.agentUid} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900">{row.agentName}</span>
                            {isOnlineNow && (
                              <span
                                title="Currently online"
                                className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0"
                              />
                            )}
                            {row.accountStatus !== 'ACTIVE' && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                {row.accountStatus}
                              </span>
                            )}
                          </div>
                          {row.email && (
                            <p className="text-[11px] text-slate-400 mt-0.5 truncate max-w-[220px]">
                              {row.email}
                            </p>
                          )}
                        </td>

                        <td className="py-3 px-4 text-slate-700 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span>{row.agencyName}</span>
                          </span>
                        </td>

                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => void handleOpenAgentBookings(row)}
                            className={`inline-flex items-center justify-end gap-1.5 px-2.5 py-1 rounded-lg font-extrabold tabular-nums transition-colors cursor-pointer ${
                              row.totalBookings > 0
                                ? 'bg-teal-50 text-[#008C75] hover:bg-[#00C6A6] hover:text-white border border-teal-200/70'
                                : 'bg-slate-100 text-slate-500 hover:bg-slate-200 border border-slate-200/70'
                            }`}
                            title={`Inspect ${row.totalBookings} booking(s) for ${row.agentName}`}
                          >
                            <span>{row.totalBookings}</span>
                          </button>
                        </td>

                        {canViewFinancials && (
                          <td className="py-3 px-4 text-right font-bold text-slate-900 tabular-nums">
                            {row.bookingValue !== null
                              ? formatDisplayMoney(row.bookingValue, row.currency)
                              : '—'}
                          </td>
                        )}

                        <td className="py-3 px-4 text-slate-600">
                          {row.lastBookingAt ? (
                            <div>
                              <span className="font-semibold text-slate-800">
                                {formatDateTimeShort(row.lastBookingAt, summary.dateRange.timezone)}
                              </span>
                              {row.lastBookingReference && (
                                <span className="block text-[10px] font-mono text-slate-400">
                                  {row.lastBookingReference}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">No bookings in period</span>
                          )}
                        </td>

                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => void handleOpenAgentBookings(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-[#00C6A6] hover:text-[#008C75] text-slate-700 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>

              {/* Total Footer Row */}
              {summary && summary.bookingsByAgent.status === 'OK' && summary.bookingsByAgent.rows.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50/90 text-xs font-extrabold text-slate-900">
                    <td className="py-3 px-4" colSpan={2}>
                      Period Total ({summary.bookingsByAgent.totalB2BAgentsInScope} B2B Agent
                      {summary.bookingsByAgent.totalB2BAgentsInScope === 1 ? '' : 's'} in scope ·{' '}
                      {summary.bookingsByAgent.agentsWithBookingsCount} with bookings)
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#008C75]">
                      {summary.bookingsByAgent.totalBookings}
                    </td>
                    {canViewFinancials && (
                      <td className="py-3 px-4 text-right tabular-nums">
                        {summary.bookingsByAgent.totalBookingValue !== null
                          ? formatDisplayMoney(
                              summary.bookingsByAgent.totalBookingValue,
                              summary.bookingsByAgent.displayCurrency
                            )
                          : '—'}
                      </td>
                    )}
                    <td className="py-3 px-4" colSpan={2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}

        {/* Pagination Bar */}
        {summary && summary.bookingsByAgent.status === 'OK' && summary.bookingsByAgent.totalFilteredRows > 0 && (
          <div className="px-4 py-2.5 border-t border-slate-100 bg-white flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-600">
            <div className="flex items-center gap-3">
              <span className="tabular-nums">
                Showing{' '}
                <strong>
                  {(summary.bookingsByAgent.page - 1) * summary.bookingsByAgent.pageSize + 1}–
                  {Math.min(
                    summary.bookingsByAgent.page * summary.bookingsByAgent.pageSize,
                    summary.bookingsByAgent.totalFilteredRows
                  )}
                </strong>{' '}
                of <strong>{summary.bookingsByAgent.totalFilteredRows}</strong> agents
              </span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value) || 10);
                  setPage(1);
                }}
                aria-label="Rows per page"
                className="px-2 py-1 border border-slate-200 rounded-md bg-white text-[11px] font-semibold text-slate-700"
              >
                <option value={10}>10 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={summary.bookingsByAgent.page <= 1 || isLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-bold disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <span className="px-2 font-bold tabular-nums">
                Page {summary.bookingsByAgent.page} / {summary.bookingsByAgent.totalPages}
              </span>
              <button
                type="button"
                disabled={summary.bookingsByAgent.page >= summary.bookingsByAgent.totalPages || isLoading}
                onClick={() => setPage((p) => Math.min(summary.bookingsByAgent.totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-bold disabled:opacity-40 cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ==================================================================== */}
      {/* DRAWER 1: REAL-TIME ONLINE B2B AGENTS LIST                           */}
      {/* ==================================================================== */}
      {isLiveDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setIsLiveDrawerOpen(false)}
        >
          <div
            className="w-full max-w-xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
              <div>
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                  </span>
                  <h3 className="text-base font-extrabold text-slate-900">
                    Online B2B Agents ({liveOnlineState.count})
                  </h3>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Updates automatically in real time. Deduplicated by agent across active tabs/devices.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsLiveDrawerOpen(false)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 cursor-pointer"
                aria-label="Close live users drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-slate-100">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={liveDrawerSearch}
                  onChange={(e) => setLiveDrawerSearch(e.target.value)}
                  placeholder="Filter online agents by name, agency, or email..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {filteredLiveAgents.length === 0 ? (
                <div className="py-14 px-6 text-center">
                  <Activity className="w-8 h-8 text-slate-300 mx-auto mb-2.5" />
                  <p className="text-sm font-bold text-slate-800">
                    {liveOnlineState.count === 0
                      ? 'No B2B Agents are currently online'
                      : 'No online agents match your filter'}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Active authenticated B2B Agents appear here immediately when their portal session is active.
                  </p>
                </div>
              ) : (
                filteredLiveAgents.map((agent) => (
                  <div key={agent.uid} className="p-4 hover:bg-slate-50/70 transition-colors space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{agent.agentName}</p>
                        <p className="text-xs text-slate-600 flex items-center gap-1.5 mt-0.5">
                          <Building2 className="w-3.5 h-3.5 text-slate-400" />
                          <span>{agent.agencyName}</span>
                        </p>
                        {agent.email && (
                          <p className="text-[11px] text-slate-400 mt-0.5">{agent.email}</p>
                        )}
                      </div>

                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-extrabold border ${
                          agent.status === 'ONLINE'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            agent.status === 'ONLINE' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                        {agent.status === 'ONLINE' ? 'Online' : 'Idle'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 pt-1">
                      <span className="inline-flex items-center gap-1">
                        <Laptop className="w-3.5 h-3.5 text-slate-400" />
                        <span>
                          {agent.devices.join(', ')} ({agent.activeSessionCount} active{' '}
                          {agent.activeSessionCount === 1 ? 'session' : 'sessions'})
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        <span>Active {formatRelativeTime(agent.lastActivityAt, liveClockTick)}</span>
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between text-[11px] text-slate-500">
              <span>
                Inactivity timeout: <strong>{effectiveSettings.inactivityTimeoutMinutes}m</strong> ·
                Stale expiry: <strong>{effectiveSettings.staleSessionExpiryMinutes}m</strong>
              </span>
              <button
                type="button"
                onClick={() => setIsLiveDrawerOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-bold hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* DRAWER 2: AGENT BOOKINGS DRILLDOWN                                   */}
      {/* ==================================================================== */}
      {selectedAgentRow && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setSelectedAgentRow(null)}
        >
          <div
            className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/70">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {selectedAgentRow.agentName} — Bookings
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedAgentRow.agencyName}
                  {summary?.dateRange.label ? ` · ${summary.dateRange.label}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAgentRow(null)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 cursor-pointer"
                aria-label="Close agent bookings drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {isAgentBookingsLoading ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-20 rounded-xl bg-slate-100 animate-pulse" />
                  ))}
                </div>
              ) : agentBookingsError ? (
                <div className="p-5 rounded-xl bg-rose-50 border border-rose-200 text-center">
                  <AlertTriangle className="w-5 h-5 text-rose-600 mx-auto mb-2" />
                  <p className="text-xs font-bold text-rose-800">{agentBookingsError}</p>
                </div>
              ) : !agentBookingsData || agentBookingsData.bookings.length === 0 ? (
                <div className="py-12 text-center">
                  <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2.5" />
                  <p className="text-sm font-bold text-slate-800">
                    No bookings recorded for this agent in the selected date range
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Try expanding the date range or adjusting the cancelled-booking rule in System Settings.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {agentBookingsData.bookings.map((bkg) => {
                    const badge = formatBookingStatusBadge(bkg.status);
                    return (
                      <div
                        key={bkg.id}
                        className="p-4 rounded-xl border border-slate-200 hover:border-[#00C6A6] bg-white transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-extrabold text-slate-900">
                              {bkg.bookingReference}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <p className="text-xs font-bold text-slate-800">
                            {bkg.clientName} · <span className="text-slate-600 font-semibold">{bkg.destination}</span>
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Created {formatDateTimeShort(bkg.createdAt, agentBookingsData.dateRange.timezone)}
                            {bkg.travelStartDate
                              ? ` · Travel ${formatDateTimeShort(bkg.travelStartDate)}`
                              : ''}
                          </p>
                        </div>

                        <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                          {agentBookingsData.canViewFinancials && bkg.bookingValue !== null && (
                            <span className="text-sm font-extrabold text-slate-900 tabular-nums">
                              {formatDisplayMoney(bkg.bookingValue, bkg.currency)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAgentRow(null);
                              onNavigate('BOOKING_MANAGEMENT', 'OPERATIONS', bkg.id);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-[#00C6A6] text-white text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            <span>Open Booking</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  const agencyOrAgent = selectedAgentRow.agentName;
                  setSelectedAgentRow(null);
                  onNavigate('BOOKING_MANAGEMENT', 'OPERATIONS', undefined, {
                    bookingViewMode: 'PIPELINE',
                    bookingSearch: agencyOrAgent
                  });
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#008C75] hover:underline cursor-pointer"
              >
                <span>Open in Booking Pipeline</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedAgentRow(null)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
