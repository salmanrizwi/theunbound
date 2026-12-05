import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ArrowRight,
  AlertCircle,
  Clock
} from 'lucide-react';
import {
  DashboardNavigationFilter,
  NeedsAttentionGroup,
  NeedsAttentionItem,
  formatReadableDateGB
} from '../../../services/dashboardMetricsService';

interface NeedsAttentionSectionProps {
  items: NeedsAttentionItem[];
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

const GROUP_LABELS: Record<NeedsAttentionGroup, string> = {
  OVERDUE_ACTIONS: 'Overdue Actions',
  PAYMENTS_DUE: 'Payments Due',
  UPCOMING_SERVICES: 'Upcoming Services',
  UNASSIGNED_LEADS: 'Unassigned Leads',
  PENDING_APPROVALS: 'Pending Approvals',
  TASKS_ATTENTION: 'Tasks Due',
  SUPPLIER_CONFIRMATIONS: 'Supplier Confirmations',
  BOOKING_DOC_ISSUES: 'Booking & Quote Issues'
};

const GROUP_ORDER: NeedsAttentionGroup[] = [
  'OVERDUE_ACTIONS',
  'PAYMENTS_DUE',
  'UPCOMING_SERVICES',
  'SUPPLIER_CONFIRMATIONS',
  'TASKS_ATTENTION',
  'UNASSIGNED_LEADS',
  'PENDING_APPROVALS',
  'BOOKING_DOC_ISSUES'
];

export const NeedsAttentionSection: React.FC<NeedsAttentionSectionProps> = ({
  items,
  onNavigate
}) => {
  const [selectedGroup, setSelectedGroup] = useState<'ALL' | NeedsAttentionGroup>('ALL');
  const [visibleLimit, setVisibleLimit] = useState<number>(10);

  const groupCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: items.length };
    GROUP_ORDER.forEach((g) => {
      counts[g] = 0;
    });
    items.forEach((item) => {
      counts[item.group] = (counts[item.group] || 0) + 1;
    });
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (selectedGroup === 'ALL') return items;
    return items.filter((item) => item.group === selectedGroup);
  }, [items, selectedGroup]);

  const displayedItems = filteredItems.slice(0, visibleLimit);
  const overdueCount = items.filter((i) => i.dueState === 'OVERDUE').length;
  const dueTodayCount = items.filter((i) => i.dueState === 'DUE_TODAY').length;

  return (
    <div id="cms-needs-attention-section" className="space-y-4">
      {/* Actionable Group Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            id="na-filter-all"
            onClick={() => {
              setSelectedGroup('ALL');
              setVisibleLimit(10);
            }}
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums ${
              selectedGroup === 'ALL'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80'
            }`}
          >
            All ({groupCounts.ALL || 0})
          </button>

          {GROUP_ORDER.map((group) => {
            const count = groupCounts[group] || 0;
            if (count === 0 && selectedGroup !== group) return null;
            const isSelected = selectedGroup === group;
            return (
              <button
                key={group}
                type="button"
                id={`na-filter-${group.toLowerCase()}`}
                onClick={() => {
                  setSelectedGroup(group);
                  setVisibleLimit(10);
                }}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums ${
                  isSelected
                    ? 'bg-slate-900 text-white'
                    : group === 'OVERDUE_ACTIONS' && count > 0
                      ? 'bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200'
                      : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80'
                }`}
              >
                {GROUP_LABELS[group]} ({count})
              </button>
            );
          })}
        </div>

        {/* Inline Urgency Summary (Zero-pill metadata) */}
        <div className="text-xs text-slate-500 tabular-nums">
          <strong className={overdueCount > 0 ? 'text-rose-700 font-semibold' : 'text-slate-700 font-semibold'}>
            {overdueCount} overdue
          </strong>
          {' · '}
          <strong className={dueTodayCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-700 font-semibold'}>
            {dueTodayCount} due today
          </strong>
          {' · '}
          <span>{items.length} total open</span>
        </div>
      </div>

      {/* Record-Level Actionable List */}
      {filteredItems.length === 0 ? (
        <div className="py-10 px-4 text-center rounded-xl bg-slate-50/70 border border-slate-200/70 space-y-2">
          <CheckCircle2 className="w-6 h-6 text-[#008972] mx-auto" />
          <h3 className="text-sm font-bold text-slate-900">All clear — no pending exceptions</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            There are no overdue payments, missed tasks, unallocated services, unassigned leads, or pending approvals in this view.
          </p>
        </div>
      ) : (
        <div className="border border-slate-200/80 rounded-xl overflow-hidden divide-y divide-slate-100">
          {displayedItems.map((item) => {
            const isOverdue = item.dueState === 'OVERDUE';
            const isCritical = item.priority === 'CRITICAL';
            const isDueToday = item.dueState === 'DUE_TODAY';

            return (
              <div
                key={item.id}
                className="px-4 py-3.5 bg-white hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div
                    className={`mt-0.5 shrink-0 ${
                      isOverdue || isCritical
                        ? 'text-rose-600'
                        : isDueToday
                          ? 'text-amber-600'
                          : 'text-slate-400'
                    }`}
                  >
                    {isOverdue || isCritical ? (
                      <AlertCircle className="w-4 h-4" />
                    ) : (
                      <Clock className="w-4 h-4" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    {/* Headline + Status Metadata */}
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-xs sm:text-[13px] font-bold text-slate-900">
                        {item.title}
                      </span>
                      <span
                        className={`text-[11px] font-semibold ${
                          isOverdue
                            ? 'text-rose-700'
                            : isDueToday
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        · {GROUP_LABELS[item.group]}
                      </span>
                      {item.statusLabel && (
                        <span className="text-[11px] text-slate-500">· {item.statusLabel}</span>
                      )}
                    </div>

                    {/* Specific Record-Level Message */}
                    <p className="text-xs text-slate-600 leading-relaxed">{item.description}</p>

                    {/* Structured Inline Record Metadata */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 tabular-nums">
                      {item.recordRef && (
                        <span>
                          Ref: <strong className="text-slate-700 font-mono">{item.recordRef}</strong>
                        </span>
                      )}
                      {item.assigneeName && (
                        <span>
                          {item.recordRef ? '· ' : ''}Owner: <strong className="text-slate-700 font-medium">{item.assigneeName}</strong>
                        </span>
                      )}
                      {item.dueDate && (
                        <span>
                          · {isOverdue ? 'Due was' : 'Date'}:{' '}
                          <strong className={isOverdue ? 'text-rose-700 font-semibold' : 'text-slate-700 font-medium'}>
                            {formatReadableDateGB(item.dueDate)}
                          </strong>
                        </span>
                      )}
                      {item.whyText && <span>· {item.whyText}</span>}
                    </div>
                  </div>
                </div>

                {/* Direct Record Open Action */}
                <button
                  type="button"
                  id={`btn-action-${item.id}`}
                  onClick={() =>
                    onNavigate(item.section, item.subTab, item.recordId, item.filterPreset)
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shrink-0 self-end sm:self-center cursor-pointer ${
                    isOverdue || isCritical
                      ? 'bg-rose-600 hover:bg-rose-700 text-white'
                      : 'bg-white hover:bg-slate-900 border border-slate-200 hover:border-slate-900 text-slate-800 hover:text-white'
                  }`}
                >
                  <span>{item.actionLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination / Show More */}
      {filteredItems.length > visibleLimit && (
        <div className="flex items-center justify-between pt-1 text-xs text-slate-500">
          <span className="tabular-nums">
            Showing {displayedItems.length} of {filteredItems.length} items
          </span>
          <button
            type="button"
            onClick={() => setVisibleLimit((prev) => prev + 10)}
            className="font-semibold text-[#008972] hover:underline cursor-pointer"
          >
            Show 10 more
          </button>
        </div>
      )}
    </div>
  );
};
