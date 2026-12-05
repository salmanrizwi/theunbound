import React from 'react';
import { 
  Check, Clock, Link as LinkIcon, Calendar, AlertTriangle, 
  Trash2, Edit2
} from 'lucide-react';
import { CalendarTask, TaskStatus, TaskImportance } from '../../../types';
import { 
  getTaskImportanceLabel,
  getTaskLateInfo, 
  getTaskProgressLabel 
} from './taskConstants';

interface TaskRowProps {
  task: CalendarTask;
  onSelect: (task: CalendarTask) => void;
  onToggleComplete: (task: CalendarTask) => void;
  onSnooze: (task: CalendarTask, days: number) => void;
  onDeletePrompt: (task: CalendarTask) => void;
  onNavigateToRecord: (entityType?: string, entityId?: string) => void;
}

const getPriorityIndicator = (importance?: TaskImportance | string) => {
  switch (importance) {
    case 'URGENT':
      return { dot: 'bg-rose-500', text: 'text-rose-700 font-medium' };
    case 'IMPORTANT':
    case 'HIGH':
      return { dot: 'bg-amber-500', text: 'text-amber-700 font-medium' };
    case 'NORMAL':
    case 'MEDIUM':
      return { dot: 'bg-[#00C6A6]', text: 'text-slate-700' };
    case 'LOW':
      return { dot: 'bg-slate-300', text: 'text-slate-500' };
    default:
      return { dot: 'bg-[#00C6A6]', text: 'text-slate-700' };
  }
};

const getStatusIndicator = (status?: TaskStatus) => {
  switch (status) {
    case 'COMPLETED':
      return { dot: 'bg-emerald-500', text: 'text-emerald-700' };
    case 'IN_PROGRESS':
      return { dot: 'bg-amber-500', text: 'text-amber-700' };
    case 'WAITING_FOR_REPLY':
      return { dot: 'bg-violet-500', text: 'text-violet-700' };
    case 'SNOOZED':
      return { dot: 'bg-slate-400', text: 'text-slate-600' };
    case 'OVERDUE':
      return { dot: 'bg-rose-500', text: 'text-rose-700' };
    case 'CANCELLED':
    case 'ARCHIVED':
      return { dot: 'bg-slate-300', text: 'text-slate-500' };
    case 'TO_DO':
    case 'OPEN':
    case 'PENDING':
    default:
      return { dot: 'bg-sky-500', text: 'text-slate-700' };
  }
};

const formatDueDateShort = (task: CalendarTask): string => {
  const raw = task.startDate || (task.dueAt ? task.dueAt.split('T')[0] : '');
  if (!raw) return 'No date';
  const parsed = new Date(`${raw}T00:00:00`);
  if (isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

export const TaskRow: React.FC<TaskRowProps> = ({
  task,
  onSelect,
  onToggleComplete,
  onSnooze,
  onDeletePrompt,
  onNavigateToRecord
}) => {
  const isCompleted = task.status === 'COMPLETED';
  const lateInfo = getTaskLateInfo(task);

  const relatedName = task.bookingReference || task.quoteNumber || task.leadNumber || task.customerName || task.supplierName;
  const rawImportance = task.importance || task.priority;
  const priorityStyle = getPriorityIndicator(rawImportance);
  const statusStyle = getStatusIndicator(task.status);
  const formattedDate = formatDueDateShort(task);
  const descriptionText =
    typeof task.description === 'string'
      ? task.description
      : typeof task.notes === 'string'
        ? task.notes
        : '';

  return (
    <div
      className={`px-4 sm:px-6 py-3.5 transition-colors group grid grid-cols-1 lg:grid-cols-[minmax(0,2.3fr)_minmax(0,1.25fr)_minmax(0,1.15fr)_minmax(0,0.75fr)_minmax(0,1.05fr)_minmax(0,0.95fr)_auto] lg:items-center gap-3 lg:gap-4 ${
        isCompleted
          ? 'bg-slate-50/50 hover:bg-slate-50/90'
          : lateInfo.isOverdue
            ? 'bg-rose-50/25 hover:bg-rose-50/45'
            : 'bg-white hover:bg-slate-50/70'
      }`}
    >
      {/* Column 1: Checkbox + Task Title & Notes */}
      <div className="flex items-start gap-3 min-w-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleComplete(task);
          }}
          className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center transition-all cursor-pointer shrink-0 ${
            isCompleted
              ? 'bg-[#00C6A6] border-[#00C6A6] text-white'
              : 'border-slate-300 bg-white hover:border-[#00C6A6] text-transparent hover:text-[#00C6A6]/60'
          }`}
          title={isCompleted ? 'Mark as Incomplete' : 'Mark as Complete'}
          aria-label={isCompleted ? 'Mark task as incomplete' : 'Mark task as complete'}
        >
          <Check className="w-3.5 h-3.5 stroke-[2.5]" />
        </button>

        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onSelect(task)}
            className="text-left block w-full cursor-pointer group/title"
          >
            <h4
              className={`text-[14px] font-semibold leading-snug transition-colors truncate ${
                isCompleted
                  ? 'line-through text-slate-400'
                  : 'text-slate-900 group-hover/title:text-[#008f77]'
              }`}
            >
              {task.title}
            </h4>
            {descriptionText && (
              <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                {descriptionText}
              </p>
            )}
          </button>

          {/* Subtle Google Calendar Sync indicator (inline, no badge clutter) */}
          {task.syncWithGoogleCalendar && (task.isSyncedToGoogleCalendar || task.googleCalendarSyncStatus === 'SYNCED') && (
            <a
              href={task.googleCalendarEventUrl || task.googleCalendarLink || '#'}
              target={task.googleCalendarEventUrl || task.googleCalendarLink ? '_blank' : undefined}
              rel="noopener noreferrer"
              onClick={(e) => {
                if (!task.googleCalendarEventUrl && !task.googleCalendarLink) e.preventDefault();
                e.stopPropagation();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-[#008f77] hover:underline mt-1"
              title="Synced with Google Calendar (Click to view)"
            >
              <Calendar className="w-3 h-3 shrink-0" />
              <span>Google Calendar</span>
            </a>
          )}
          {task.syncWithGoogleCalendar && task.googleCalendarSyncStatus === 'SYNC_FAILED' && (
            <span
              className="inline-flex items-center gap-1 text-[11px] text-rose-600 mt-1"
              title={`Sync failed: ${task.googleCalendarSyncError || 'Click to edit or retry'}`}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>Calendar sync failed</span>
            </span>
          )}
          {task.googleCalendarSyncStatus === 'SYNCING' && (
            <span className="inline-flex items-center gap-1 text-[11px] text-[#008f77] mt-1">
              <Clock className="w-3 h-3 animate-spin shrink-0" />
              <span>Syncing calendar...</span>
            </span>
          )}
        </div>
      </div>

      {/* Mobile/Tablet Metadata Wrapper (flattens to grid columns on lg+) */}
      <div className="pl-8 lg:pl-0 flex flex-wrap items-center gap-x-4 gap-y-2 lg:contents">
        {/* Column 2: Related Record */}
        <div className="min-w-0">
          {relatedName ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNavigateToRecord(task.entityType, task.entityId || task.bookingId || task.leadId || task.quoteId);
              }}
              className="inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-[#008f77] transition-colors cursor-pointer max-w-full group/link"
              title={`${task.entityType ? `${task.entityType}: ` : ''}${relatedName}`}
            >
              <LinkIcon className="w-3.5 h-3.5 text-slate-400 group-hover/link:text-[#00C6A6] shrink-0" />
              <span className="truncate font-medium">
                {task.entityType ? <span className="text-slate-400 font-normal capitalize">{task.entityType.toLowerCase()} · </span> : ''}
                {relatedName}
              </span>
            </button>
          ) : (
            <span className="hidden lg:inline text-xs text-slate-300">—</span>
          )}
        </div>

        {/* Column 3: Assigned To */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-full bg-slate-100 text-slate-600 border border-slate-200/80 flex items-center justify-center font-semibold text-[11px] shrink-0">
            {(task.assignedToName || 'U').charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-800 truncate leading-tight">
              {task.assignedToName || 'Unassigned'}
            </div>
            {task.assignedDepartment && (
              <div className="text-[11px] text-slate-400 truncate leading-tight capitalize">
                {task.assignedDepartment.replace(/_/g, ' ').toLowerCase()}
              </div>
            )}
          </div>
        </div>

        {/* Column 4: Priority */}
        <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${priorityStyle.dot}`} />
          <span className={priorityStyle.text}>
            {getTaskImportanceLabel(rawImportance as TaskImportance)}
          </span>
        </div>

        {/* Column 5: Due Date */}
        <div className="min-w-0">
          <div className={`text-xs tabular-nums flex items-center gap-1.5 whitespace-nowrap ${
            lateInfo.isOverdue && !isCompleted ? 'text-rose-600 font-semibold' : 'text-slate-800 font-medium'
          }`}>
            <span>{formattedDate}</span>
            {task.startTime && (
              <span className={lateInfo.isOverdue && !isCompleted ? 'text-rose-500/80 font-normal' : 'text-slate-400 font-normal'}>
                {task.startTime}
              </span>
            )}
          </div>
          <div className={`text-[11px] tabular-nums truncate ${
            lateInfo.isOverdue && !isCompleted
              ? 'text-rose-600 font-medium'
              : lateInfo.isDueSoon && !isCompleted
                ? 'text-amber-600 font-medium'
                : 'text-slate-400'
          }`}>
            {lateInfo.timeLabel}
          </div>
        </div>

        {/* Column 6: Status */}
        <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusStyle.dot}`} />
          <span className={`font-medium ${statusStyle.text}`}>
            {getTaskProgressLabel(task.status)}
          </span>
        </div>
      </div>

      {/* Column 7: Actions */}
      <div className="pl-8 lg:pl-0 flex items-center justify-end gap-1 shrink-0 border-t border-slate-100 pt-2.5 lg:border-t-0 lg:pt-0">
        {!isCompleted && (
          <button
            type="button"
            onClick={() => onSnooze(task, 1)}
            className="px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 bg-slate-100/80 hover:bg-slate-200/80 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            title="Snooze for 1 day"
          >
            +1d
          </button>
        )}

        <button
          type="button"
          onClick={() => onSelect(task)}
          className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          title="Edit task"
          aria-label="Edit task"
        >
          <Edit2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onDeletePrompt(task)}
          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
          title="Delete or Archive task"
          aria-label="Delete or archive task"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
