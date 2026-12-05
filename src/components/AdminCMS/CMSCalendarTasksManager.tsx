import React, { useState, useMemo, useEffect } from 'react';
import { 
  CheckSquare, Calendar, Clock, User as UserIcon, Users, 
  Search, Filter, Plus, ArrowUpDown, CheckCircle, AlertTriangle, 
  History, Sparkles, RefreshCw, Sliders, ShieldCheck, Zap,
  Archive, ChevronRight, Inbox, Eye, ArrowRight, BookOpen
} from 'lucide-react';
import { 
  CalendarTask, User, TaskStatus, TaskImportance, SLAAutomationRule, 
  SLAAutomationAuditLog, ActionCenterEntityType 
} from '../../types';
import { db } from '../../services/db';
import { toast } from '../../services/toastService';
import { googleCalendarAutomation } from '../../services/googleCalendarAutomationService';
import { TaskModal } from './tasks/TaskModal';
import { AutomaticFollowUpModal } from './tasks/AutomaticFollowUpModal';
import { TaskCalendarView } from './tasks/TaskCalendarView';
import { TaskKanbanView } from './tasks/TaskKanbanView';
import { DeleteTaskModal } from './tasks/DeleteTaskModal';
import { TaskRow } from './tasks/TaskRow';
import { TaskTemplatesBar } from './tasks/TaskTemplatesBar';
import { 
  getTaskImportanceBadgeColor, 
  getTaskLateInfo, 
  getTaskProgressBadgeColor, 
  getTaskProgressLabel,
  SalesTemplate
} from './tasks/taskConstants';
import type { DashboardNavigationFilter } from '../../services/dashboardMetricsService';

interface CMSCalendarTasksManagerProps {
  currentUser: User | null;
  initialFilterPreset?: DashboardNavigationFilter | null;
  onConsumeFilterPreset?: () => void;
  onNavigateToBooking?: (bookingId: string) => void;
  onNavigateToLead?: (leadId: string) => void;
  onNavigateToQuote?: (quoteId: string) => void;
  onNavigateToSupplier?: (supplierId: string) => void;
}

export const CMSCalendarTasksManager: React.FC<CMSCalendarTasksManagerProps> = ({
  currentUser,
  initialFilterPreset,
  onConsumeFilterPreset,
  onNavigateToBooking,
  onNavigateToLead,
  onNavigateToQuote,
  onNavigateToSupplier
}) => {
  // Primary state
  const [tasks, setTasks] = useState<CalendarTask[]>(() => db.getCalendarTasks());
  const [rules, setRules] = useState<SLAAutomationRule[]>(() => db.getSLAAutomationRules());
  const [auditLogs, setAuditLogs] = useState<SLAAutomationAuditLog[]>(() => db.getSLAAutomationAuditLogs());

  // Navigation / View Tabs
  const [activeTab, setActiveTab] = useState<'MY_TASKS' | 'TEAM_TASKS' | 'CALENDAR' | 'KANBAN' | 'AUTOMATIC_RULES' | 'HISTORY'>('MY_TASKS');

  // Quick Filter for My Tasks & Team Tasks
  const [quickFilter, setQuickFilter] = useState<'ALL' | 'DUE_TODAY' | 'DUE_TOMORROW' | 'THIS_WEEK' | 'OVERDUE' | 'WAITING' | 'COMPLETED' | 'ARCHIVED'>('ALL');
  
  // Search & Filtering
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState<string>('ALL');
  const [importanceFilter, setImportanceFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [showTemplatesBar, setShowTemplatesBar] = useState(true);

  // Modals state
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [taskToEdit, setTaskToEdit] = useState<CalendarTask | null>(null);
  const [initialTaskDate, setInitialTaskDate] = useState<string | undefined>(undefined);

  const [showAutoRuleModal, setShowAutoRuleModal] = useState(false);
  const [ruleToEdit, setRuleToEdit] = useState<SLAAutomationRule | null>(null);

  const [taskToDelete, setTaskToDelete] = useState<CalendarTask | null>(null);

  // Sync listener with db
  const refreshData = () => {
    setTasks(db.getCalendarTasks());
    setRules(db.getSLAAutomationRules());
    setAuditLogs(db.getSLAAutomationAuditLogs());
  };

  useEffect(() => {
    const unsub = db.subscribe(() => {
      setTasks(db.getCalendarTasks());
      setRules(db.getSLAAutomationRules());
      setAuditLogs(db.getSLAAutomationAuditLogs());
    });
    return () => unsub();
  }, []);

  // Apply additive dashboard drilldown filter preset (e.g., Team Workload member tasks or Overdue tasks)
  useEffect(() => {
    if (!initialFilterPreset) return;
    const { taskAssigneeName, taskAssigneeEmail, taskQuickFilter } = initialFilterPreset;
    if (!taskAssigneeName && !taskAssigneeEmail && !taskQuickFilter) return;

    setActiveTab('TEAM_TASKS');
    if (taskQuickFilter === 'OVERDUE') {
      setQuickFilter('OVERDUE');
    } else if (taskQuickFilter === 'TODAY') {
      setQuickFilter('DUE_TODAY');
    } else {
      setQuickFilter('ALL');
    }

    if (taskAssigneeName) {
      setSearchTerm(taskAssigneeName);
    } else if (taskAssigneeEmail) {
      setSearchTerm(taskAssigneeEmail);
    } else {
      setSearchTerm('');
    }
    onConsumeFilterPreset?.();
  }, [initialFilterPreset, onConsumeFilterPreset]);

  // Flash toast notice helper via global toast
  const showToast = (msg: string) => {
    toast.info('Task Notice', msg);
  };

  // Safe Record Navigation
  const handleNavigateToRecord = (entityType?: string, entityId?: string) => {
    if (!entityId) {
      showToast('This record is no longer available.');
      return;
    }

    if (entityType === 'BOOKING' && onNavigateToBooking) {
      onNavigateToBooking(entityId);
    } else if (entityType === 'LEAD' && onNavigateToLead) {
      onNavigateToLead(entityId);
    } else if (entityType === 'QUOTE' && onNavigateToQuote) {
      onNavigateToQuote(entityId);
    } else if (entityType === 'SUPPLIER' && onNavigateToSupplier) {
      onNavigateToSupplier(entityId);
    } else if (onNavigateToLead) {
      // Default to lead if ambiguous
      onNavigateToLead(entityId);
    } else {
      showToast(`Record ${entityId} selected`);
    }
  };

  // Metrics calculation
  const todayStr = new Date().toISOString().split('T')[0];
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowStr = tomorrowDate.toISOString().split('T')[0];

  const metrics = useMemo(() => {
    const active = tasks.filter(t => t.status !== 'ARCHIVED');
    const myEmail = currentUser?.email?.toLowerCase().trim() || '';

    const myTasksCount = active.filter(t => 
      t.status !== 'COMPLETED' && 
      (t.assignedToEmail?.toLowerCase().trim() === myEmail || (!t.assignedToEmail && myEmail))
    ).length;

    const dueTodayCount = active.filter(t => {
      if (t.status === 'COMPLETED') return false;
      const d = t.startDate || (t.dueAt ? t.dueAt.split('T')[0] : '');
      return d === todayStr;
    }).length;

    const dueThisWeekCount = active.filter(t => {
      if (t.status === 'COMPLETED') return false;
      const d = t.startDate || (t.dueAt ? t.dueAt.split('T')[0] : '');
      if (!d) return false;
      const targetTime = new Date(d).getTime();
      const now = Date.now();
      const weekFromNow = now + 7 * 24 * 3600 * 1000;
      return targetTime >= now && targetTime <= weekFromNow;
    }).length;

    const overdueCount = active.filter(t => {
      if (t.status === 'COMPLETED' || t.status === 'CANCELLED') return false;
      return getTaskLateInfo(t).isOverdue;
    }).length;

    const completedCount = tasks.filter(t => t.status === 'COMPLETED').length;
    const unassignedCount = active.filter(t => !t.assignedToEmail && t.status !== 'COMPLETED').length;

    return {
      myTasksCount,
      dueTodayCount,
      dueThisWeekCount,
      overdueCount,
      completedCount,
      unassignedCount
    };
  }, [tasks, currentUser, todayStr]);

  // Filter tasks based on view tab, quick filter, and search
  const filteredTasks = useMemo(() => {
    const myEmail = currentUser?.email?.toLowerCase().trim() || '';
    const q = searchTerm.toLowerCase().trim();

    return tasks.filter(task => {
      // Tab base filtering
      if (activeTab === 'MY_TASKS') {
        const isAssignedToMe = task.assignedToEmail?.toLowerCase().trim() === myEmail || 
          (!task.assignedToEmail && task.assignedDepartment === 'SALES');
        if (!isAssignedToMe) return false;
      }

      // Quick filter
      const taskDate = task.startDate || (task.dueAt ? task.dueAt.split('T')[0] : '');
      const lateInfo = getTaskLateInfo(task);

      if (quickFilter === 'DUE_TODAY') {
        if (task.status === 'COMPLETED' || taskDate !== todayStr) return false;
      } else if (quickFilter === 'DUE_TOMORROW') {
        if (task.status === 'COMPLETED' || taskDate !== tomorrowStr) return false;
      } else if (quickFilter === 'THIS_WEEK') {
        if (task.status === 'COMPLETED' || !taskDate) return false;
        const tMs = new Date(taskDate).getTime();
        const now = Date.now();
        if (tMs < now || tMs > now + 7 * 24 * 3600 * 1000) return false;
      } else if (quickFilter === 'OVERDUE') {
        if (task.status === 'COMPLETED' || !lateInfo.isOverdue) return false;
      } else if (quickFilter === 'WAITING') {
        if (task.status !== 'WAITING_FOR_REPLY') return false;
      } else if (quickFilter === 'COMPLETED') {
        if (task.status !== 'COMPLETED') return false;
      } else if (quickFilter === 'ARCHIVED') {
        if (task.status !== 'ARCHIVED' && !task.isArchived) return false;
      } else {
        // 'ALL' hides archived by default unless specifically selected
        if (task.status === 'ARCHIVED' || task.isArchived) return false;
      }

      // Secondary dropdown filters
      if (departmentFilter !== 'ALL' && task.assignedDepartment !== departmentFilter) {
        return false;
      }
      if (importanceFilter !== 'ALL') {
        const imp = task.importance || task.priority;
        if (imp !== importanceFilter) return false;
      }
      if (statusFilter !== 'ALL' && task.status !== statusFilter) {
        return false;
      }

      // Search match
      if (q) {
        const inTitle = task.title.toLowerCase().includes(q);
        const inDesc = (task.description || '').toLowerCase().includes(q);
        const inAssignee = (task.assignedToName || '').toLowerCase().includes(q);
        const inRef = (task.bookingReference || task.quoteNumber || task.leadNumber || task.customerName || '').toLowerCase().includes(q);
        if (!inTitle && !inDesc && !inAssignee && !inRef) return false;
      }

      return true;
    });
  }, [tasks, activeTab, quickFilter, searchTerm, departmentFilter, importanceFilter, statusFilter, currentUser, todayStr, tomorrowStr]);

  // Task actions: Create / Edit
  const handleSaveTask = (taskPayload: Partial<CalendarTask>) => {
    let saved: CalendarTask;
    const shouldSync = taskPayload.syncWithGoogleCalendar === true;

    if (taskToEdit) {
      const wasExplicitlySynced = taskToEdit.syncWithGoogleCalendar && (taskToEdit.isSyncedToGoogleCalendar || taskToEdit.googleCalendarEventId);
      const isStillSynced = taskPayload.syncWithGoogleCalendar ?? taskToEdit.syncWithGoogleCalendar ?? false;

      saved = {
        ...taskToEdit,
        ...taskPayload,
        syncWithGoogleCalendar: isStillSynced,
        updatedAt: new Date().toISOString()
      };
      saved = db.saveCalendarTask(saved, currentUser);
      showToast(`Updated task: "${saved.title}"`);

      if (isStillSynced) {
        googleCalendarAutomation.explicitSyncTaskToGoogleCalendar(saved.id, currentUser).then(res => {
          if (res.success) {
            showToast(`Synchronized "${saved.title}" with Google Calendar`);
          } else {
            showToast(`Calendar sync notice: ${res.error || 'Saved task locally'}`);
          }
          refreshData();
        });
      } else if (wasExplicitlySynced && !isStillSynced) {
        googleCalendarAutomation.removeTaskFromGoogleCalendar(saved.id, currentUser).then(() => {
          showToast(`Removed "${saved.title}" from Google Calendar`);
          refreshData();
        });
      }
    } else {
      const nowIso = new Date().toISOString();
      const newTask: CalendarTask = {
        id: `task-${Date.now()}`,
        title: taskPayload.title || 'New Task',
        description: taskPayload.description || '',
        notes: taskPayload.notes || '',
        assignedToEmail: taskPayload.assignedToEmail || currentUser?.email || 'admin@theunbound.in',
        assignedToName: taskPayload.assignedToName || currentUser?.name || 'Staff',
        assignedDepartment: taskPayload.assignedDepartment || 'SALES',
        category: taskPayload.category || 'CLIENT_FOLLOW_UP',
        status: taskPayload.status || 'TO_DO',
        priority: taskPayload.priority || (taskPayload.importance === 'URGENT' ? 'URGENT' : taskPayload.importance === 'IMPORTANT' ? 'HIGH' : taskPayload.importance === 'LOW' ? 'LOW' : 'MEDIUM'),
        importance: taskPayload.importance || 'NORMAL',
        startDate: taskPayload.startDate || todayStr,
        startTime: taskPayload.startTime || '09:00',
        dueAt: taskPayload.dueAt || nowIso,
        entityType: taskPayload.entityType,
        entityId: taskPayload.entityId,
        bookingId: taskPayload.bookingId,
        bookingReference: taskPayload.bookingReference,
        quoteId: taskPayload.quoteId,
        quoteNumber: taskPayload.quoteNumber,
        leadId: taskPayload.leadId,
        leadNumber: taskPayload.leadNumber,
        customerName: taskPayload.customerName,
        syncWithGoogleCalendar: shouldSync,
        googleCalendarSyncStatus: shouldSync ? 'SYNCING' : 'NOT_SYNCED',
        isSyncedToGoogleCalendar: false,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      saved = db.saveCalendarTask(newTask, currentUser);
      showToast(`Created task: "${saved.title}"`);

      if (shouldSync) {
        googleCalendarAutomation.explicitSyncTaskToGoogleCalendar(saved.id, currentUser).then(res => {
          if (res.success) {
            showToast(`Task "${saved.title}" synchronized with Google Calendar`);
          } else {
            showToast(`Task created. Calendar sync notice: ${res.error || 'Check Google connection'}`);
          }
          refreshData();
        });
      }
    }

    setTaskToEdit(null);
    refreshData();
  };

  // Google Calendar Explicit Sync Handlers
  const handleSyncTaskToGoogleCalendar = async (task: CalendarTask) => {
    showToast(`Syncing "${task.title}" to Google Calendar...`);
    const res = await googleCalendarAutomation.explicitSyncTaskToGoogleCalendar(task.id, currentUser);
    if (res.success) {
      showToast(`"${task.title}" synced to Google Calendar`);
    } else {
      showToast(`Sync failed: ${res.error || 'Check Google connection'}`);
    }
    refreshData();
  };

  const handleRemoveTaskFromGoogleCalendar = async (task: CalendarTask) => {
    const res = await googleCalendarAutomation.removeTaskFromGoogleCalendar(task.id, currentUser);
    if (res.success) {
      showToast(`Removed "${task.title}" from Google Calendar`);
    } else {
      showToast(`Notice: ${res.error || 'Could not remove event'}`);
    }
    refreshData();
  };

  const handleRetryTaskGoogleCalendarSync = async (task: CalendarTask) => {
    showToast(`Retrying Google Calendar sync for "${task.title}"...`);
    const res = await googleCalendarAutomation.retryTaskCalendarSync(task.id, currentUser);
    if (res.success) {
      showToast(`"${task.title}" successfully synchronized`);
    } else {
      showToast(`Retry failed: ${res.error || 'Check Google connection'}`);
    }
    refreshData();
  };

  // Toggle complete / reopen
  const handleToggleComplete = (task: CalendarTask) => {
    const isNowDone = task.status !== 'COMPLETED';
    const updated: CalendarTask = {
      ...task,
      status: isNowDone ? 'COMPLETED' : 'TO_DO',
      completedAt: isNowDone ? new Date().toISOString() : undefined,
      completedBy: isNowDone ? (currentUser?.name || currentUser?.email || 'User') : undefined,
      updatedAt: new Date().toISOString()
    };
    db.saveCalendarTask(updated, currentUser);
    showToast(isNowDone ? `Marked complete: "${task.title}"` : `Reopened: "${task.title}"`);
    refreshData();
  };

  // Quick Snooze
  const handleSnooze = (task: CalendarTask, days: number) => {
    const curDate = task.startDate ? new Date(task.startDate) : new Date();
    curDate.setDate(curDate.getDate() + days);
    const newDateStr = curDate.toISOString().split('T')[0];
    const newDueIso = new Date(`${newDateStr}T${task.startTime || '09:00'}:00`).toISOString();

    const updated: CalendarTask = {
      ...task,
      status: 'SNOOZED',
      startDate: newDateStr,
      dueAt: newDueIso,
      snoozedUntil: newDueIso,
      snoozedBy: currentUser?.name || currentUser?.email || 'User',
      updatedAt: new Date().toISOString()
    };
    db.saveCalendarTask(updated, currentUser);
    showToast(`Snoozed for ${days} day(s) until ${newDateStr}`);
    refreshData();
  };

  // Move status (Kanban)
  const handleUpdateStatus = (task: CalendarTask, newStatus: TaskStatus) => {
    const updated: CalendarTask = {
      ...task,
      status: newStatus,
      completedAt: newStatus === 'COMPLETED' ? new Date().toISOString() : task.completedAt,
      completedBy: newStatus === 'COMPLETED' ? (currentUser?.name || 'User') : task.completedBy,
      updatedAt: new Date().toISOString()
    };
    db.saveCalendarTask(updated, currentUser);
    showToast(`Updated progress to "${getTaskProgressLabel(newStatus)}"`);
    refreshData();
  };

  // Delete & Archive handlers
  const handleConfirmDelete = (reason: string) => {
    if (!taskToDelete) return;
    db.deleteCalendarTask(taskToDelete.id, currentUser);
    showToast(`Permanently deleted task: "${taskToDelete.title}"`);
    setTaskToDelete(null);
    refreshData();
  };

  const handleConfirmArchive = (reason: string) => {
    if (!taskToDelete) return;
    db.archiveCalendarTask(taskToDelete.id, currentUser);
    showToast(`Archived task: "${taskToDelete.title}"`);
    setTaskToDelete(null);
    refreshData();
  };

  // 1-Click Template selected
  const handleSelectTemplate = (tmpl: SalesTemplate) => {
    setTaskToEdit({
      id: '',
      title: tmpl.name,
      description: tmpl.defaultNotes,
      notes: tmpl.defaultNotes,
      assignedToEmail: currentUser?.email || 'sales@theunbound.in',
      assignedToName: currentUser?.name || 'Me',
      assignedDepartment: tmpl.category === 'OPERATIONS' ? 'OPERATIONS' : tmpl.category === 'FINANCE' ? 'FINANCE' : 'SALES',
      category: tmpl.category === 'FINANCE' ? 'PAYMENT_REMINDER' : 'CLIENT_FOLLOW_UP',
      status: 'TO_DO',
      priority: tmpl.importance === 'URGENT' ? 'URGENT' : tmpl.importance === 'IMPORTANT' ? 'HIGH' : tmpl.importance === 'LOW' ? 'LOW' : 'MEDIUM',
      importance: tmpl.importance,
      startDate: todayStr,
      startTime: '09:00',
      entityType: tmpl.relatedType,
      isSyncedToGoogleCalendar: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    setShowTaskModal(true);
  };

  // Save automatic follow-up rule
  const handleSaveAutoRule = (rule: SLAAutomationRule) => {
    db.saveSLAAutomationRule(rule, currentUser);
    showToast(`Saved automatic follow-up: "${rule.ruleName}"`);
    setRuleToEdit(null);
    refreshData();
  };

  // Toggle automatic rule enabled
  const handleToggleRule = (rule: SLAAutomationRule) => {
    const updated: SLAAutomationRule = {
      ...rule,
      isEnabled: !rule.isEnabled,
      updatedAt: new Date().toISOString()
    };
    db.saveSLAAutomationRule(updated, currentUser);
    showToast(`${updated.isEnabled ? 'Activated' : 'Paused'} follow-up: "${rule.ruleName}"`);
    refreshData();
  };

  const hasActiveFilters =
    searchTerm.trim() !== '' ||
    departmentFilter !== 'ALL' ||
    importanceFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    quickFilter !== 'ALL';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-1">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            Tasks &amp; Follow-Ups
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            Manage assigned tasks, track pending actions and stay on top of important follow-ups.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setShowTemplatesBar(prev => !prev)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              showTemplatesBar
                ? 'bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200/70'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#00C6A6]" />
            <span>{showTemplatesBar ? 'Hide Templates' : 'Templates'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTaskToEdit(null);
              setInitialTaskDate(todayStr);
              setShowTaskModal(true);
            }}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#00C6A6] hover:bg-[#00a88d] rounded-xl shadow-2xs transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Add Task</span>
          </button>
        </div>
      </div>

      {/* 1-Click Templates Bar */}
      {showTemplatesBar && (
        <TaskTemplatesBar onSelectTemplate={handleSelectTemplate} />
      )}

      {/* Compact Summary Strip (existing metrics only) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <button
          type="button"
          onClick={() => {
            setActiveTab('MY_TASKS');
            setQuickFilter('ALL');
          }}
          className={`text-left px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
            activeTab === 'MY_TASKS' && quickFilter === 'ALL'
              ? 'bg-[#00C6A6]/[0.05] border-[#00C6A6] ring-1 ring-[#00C6A6]/25'
              : 'bg-white border-slate-200/90 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">My Tasks</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{metrics.myTasksCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Assigned to you</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('TEAM_TASKS');
            setQuickFilter('DUE_TODAY');
          }}
          className={`text-left px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
            quickFilter === 'DUE_TODAY'
              ? 'bg-[#00C6A6]/[0.05] border-[#00C6A6] ring-1 ring-[#00C6A6]/25'
              : 'bg-white border-slate-200/90 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Due Today</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{metrics.dueTodayCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Scheduled today</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('TEAM_TASKS');
            setQuickFilter('THIS_WEEK');
          }}
          className={`text-left px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
            quickFilter === 'THIS_WEEK'
              ? 'bg-[#00C6A6]/[0.05] border-[#00C6A6] ring-1 ring-[#00C6A6]/25'
              : 'bg-white border-slate-200/90 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Due This Week</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{metrics.dueThisWeekCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Next 7 days</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('TEAM_TASKS');
            setQuickFilter('OVERDUE');
          }}
          className={`text-left px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
            quickFilter === 'OVERDUE'
              ? 'bg-rose-50/70 border-rose-400 ring-1 ring-rose-300/40'
              : metrics.overdueCount > 0
                ? 'bg-white border-rose-200 hover:border-rose-300'
                : 'bg-white border-slate-200/90 hover:border-slate-300'
          }`}
        >
          <div className={`text-xs font-medium flex items-center gap-1 ${metrics.overdueCount > 0 ? 'text-rose-600' : 'text-slate-500'}`}>
            {metrics.overdueCount > 0 && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
            <span>Overdue</span>
          </div>
          <div className={`text-2xl font-bold tabular-nums mt-1 ${metrics.overdueCount > 0 ? 'text-rose-600' : 'text-slate-900'}`}>
            {metrics.overdueCount}
          </div>
          <div className={`text-[11px] mt-0.5 ${metrics.overdueCount > 0 ? 'text-rose-500' : 'text-slate-400'}`}>
            Needs attention
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('TEAM_TASKS');
            setQuickFilter('COMPLETED');
          }}
          className={`text-left px-4 py-3.5 rounded-xl border transition-all cursor-pointer ${
            quickFilter === 'COMPLETED'
              ? 'bg-[#00C6A6]/[0.05] border-[#00C6A6] ring-1 ring-[#00C6A6]/25'
              : 'bg-white border-slate-200/90 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Completed</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{metrics.completedCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Finished tasks</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('TEAM_TASKS');
            setDepartmentFilter('ALL');
            setQuickFilter('ALL');
          }}
          className="text-left px-4 py-3.5 rounded-xl border border-slate-200/90 bg-white hover:border-slate-300 transition-all cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500">Unassigned</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{metrics.unassignedCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Needs allocation</div>
        </button>
      </div>

      {/* Main Workspace Surface */}
      <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
        {/* Clean Navigation Tab Bar */}
        <div className="flex items-center gap-1 border-b border-slate-200 px-3 sm:px-5 overflow-x-auto">
          {[
            { id: 'MY_TASKS', label: 'My Tasks', icon: UserIcon },
            { id: 'TEAM_TASKS', label: 'Team Tasks', icon: Users },
            { id: 'CALENDAR', label: 'Calendar View', icon: Calendar },
            { id: 'KANBAN', label: 'Kanban View', icon: Sliders },
            { id: 'AUTOMATIC_RULES', label: 'Automatic Follow-Ups', icon: Zap },
            { id: 'HISTORY', label: 'Activity History', icon: History }
          ].map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-3.5 py-3.5 text-xs font-semibold flex items-center gap-2 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-[#00C6A6] text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-200'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-[#00C6A6]' : 'text-slate-400'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* SUB-VIEW 1 & 2: MY TASKS & TEAM TASKS LIST */}
        {(activeTab === 'MY_TASKS' || activeTab === 'TEAM_TASKS') && (
          <div>
            {/* Quick Filters Bar */}
            <div className="px-4 sm:px-6 py-3 border-b border-slate-100 flex flex-wrap items-center gap-1.5">
              {[
                { id: 'ALL', label: 'All Tasks' },
                { id: 'DUE_TODAY', label: 'Due Today' },
                { id: 'DUE_TOMORROW', label: 'Due Tomorrow' },
                { id: 'THIS_WEEK', label: 'This Week' },
                { id: 'OVERDUE', label: 'Overdue (Late)' },
                { id: 'WAITING', label: 'Waiting for Reply' },
                { id: 'COMPLETED', label: 'Completed' },
                { id: 'ARCHIVED', label: 'Archived' }
              ].map(f => {
                const isSelected = quickFilter === f.id;
                const isOverdueFilter = f.id === 'OVERDUE';
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setQuickFilter(f.id as any)}
                    className={`px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      isSelected
                        ? isOverdueFilter
                          ? 'bg-rose-50 text-rose-700 font-semibold border border-rose-200'
                          : 'bg-[#00C6A6]/12 text-[#007a66] font-semibold border border-[#00C6A6]/35'
                        : isOverdueFilter
                          ? 'text-rose-600/90 hover:bg-rose-50/70 font-medium border border-transparent'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 font-medium border border-transparent'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            {/* Search & Filters Toolbar */}
            <div className="px-4 sm:px-6 py-3.5 border-b border-slate-100 bg-slate-50/40 flex flex-col lg:flex-row lg:items-center gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search by title, client, or reference..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/15 focus:outline-hidden transition-colors"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeTab === 'TEAM_TASKS' && (
                  <select
                    value={departmentFilter}
                    onChange={(e) => setDepartmentFilter(e.target.value)}
                    className={`px-3 py-2 bg-white border rounded-xl text-xs focus:border-[#00C6A6] focus:outline-hidden cursor-pointer ${
                      departmentFilter !== 'ALL'
                        ? 'border-[#00C6A6] text-slate-900 font-medium'
                        : 'border-slate-200 text-slate-700'
                    }`}
                  >
                    <option value="ALL">All Departments</option>
                    <option value="SALES">Sales Funnel</option>
                    <option value="OPERATIONS">Operations &amp; Hotels</option>
                    <option value="GROUND_OPS">Ground Ops &amp; Chauffeurs</option>
                    <option value="FINANCE">Finance &amp; Invoicing</option>
                  </select>
                )}

                <select
                  value={importanceFilter}
                  onChange={(e) => setImportanceFilter(e.target.value)}
                  className={`px-3 py-2 bg-white border rounded-xl text-xs focus:border-[#00C6A6] focus:outline-hidden cursor-pointer ${
                    importanceFilter !== 'ALL'
                      ? 'border-[#00C6A6] text-slate-900 font-medium'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <option value="ALL">All Priority</option>
                  <option value="URGENT">Urgent</option>
                  <option value="IMPORTANT">Important</option>
                  <option value="NORMAL">Normal</option>
                  <option value="LOW">Low</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className={`px-3 py-2 bg-white border rounded-xl text-xs focus:border-[#00C6A6] focus:outline-hidden cursor-pointer ${
                    statusFilter !== 'ALL'
                      ? 'border-[#00C6A6] text-slate-900 font-medium'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="TO_DO">To Do</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="WAITING_FOR_REPLY">Waiting for Reply</option>
                  <option value="COMPLETED">Completed</option>
                  <option value="SNOOZED">Snoozed</option>
                </select>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm('');
                      setDepartmentFilter('ALL');
                      setImportanceFilter('ALL');
                      setStatusFilter('ALL');
                      setQuickFilter('ALL');
                    }}
                    className="px-2.5 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Desktop Column Header */}
            {filteredTasks.length > 0 && (
              <div className="hidden lg:grid lg:grid-cols-[minmax(0,2.3fr)_minmax(0,1.25fr)_minmax(0,1.15fr)_minmax(0,0.75fr)_minmax(0,1.05fr)_minmax(0,0.95fr)_auto] lg:items-center lg:gap-4 px-6 py-2.5 bg-slate-50/70 border-b border-slate-200/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <div>Task</div>
                <div>Related Record</div>
                <div>Assigned To</div>
                <div>Priority</div>
                <div>Due Date</div>
                <div>Status</div>
                <div className="text-right pr-1">Actions</div>
              </div>
            )}

            {/* Task Rows List */}
            <div className="divide-y divide-slate-100">
              {filteredTasks.length === 0 ? (
                <div className="py-16 px-4 text-center space-y-2">
                  <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <Inbox className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-semibold text-slate-800">No tasks found</p>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    {activeTab === 'MY_TASKS'
                      ? 'You are all caught up. Click "Add Task" to schedule a new follow-up.'
                      : 'Try adjusting your search or filters to see other tasks.'}
                  </p>
                </div>
              ) : (
                filteredTasks.map(task => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onSelect={(t) => {
                      setTaskToEdit(t);
                      setShowTaskModal(true);
                    }}
                    onToggleComplete={handleToggleComplete}
                    onSnooze={handleSnooze}
                    onDeletePrompt={(t) => setTaskToDelete(t)}
                    onNavigateToRecord={handleNavigateToRecord}
                  />
                ))
              )}
            </div>
          </div>
        )}

        {/* SUB-VIEW 3: INTERACTIVE CALENDAR */}
        {activeTab === 'CALENDAR' && (
          <div className="p-4 sm:p-5">
            <TaskCalendarView
              tasks={tasks}
              onSelectTask={(t) => {
                setTaskToEdit(t);
                setShowTaskModal(true);
              }}
              onAddTaskOnDate={(dateStr) => {
                setTaskToEdit(null);
                setInitialTaskDate(dateStr);
                setShowTaskModal(true);
              }}
              onToggleComplete={handleToggleComplete}
              onSyncTask={handleSyncTaskToGoogleCalendar}
              onRemoveSync={handleRemoveTaskFromGoogleCalendar}
              onRetrySync={handleRetryTaskGoogleCalendarSync}
            />
          </div>
        )}

        {/* SUB-VIEW 4: KANBAN BOARD */}
        {activeTab === 'KANBAN' && (
          <div className="p-4 sm:p-5">
            <TaskKanbanView
              tasks={tasks}
              onSelectTask={(t) => {
                setTaskToEdit(t);
                setShowTaskModal(true);
              }}
              onUpdateStatus={handleUpdateStatus}
              onNavigateToRecord={handleNavigateToRecord}
            />
          </div>
        )}

        {/* SUB-VIEW 5: AUTOMATIC FOLLOW-UPS */}
        {activeTab === 'AUTOMATIC_RULES' && (
          <div className="p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Automatic Follow-Up Processes</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Pre-configured follow-up actions triggered automatically when bookings, enquiries, or quotes occur.
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setRuleToEdit(null);
                  setShowAutoRuleModal(true);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#00C6A6] hover:bg-[#00a88d] rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Automatic Process</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {rules.map(rule => (
                <div
                  key={rule.id}
                  className={`p-5 rounded-xl border transition-all space-y-3.5 ${
                    rule.isEnabled
                      ? 'bg-white border-slate-200/90 hover:border-slate-300'
                      : 'bg-slate-50/70 border-slate-200/70 opacity-75'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-500 capitalize">
                      When: {(rule.triggerEvent || 'TRIGGER').replace(/_/g, ' ').toLowerCase()}
                    </span>

                    <button
                      type="button"
                      onClick={() => handleToggleRule(rule)}
                      className={`inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer transition-colors px-2 py-0.5 rounded-md ${
                        rule.isEnabled
                          ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                          : 'text-slate-500 bg-slate-200/70 hover:bg-slate-200'
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${rule.isEnabled ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      <span>{rule.isEnabled ? 'Active' : 'Paused'}</span>
                    </button>
                  </div>

                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">{rule.ruleName}</h4>
                    <p className="text-xs text-slate-600 font-mono mt-1.5 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                      {rule.titleTemplate}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-2.5 border-t border-slate-100">
                    <span className="tabular-nums">
                      Complete within <strong className="font-semibold text-slate-800">{rule.slaHours} hours</strong>
                    </span>
                    <span>
                      Assigned to <strong className="font-semibold text-slate-800">{rule.defaultAssignee.name}</strong>
                    </span>
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRuleToEdit(rule);
                        setShowAutoRuleModal(true);
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
                    >
                      Edit Process
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SUB-VIEW 6: ACTIVITY HISTORY */}
        {activeTab === 'HISTORY' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Task &amp; Follow-Up Activity History</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Complete audit trail of task creations, assignments, scheduled deadlines, and completions.
                </p>
              </div>

              <button
                type="button"
                onClick={refreshData}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                <span>Refresh Trail</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100">
              {auditLogs.length === 0 ? (
                <div className="py-16 text-center space-y-2">
                  <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <History className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-semibold text-slate-800">No activity logged yet</p>
                  <p className="text-xs text-slate-500">Events are logged automatically when tasks are created or updated.</p>
                </div>
              ) : (
                auditLogs.map(log => (
                  <div key={log.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{log.automationRuleName || log.action || 'Task Event'}</span>
                        <span className="text-[11px] text-slate-500">
                          · {(log.triggerEvent || '').replace(/_/g, ' ').toLowerCase()}
                        </span>
                        <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          log.calendarSyncStatus === 'SUCCESS' ? 'text-emerald-700' : 'text-slate-500'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${log.calendarSyncStatus === 'SUCCESS' ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                          <span>Calendar: {log.calendarSyncStatus || 'Synced'}</span>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                        <span>Task: <strong className="font-medium text-slate-700">{log.taskId}</strong></span>
                        <span>Assigned to: <strong className="font-medium text-slate-700">{log.assignedUser}</strong></span>
                        <span className="tabular-nums">Complete By: <strong className="font-medium text-slate-700">{new Date(log.slaDeadline).toLocaleString()}</strong></span>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-400 tabular-nums shrink-0 sm:text-right">
                      {new Date(log.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* MODALS */}
      {/* 1. Add / Edit Task Modal */}
      <TaskModal
        isOpen={showTaskModal}
        onClose={() => {
          setShowTaskModal(false);
          setTaskToEdit(null);
        }}
        onSave={handleSaveTask}
        taskToEdit={taskToEdit}
        currentUser={currentUser}
        initialDate={initialTaskDate}
      />

      {/* 2. Automatic Follow-Up Setup Modal */}
      <AutomaticFollowUpModal
        isOpen={showAutoRuleModal}
        onClose={() => {
          setShowAutoRuleModal(false);
          setRuleToEdit(null);
        }}
        onSave={handleSaveAutoRule}
        ruleToEdit={ruleToEdit}
        currentUser={currentUser}
      />

      {/* 3. Delete or Archive Task Modal */}
      <DeleteTaskModal
        isOpen={!!taskToDelete}
        onClose={() => setTaskToDelete(null)}
        task={taskToDelete}
        onConfirmDelete={handleConfirmDelete}
        onConfirmArchive={handleConfirmArchive}
      />
    </div>
  );
};

export default CMSCalendarTasksManager;
