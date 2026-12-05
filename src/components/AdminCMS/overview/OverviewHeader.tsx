import React from 'react';
import {
  Calendar,
  RefreshCw,
  DollarSign,
  Clock,
  SlidersHorizontal,
  Save,
  RotateCcw,
  ChevronsUpDown,
  ChevronsDownUp,
  Plus,
  Package,
  Check
} from 'lucide-react';
import { CurrencyCode, User } from '../../../types';
import {
  DashboardNavigationFilter,
  DateRangeOption
} from '../../../services/dashboardMetricsService';
import { canUserEditDisplayCurrency } from '../../../services/displayCurrencyService';

interface OverviewHeaderProps {
  currentUser: User | null;
  selectedDateRange: DateRangeOption;
  onSelectDateRange: (opt: DateRangeOption) => void;
  customStartDate: string;
  customEndDate: string;
  onChangeCustomStart: (val: string) => void;
  onChangeCustomEnd: (val: string) => void;
  selectedCurrency: CurrencyCode;
  onSelectCurrency: (curr: CurrencyCode) => void;
  lastUpdated: Date;
  onRefresh: () => void;
  isRefreshing: boolean;
  comparisonLabel: string;
  onNavigate?: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
  // Layout Manager Props
  isLayoutEditMode: boolean;
  hasUnsavedLayoutChanges: boolean;
  isSavingLayout: boolean;
  allSectionsExpanded: boolean;
  onToggleLayoutEditMode: () => void;
  onSaveLayout: () => void;
  onResetLayout: () => void;
  onToggleExpandAll: () => void;
}

const SUPPORTED_CURRENCIES: CurrencyCode[] = [
  'USD',
  'EUR',
  'GBP',
  'INR',
  'AED',
  'SGD',
  'AUD',
  'JPY',
  'CAD',
  'CHF',
  'THB'
];

export const OverviewHeader: React.FC<OverviewHeaderProps> = ({
  currentUser,
  selectedDateRange,
  onSelectDateRange,
  customStartDate,
  customEndDate,
  onChangeCustomStart,
  onChangeCustomEnd,
  selectedCurrency,
  onSelectCurrency,
  lastUpdated,
  onRefresh,
  isRefreshing,
  comparisonLabel,
  onNavigate,
  isLayoutEditMode,
  hasUnsavedLayoutChanges,
  isSavingLayout,
  allSectionsExpanded,
  onToggleLayoutEditMode,
  onSaveLayout,
  onResetLayout,
  onToggleExpandAll
}) => {
  const dateOptions: { id: DateRangeOption; label: string }[] = [
    { id: 'TODAY', label: 'Today' },
    { id: 'YESTERDAY', label: 'Yesterday' },
    { id: 'THIS_WEEK', label: 'This Week' },
    { id: 'LAST_WEEK', label: 'Last Week' },
    { id: 'THIS_MONTH', label: 'This Month' },
    { id: 'LAST_MONTH', label: 'Last Month' },
    { id: 'CUSTOM', label: 'Custom' }
  ];

  const firstName = currentUser?.name ? currentUser.name.split(' ')[0] : 'Admin';
  const greeting =
    new Date().getHours() < 12
      ? 'Good morning'
      : new Date().getHours() < 18
        ? 'Good afternoon'
        : 'Good evening';

  return (
    <header
      id="cms-overview-header"
      className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 space-y-4"
    >
      {/* Top Row: Command Centre Identity + Primary Actions + Layout Manager Trigger */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 font-medium">
            <span className="text-[#008972] font-semibold">
              {greeting}, {firstName}
            </span>
            <span>·</span>
            <span>{currentUser?.role || 'ADMIN'}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Clock className="w-3 h-3 text-slate-400" />
              Updated {lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            TheUnbound Business Command Centre
          </h1>
          <p className="text-xs text-slate-500 max-w-2xl">
            Authoritative bookings, leads, quotations, payment schedules, ground dispatch, and team workload across live Firestore records.
          </p>
        </div>

        {/* Action & Layout Control Cluster */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            id="cms-header-create-quote-btn"
            onClick={() => onNavigate?.('LEAD_MANAGEMENT', 'BUILDER', 'new')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Quote</span>
          </button>

          <button
            type="button"
            id="cms-header-add-product-btn"
            onClick={() => onNavigate?.('PRODUCT_MANAGEMENT', 'PRODUCTS')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
          >
            <Package className="w-3.5 h-3.5 text-slate-500" />
            <span>Products</span>
          </button>

          <div className="w-px h-5 bg-slate-200 mx-0.5 hidden sm:block" />

          {/* Expand / Collapse All */}
          <button
            type="button"
            id="cms-toggle-expand-all-btn"
            onClick={onToggleExpandAll}
            title={allSectionsExpanded ? 'Collapse all dashboard sections' : 'Expand all dashboard sections'}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
          >
            {allSectionsExpanded ? (
              <>
                <ChevronsDownUp className="w-3.5 h-3.5 text-slate-500" />
                <span>Collapse All</span>
              </>
            ) : (
              <>
                <ChevronsUpDown className="w-3.5 h-3.5 text-slate-500" />
                <span>Expand All</span>
              </>
            )}
          </button>

          {/* Configure Layout Mode Toggle */}
          <button
            type="button"
            id="cms-customize-layout-btn"
            onClick={onToggleLayoutEditMode}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
              isLayoutEditMode
                ? 'bg-slate-900 border-slate-900 text-white'
                : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{isLayoutEditMode ? 'Done Customizing' : 'Customize Layout'}</span>
          </button>

          {/* Refresh */}
          <button
            type="button"
            id="cms-refresh-metrics-btn"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Refresh live dashboard data"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#008972]' : 'text-slate-500'}`} />
            <span className="hidden sm:inline">{isRefreshing ? 'Syncing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Layout Manager Edit Toolbar (Shown when customizing OR unsaved changes exist) */}
      {(isLayoutEditMode || hasUnsavedLayoutChanges) && (
        <div
          id="cms-layout-manager-toolbar"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-slate-50 border border-[#00C6A6]/40"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold text-slate-900">
              Dashboard Layout Manager
              {hasUnsavedLayoutChanges && (
                <span className="ml-2 text-[#008972] font-semibold">· Unsaved changes</span>
              )}
            </div>
            <p className="text-[11px] text-slate-600">
              Drag sections or use Move Up / Move Down to reorder, and toggle Full (1-column) or Half (2-column) width per section.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              id="cms-layout-reset-btn"
              onClick={onResetLayout}
              disabled={isSavingLayout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset to Default</span>
            </button>

            <button
              type="button"
              id="cms-layout-save-btn"
              onClick={onSaveLayout}
              disabled={isSavingLayout}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {hasUnsavedLayoutChanges ? (
                <Save className="w-3.5 h-3.5" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>{isSavingLayout ? 'Saving...' : 'Save Layout'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Global Filter Bar: KPI Period + Global Display Currency */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-500 mr-1 inline-flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <span>KPI Period:</span>
          </span>
          {dateOptions.map((opt) => {
            const isSelected = selectedDateRange === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                id={`date-pill-${opt.id.toLowerCase()}`}
                onClick={() => onSelectDateRange(opt.id)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 border border-slate-200/80'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-slate-500 tabular-nums">
            Period: <strong className="text-slate-800 font-semibold">{comparisonLabel}</strong>
          </span>

          <div
            className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200/80"
            title={
              canUserEditDisplayCurrency(currentUser)
                ? 'Switch Global Display Currency'
                : 'Global Display Currency is managed by Admin'
            }
          >
            <DollarSign className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-xs font-medium text-slate-500">Currency:</span>
            <select
              id="cms-currency-select"
              value={selectedCurrency}
              disabled={!canUserEditDisplayCurrency(currentUser)}
              onChange={(e) => onSelectCurrency(e.target.value as CurrencyCode)}
              className={`bg-transparent text-xs font-bold text-slate-900 border-none outline-hidden ${
                canUserEditDisplayCurrency(currentUser) ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
              }`}
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Custom Date Pickers */}
      {selectedDateRange === 'CUSTOM' && (
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/80 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <span>From</span>
            <input
              type="date"
              value={customStartDate}
              onChange={(e) => onChangeCustomStart(e.target.value)}
              className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-800 tabular-nums"
            />
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <span>To</span>
            <input
              type="date"
              value={customEndDate}
              onChange={(e) => onChangeCustomEnd(e.target.value)}
              className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-800 tabular-nums"
            />
          </label>
          <span className="text-[11px] text-slate-500">
            Aggregates KPI metrics and performance window within this custom date range.
          </span>
        </div>
      )}
    </header>
  );
};
