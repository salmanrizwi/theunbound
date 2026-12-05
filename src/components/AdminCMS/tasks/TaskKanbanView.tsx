import React from 'react';
import { Link as LinkIcon } from 'lucide-react';
import { CalendarTask, TaskImportance, TaskStatus } from '../../../types';
import {
  getTaskImportanceLabel,
  getTaskLateInfo
} from './taskConstants';

interface TaskKanbanViewProps {
  tasks: CalendarTask[];
  onSelectTask: (task: CalendarTask) => void;
  onUpdateStatus: (task: CalendarTask, newStatus: TaskStatus) => void;
  onNavigateToRecord: (entityType?: string, entityId?: string) => void;
}

const getPriorityDot = (importance?: TaskImportance | string) => {
  switch (importance) {
    case 'URGENT':
      return { dot: 'bg-rose-500', text: 'text-rose-700 font-medium' };
    case 'IMPORTANT':
    case 'HIGH':
      return { dot: 'bg-amber-500', text: 'text-amber-700 font-medium' };
    case 'LOW':
      return { dot: 'bg-slate-300', text: 'text-slate-500' };
    default:
      return { dot: 'bg-[#00C6A6]', text: 'text-slate-600' };
  }
};

export const TaskKanbanView: React.FC<TaskKanbanViewProps> = ({
  tasks,
  onSelectTask,
  onUpdateStatus,
  onNavigateToRecord
}) => {
  const activeTasks = tasks.filter(t => t.status !== 'ARCHIVED');

  const columns: Array<{
    id: TaskStatus;
    title: string;
    dotColor: string;
    filter: (t: CalendarTask) => boolean;
  }> = [
    {
      id: 'TO_DO',
      title: 'To Do',
      dotColor: 'bg-sky-500',
      filter: (t) => t.status === 'TO_DO' || t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'OVERDUE'
    },
    {
      id: 'IN_PROGRESS',
      title: 'In Progress',
      dotColor: 'bg-amber-500',
      filter: (t) => t.status === 'IN_PROGRESS'
    },
    {
      id: 'WAITING_FOR_REPLY',
      title: 'Waiting for Reply',
      dotColor: 'bg-violet-500',
      filter: (t) => t.status === 'WAITING_FOR_REPLY'
    },
    {
      id: 'COMPLETED',
      title: 'Completed',
      dotColor: 'bg-emerald-500',
      filter: (t) => t.status === 'COMPLETED'
    }
  ];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
      {columns.map(col => {
        const colTasks = activeTasks.filter(col.filter);

        return (
          <div
            key={col.id}
            className="bg-slate-50/75 rounded-xl border border-slate-200/80 p-3.5 flex flex-col min-h-[480px]"
          >
            {/* Column Header */}
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200/70">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${col.dotColor}`} />
                <span className="font-semibold text-xs text-slate-800">{col.title}</span>
              </div>
              <span className="text-xs font-semibold text-slate-500 tabular-nums">
                {colTasks.length}
              </span>
            </div>

            {/* Task Cards */}
            <div className="space-y-2.5 overflow-y-auto flex-1">
              {colTasks.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  No tasks in this column
                </div>
              ) : (
                colTasks.map(task => {
                  const lateInfo = getTaskLateInfo(task);
                  const isCompleted = task.status === 'COMPLETED';
                  const rawImportance = task.importance || task.priority;
                  const priorityStyle = getPriorityDot(rawImportance);
                  const descriptionText =
                    typeof task.description === 'string'
                      ? task.description
                      : typeof task.notes === 'string'
                        ? task.notes
                        : '';

                  return (
                    <div
                      key={task.id}
                      onClick={() => onSelectTask(task)}
                      className={`bg-white rounded-xl border p-3.5 transition-all cursor-pointer space-y-2.5 group ${
                        lateInfo.isOverdue && !isCompleted
                          ? 'border-rose-200/90 hover:border-rose-300'
                          : 'border-slate-200/90 hover:border-slate-300 hover:shadow-xs'
                      }`}
                    >
                      {/* Title & Notes first for clear hierarchy */}
                      <div>
                        <h4
                          className={`text-[13px] font-semibold leading-snug group-hover:text-[#008f77] transition-colors ${
                            isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                          }`}
                        >
                          {task.title}
                        </h4>
                        {descriptionText && (
                          <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                            {descriptionText}
                          </p>
                        )}
                      </div>

                      {/* Subtle Priority & Due indicator */}
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className={`inline-flex items-center gap-1.5 ${priorityStyle.text}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${priorityStyle.dot}`} />
                          <span>{getTaskImportanceLabel(rawImportance as TaskImportance)}</span>
                        </span>

                        <span
                          className={`tabular-nums truncate ${
                            lateInfo.isOverdue && !isCompleted
                              ? 'text-rose-600 font-medium'
                              : lateInfo.isDueSoon && !isCompleted
                                ? 'text-amber-600 font-medium'
                                : 'text-slate-400'
                          }`}
                        >
                          {lateInfo.timeLabel}
                        </span>
                      </div>

                      {/* Related Record Link */}
                      {(task.leadNumber || task.bookingReference || task.quoteNumber || task.customerName) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigateToRecord(task.entityType, task.entityId || task.bookingId || task.leadId || task.quoteId);
                          }}
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 hover:text-[#008f77] transition-colors max-w-full cursor-pointer"
                        >
                          <LinkIcon className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {task.bookingReference || task.quoteNumber || task.leadNumber || task.customerName}
                          </span>
                        </button>
                      )}

                      {/* Assignee & Date */}
                      <div className="flex items-center justify-between pt-2.5 border-t border-slate-100 text-[11px] text-slate-500">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="w-5 h-5 rounded-full bg-slate-100 border border-slate-200/80 text-slate-600 flex items-center justify-center text-[10px] font-semibold shrink-0">
                            {(task.assignedToName || 'U').charAt(0).toUpperCase()}
                          </div>
                          <span className="truncate">{task.assignedToName || 'Unassigned'}</span>
                        </div>

                        {task.startDate && (
                          <span className="text-[11px] font-medium text-slate-400 tabular-nums shrink-0">
                            {new Date(task.startDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                          </span>
                        )}
                      </div>

                      {/* Quick Move Status Buttons */}
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-1 text-[11px]">
                        <span className="text-slate-400">Move:</span>
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {col.id !== 'TO_DO' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateStatus(task, 'TO_DO');
                              }}
                              className="px-1.5 py-0.5 text-slate-600 hover:text-slate-900 bg-slate-100/80 hover:bg-slate-200/80 rounded transition-colors cursor-pointer"
                            >
                              To Do
                            </button>
                          )}
                          {col.id !== 'IN_PROGRESS' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateStatus(task, 'IN_PROGRESS');
                              }}
                              className="px-1.5 py-0.5 text-amber-700 bg-amber-50/80 hover:bg-amber-100 rounded transition-colors cursor-pointer"
                            >
                              In Progress
                            </button>
                          )}
                          {col.id !== 'WAITING_FOR_REPLY' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateStatus(task, 'WAITING_FOR_REPLY');
                              }}
                              className="px-1.5 py-0.5 text-violet-700 bg-violet-50/80 hover:bg-violet-100 rounded transition-colors cursor-pointer"
                            >
                              Waiting
                            </button>
                          )}
                          {col.id !== 'COMPLETED' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateStatus(task, 'COMPLETED');
                              }}
                              className="px-1.5 py-0.5 text-[#007a66] bg-[#00C6A6]/12 hover:bg-[#00C6A6]/20 font-medium rounded transition-colors cursor-pointer"
                            >
                              Done
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
