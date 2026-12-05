import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Lock,
  ChevronRight,
  Search,
  ExternalLink
} from 'lucide-react';
import {
  AuthoritativeFinancialSnapshot,
  DashboardNavigationFilter,
  PaymentDueGroup,
  formatReadableDateGB
} from '../../../services/dashboardMetricsService';
import { formatDisplayMoney } from '../../../services/displayCurrencyService';

interface FinancialSnapshotSectionProps {
  snapshot: AuthoritativeFinancialSnapshot;
  columnSpan?: 'full' | 'half';
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

type DueTabKey = 'ALL_DUE' | PaymentDueGroup;

const DUE_TABS: { id: DueTabKey; label: string }[] = [
  { id: 'ALL_DUE', label: 'All Payment Due' },
  { id: 'OVERDUE', label: 'Overdue' },
  { id: 'DUE_TODAY', label: 'Due Today' },
  { id: 'DUE_NEXT_7_DAYS', label: 'Next 7 Days' },
  { id: 'UPCOMING', label: 'Upcoming' },
  { id: 'NO_PAYMENT_DUE', label: 'Settled / No Due' }
];

const PAGE_SIZE = 8;

export const FinancialSnapshotSection: React.FC<FinancialSnapshotSectionProps> = ({
  snapshot,
  columnSpan = 'full',
  onNavigate
}) => {
  const [activeDueTab, setActiveDueTab] = useState<DueTabKey>('ALL_DUE');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const allRatesUnavailable =
    snapshot.hasUnavailableRates &&
    snapshot.convertedCount === 0 &&
    snapshot.activeBookingsCount > 0;

  const formatMoney = (val: number, curr = snapshot.currency, fxUnavailable = false) => {
    if (allRatesUnavailable || fxUnavailable) {
      return `${curr} ${Number(val || 0).toLocaleString()} (FX N/A)`;
    }
    return formatDisplayMoney(val, curr);
  };

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return snapshot.paymentDueRows.filter((row) => {
      if (activeDueTab === 'ALL_DUE') {
        if (row.dueGroup === 'NO_PAYMENT_DUE') return false;
      } else if (row.dueGroup !== activeDueTab) {
        return false;
      }

      if (q) {
        const hay = `${row.bookingReference} ${row.clientName} ${row.agencyName} ${row.destination} ${row.instalmentLabel} ${row.paymentStatus}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [snapshot.paymentDueRows, activeDueTab, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const allDueCount =
    snapshot.dueGroupCounts.OVERDUE +
    snapshot.dueGroupCounts.DUE_TODAY +
    snapshot.dueGroupCounts.DUE_NEXT_7_DAYS +
    snapshot.dueGroupCounts.UPCOMING;

  if (!snapshot.isAuthorized) {
    return (
      <div
        id="cms-financial-snapshot-section"
        className="p-8 bg-slate-50 rounded-xl border border-slate-200 text-center space-y-2.5"
      >
        <Lock className="w-5 h-5 text-slate-400 mx-auto" />
        <h3 className="text-sm font-bold text-slate-900">Financial Snapshot Restricted</h3>
        <p className="text-xs text-slate-500 max-w-md mx-auto">
          Booking revenue, verified receipts, instalment balances, supplier payables, and margin figures are restricted to authorised Admin and Finance users.
        </p>
      </div>
    );
  }

  return (
    <div id="cms-financial-snapshot-section" className="space-y-5">
      {/* Reconciliation or FX Warning Strip */}
      {(snapshot.reconciliationIssuesCount > 0 || snapshot.hasUnavailableRates) && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {snapshot.reconciliationIssuesCount > 0 && (
                <strong className="font-semibold">
                  {snapshot.reconciliationIssuesCount} booking financial record(s) flagged for review.
                </strong>
              )}
              {snapshot.reconciliationIssuesCount > 0 && snapshot.hasUnavailableRates ? ' ' : ''}
              {snapshot.hasUnavailableRates && (
                <span>
                  {snapshot.unavailableCount} currency conversion(s) could not resolve to {snapshot.currency}.
                </span>
              )}
            </span>
          </div>
          <span className="text-[11px] font-medium text-amber-800">
            Verify in Booking Payments Desk
          </span>
        </div>
      )}

      {/* Primary Financial KPI Row */}
      <div
        className={
          columnSpan === 'half'
            ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
            : 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5'
        }
      >
        <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1">
          <div className="text-xs font-semibold text-slate-500">Confirmed Booking Value</div>
          <div className="text-xl font-bold text-slate-900 tabular-nums">
            {formatMoney(snapshot.confirmedBookingValue)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {snapshot.confirmedBookingsCount} confirmed · Active total {formatMoney(snapshot.activeBookingValue)}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1">
          <div className="text-xs font-semibold text-slate-500">Amount Received (Verified)</div>
          <div className="text-xl font-bold text-[#008972] tabular-nums">
            {formatMoney(snapshot.amountReceived)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {snapshot.collectionRate}% collected · Verified receipts only
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1">
          <div className="text-xs font-semibold text-slate-500">Outstanding Balance</div>
          <div className="text-xl font-bold text-amber-700 tabular-nums">
            {formatMoney(snapshot.outstandingAmount)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {snapshot.bookingsWithPaymentPendingCount} booking(s) pending payment
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1">
          <div className="text-xs font-semibold text-slate-500">Payments Overdue</div>
          <div
            className={`text-xl font-bold tabular-nums ${
              snapshot.paymentsOverdueAmount > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {formatMoney(snapshot.paymentsOverdueAmount)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {snapshot.overdueTranchesCount} overdue · {formatMoney(snapshot.paymentsDueTodayAmount)} due today
          </div>
        </div>
      </div>

      {/* Secondary Due Horizon + Collection & Margin Strip */}
      <div
        className={
          columnSpan === 'half'
            ? 'grid grid-cols-1 gap-3'
            : 'grid grid-cols-1 lg:grid-cols-3 gap-3.5'
        }
      >
        <div className="p-3.5 rounded-xl bg-white border border-slate-200/80 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Due Horizon Breakdown</span>
            <span className="text-[11px] text-slate-500 tabular-nums">Next 7d & Upcoming</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
            <div>
              <div className="text-[11px] text-slate-500">Due Next 7 Days</div>
              <div className="font-bold text-slate-900">{formatMoney(snapshot.paymentsDueSoonAmount)}</div>
              <div className="text-[10px] text-slate-400">{snapshot.dueSoonTranchesCount} instalment(s)</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Upcoming Instalments</div>
              <div className="font-bold text-slate-900">{formatMoney(snapshot.upcomingInstalmentsAmount)}</div>
              <div className="text-[10px] text-slate-400">{snapshot.upcomingTranchesCount} instalment(s)</div>
            </div>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200/80 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Collection Progress</span>
            <span className="font-bold text-[#008972] tabular-nums">{snapshot.collectionRate}%</span>
          </div>
          <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden flex">
            <div
              style={{ width: `${Math.min(100, snapshot.collectionRate)}%` }}
              className="bg-[#00C6A6] h-full"
            />
            <div
              style={{ width: `${Math.min(100, Math.max(0, 100 - snapshot.collectionRate))}%` }}
              className="bg-amber-400 h-full"
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
            <span>Received: {formatMoney(snapshot.amountReceived)}</span>
            <span>Due: {formatMoney(snapshot.outstandingAmount)}</span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200/80 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Supplier Payables & Margin</span>
            <span className="font-bold text-slate-900 tabular-nums">{snapshot.marginPercentage}% est.</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
            <div>
              <div className="text-[11px] text-slate-500">Supplier Cost Base</div>
              <div className="font-bold text-slate-800">{formatMoney(snapshot.supplierPayables)}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Est. Gross Margin</div>
              <div className="font-bold text-[#008972]">{formatMoney(snapshot.estimatedGrossMargin)}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Booking & Payment Due Visibility Table */}
      <div className="space-y-3 pt-1">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-xs sm:text-sm font-bold text-slate-900">
              Booking & Payment Due Schedule
            </h3>
            <p className="text-[11px] text-slate-500">
              Authoritative instalments and booking balances synced to Booking Payment Schedules.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                id="financial-due-search-input"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search booking, client, agency..."
                className="pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-[#00C6A6] outline-hidden w-56"
              />
            </div>

            <button
              type="button"
              id="btn-goto-finance-ledger"
              onClick={() => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <span>All Bookings</span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>
          </div>
        </div>

        {/* Due Date Group Tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          {DUE_TABS.map((tab) => {
            const count =
              tab.id === 'ALL_DUE' ? allDueCount : snapshot.dueGroupCounts[tab.id];
            const isSelected = activeDueTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                id={`fin-due-tab-${tab.id.toLowerCase()}`}
                onClick={() => {
                  setActiveDueTab(tab.id);
                  setPage(1);
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                  isSelected
                    ? 'bg-slate-900 text-white'
                    : tab.id === 'OVERDUE' && count > 0
                      ? 'bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200'
                      : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80'
                }`}
              >
                {tab.label} ({count})
              </button>
            );
          })}
        </div>

        {/* Structured Table */}
        {filteredRows.length === 0 ? (
          <div className="py-8 px-4 text-center rounded-xl bg-slate-50/70 border border-slate-200/70 text-xs text-slate-500">
            No booking payment records match this filter.
          </div>
        ) : (
          <div className="border border-slate-200/90 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-2.5 px-3 whitespace-nowrap">Booking ID</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Client / Agency</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Destination</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Due Date</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Instalment</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Due Amount</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Paid</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Outstanding</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {pageRows.map((row) => {
                    const statusColor =
                      row.paymentStatus === 'OVERDUE'
                        ? 'text-rose-700 font-bold'
                        : row.paymentStatus === 'DUE_TODAY'
                          ? 'text-amber-700 font-bold'
                          : row.paymentStatus === 'REVIEW_REQUIRED'
                            ? 'text-amber-800 font-bold'
                            : row.paymentStatus === 'PAID'
                              ? 'text-[#008972] font-semibold'
                              : 'text-slate-700 font-semibold';

                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {row.bookingReference}
                        </td>
                        <td className="py-2.5 px-3 min-w-[150px]">
                          <div className="font-semibold text-slate-900 truncate max-w-[200px]">
                            {row.clientName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                            {row.agencyName}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                          {row.destination}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-700">
                          {row.dueDate ? formatReadableDateGB(row.dueDate) : 'Not scheduled'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                          {row.instalmentLabel}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                          {formatMoney(row.dueAmount, row.currency, row.fxUnavailable)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-[#008972] whitespace-nowrap">
                          {formatMoney(row.amountPaid, row.currency, row.fxUnavailable)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-slate-900 whitespace-nowrap">
                          {formatMoney(row.outstandingAmount, row.currency, row.fxUnavailable)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={statusColor} title={row.reviewReason}>
                            {row.paymentStatus.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS', row.bookingId, {
                                bookingDeskSection: 'PAYMENTS'
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-900 hover:border-slate-900 text-slate-700 hover:text-white text-[11px] font-semibold transition-colors cursor-pointer"
                          >
                            <span>Open Booking</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {filteredRows.length > PAGE_SIZE && (
              <div className="px-3.5 py-2.5 bg-slate-50 border-t border-slate-200/80 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                <span>
                  Showing {(safePage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safePage * PAGE_SIZE, filteredRows.length)} of {filteredRows.length} records
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer font-semibold"
                  >
                    Previous
                  </button>
                  <span className="px-2 font-semibold text-slate-700">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer font-semibold"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
