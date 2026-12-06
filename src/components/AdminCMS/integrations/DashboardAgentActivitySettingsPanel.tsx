import React, { useState, useEffect } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Globe2,
  Layout,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Shield
} from 'lucide-react';
import type { User } from '../../../types';
import {
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  INTERNAL_ALLOWED_ROLES,
  isValidIanaTimezone,
  type AgentActivityBookingDateBasis,
  type DashboardAgentActivitySettings
} from '../../../services/b2bAgentActivityEngine';
import {
  fetchDashboardAgentActivitySettings,
  saveDashboardAgentActivitySettings
} from '../../../services/b2bAgentActivityApiService';

interface DashboardAgentActivitySettingsPanelProps {
  currentUser: User | null;
}

const COMMON_TIMEZONES = [
  { id: 'Asia/Kolkata', label: 'India Standard Time (Asia/Kolkata · UTC+05:30)' },
  { id: 'Europe/London', label: 'United Kingdom (Europe/London)' },
  { id: 'Asia/Dubai', label: 'UAE / Gulf (Asia/Dubai · UTC+04:00)' },
  { id: 'Europe/Zurich', label: 'Central Europe (Europe/Zurich)' },
  { id: 'Asia/Singapore', label: 'Singapore (Asia/Singapore · UTC+08:00)' },
  { id: 'America/New_York', label: 'US Eastern (America/New_York)' },
  { id: 'UTC', label: 'Coordinated Universal Time (UTC)' }
];

const ROLE_DISPLAY_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  OPS_MANAGER: 'Operations Manager',
  OPERATIONS_MANAGER: 'Operations Manager (Legacy)',
  TEAM_MEMBER: 'Team Member',
  DMC_STAFF: 'DMC Staff',
  ACCOUNT_MANAGER: 'Account Manager',
  FINANCE: 'Finance'
};

export const DashboardAgentActivitySettingsPanel: React.FC<DashboardAgentActivitySettingsPanelProps> = () => {
  const [settings, setSettings] = useState<DashboardAgentActivitySettings>(
    DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS
  );
  const [savedSnapshot, setSavedSnapshot] = useState<DashboardAgentActivitySettings>(
    DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS
  );
  const [canEdit, setCanEdit] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadSettings = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetchDashboardAgentActivitySettings();
      setSettings(res.settings);
      setSavedSnapshot(res.settings);
      setCanEdit(res.canEditSettings);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to load Dashboard & Agent Activity settings.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const hasUnsavedChanges = JSON.stringify(settings) !== JSON.stringify(savedSnapshot);

  const toggleRoleInList = (
    field: 'liveUserVisibilityRoles' | 'metricVisibilityRoles',
    role: string
  ) => {
    if (!canEdit || role === 'SUPER_ADMIN' || role === 'ADMIN') return;
    setSettings((prev) => {
      const current = new Set(prev[field]);
      if (current.has(role)) current.delete(role);
      else current.add(role);
      current.add('SUPER_ADMIN');
      current.add('ADMIN');
      return { ...prev, [field]: Array.from(current) };
    });
  };

  const handleSave = async () => {
    if (!canEdit) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!isValidIanaTimezone(settings.businessTimezone)) {
      setErrorMessage(`"${settings.businessTimezone}" is not a valid IANA timezone identifier.`);
      return;
    }

    setIsSaving(true);
    try {
      const saved = await saveDashboardAgentActivitySettings(settings);
      setSettings(saved);
      setSavedSnapshot(saved);
      setSuccessMessage(
        'Dashboard & Agent Activity settings saved to Firestore. All changes apply immediately without restarting.'
      );
      setTimeout(() => setSuccessMessage(null), 5000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to save settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetDefaults = () => {
    if (!canEdit) return;
    setSettings((prev) => ({
      ...DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
      updatedAt: prev.updatedAt,
      updatedByName: prev.updatedByName,
      updatedByUid: prev.updatedByUid
    }));
  };

  if (isLoading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center gap-3 text-xs font-bold text-slate-500">
        <RefreshCw className="w-4 h-4 animate-spin text-[#00C6A6]" />
        <span>Loading Dashboard &amp; Agent Activity configuration...</span>
      </div>
    );
  }

  return (
    <div id="system-settings-dashboard-agent-activity" className="space-y-6">
      {/* Header Card */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#00A88D] text-xs font-extrabold uppercase tracking-wider mb-1">
            <Activity className="w-4 h-4" />
            <span>System Settings · Dashboard &amp; Agent Activity</span>
          </div>
          <h2 className="text-xl font-bold text-slate-900">
            B2B Agent Presence, Reporting &amp; Dashboard Display Configuration
          </h2>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl">
            Configure real-time B2B Agent presence tracking, reporting timezone, booking attribution date basis, cancelled-booking rules, and default dashboard visibility. Saved settings persist in Firestore and take effect immediately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canEdit ? (
            <>
              <button
                type="button"
                onClick={handleResetDefaults}
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Defaults</span>
              </button>
              <button
                type="button"
                id="btn-save-dashboard-agent-activity-settings"
                onClick={() => void handleSave()}
                disabled={isSaving || !hasUnsavedChanges}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                  hasUnsavedChanges
                    ? 'bg-[#00C6A6] hover:bg-[#00A88D] text-white shadow-xs'
                    : 'bg-slate-900 text-white'
                }`}
              >
                {isSaving ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{isSaving ? 'Saving...' : 'Save Configuration'}</span>
              </button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-600 text-xs font-bold">
              <Lock className="w-3.5 h-3.5" />
              <span>Read-only (System Admin required)</span>
            </span>
          )}
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMessage && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
      {successMessage && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* 1. REAL-TIME PRESENCE SETTINGS */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/60 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center">
              <Clock className="w-4 h-4 text-emerald-600" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">1. Real-Time Presence Settings</h3>
              <p className="text-[11px] text-slate-500">
                Controls server-validated B2B Agent session heartbeats and automatic stale-session cleanup.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 cursor-pointer">
            <span className="text-xs font-bold text-slate-700">
              {settings.presenceEnabled ? 'Live Tracking Enabled' : 'Live Tracking Paused'}
            </span>
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={settings.presenceEnabled}
              onChange={(e) => setSettings((p) => ({ ...p, presenceEnabled: e.target.checked }))}
              className="w-4 h-4 accent-[#00C6A6] rounded cursor-pointer"
            />
          </label>
        </div>

        <div className="p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Heartbeat Interval (seconds)
              </label>
              <input
                type="number"
                min={15}
                max={300}
                disabled={!canEdit}
                value={settings.heartbeatIntervalSeconds}
                onChange={(e) =>
                  setSettings((p) => ({ ...p, heartbeatIntervalSeconds: Number(e.target.value) || 30 }))
                }
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              />
              <p className="text-[11px] text-slate-400 mt-1">Allowed range: 15–300 seconds (default: 30s).</p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Inactivity Timeout (minutes)
              </label>
              <input
                type="number"
                min={2}
                max={240}
                disabled={!canEdit}
                value={settings.inactivityTimeoutMinutes}
                onChange={(e) =>
                  setSettings((p) => ({ ...p, inactivityTimeoutMinutes: Number(e.target.value) || 15 }))
                }
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Idle agents beyond this window are removed from LIVE USERS (2–240m).
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Stale Session Expiry (minutes)
              </label>
              <input
                type="number"
                min={1}
                max={60}
                disabled={!canEdit}
                value={settings.staleSessionExpiryMinutes}
                onChange={(e) =>
                  setSettings((p) => ({ ...p, staleSessionExpiryMinutes: Number(e.target.value) || 3 }))
                }
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Automatically expires abandoned tabs/network drops (1–60m).
              </p>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100">
            <label className="block text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#00A88D]" />
              <span>Live-User Visibility Permissions (Internal Staff Roles)</span>
            </label>
            <div className="flex flex-wrap gap-2">
              {INTERNAL_ALLOWED_ROLES.map((role) => {
                const checked = settings.liveUserVisibilityRoles.includes(role);
                const isLocked = role === 'SUPER_ADMIN' || role === 'ADMIN';
                return (
                  <label
                    key={`live-role-${role}`}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      checked
                        ? 'bg-teal-50 border-teal-200 text-teal-900'
                        : 'bg-white border-slate-200 text-slate-500'
                    } ${!canEdit || isLocked ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                  >
                    <input
                      type="checkbox"
                      disabled={!canEdit || isLocked}
                      checked={checked}
                      onChange={() => toggleRoleInList('liveUserVisibilityRoles', role)}
                      className="accent-[#00C6A6]"
                    />
                    <span>{ROLE_DISPLAY_LABELS[role] || role}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 2. REPORTING & ATTRIBUTION SETTINGS */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/60 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center">
            <BarChart3 className="w-4 h-4 text-[#00A88D]" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">2. Reporting &amp; Booking Attribution Settings</h3>
            <p className="text-[11px] text-slate-500">
              Defines default reporting boundaries, business timezone, booking date basis, and value visibility.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Default Reporting Interval
              </label>
              <select
                disabled={!canEdit}
                value={settings.defaultDateRange}
                onChange={(e) =>
                  setSettings((p) => ({
                    ...p,
                    defaultDateRange: e.target.value as DashboardAgentActivitySettings['defaultDateRange']
                  }))
                }
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              >
                <option value="TODAY">Today</option>
                <option value="THIS_WEEK">This Week</option>
                <option value="THIS_MONTH">This Month</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1">
                <Globe2 className="w-3.5 h-3.5 text-[#00A88D]" />
                <span>Business Timezone (IANA)</span>
              </label>
              <select
                disabled={!canEdit}
                value={
                  COMMON_TIMEZONES.some((t) => t.id === settings.businessTimezone)
                    ? settings.businessTimezone
                    : '__CUSTOM__'
                }
                onChange={(e) => {
                  if (e.target.value !== '__CUSTOM__') {
                    setSettings((p) => ({ ...p, businessTimezone: e.target.value }));
                  }
                }}
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz.id} value={tz.id}>
                    {tz.label}
                  </option>
                ))}
                <option value="__CUSTOM__">Custom IANA Timezone...</option>
              </select>
              <input
                type="text"
                disabled={!canEdit}
                value={settings.businessTimezone}
                onChange={(e) => setSettings((p) => ({ ...p, businessTimezone: e.target.value }))}
                placeholder="e.g. Asia/Kolkata"
                className="mt-1.5 w-full px-3 py-1.5 text-[11px] font-mono bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-[#00C6A6]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Booking Reporting Date Basis
              </label>
              <select
                disabled={!canEdit}
                value={settings.bookingDateBasis}
                onChange={(e) =>
                  setSettings((p) => ({
                    ...p,
                    bookingDateBasis: e.target.value as AgentActivityBookingDateBasis
                  }))
                }
                className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              >
                <option value="CREATED_AT">Booking Created / Submitted Date (Default)</option>
                <option value="CONFIRMED_AT">Booking Confirmed Date</option>
              </select>
              <p className="text-[11px] text-slate-400 mt-1">
                Never silently switches to travel departure dates.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={settings.includeCancelledBookings}
                onChange={(e) =>
                  setSettings((p) => ({ ...p, includeCancelledBookings: e.target.checked }))
                }
                className="mt-0.5 w-4 h-4 accent-[#00C6A6]"
              />
              <div>
                <span className="text-xs font-bold text-slate-900 block">
                  Include Cancelled Bookings in Agent Counts
                </span>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  When disabled (recommended), cancelled bookings are excluded from Bookings by Agent totals and performance rows.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={settings.showBookingValueColumn}
                onChange={(e) =>
                  setSettings((p) => ({ ...p, showBookingValueColumn: e.target.checked }))
                }
                className="mt-0.5 w-4 h-4 accent-[#00C6A6]"
              />
              <div>
                <span className="text-xs font-bold text-slate-900 block">
                  Show Agent-Wise Booking Value Column
                </span>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  Uses authoritative committed booking financial snapshots. Strictly restricted server-side to authorized Finance &amp; Admin roles even when enabled.
                </span>
              </div>
            </label>
          </div>

          <div className="pt-3 border-t border-slate-100">
            <label className="block text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#00A88D]" />
              <span>Metric Visibility Permissions (Internal Staff Roles)</span>
            </label>
            <div className="flex flex-wrap gap-2">
              {INTERNAL_ALLOWED_ROLES.map((role) => {
                const checked = settings.metricVisibilityRoles.includes(role);
                const isLocked = role === 'SUPER_ADMIN' || role === 'ADMIN';
                return (
                  <label
                    key={`metric-role-${role}`}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      checked
                        ? 'bg-teal-50 border-teal-200 text-teal-900'
                        : 'bg-white border-slate-200 text-slate-500'
                    } ${!canEdit || isLocked ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                  >
                    <input
                      type="checkbox"
                      disabled={!canEdit || isLocked}
                      checked={checked}
                      onChange={() => toggleRoleInList('metricVisibilityRoles', role)}
                      className="accent-[#00C6A6]"
                    />
                    <span>{ROLE_DISPLAY_LABELS[role] || role}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 3. DASHBOARD DISPLAY DEFAULTS */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/60 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center">
            <Layout className="w-4 h-4 text-slate-700" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">3. Admin CMS Home Display Defaults</h3>
            <p className="text-[11px] text-slate-500">
              Controls section availability and default presentation alongside the Dashboard Layout Manager.
            </p>
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={settings.sectionEnabled}
              onChange={(e) => setSettings((p) => ({ ...p, sectionEnabled: e.target.checked }))}
              className="mt-0.5 w-4 h-4 accent-[#00C6A6]"
            />
            <div>
              <span className="text-xs font-bold text-slate-900 block">
                Enable Section on Admin CMS Home
              </span>
              <span className="text-[11px] text-slate-500 block mt-0.5">
                Show B2B Agent Activity &amp; Performance on the Home Command Centre.
              </span>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={settings.defaultExpanded}
              onChange={(e) => setSettings((p) => ({ ...p, defaultExpanded: e.target.checked }))}
              className="mt-0.5 w-4 h-4 accent-[#00C6A6]"
            />
            <div>
              <span className="text-xs font-bold text-slate-900 block">
                Expanded by Default
              </span>
              <span className="text-[11px] text-slate-500 block mt-0.5">
                Admins can still independently collapse or expand it anytime.
              </span>
            </div>
          </label>

          <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60">
            <label className="block text-xs font-bold text-slate-900 mb-1.5">
              Default Column Layout
            </label>
            <select
              disabled={!canEdit}
              value={settings.defaultColumnSpan}
              onChange={(e) =>
                setSettings((p) => ({
                  ...p,
                  defaultColumnSpan: e.target.value === 'half' ? 'half' : 'full'
                }))
              }
              className="w-full px-3 py-1.5 text-xs font-bold bg-white border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="full">Full Width (1 Column — Recommended)</option>
              <option value="half">Two-Column Width (Half)</option>
            </select>
          </div>
        </div>

        {settings.updatedAt && (
          <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/50 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <span>
              Last updated: <strong>{new Date(settings.updatedAt).toLocaleString('en-GB')}</strong>
              {settings.updatedByName ? ` by ${settings.updatedByName}` : ''}
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              Firestore: system_settings/dashboard_agent_activity
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
