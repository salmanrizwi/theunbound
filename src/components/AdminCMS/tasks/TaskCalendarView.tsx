import React, { useState, useMemo } from 'react';
import { 
  ChevronLeft, ChevronRight, Calendar as CalendarIcon, Clock, 
  Plus, CheckCircle, AlertTriangle, User as UserIcon, X,
  ExternalLink, RefreshCw, Trash2, CheckCircle2, AlertCircle,
  FileText, Link as LinkIcon, Edit3, ShieldCheck
} from 'lucide-react';
import { CalendarTask } from '../../../types';
import { 
  getTaskImportanceBadgeColor, 
  getTaskLateInfo, 
  getTaskProgressBadgeColor, 
  getTaskProgressLabel 
} from './taskConstants';

interface TaskCalendarViewProps {
  tasks: CalendarTask[];
  onSelectTask: (task: CalendarTask) => void;
  onAddTaskOnDate: (dateStr: string) => void;
  onToggleComplete: (task: CalendarTask) => void;
  onSyncTask?: (task: CalendarTask) => Promise<void> | void;
  onRemoveSync?: (task: CalendarTask) => Promise<void> | void;
  onRetrySync?: (task: CalendarTask) => Promise<void> | void;
}

export const TaskCalendarView: React.FC<TaskCalendarViewProps> = ({
  tasks,
  onSelectTask,
  onAddTaskOnDate,
  onToggleComplete,
  onSyncTask,
  onRemoveSync,
  onRetrySync
}) => {
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [viewMode, setViewMode] = useState<'MONTH' | 'WEEK'>('MONTH');
  const [activeDrawerTask, setActiveDrawerTask] = useState<CalendarTask | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Keep drawer task updated if tasks list changes
  const liveDrawerTask = useMemo(() => {
    if (!activeDrawerTask) return null;
    return tasks.find(t => t.id === activeDrawerTask.id) || activeDrawerTask;
  }, [tasks, activeDrawerTask]);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  // Navigate calendar
  const handlePrev = () => {
    if (viewMode === 'MONTH') {
      setCurrentDate(new Date(year, month - 1, 1));
    } else {
      const d = new Date(currentDate);
      d.setDate(d.getDate() - 7);
      setCurrentDate(d);
    }
  };

  const handleNext = () => {
    if (viewMode === 'MONTH') {
      setCurrentDate(new Date(year, month + 1, 1));
    } else {
      const d = new Date(currentDate);
      d.setDate(d.getDate() + 7);
      setCurrentDate(d);
    }
  };

  const handleToday = () => {
    setCurrentDate(new Date());
  };

  // Build Month Grid
  const monthDays = useMemo(() => {
    const firstDayIndex = new Date(year, month, 1).getDay(); // 0 = Sun
    const totalDaysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    const days: Array<{
      dateStr: string;
      dayNumber: number;
      isCurrentMonth: boolean;
      isToday: boolean;
    }> = [];

    const todayStr = new Date().toISOString().split('T')[0];

    // Previous month filler days
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const dayNum = prevMonthDays - i;
      const prevMonth = month === 0 ? 11 : month - 1;
      const prevYear = month === 0 ? year - 1 : year;
      const mStr = String(prevMonth + 1).padStart(2, '0');
      const dStr = String(dayNum).padStart(2, '0');
      days.push({
        dateStr: `${prevYear}-${mStr}-${dStr}`,
        dayNumber: dayNum,
        isCurrentMonth: false,
        isToday: false
      });
    }

    // Current month days
    for (let dayNum = 1; dayNum <= totalDaysInMonth; dayNum++) {
      const mStr = String(month + 1).padStart(2, '0');
      const dStr = String(dayNum).padStart(2, '0');
      const dateStr = `${year}-${mStr}-${dStr}`;
      days.push({
        dateStr,
        dayNumber: dayNum,
        isCurrentMonth: true,
        isToday: dateStr === todayStr
      });
    }

    // Next month filler to complete 35 or 42 grid cells
    const remaining = (7 - (days.length % 7)) % 7;
    for (let dayNum = 1; dayNum <= remaining; dayNum++) {
      const nextMonth = month === 11 ? 0 : month + 1;
      const nextYear = month === 11 ? year + 1 : year;
      const mStr = String(nextMonth + 1).padStart(2, '0');
      const dStr = String(dayNum).padStart(2, '0');
      days.push({
        dateStr: `${nextYear}-${mStr}-${dStr}`,
        dayNumber: dayNum,
        isCurrentMonth: false,
        isToday: false
      });
    }

    return days;
  }, [year, month]);

  // Map tasks to dates
  const tasksByDate = useMemo(() => {
    const map: Record<string, CalendarTask[]> = {};
    for (const task of tasks) {
      if (task.status === 'ARCHIVED') continue;
      let dateKey = '';
      if (task.startDate) {
        dateKey = task.startDate;
      } else if (task.dueAt) {
        dateKey = task.dueAt.split('T')[0];
      } else if (task.createdAt) {
        dateKey = task.createdAt.split('T')[0];
      }
      if (dateKey) {
        if (!map[dateKey]) map[dateKey] = [];
        map[dateKey].push(task);
      }
    }
    return map;
  }, [tasks]);

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  return (
    <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
      {/* Calendar Header & Controls */}
      <div className="px-4 sm:px-5 py-4 bg-white border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 tabular-nums">
            {monthNames[month]} {year}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Schedule of team tasks, lead follow-ups, and booking confirmations
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleToday}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            Today
          </button>
          <div className="flex items-center bg-white border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={handlePrev}
              className="p-1.5 hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
              title="Previous"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="h-4 w-px bg-slate-200" />
            <button
              type="button"
              onClick={handleNext}
              className="p-1.5 hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
              title="Next"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Weekday Labels */}
      <div className="grid grid-cols-7 border-b border-slate-200/80 bg-slate-50/70 text-center text-[11px] font-semibold text-slate-500 uppercase tracking-wider py-2">
        <span>Sun</span>
        <span>Mon</span>
        <span>Tue</span>
        <span>Wed</span>
        <span>Thu</span>
        <span>Fri</span>
        <span>Sat</span>
      </div>

      {/* Days Grid */}
      <div className="grid grid-cols-7 divide-x divide-y divide-slate-100 bg-slate-100/40">
        {monthDays.map((day, idx) => {
          const dayTasks = tasksByDate[day.dateStr] || [];
          return (
            <div
              key={idx}
              className={`min-h-[112px] p-2 bg-white transition-colors relative group flex flex-col ${
                !day.isCurrentMonth ? 'bg-slate-50/60 text-slate-300' : ''
              }`}
            >
              {/* Day Number & Add button */}
              <div className="flex items-center justify-between mb-1.5">
                <span
                  className={`text-xs font-semibold tabular-nums w-6 h-6 flex items-center justify-center rounded-full ${
                    day.isToday
                      ? 'bg-[#00C6A6] text-white'
                      : day.isCurrentMonth
                        ? 'text-slate-700'
                        : 'text-slate-400'
                  }`}
                >
                  {day.dayNumber}
                </span>

                <button
                  type="button"
                  onClick={() => onAddTaskOnDate(day.dateStr)}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-slate-400 hover:text-[#008f77] hover:bg-[#00C6A6]/10 transition-all cursor-pointer"
                  title="Add task on this date"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Day Tasks List */}
              <div className="space-y-1 overflow-y-auto flex-1 max-h-24">
                {dayTasks.map(task => {
                  const lateInfo = getTaskLateInfo(task);
                  const isCompleted = task.status === 'COMPLETED';
                  const isGoogleSynced = task.syncWithGoogleCalendar && (task.isSyncedToGoogleCalendar || task.googleCalendarSyncStatus === 'SYNCED');
                  const isGoogleSyncFailed = task.syncWithGoogleCalendar && task.googleCalendarSyncStatus === 'SYNC_FAILED';
                  const isGoogleSyncing = task.googleCalendarSyncStatus === 'SYNCING';

                  return (
                    <div
                      key={task.id}
                      onClick={() => setActiveDrawerTask(task)}
                      className={`px-2 py-1.5 rounded-lg border text-left text-[11px] transition-colors cursor-pointer flex items-center justify-between gap-1 group/item ${
                        isCompleted
                          ? 'bg-slate-50 text-slate-400 line-through border-slate-200/70'
                          : lateInfo.isOverdue
                            ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                            : 'bg-slate-50/80 hover:bg-slate-100/90 border-slate-200/80 text-slate-800'
                      }`}
                    >
                      <div className="truncate flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate font-medium">{task.title}</span>
                          {isGoogleSynced && (
                            <span
                              title="Synced to Google Calendar"
                              className="shrink-0 text-[#008f77]"
                            >
                              <CalendarIcon className="w-2.5 h-2.5" />
                            </span>
                          )}
                          {isGoogleSyncFailed && (
                            <span
                              title={`Google Calendar sync failed: ${task.googleCalendarSyncError || 'Check connection'}`}
                              className="shrink-0 text-rose-600"
                            >
                              <AlertCircle className="w-2.5 h-2.5" />
                            </span>
                          )}
                          {isGoogleSyncing && (
                            <span
                              title="Syncing with Google Calendar..."
                              className="shrink-0 text-[#008f77]"
                            >
                              <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1 text-[10px] text-slate-400 tabular-nums">
                          {task.startTime && <span>{task.startTime}</span>}
                          {task.assignedToName && (
                            <span className="truncate">· {task.assignedToName.split(' ')[0]}</span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleComplete(task);
                        }}
                        className={`p-0.5 rounded cursor-pointer shrink-0 ${
                          isCompleted ? 'text-[#00C6A6]' : 'text-slate-300 hover:text-[#00C6A6]'
                        }`}
                        title={isCompleted ? 'Reopen task' : 'Mark complete'}
                      >
                        <CheckCircle className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Task Details Drawer without leaving Calendar View */}
      {liveDrawerTask && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/25 backdrop-blur-2xs animate-in fade-in duration-150"
          onClick={() => setActiveDrawerTask(null)}
        >
          <div
            className="w-full max-w-md bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Task Details</h3>
                <p className="text-xs text-slate-500 mt-0.5">Quick view and calendar actions</p>
              </div>

              <button
                type="button"
                onClick={() => setActiveDrawerTask(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Content */}
            <div className="p-6 flex-1 overflow-y-auto space-y-6">
              {/* Task Title & Description */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="font-medium text-slate-700">
                    {getTaskProgressLabel(liveDrawerTask.status)}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-medium text-slate-600 capitalize">
                    {(liveDrawerTask.importance || liveDrawerTask.priority || 'Normal').toLowerCase()} priority
                  </span>
                  {liveDrawerTask.category && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500 capitalize">
                        {liveDrawerTask.category.replace(/_/g, ' ').toLowerCase()}
                      </span>
                    </>
                  )}
                </div>

                <h2 className="text-base font-semibold text-slate-900 leading-snug">
                  {liveDrawerTask.title}
                </h2>

                {liveDrawerTask.description && (
                  <p className="text-xs text-slate-600 whitespace-pre-line leading-relaxed bg-slate-50/80 p-3.5 rounded-xl border border-slate-200/70">
                    {liveDrawerTask.description}
                  </p>
                )}
              </div>

              {/* Schedule & Assignee Metadata */}
              <div className="rounded-xl border border-slate-200/80 divide-y divide-slate-100 text-xs">
                <div className="px-4 py-3 flex items-center justify-between">
                  <span className="text-slate-500 flex items-center gap-2">
                    <CalendarIcon className="w-3.5 h-3.5 text-slate-400" />
                    <span>Due Date</span>
                  </span>
                  <span className="font-medium text-slate-900 tabular-nums">
                    {liveDrawerTask.startDate || liveDrawerTask.dueAt?.split('T')[0] || 'Unscheduled'}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between">
                  <span className="text-slate-500 flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span>Time</span>
                  </span>
                  <span className="font-medium text-slate-900 tabular-nums">
                    {liveDrawerTask.startTime || '09:00 AM'}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between">
                  <span className="text-slate-500 flex items-center gap-2">
                    <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                    <span>Assigned To</span>
                  </span>
                  <span className="font-medium text-slate-900">
                    {liveDrawerTask.assignedToName || liveDrawerTask.assignedToEmail || 'Unassigned'}
                  </span>
                </div>

                {(liveDrawerTask.bookingReference || liveDrawerTask.quoteNumber || liveDrawerTask.leadNumber || liveDrawerTask.customerName) && (
                  <div className="px-4 py-3 flex items-center justify-between">
                    <span className="text-slate-500 flex items-center gap-2">
                      <LinkIcon className="w-3.5 h-3.5 text-slate-400" />
                      <span>Related Record</span>
                    </span>
                    <span className="font-medium text-[#008f77] truncate max-w-[200px]">
                      {liveDrawerTask.bookingReference || liveDrawerTask.quoteNumber || liveDrawerTask.leadNumber || liveDrawerTask.customerName}
                    </span>
                  </div>
                )}
              </div>

              {/* Google Calendar Synchronization Section */}
              <div className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/40 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <CalendarIcon className="w-4 h-4 text-[#00C6A6]" />
                    <span className="text-xs font-semibold text-slate-900">Google Calendar Sync</span>
                  </div>

                  {liveDrawerTask.syncWithGoogleCalendar && (liveDrawerTask.isSyncedToGoogleCalendar || liveDrawerTask.googleCalendarSyncStatus === 'SYNCED') ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span>Synced</span>
                    </span>
                  ) : liveDrawerTask.googleCalendarSyncStatus === 'SYNC_FAILED' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                      <span>Sync Failed</span>
                    </span>
                  ) : liveDrawerTask.googleCalendarSyncStatus === 'SYNCING' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#008f77]">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      <span>Syncing...</span>
                    </span>
                  ) : (
                    <span className="text-xs text-slate-500">Not Synced</span>
                  )}
                </div>

                {/* If Not Synced: Direct Sync Button */}
                {(!liveDrawerTask.syncWithGoogleCalendar || (!liveDrawerTask.isSyncedToGoogleCalendar && liveDrawerTask.googleCalendarSyncStatus !== 'SYNCED')) && liveDrawerTask.googleCalendarSyncStatus !== 'SYNC_FAILED' && (
                  <div className="space-y-2.5 pt-1">
                    <p className="text-xs text-slate-500 leading-relaxed">
                      This task is not yet on Google Calendar. Only tasks explicitly selected are synchronized.
                    </p>
                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={async () => {
                        if (onSyncTask) {
                          setActionLoading(true);
                          await onSyncTask(liveDrawerTask);
                          setActionLoading(false);
                        }
                      }}
                      className="w-full py-2 px-3 text-xs font-semibold text-white bg-[#00C6A6] hover:bg-[#00a88d] rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <CalendarIcon className="w-3.5 h-3.5" />
                      <span>Sync with Google Calendar</span>
                    </button>
                  </div>
                )}

                {/* If Synced: Links and Management */}
                {liveDrawerTask.syncWithGoogleCalendar && (liveDrawerTask.isSyncedToGoogleCalendar || liveDrawerTask.googleCalendarSyncStatus === 'SYNCED') && (
                  <div className="space-y-3 pt-1">
                    <div className="text-xs text-slate-600 space-y-1.5 bg-white p-3 rounded-lg border border-slate-200/70">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Account</span>
                        <span className="font-medium text-slate-800">{liveDrawerTask.googleCalendarAccount || 'TheUnbound Workspace'}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Calendar</span>
                        <span className="font-medium text-slate-800">{liveDrawerTask.googleCalendarName || 'TheUnbound Operations Calendar'}</span>
                      </div>
                      {liveDrawerTask.googleCalendarLastSyncedAt && (
                        <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                          <span>Last Synced</span>
                          <span>{new Date(liveDrawerTask.googleCalendarLastSyncedAt).toLocaleDateString()} {new Date(liveDrawerTask.googleCalendarLastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      {(liveDrawerTask.googleCalendarEventUrl || liveDrawerTask.googleCalendarLink) && (
                        <a
                          href={liveDrawerTask.googleCalendarEventUrl || liveDrawerTask.googleCalendarLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full py-2 px-3 text-xs font-semibold text-[#008f77] hover:bg-[#00C6A6]/10 border border-[#00C6A6]/40 bg-white rounded-lg transition-colors flex items-center justify-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>View in Google Calendar</span>
                        </a>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={actionLoading}
                          onClick={async () => {
                            if (onSyncTask) {
                              setActionLoading(true);
                              await onSyncTask(liveDrawerTask);
                              setActionLoading(false);
                            }
                          }}
                          className="flex-1 py-1.5 px-3 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${actionLoading ? 'animate-spin' : ''}`} />
                          <span>Update Event</span>
                        </button>

                        <button
                          type="button"
                          disabled={actionLoading}
                          onClick={async () => {
                            if (onRemoveSync) {
                              setActionLoading(true);
                              await onRemoveSync(liveDrawerTask);
                              setActionLoading(false);
                            }
                          }}
                          className="py-1.5 px-3 text-xs font-medium text-rose-600 bg-white hover:bg-rose-50 border border-rose-200 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* If Sync Failed: Display Retry */}
                {liveDrawerTask.googleCalendarSyncStatus === 'SYNC_FAILED' && (
                  <div className="space-y-2.5 pt-1">
                    <div className="p-3 bg-rose-50/70 border border-rose-200 rounded-lg text-xs text-rose-800">
                      <p className="font-semibold flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                        <span>Synchronization failed</span>
                      </p>
                      <p className="mt-1 text-rose-700">{liveDrawerTask.googleCalendarSyncError || 'Network or token error'}</p>
                    </div>

                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={async () => {
                        if (onRetrySync) {
                          setActionLoading(true);
                          await onRetrySync(liveDrawerTask);
                          setActionLoading(false);
                        }
                      }}
                      className="w-full py-2 px-3 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${actionLoading ? 'animate-spin' : ''}`} />
                      <span>Retry Google Calendar Sync</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Drawer Footer Actions */}
            <div className="px-6 py-4 bg-slate-50/70 border-t border-slate-200 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  onToggleComplete(liveDrawerTask);
                }}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                  liveDrawerTask.status === 'COMPLETED'
                    ? 'text-slate-700 bg-white border-slate-200 hover:bg-slate-50'
                    : 'text-[#007a66] bg-[#00C6A6]/12 border-[#00C6A6]/35 hover:bg-[#00C6A6]/20'
                }`}
              >
                <CheckCircle className="w-3.5 h-3.5" />
                <span>{liveDrawerTask.status === 'COMPLETED' ? 'Reopen Task' : 'Mark Complete'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const t = liveDrawerTask;
                  setActiveDrawerTask(null);
                  onSelectTask(t);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#00C6A6] hover:bg-[#00a88d] rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Task</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
