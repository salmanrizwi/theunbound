import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Clock,
  ChevronRight,
  ExternalLink
} from 'lucide-react';
import { CalendarTask } from '../../../types';
import {
  DashboardNavigationFilter,
  TeamWorkloadSummary,
  formatLocalIsoDate,
  formatReadableDateGB,
  isTaskPending,
  resolveTaskEffectiveDueDate
} from '../../../services/dashboardMetricsService';

interface TeamWorkloadAndTasksSectionProps {
  workload: TeamWorkloadSummary;
  tasks: CalendarTask[];
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

export const TeamWorkloadAndTasksSection: React.FC<TeamWorkloadAndTasksSectionProps> = ({
  workload,
  tasks,
  onNavigate
}) => {
  const [activeTab, setActiveTab] = useState<'WORKLOAD' | 'TASKS'>('WORKLOAD');

  const todayStr = formatLocalIsoDate(new Date());
  const { overdueTasks, todayTasks, upcomingTasks, totalPendingTasks } = useMemo(() => {
    const pending = (tasks || []).filter(isTaskPending);
    const overdue: CalendarTask[] = [];
    const today: CalendarTask[] = [];
    const upcoming: CalendarTask[] = [];

    for (const t of pending) {
      const due = resolveTaskEffectiveDueDate(t);
      if (due && due < todayStr) {
        overdue.push(t);
      } else if (due && due === todayStr) {
        today.push(t);
      } else {
        upcoming.push(t);
      }
    }

    overdue.sort((a, b) => resolveTaskEffectiveDueDate(a).localeCompare(resolveTaskEffectiveDueDate(b)));
    upcoming.sort((a, b) =>
      (resolveTaskEffectiveDueDate(a) || '9999-12-31').localeCompare(
        resolveTaskEffectiveDueDate(b) || '9999-12-31'
      )
    );

    return {
      overdueTasks: overdue,
      todayTasks: today,
      upcomingTasks: upcoming,
      totalPendingTasks: pending.length
    };
  }, [tasks, todayStr]);

  const countBtnClass =
    'inline-flex items-center justify-end min-w-[40px] px-2 py-1 rounded-md text-xs font-semibold tabular-nums text-slate-900 hover:bg-[#00C6A6]/15 hover:text-[#008972] transition-colors cursor-pointer';

  return (
    <div id="cms-team-workload-section" className="space-y-4">
      {/* Mode Switcher + Summary Metadata */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200/80">
          <button
            type="button"
            id="team-tab-workload"
            onClick={() => setActiveTab('WORKLOAD')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'WORKLOAD'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Team Workload ({workload.members.length})
          </button>
          <button
            type="button"
            id="team-tab-tasks"
            onClick={() => setActiveTab('TASKS')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
              activeTab === 'TASKS'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Task Backlog ({totalPendingTasks})
          </button>
        </div>

        <div className="text-xs text-slate-500 tabular-nums">
          <span>
            <strong className="text-slate-800 font-semibold">{workload.members.length}</strong> internal team member(s)
          </span>
          {' · '}
          <span className={overdueTasks.length > 0 ? 'text-rose-700 font-semibold' : ''}>
            {overdueTasks.length} overdue tasks
          </span>
          {' · '}
          <span>{todayTasks.length} due today</span>
        </div>
      </div>

      {activeTab === 'WORKLOAD' ? (
        <div className="border border-slate-200/90 rounded-xl overflow-hidden">
          {workload.members.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-500 bg-slate-50/60">
              No active internal team members found in User Directory.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-2.5 px-3.5 whitespace-nowrap">Team Member</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Role</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Pending Leads</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Total Assigned Leads</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Bookings</th>
                    <th className="py-2.5 px-3 whitespace-nowrap text-right">Pending Tasks</th>
                    <th className="py-2.5 px-3.5 whitespace-nowrap text-right">Active Workload</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {workload.members.map((member) => (
                    <tr key={member.uid} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-3.5 min-w-[180px]">
                        <div className="font-semibold text-slate-900">{member.name}</div>
                        <div className="text-[11px] text-slate-500 truncate max-w-[240px]">
                          {member.email}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 font-medium">
                        {member.roleLabel}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          title={`Open pending leads assigned to ${member.name}`}
                          onClick={() =>
                            onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                              accountManagerId: member.uid,
                              accountManagerName: member.name,
                              leadStatusMode: 'PENDING'
                            })
                          }
                          className={countBtnClass}
                        >
                          {member.pendingLeadsCount}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          title={`Open all leads assigned to ${member.name}`}
                          onClick={() =>
                            onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                              accountManagerId: member.uid,
                              accountManagerName: member.name,
                              leadStatusMode: 'ALL'
                            })
                          }
                          className={countBtnClass}
                        >
                          {member.totalAssignedLeadsCount}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          title={`Open bookings assigned to ${member.name}`}
                          onClick={() =>
                            onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS', undefined, {
                              bookingAccountManager: member.name
                            })
                          }
                          className={countBtnClass}
                        >
                          {member.bookingsCount}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          title={`Open pending tasks assigned to ${member.name}`}
                          onClick={() =>
                            onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', undefined, {
                              taskAssigneeUid: member.uid,
                              taskAssigneeEmail: member.email,
                              taskAssigneeName: member.name,
                              taskQuickFilter: 'PENDING'
                            })
                          }
                          className={countBtnClass}
                        >
                          {member.pendingTasksCount}
                        </button>
                      </td>
                      <td className="py-2.5 px-3.5 text-right whitespace-nowrap font-bold text-slate-900 tabular-nums">
                        {member.totalActiveWorkload}
                      </td>
                    </tr>
                  ))}

                  {/* All Team Members Total Row */}
                  <tr className="bg-slate-50/90 border-t border-slate-200 font-semibold">
                    <td className="py-2.5 px-3.5 text-slate-900 font-bold" colSpan={2}>
                      All Team Members (Assigned Total)
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                            leadStatusMode: 'PENDING'
                          })
                        }
                        className={`${countBtnClass} font-bold text-[#008972]`}
                      >
                        {workload.totals.pendingLeadsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                            leadStatusMode: 'ALL'
                          })
                        }
                        className={`${countBtnClass} font-bold text-[#008972]`}
                      >
                        {workload.totals.totalAssignedLeadsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')}
                        className={`${countBtnClass} font-bold text-[#008972]`}
                      >
                        {workload.totals.bookingsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', undefined, {
                            taskQuickFilter: 'PENDING'
                          })
                        }
                        className={`${countBtnClass} font-bold text-[#008972]`}
                      >
                        {workload.totals.pendingTasksCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3.5 text-right whitespace-nowrap font-bold text-slate-900 tabular-nums">
                      {workload.totals.totalActiveWorkload}
                    </td>
                  </tr>

                  {/* Separate Unassigned Visibility Row (Never auto-assigned) */}
                  <tr className="bg-amber-50/50 border-t border-amber-200/70">
                    <td className="py-2.5 px-3.5" colSpan={2}>
                      <span className="font-bold text-amber-900">Unassigned Queue</span>
                      <span className="text-[11px] text-amber-800 ml-2">
                        · Not auto-assigned to any team member
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                            leadStatusMode: 'UNASSIGNED'
                          })
                        }
                        className="inline-flex items-center justify-end min-w-[40px] px-2 py-1 rounded-md text-xs font-bold tabular-nums text-amber-900 hover:bg-amber-100 cursor-pointer"
                      >
                        {workload.unassigned.pendingLeadsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('LEAD_MANAGEMENT', 'LEADS', undefined, {
                            leadStatusMode: 'UNASSIGNED'
                          })
                        }
                        className="inline-flex items-center justify-end min-w-[40px] px-2 py-1 rounded-md text-xs font-bold tabular-nums text-amber-900 hover:bg-amber-100 cursor-pointer"
                      >
                        {workload.unassigned.totalAssignedLeadsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS', undefined, {
                            bookingAccountManager: 'UNASSIGNED'
                          })
                        }
                        className="inline-flex items-center justify-end min-w-[40px] px-2 py-1 rounded-md text-xs font-bold tabular-nums text-amber-900 hover:bg-amber-100 cursor-pointer"
                      >
                        {workload.unassigned.bookingsCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', undefined, {
                            taskQuickFilter: 'UNASSIGNED'
                          })
                        }
                        className="inline-flex items-center justify-end min-w-[40px] px-2 py-1 rounded-md text-xs font-bold tabular-nums text-amber-900 hover:bg-amber-100 cursor-pointer"
                      >
                        {workload.unassigned.pendingTasksCount}
                      </button>
                    </td>
                    <td className="py-2.5 px-3.5 text-right whitespace-nowrap font-bold text-amber-900 tabular-nums">
                      {workload.unassigned.pendingLeadsCount +
                        workload.unassigned.bookingsCount +
                        workload.unassigned.pendingTasksCount}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        /* OPERATIONAL TASK BACKLOG TAB */
        <div className="space-y-4">
          {overdueTasks.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/50 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-rose-200/70 flex items-center justify-between text-xs">
                <span className="font-bold text-rose-800 inline-flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                  Overdue Tasks ({overdueTasks.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', undefined, {
                      taskQuickFilter: 'OVERDUE'
                    })
                  }
                  className="text-rose-700 font-semibold hover:underline inline-flex items-center cursor-pointer"
                >
                  View all <ChevronRight className="w-3 h-3 ml-0.5" />
                </button>
              </div>
              <div className="divide-y divide-rose-100 bg-white">
                {overdueTasks.slice(0, 5).map((task) => (
                  <div
                    key={task.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">{task.title}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        Due {formatReadableDateGB(resolveTaskEffectiveDueDate(task))}
                        {(task as any).assignedToName ? ` · ${(task as any).assignedToName}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-900 hover:text-white text-[11px] font-semibold text-slate-700 shrink-0 cursor-pointer"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Due Today */}
            <div className="rounded-xl border border-slate-200/90 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800 inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#008972]" />
                  Due Today ({todayTasks.length})
                </span>
              </div>
              {todayTasks.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500 bg-white">
                  No tasks due today.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 bg-white">
                  {todayTasks.slice(0, 5).map((task) => (
                    <div
                      key={task.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-slate-900 truncate">{task.title}</span>
                      <button
                        type="button"
                        onClick={() => onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS', task.id)}
                        className="text-[#008972] font-semibold hover:underline shrink-0 cursor-pointer"
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Upcoming */}
            <div className="rounded-xl border border-slate-200/90 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800">
                  Upcoming Tasks ({upcomingTasks.length})
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('NOTIFICATIONS_MANAGEMENT', 'TASKS')}
                  className="text-[#008972] font-semibold hover:underline cursor-pointer"
                >
                  Open Tasks
                </button>
              </div>
              {upcomingTasks.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500 bg-white">
                  No upcoming pending tasks scheduled.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 bg-white">
                  {upcomingTasks.slice(0, 5).map((task) => (
                    <div
                      key={task.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-slate-900 truncate">{task.title}</span>
                      <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                        {formatReadableDateGB(resolveTaskEffectiveDueDate(task))}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
