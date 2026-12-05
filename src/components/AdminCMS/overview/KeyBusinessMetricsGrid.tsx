import React from 'react';
import {
  CalendarCheck,
  Users,
  FileText,
  TrendingUp,
  CreditCard,
  Briefcase,
  DollarSign,
  Building2,
  ArrowUpRight,
  ArrowDownRight,
  Lock,
  ChevronRight
} from 'lucide-react';
import {
  DashboardNavigationFilter,
  KeyBusinessMetrics
} from '../../../services/dashboardMetricsService';
import { CurrencyEngine } from '../../../services/currencyEngine';
import { getLeadStatusLabel } from '../../../services/crmOperationsEngine';

interface KeyBusinessMetricsGridProps {
  metrics: KeyBusinessMetrics;
  columnSpan?: 'full' | 'half';
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

export const KeyBusinessMetricsGrid: React.FC<KeyBusinessMetricsGridProps> = ({
  metrics,
  columnSpan = 'full',
  onNavigate
}) => {
  const fx = CurrencyEngine.getInstance();
  const safeNum = (val: unknown): number => {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  };

  const gridClass =
    columnSpan === 'half'
      ? 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
      : 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5';

  const renderDelta = (pct: number, suffix = '%') => {
    const clean = safeNum(pct);
    const isPositive = clean >= 0;
    return (
      <span
        className={`inline-flex items-center text-xs font-semibold tabular-nums ${
          isPositive ? 'text-emerald-700' : 'text-rose-700'
        }`}
      >
        {isPositive ? (
          <ArrowUpRight className="w-3.5 h-3.5 mr-0.5" />
        ) : (
          <ArrowDownRight className="w-3.5 h-3.5 mr-0.5" />
        )}
        {isPositive ? '+' : ''}
        {clean}
        {suffix}
      </span>
    );
  };

  return (
    <div id="cms-key-business-metrics" className={gridClass}>
      {/* CARD 1: Total & Active Bookings */}
      <button
        type="button"
        id="metric-card-total-bookings"
        onClick={() => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Bookings</span>
            <CalendarCheck className="w-4 h-4 text-[#008972] shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.totalBookings.current)}
            </span>
            {renderDelta(metrics.totalBookings.percentChange)}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {safeNum(metrics.totalBookings.activeBookings)} active · vs {safeNum(metrics.totalBookings.previous)} prior period
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-600 tabular-nums truncate">
            <strong className="text-emerald-700 font-semibold">{safeNum(metrics.totalBookings.confirmed)}</strong> Conf
            {' · '}
            <strong className="text-amber-700 font-semibold">{safeNum(metrics.totalBookings.pending)}</strong> Pend
            {' · '}
            <span className="text-slate-500">{safeNum(metrics.totalBookings.cancelled)} Canc</span>
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Open <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 2: Total & Pending Leads */}
      <button
        type="button"
        id="metric-card-total-leads"
        onClick={() => onNavigate('LEAD_MANAGEMENT', 'LEADS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Leads</span>
            <Users className="w-4 h-4 text-slate-600 shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.totalLeads.current)}
            </span>
            {renderDelta(metrics.totalLeads.percentChange)}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            <strong className="text-slate-700 font-semibold">{safeNum(metrics.totalLeads.pendingCount)}</strong> pending open · vs {safeNum(metrics.totalLeads.previous)} prior
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-600 tabular-nums truncate" title={getLeadStatusLabel('CUSTOMISATION_REQUIRED')}>
            <strong className="text-slate-800 font-semibold">{safeNum(metrics.totalLeads.newCount)}</strong> New
            {' · '}
            <strong className="text-slate-800 font-semibold">
              {safeNum(metrics.totalLeads.customisationRequiredCount ?? metrics.totalLeads.qualifiedCount)}
            </strong>{' '}
            Custom
            {' · '}
            <strong className="text-emerald-700 font-semibold">{safeNum(metrics.totalLeads.convertedCount)}</strong> Conv
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Open <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 3: Total Quotations */}
      <button
        type="button"
        id="metric-card-total-quotes"
        onClick={() => onNavigate('LEAD_MANAGEMENT', 'QUOTES')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Total Quotations</span>
            <FileText className="w-4 h-4 text-slate-600 shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.totalQuotes.current)}
            </span>
            {renderDelta(metrics.totalQuotes.percentChange)}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            <strong className="text-slate-700 font-semibold">{safeNum(metrics.totalQuotes.sentCount)}</strong> shared · vs {safeNum(metrics.totalQuotes.previous)} prior
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-600 tabular-nums truncate">
            {safeNum(metrics.totalQuotes.draftCount)} Draft · {safeNum(metrics.totalQuotes.acceptedCount)} Acc · {safeNum(metrics.totalQuotes.convertedCount)} Booked
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Open <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 4: Quote Conversion Rate */}
      <button
        type="button"
        id="metric-card-conversion-rate"
        onClick={() => onNavigate('LEAD_MANAGEMENT', 'QUOTES')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Quote Conversion Rate</span>
            <TrendingUp className="w-4 h-4 text-[#008972] shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.quoteToBookingConversion.ratePercent)}%
            </span>
            {renderDelta(metrics.quoteToBookingConversion.rateChange, ' pts')}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {safeNum(metrics.quoteToBookingConversion.convertedQuotes)} of {safeNum(metrics.quoteToBookingConversion.totalQuotes)} quotes converted
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-500 tabular-nums">
            Prior period: {safeNum(metrics.quoteToBookingConversion.previousRatePercent)}%
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Inspect <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 5: Confirmed & Active Booking Revenue (Zero cancelled bookings or quote totals mixed in) */}
      <button
        type="button"
        id="metric-card-booking-value"
        onClick={() => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Confirmed Revenue</span>
            <DollarSign className="w-4 h-4 text-[#008972] shrink-0" />
          </div>

          {metrics.bookingValue.isAuthorized ? (
            <>
              <div className="mt-2.5 flex items-baseline gap-2.5 flex-wrap">
                <span
                  className={`text-2xl font-bold tracking-tight tabular-nums ${
                    metrics.bookingValue.hasUnavailableRates && (metrics.bookingValue.convertedCount ?? 0) === 0
                      ? 'text-amber-700'
                      : 'text-slate-900'
                  }`}
                >
                  {metrics.bookingValue.hasUnavailableRates && (metrics.bookingValue.convertedCount ?? 0) === 0
                    ? 'FX Unavailable'
                    : fx.format(safeNum(metrics.bookingValue.confirmedValue), metrics.bookingValue.currency)}
                </span>
                {renderDelta(metrics.bookingValue.percentChange)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {metrics.bookingValue.hasUnavailableRates
                  ? `Partial FX: ${safeNum(metrics.bookingValue.unavailableCount)} rate(s) unavailable`
                  : `Active total: ${fx.format(safeNum(metrics.bookingValue.currentTotal), metrics.bookingValue.currency)} · Excl. cancelled`}
              </div>
            </>
          ) : (
            <div className="mt-3 py-1.5 flex items-center gap-2 text-slate-500">
              <Lock className="w-4 h-4 text-slate-400" />
              <span className="text-xs font-semibold">Restricted to Admin / Finance</span>
            </div>
          )}
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          {metrics.bookingValue.isAuthorized ? (
            <span className="text-slate-600 tabular-nums truncate">
              Pending: {fx.format(safeNum(metrics.bookingValue.pendingValue), metrics.bookingValue.currency)}
            </span>
          ) : (
            <span className="text-slate-400">Role-gated revenue</span>
          )}
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Bookings <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 6: Pending Payments & Outstanding */}
      <button
        type="button"
        id="metric-card-pending-payments"
        onClick={() => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Pending Payments</span>
            <CreditCard className="w-4 h-4 text-amber-600 shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5 flex-wrap">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {metrics.pendingPayments.isAuthorized
                ? metrics.pendingPayments.hasUnavailableRates && (metrics.pendingPayments.convertedCount ?? 0) === 0
                  ? 'FX Unavailable'
                  : fx.format(safeNum(metrics.pendingPayments.totalOutstandingAmount), metrics.pendingPayments.currency)
                : safeNum(metrics.pendingPayments.bookingsWithPendingPaymentsCount)}
            </span>
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {safeNum(metrics.pendingPayments.bookingsWithPendingPaymentsCount)} booking(s) with balance due
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="tabular-nums truncate">
            <strong
              className={
                safeNum(metrics.pendingPayments.overduePaymentsCount) > 0
                  ? 'text-rose-700 font-semibold'
                  : 'text-emerald-700 font-semibold'
              }
            >
              {safeNum(metrics.pendingPayments.overduePaymentsCount)} Overdue
            </strong>
            {' · '}
            <span className="text-slate-600">
              {safeNum(metrics.pendingPayments.dueTodayCount)} Today · {safeNum(metrics.pendingPayments.dueSoonCount)} Next 7d
            </span>
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Schedule <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 7: Active B2B Agents & Pending Approvals */}
      <button
        type="button"
        id="metric-card-active-agents"
        onClick={() => onNavigate('ACCOUNT_MANAGEMENT', 'USERS_ACCESS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Active B2B Agents</span>
            <Briefcase className="w-4 h-4 text-slate-600 shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.activeAgents.totalActive)}
            </span>
            {safeNum(metrics.activeAgents.newlyVerifiedInPeriod) > 0 && (
              <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                +{safeNum(metrics.activeAgents.newlyVerifiedInPeriod)} verified
              </span>
            )}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            Approved agency partners · Direct buyers excluded
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-600 tabular-nums truncate">
            <strong
              className={
                safeNum(metrics.activeAgents.pendingVerification) > 0
                  ? 'text-amber-700 font-semibold'
                  : 'text-slate-700 font-semibold'
              }
            >
              {safeNum(metrics.activeAgents.pendingVerification)} Pending Approval
            </strong>
            {' · '}
            {safeNum(metrics.activeAgents.suspendedInactive)} Inactive
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Roster <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>

      {/* CARD 8: Active DMC Suppliers */}
      <button
        type="button"
        id="metric-card-active-suppliers"
        onClick={() => onNavigate('ACCOUNT_MANAGEMENT', 'SUPPLIERS')}
        className="text-left bg-slate-50/60 hover:bg-white rounded-xl border border-slate-200/90 hover:border-[#00C6A6] p-4 transition-all flex flex-col justify-between group cursor-pointer"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">Active DMC Suppliers</span>
            <Building2 className="w-4 h-4 text-slate-600 shrink-0" />
          </div>

          <div className="mt-2.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
              {safeNum(metrics.activeSuppliers.totalActive)}
            </span>
            {safeNum(metrics.activeSuppliers.pendingReview) > 0 && (
              <span className="text-xs font-semibold text-amber-700 tabular-nums">
                {safeNum(metrics.activeSuppliers.pendingReview)} pending approval
              </span>
            )}
          </div>

          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            Hotels, transport, activities, yachts, ferries & guides
          </div>
        </div>

        <div className="mt-3.5 pt-2.5 border-t border-slate-200/70 flex items-center justify-between text-[11px] gap-2">
          <span className="text-slate-600 tabular-nums truncate">
            {safeNum(metrics.activeSuppliers.missingCommercial)} missing terms · {safeNum(metrics.activeSuppliers.missingDocs)} missing docs
          </span>
          <span className="text-[#008972] font-semibold inline-flex items-center shrink-0">
            Directory <ChevronRight className="w-3 h-3 ml-0.5" />
          </span>
        </div>
      </button>
    </div>
  );
};
