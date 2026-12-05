import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { 
  X, CheckSquare, Calendar, Clock, User as UserIcon, Users, 
  Link as LinkIcon, AlertTriangle, Repeat, Bell, Sparkles, FileText, Search,
  ExternalLink, RefreshCw, Trash2, CheckCircle2, ShieldCheck, AlertCircle,
  Briefcase, Plane, Hotel as HotelIcon, Car, Compass, Check, History
} from 'lucide-react';
import { CalendarTask, User, TaskImportance, TaskStatus, ActionCenterEntityType } from '../../../types';
import { db } from '../../../services/db';
import { SALES_TEMPLATES, SalesTemplate } from './taskConstants';
import { googleAuth } from '../../../services/googleAuth';
import { googleCalendarAutomation } from '../../../services/googleCalendarAutomationService';
import { toast } from '../../../services/toastService';

export interface TaskModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (taskData: Partial<CalendarTask>) => void;
  taskToEdit?: CalendarTask | null;
  currentUser: User | null;
  initialRelatedType?: ActionCenterEntityType;
  initialRelatedId?: string;
  initialDate?: string;
}

export const TaskModal: React.FC<TaskModalProps> = ({
  isOpen,
  onClose,
  onSave,
  taskToEdit,
  currentUser,
  initialRelatedType,
  initialRelatedId,
  initialDate
}) => {
  const modalContentRef = useRef<HTMLDivElement>(null);

  // Retrieve eligible internal team members for task assignment
  const allUsers = useMemo(() => db.getEligibleInternalTeamMembers(), []);
  const allLeads = useMemo(() => db.getLeads(), []);
  const allQuotes = useMemo(() => db.getAllSavedQuotes(), []);
  const allBookings = useMemo(() => db.getAllBookings(), []);
  const allSuppliers = useMemo(() => db.getSuppliers(), []);

  // Form State
  const [taskName, setTaskName] = useState(taskToEdit?.title || '');
  const [notes, setNotes] = useState(taskToEdit?.description || taskToEdit?.notes || '');
  
  // Assignment State
  const [assigneeMode, setAssigneeMode] = useState<'ME' | 'USER' | 'TEAM' | 'UNASSIGNED'>(() => {
    if (!taskToEdit) return 'ME';
    if (taskToEdit.assignedToEmail === currentUser?.email) return 'ME';
    if (taskToEdit.assignedDepartment && !taskToEdit.assignedToEmail) return 'TEAM';
    if (taskToEdit.assignedToEmail) return 'USER';
    return 'ME';
  });
  
  const [selectedUserEmail, setSelectedUserEmail] = useState(taskToEdit?.assignedToEmail || currentUser?.email || '');
  const [selectedDepartment, setSelectedDepartment] = useState<'OPERATIONS' | 'SALES' | 'GROUND_OPS' | 'FINANCE'>(
    taskToEdit?.assignedDepartment || 'SALES'
  );

  // Related Record State
  const [relatedType, setRelatedType] = useState<ActionCenterEntityType>(
    taskToEdit?.entityType || initialRelatedType || 'LEAD'
  );
  const [recordSearch, setRecordSearch] = useState('');
  const [selectedRecordId, setSelectedRecordId] = useState(
    taskToEdit?.entityId || taskToEdit?.bookingId || taskToEdit?.leadId || taskToEdit?.quoteId || initialRelatedId || ''
  );
  const [selectedRecordSummary, setSelectedRecordSummary] = useState(
    taskToEdit?.bookingReference || taskToEdit?.quoteNumber || taskToEdit?.leadNumber || taskToEdit?.customerName || ''
  );

  // Booking Service Item link (if linked to a booking)
  const [selectedBookingItemId, setSelectedBookingItemId] = useState<string>(
    taskToEdit?.bookingItemId || ''
  );
  const [selectedBookingItemName, setSelectedBookingItemName] = useState<string>(
    taskToEdit?.bookingItemName || ''
  );

  // Due Date & Time
  const todayStr = useMemo(() => new Date().toISOString().split('T')[0], []);
  const [dueDate, setDueDate] = useState<string>(() => {
    if (taskToEdit?.startDate) return taskToEdit.startDate;
    if (taskToEdit?.dueAt) return taskToEdit.dueAt.split('T')[0];
    if (initialDate) return initialDate;
    return todayStr;
  });

  const [timePreset, setTimePreset] = useState<'NONE' | 'MORNING' | 'AFTERNOON' | 'EVENING' | 'CUSTOM'>(
    taskToEdit?.timePreset || 'MORNING'
  );
  const [customTime, setCustomTime] = useState(taskToEdit?.startTime || '10:00');

  // Importance & Progress
  const [importance, setImportance] = useState<TaskImportance>(
    taskToEdit?.importance || (taskToEdit?.priority === 'URGENT' ? 'URGENT' : taskToEdit?.priority === 'HIGH' ? 'IMPORTANT' : 'NORMAL')
  );
  const [progress, setProgress] = useState<TaskStatus>(taskToEdit?.status || 'TO_DO');

  // Reminder & Repeat
  const [reminderPreset, setReminderPreset] = useState<'NONE' | 'ON_DUE_DATE' | 'ONE_DAY_BEFORE' | 'TWO_DAYS_BEFORE'>(
    taskToEdit?.reminderPreset || 'ON_DUE_DATE'
  );
  const [repeat, setRepeat] = useState<'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY'>(
    taskToEdit?.repeat || 'NONE'
  );

  // Google Calendar Synchronization State (Default: false)
  const [syncWithGoogleCalendar, setSyncWithGoogleCalendar] = useState<boolean>(() => {
    return taskToEdit?.syncWithGoogleCalendar ?? false;
  });
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [localSyncStatus, setLocalSyncStatus] = useState<'NOT_SYNCED' | 'SYNCED' | 'SYNC_FAILED' | 'SYNCING' | 'DISCONNECTED'>(() => {
    if (taskToEdit?.googleCalendarSyncStatus) return taskToEdit.googleCalendarSyncStatus;
    return taskToEdit?.isSyncedToGoogleCalendar ? 'SYNCED' : 'NOT_SYNCED';
  });
  const [localSyncError, setLocalSyncError] = useState<string | undefined>(
    taskToEdit?.googleCalendarSyncError || taskToEdit?.syncError
  );

  // Sync state when taskToEdit changes
  useEffect(() => {
    if (taskToEdit) {
      setTaskName(taskToEdit.title || '');
      setNotes(taskToEdit.description || taskToEdit.notes || '');
      setImportance(taskToEdit.importance || (taskToEdit.priority === 'URGENT' ? 'URGENT' : taskToEdit.priority === 'HIGH' ? 'IMPORTANT' : 'NORMAL'));
      setProgress(taskToEdit.status || 'TO_DO');
      setDueDate(taskToEdit.startDate || (taskToEdit.dueAt ? taskToEdit.dueAt.split('T')[0] : todayStr));
      setCustomTime(taskToEdit.startTime || '10:00');
      setTimePreset(taskToEdit.timePreset || 'MORNING');
      setReminderPreset(taskToEdit.reminderPreset || 'ON_DUE_DATE');
      setRepeat(taskToEdit.repeat || 'NONE');
      setRelatedType(taskToEdit.entityType || 'LEAD');
      setSelectedRecordId(taskToEdit.entityId || taskToEdit.bookingId || taskToEdit.leadId || taskToEdit.quoteId || '');
      setSelectedRecordSummary(taskToEdit.bookingReference || taskToEdit.quoteNumber || taskToEdit.leadNumber || taskToEdit.customerName || '');
      setSelectedBookingItemId(taskToEdit.bookingItemId || '');
      setSelectedBookingItemName(taskToEdit.bookingItemName || '');
      setSyncWithGoogleCalendar(taskToEdit.syncWithGoogleCalendar ?? false);
      setLocalSyncStatus(taskToEdit.googleCalendarSyncStatus || (taskToEdit.isSyncedToGoogleCalendar ? 'SYNCED' : 'NOT_SYNCED'));
    }
  }, [taskToEdit, todayStr]);

  // Keyboard accessibility: Escape to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Find linked booking object if relatedType is BOOKING
  const linkedBooking = useMemo(() => {
    if (relatedType !== 'BOOKING' || !selectedRecordId) return null;
    return allBookings.find(b => b.id === selectedRecordId || b.bookingReference === selectedRecordId) || null;
  }, [relatedType, selectedRecordId, allBookings]);

  // Quick template selection handler
  const handleApplyTemplate = (tmpl: SalesTemplate) => {
    setTaskName(tmpl.name);
    setNotes(tmpl.defaultNotes);
    setImportance(tmpl.importance);
    setTimePreset(tmpl.timePreset);
    setReminderPreset(tmpl.reminderPreset);
    setRelatedType(tmpl.relatedType);

    const targetMs = Date.now() + tmpl.completeWithinHours * 3600 * 1000;
    setDueDate(new Date(targetMs).toISOString().split('T')[0]);
  };

  // Quick date chips
  const handleSetQuickDate = (offsetDays: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    setDueDate(d.toISOString().split('T')[0]);
  };

  // Filtered records matching search
  const filteredRecords = useMemo(() => {
    const q = recordSearch.toLowerCase().trim();
    if (relatedType === 'LEAD') {
      return allLeads
        .filter(l => !q || l.contactName.toLowerCase().includes(q) || l.destination.toLowerCase().includes(q) || l.id.toLowerCase().includes(q))
        .slice(0, 8)
        .map(l => ({
          id: l.id,
          label: `${l.contactName} (${l.destination})`,
          subtext: `Stage: ${l.stage} • Ref: ${l.id.slice(0, 8)}`,
          entityRef: l.id,
          clientName: l.contactName,
          leadNumber: l.id
        }));
    }
    if (relatedType === 'QUOTE') {
      return allQuotes
        .filter(qItem => !q || (qItem.quoteNumber || '').toLowerCase().includes(q) || (qItem.clientName || '').toLowerCase().includes(q) || (qItem.destination || '').toLowerCase().includes(q))
        .slice(0, 8)
        .map(qItem => ({
          id: qItem.id || qItem.quoteNumber,
          label: `${qItem.quoteNumber || 'Quotation'} — ${qItem.clientName || 'Client'}`,
          subtext: `${qItem.destination || 'Custom Tour'} • Status: ${qItem.status || 'Draft'}`,
          entityRef: qItem.id || qItem.quoteNumber,
          quoteNumber: qItem.quoteNumber,
          clientName: qItem.clientName
        }));
    }
    if (relatedType === 'BOOKING') {
      return allBookings
        .filter(b => !q || (b.bookingReference || '').toLowerCase().includes(q) || (b.customerName || '').toLowerCase().includes(q) || (b.destination || '').toLowerCase().includes(q))
        .slice(0, 8)
        .map(b => ({
          id: b.id,
          label: `${b.bookingReference} — ${b.customerName}`,
          subtext: `${b.destination} • Status: ${b.status} • Travel: ${b.travelDate || 'Pending'}`,
          entityRef: b.id,
          bookingReference: b.bookingReference,
          clientName: b.customerName
        }));
    }
    if (relatedType === 'SUPPLIER') {
      return allSuppliers
        .filter(s => !q || (s.name || '').toLowerCase().includes(q) || (s.city || '').toLowerCase().includes(q) || (s.serviceType || '').toLowerCase().includes(q))
        .slice(0, 8)
        .map(s => ({
          id: s.id,
          label: `${s.name} (${s.serviceType || 'Supplier'})`,
          subtext: `${s.city || ''} • Contact: ${s.contactEmail || s.contactPhone || 'On file'}`,
          entityRef: s.id,
          supplierName: s.name,
          clientName: s.name
        }));
    }
    return [];
  }, [allLeads, allQuotes, allBookings, allSuppliers, relatedType, recordSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskName.trim()) {
      toast.error('Task Name is required', 'Please enter a descriptive title for this task.');
      return;
    }

    // Resolve assigned details
    let assignedEmail = '';
    let assignedName = '';
    let assignedDept: 'OPERATIONS' | 'SALES' | 'GROUND_OPS' | 'FINANCE' | undefined = undefined;

    if (assigneeMode === 'ME') {
      assignedEmail = currentUser?.email || 'me@theunbound.in';
      assignedName = currentUser?.name || 'Me';
      assignedDept = 'SALES';
    } else if (assigneeMode === 'USER') {
      const u = allUsers.find(user => user.email === selectedUserEmail);
      assignedEmail = selectedUserEmail;
      assignedName = u?.name || selectedUserEmail.split('@')[0];
      assignedDept = selectedDepartment;
    } else if (assigneeMode === 'TEAM') {
      assignedDept = selectedDepartment;
      assignedName = `${selectedDepartment} Team`;
      assignedEmail = `${selectedDepartment.toLowerCase()}@theunbound.in`;
    }

    // Resolve time
    let resolvedTime = '09:00';
    if (timePreset === 'MORNING') resolvedTime = '09:00';
    else if (timePreset === 'AFTERNOON') resolvedTime = '14:00';
    else if (timePreset === 'EVENING') resolvedTime = '17:00';
    else if (timePreset === 'CUSTOM') resolvedTime = customTime;

    const dueAtIso = new Date(`${dueDate}T${resolvedTime}:00`).toISOString();

    const taskPayload: Partial<CalendarTask> = {
      title: taskName.trim(),
      description: notes.trim(),
      notes: notes.trim(),
      assignedToEmail: assignedEmail,
      assignedToName: assignedName,
      assignedDepartment: assignedDept,
      entityType: relatedType,
      entityId: selectedRecordId,
      bookingId: relatedType === 'BOOKING' ? selectedRecordId : taskToEdit?.bookingId,
      bookingReference: relatedType === 'BOOKING' ? selectedRecordSummary : taskToEdit?.bookingReference,
      bookingItemId: relatedType === 'BOOKING' ? selectedBookingItemId : undefined,
      bookingItemName: relatedType === 'BOOKING' ? selectedBookingItemName : undefined,
      quoteId: relatedType === 'QUOTE' ? selectedRecordId : taskToEdit?.quoteId,
      quoteNumber: relatedType === 'QUOTE' ? selectedRecordSummary : taskToEdit?.quoteNumber,
      leadId: relatedType === 'LEAD' ? selectedRecordId : taskToEdit?.leadId,
      leadNumber: relatedType === 'LEAD' ? selectedRecordSummary : taskToEdit?.leadNumber,
      supplierId: relatedType === 'SUPPLIER' ? selectedRecordId : taskToEdit?.supplierId,
      supplierName: relatedType === 'SUPPLIER' ? selectedRecordSummary : taskToEdit?.supplierName,
      customerName: selectedRecordSummary || taskToEdit?.customerName,
      startDate: dueDate,
      startTime: resolvedTime,
      dueAt: dueAtIso,
      importance: importance,
      priority: importance === 'URGENT' ? 'URGENT' : importance === 'IMPORTANT' ? 'HIGH' : importance === 'LOW' ? 'LOW' : 'MEDIUM',
      status: progress,
      reminderPreset: reminderPreset,
      timePreset: timePreset,
      repeat: repeat,
      syncWithGoogleCalendar: syncWithGoogleCalendar,
      category: relatedType === 'LEAD' || relatedType === 'QUOTE' ? 'CLIENT_FOLLOW_UP' : 'OPERATIONS_SLA'
    };

    onSave(taskPayload);
    toast.success(
      taskToEdit ? 'Task Updated' : 'Task Created',
      `"${taskName.trim()}" has been saved to the task manager.`
    );
    onClose();
  };

  const handleToggleCompleted = () => {
    const isCurrentlyDone = progress === 'COMPLETED';
    const newProgress: TaskStatus = isCurrentlyDone ? 'TO_DO' : 'COMPLETED';
    setProgress(newProgress);

    if (taskToEdit?.id) {
      if (isCurrentlyDone) {
        db.reopenTask(taskToEdit.id, currentUser);
        toast.info('Task Reopened', `"${taskToEdit.title}" is returned to active tasks.`);
      } else {
        db.completeTask(taskToEdit.id, currentUser, 'Marked done from Task Manager Modal');
        toast.success('Task Completed', `"${taskToEdit.title}" has been marked complete.`);
      }
      onClose();
    }
  };

  const handleImmediateSyncNow = async () => {
    if (!taskToEdit?.id) {
      setSyncWithGoogleCalendar(true);
      return;
    }
    setIsSyncingNow(true);
    try {
      const res = await googleCalendarAutomation.explicitSyncTaskToGoogleCalendar(taskToEdit.id, currentUser);
      if (res.success) {
        setSyncWithGoogleCalendar(true);
        setLocalSyncStatus('SYNCED');
        setLocalSyncError(undefined);
        toast.success('Google Calendar Synced', `"${taskToEdit.title}" event synchronized.`);
      } else {
        setLocalSyncStatus('SYNC_FAILED');
        setLocalSyncError(res.error);
        toast.error('Sync Failed', res.error || 'Check Google connection in settings');
      }
    } catch (e: any) {
      setLocalSyncStatus('SYNC_FAILED');
      setLocalSyncError(e?.message || 'Sync failed');
      toast.error('Sync Error', e?.message || 'Calendar synchronization failed');
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleImmediateRemoveSync = async () => {
    if (!taskToEdit?.id) {
      setSyncWithGoogleCalendar(false);
      setLocalSyncStatus('NOT_SYNCED');
      return;
    }
    setIsSyncingNow(true);
    try {
      await googleCalendarAutomation.removeTaskFromGoogleCalendar(taskToEdit.id, currentUser);
      setSyncWithGoogleCalendar(false);
      setLocalSyncStatus('NOT_SYNCED');
      setLocalSyncError(undefined);
      toast.info('Removed from Calendar', `"${taskToEdit.title}" event removed from Google Calendar.`);
    } catch (e: any) {
      console.warn('Remove sync error:', e);
    } finally {
      setIsSyncingNow(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      id="theunbound-task-modal-portal"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-4 bg-slate-900/25 backdrop-blur-2xs animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        ref={modalContentRef}
        className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200/90 overflow-hidden max-h-[90vh] flex flex-col my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
          <div className="min-w-0 pr-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base font-semibold text-slate-900 truncate">
                {taskToEdit ? 'Task Details' : 'Add New Task'}
              </h3>
              {taskToEdit && (
                <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                  taskToEdit.status === 'COMPLETED'
                    ? 'text-emerald-700'
                    : taskToEdit.status === 'OVERDUE' || (taskToEdit.dueAt && new Date(taskToEdit.dueAt).getTime() < Date.now())
                      ? 'text-rose-600'
                      : 'text-[#008f77]'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    taskToEdit.status === 'COMPLETED'
                      ? 'bg-emerald-500'
                      : taskToEdit.status === 'OVERDUE' || (taskToEdit.dueAt && new Date(taskToEdit.dueAt).getTime() < Date.now())
                        ? 'bg-rose-500'
                        : 'bg-[#00C6A6]'
                  }`} />
                  <span className="capitalize">{(taskToEdit.status || 'Active').replace(/_/g, ' ').toLowerCase()}</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 truncate mt-0.5">
              {selectedRecordSummary
                ? `Linked to ${relatedType.toLowerCase()} · ${selectedRecordSummary}`
                : 'Schedule and track follow-ups across leads, quotes, bookings, and suppliers'}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="Close modal (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-6 overflow-y-auto flex-1">
          {/* Quick Suggested Templates (Creation mode) */}
          {!taskToEdit && (
            <div className="space-y-2 pb-5 border-b border-slate-100">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Sparkles className="w-3.5 h-3.5 text-[#00C6A6]" />
                <span>Quick templates</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SALES_TEMPLATES.slice(0, 6).map(tmpl => (
                  <button
                    key={tmpl.id}
                    type="button"
                    onClick={() => handleApplyTemplate(tmpl)}
                    className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 hover:bg-[#00C6A6]/10 hover:text-[#008f77] hover:border-[#00C6A6]/40 text-slate-700 rounded-lg border border-slate-200/80 transition-colors cursor-pointer text-left"
                  >
                    + {tmpl.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 1. Task Name */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Task Title <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              value={taskName}
              onChange={(e) => setTaskName(e.target.value)}
              placeholder="e.g. Confirm hotel room allocation, Follow up with traveller..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-[#00C6A6]/20 focus:border-[#00C6A6] focus:outline-hidden transition-colors"
            />
          </div>

          {/* 2. Assignee Selector */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold text-slate-700">
              Assigned To
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setAssigneeMode('ME')}
                className={`py-2 px-3 rounded-xl text-xs font-medium flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                  assigneeMode === 'ME'
                    ? 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]/50 font-semibold'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <UserIcon className="w-3.5 h-3.5" />
                <span className="truncate">Myself ({currentUser?.name?.split(' ')[0] || 'Me'})</span>
              </button>

              <button
                type="button"
                onClick={() => setAssigneeMode('USER')}
                className={`py-2 px-3 rounded-xl text-xs font-medium flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                  assigneeMode === 'USER'
                    ? 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]/50 font-semibold'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Team Member</span>
              </button>

              <button
                type="button"
                onClick={() => setAssigneeMode('TEAM')}
                className={`py-2 px-3 rounded-xl text-xs font-medium flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
                  assigneeMode === 'TEAM'
                    ? 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]/50 font-semibold'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span>Entire Team</span>
              </button>
            </div>

            {assigneeMode === 'USER' && (
              <div className="pt-1">
                <select
                  value={selectedUserEmail}
                  onChange={(e) => setSelectedUserEmail(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:border-[#00C6A6] focus:outline-hidden"
                >
                  {allUsers.length === 0 ? (
                    <option value="" disabled>No active team members available</option>
                  ) : (
                    allUsers.map(u => (
                      <option key={u.id} value={u.email}>
                        {u.name} ({u.role || 'Staff'}) — {u.email}
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            {assigneeMode === 'TEAM' && (
              <div className="pt-1">
                <select
                  value={selectedDepartment}
                  onChange={(e) => setSelectedDepartment(e.target.value as any)}
                  className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:border-[#00C6A6] focus:outline-hidden"
                >
                  <option value="SALES">Sales Team (Funnel &amp; Enquiries)</option>
                  <option value="OPERATIONS">Operations Team (Hotels &amp; Vouchers)</option>
                  <option value="GROUND_OPS">Ground Ops Team (Drivers &amp; Guides)</option>
                  <option value="FINANCE">Finance Team (Invoicing &amp; Payments)</option>
                </select>
              </div>
            )}
          </div>

          {/* 3. Related Business Record Selector */}
          <div className="space-y-3 p-4 bg-slate-50/70 rounded-xl border border-slate-200/80">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <LinkIcon className="w-3.5 h-3.5 text-[#00C6A6]" />
                <span>Related Record</span>
              </label>
              <div className="flex flex-wrap gap-1">
                {(['LEAD', 'QUOTE', 'BOOKING', 'SUPPLIER'] as ActionCenterEntityType[]).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => {
                      setRelatedType(type);
                      setSelectedRecordId('');
                      setSelectedRecordSummary('');
                      setSelectedBookingItemId('');
                      setSelectedBookingItemName('');
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                      relatedType === type
                        ? 'bg-white text-[#007a66] border-[#00C6A6]/60 font-semibold shadow-2xs'
                        : 'bg-transparent text-slate-600 border-transparent hover:bg-white/70'
                    }`}
                  >
                    {type === 'LEAD' ? 'Lead' : type === 'QUOTE' ? 'Quote' : type === 'BOOKING' ? 'Booking' : 'Supplier'}
                  </button>
                ))}
              </div>
            </div>

            {/* Record Search & Selection */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={recordSearch}
                  onChange={(e) => setRecordSearch(e.target.value)}
                  placeholder={`Search ${relatedType.toLowerCase()}s by client name or reference...`}
                  className="w-full pl-8 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#00C6A6] focus:outline-hidden"
                />
              </div>

              {selectedRecordSummary && (
                <div className="flex items-center justify-between px-3 py-2 bg-[#00C6A6]/10 border border-[#00C6A6]/30 rounded-lg text-xs text-slate-800">
                  <div className="flex items-center gap-2 truncate">
                    <CheckSquare className="w-3.5 h-3.5 text-[#008f77] shrink-0" />
                    <span className="truncate">Selected: <strong className="font-semibold">{selectedRecordSummary}</strong></span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRecordId('');
                      setSelectedRecordSummary('');
                      setSelectedBookingItemId('');
                      setSelectedBookingItemName('');
                    }}
                    className="text-[#008f77] hover:underline text-xs font-semibold shrink-0 cursor-pointer ml-2"
                  >
                    Change
                  </button>
                </div>
              )}

              {!selectedRecordSummary && (
                <div className="max-h-32 overflow-y-auto divide-y divide-slate-100 bg-white rounded-lg border border-slate-200">
                  {filteredRecords.length === 0 ? (
                    <div className="p-3 text-xs text-slate-400 text-center">
                      No matching {relatedType.toLowerCase()} records found.
                    </div>
                  ) : (
                    filteredRecords.map((rec) => (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => {
                          setSelectedRecordId(rec.id);
                          setSelectedRecordSummary(rec.label);
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-[#00C6A6]/8 text-xs transition-colors cursor-pointer flex flex-col"
                      >
                        <span className="font-medium text-slate-800">{rec.label}</span>
                        <span className="text-[11px] text-slate-500">{rec.subtext}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* If Booking is selected, allow linking to a specific Service Item */}
            {relatedType === 'BOOKING' && selectedRecordId && linkedBooking && linkedBooking.serviceItems && linkedBooking.serviceItems.length > 0 && (
              <div className="pt-2.5 border-t border-slate-200/70 space-y-1.5">
                <label className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5 text-[#00C6A6]" />
                  <span>Linked Service Item (Optional)</span>
                </label>
                <select
                  value={selectedBookingItemId}
                  onChange={(e) => {
                    const itemId = e.target.value;
                    setSelectedBookingItemId(itemId);
                    const matchedItem = linkedBooking.serviceItems?.find(s => s.id === itemId);
                    setSelectedBookingItemName(matchedItem ? `${matchedItem.category}: ${matchedItem.serviceName}` : '');
                  }}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-[#00C6A6] focus:outline-hidden"
                >
                  <option value="">Whole Booking / General Follow-up</option>
                  {linkedBooking.serviceItems.map(item => (
                    <option key={item.id} value={item.id}>
                      [{item.category}] {item.serviceName} · {item.supplierName || 'Unallocated'}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* 4. Due Date & Scheduled Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Due Date <span className="text-rose-500">*</span>
              </label>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleSetQuickDate(0)}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-50 hover:bg-[#00C6A6]/10 hover:text-[#008f77] text-slate-600 rounded-md border border-slate-200/80 transition-colors cursor-pointer"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => handleSetQuickDate(1)}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-50 hover:bg-[#00C6A6]/10 hover:text-[#008f77] text-slate-600 rounded-md border border-slate-200/80 transition-colors cursor-pointer"
                >
                  Tomorrow
                </button>
                <button
                  type="button"
                  onClick={() => handleSetQuickDate(2)}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-50 hover:bg-[#00C6A6]/10 hover:text-[#008f77] text-slate-600 rounded-md border border-slate-200/80 transition-colors cursor-pointer"
                >
                  In 2 Days
                </button>
                <button
                  type="button"
                  onClick={() => handleSetQuickDate(7)}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-50 hover:bg-[#00C6A6]/10 hover:text-[#008f77] text-slate-600 rounded-md border border-slate-200/80 transition-colors cursor-pointer"
                >
                  In 1 Week
                </button>
              </div>
              <input
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 tabular-nums focus:border-[#00C6A6] focus:outline-hidden"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Scheduled Time
              </label>
              <div className="grid grid-cols-4 gap-1">
                {[
                  { id: 'NONE', label: 'Anytime' },
                  { id: 'MORNING', label: '09:00' },
                  { id: 'AFTERNOON', label: '14:00' },
                  { id: 'EVENING', label: '17:00' }
                ].map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTimePreset(t.id as any)}
                    className={`py-1.5 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer tabular-nums ${
                      timePreset === t.id
                        ? 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]/50 font-semibold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {timePreset === 'CUSTOM' ? (
                <input
                  type="time"
                  value={customTime}
                  onChange={(e) => setCustomTime(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 tabular-nums focus:border-[#00C6A6] focus:outline-hidden"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setTimePreset('CUSTOM')}
                  className="text-xs text-[#008f77] font-medium hover:underline block pt-1 cursor-pointer"
                >
                  Set custom time
                </button>
              )}
            </div>
          </div>

          {/* 5. Priority & Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Priority Level
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { id: 'LOW', label: 'Low', active: 'bg-slate-100 text-slate-800 border-slate-400' },
                  { id: 'NORMAL', label: 'Normal', active: 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]' },
                  { id: 'IMPORTANT', label: 'Important', active: 'bg-amber-50 text-amber-800 border-amber-400' },
                  { id: 'URGENT', label: 'Urgent', active: 'bg-rose-50 text-rose-700 border-rose-400' }
                ].map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setImportance(item.id as TaskImportance)}
                    className={`py-2 text-xs rounded-xl border transition-colors cursor-pointer text-center ${
                      importance === item.id
                        ? `font-semibold ${item.active}`
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 font-medium'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Status
              </label>
              <select
                value={progress}
                onChange={(e) => setProgress(e.target.value as TaskStatus)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:border-[#00C6A6] focus:outline-hidden"
              >
                <option value="TO_DO">To Do</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="WAITING_FOR_REPLY">Waiting for Reply</option>
                <option value="COMPLETED">Completed</option>
                <option value="SNOOZED">Snoozed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
          </div>

          {/* 6. Reminders & Repeat */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-slate-400" />
                <span>Reminder Alert</span>
              </label>
              <select
                value={reminderPreset}
                onChange={(e) => setReminderPreset(e.target.value as any)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:border-[#00C6A6] focus:outline-hidden"
              >
                <option value="NONE">No reminder</option>
                <option value="ON_DUE_DATE">On the due date (Morning)</option>
                <option value="ONE_DAY_BEFORE">1 day before</option>
                <option value="TWO_DAYS_BEFORE">2 days before</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Repeat className="w-3.5 h-3.5 text-slate-400" />
                <span>Recurrence</span>
              </label>
              <select
                value={repeat}
                onChange={(e) => setRepeat(e.target.value as any)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 focus:border-[#00C6A6] focus:outline-hidden"
              >
                <option value="NONE">Does not repeat</option>
                <option value="DAILY">Every day</option>
                <option value="WEEKLY">Every week</option>
                <option value="MONTHLY">Every month</option>
              </select>
            </div>
          </div>

          {/* 7. Notes & Remarks */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Notes &amp; Instructions
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add key context, supplier instructions, hotel cutoff deadlines, or traveller preferences..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-[#00C6A6]/20 focus:border-[#00C6A6] focus:outline-hidden transition-colors leading-relaxed"
            />
          </div>

          {/* 8. Google Calendar Sync Section */}
          <div className="p-4 bg-slate-50/70 rounded-xl border border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#00C6A6]" />
                <span className="text-xs font-semibold text-slate-800">Google Calendar Sync</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncWithGoogleCalendar}
                  onChange={(e) => setSyncWithGoogleCalendar(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-slate-200 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#00C6A6]"></div>
              </label>
            </div>

            {syncWithGoogleCalendar && (
              <div className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span className="flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${localSyncStatus === 'SYNCED' ? 'bg-emerald-500' : localSyncStatus === 'SYNC_FAILED' ? 'bg-rose-500' : 'bg-amber-500'}`} />
                  <span>Status: {localSyncStatus === 'SYNCED' ? 'Synchronized' : localSyncStatus === 'SYNC_FAILED' ? 'Sync Failed' : 'Ready to Sync'}</span>
                </span>

                {taskToEdit?.id && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleImmediateSyncNow}
                      disabled={isSyncingNow}
                      className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${isSyncingNow ? 'animate-spin' : ''}`} />
                      <span>Re-sync</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleImmediateRemoveSync}
                      disabled={isSyncingNow}
                      className="px-2.5 py-1 text-xs font-medium text-rose-600 bg-white hover:bg-rose-50 border border-rose-200 rounded-lg flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Remove</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </form>

        {/* Pinned Visible Footer */}
        <div className="px-6 py-4 bg-slate-50/70 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div>
            {taskToEdit?.id && (
              <button
                type="button"
                onClick={handleToggleCompleted}
                className={`px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                  progress === 'COMPLETED'
                    ? 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    : 'bg-[#00C6A6]/12 text-[#007a66] border-[#00C6A6]/35 hover:bg-[#00C6A6]/20'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 text-[#00C6A6]" />
                <span>{progress === 'COMPLETED' ? 'Reopen Task' : 'Mark Complete'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              className="px-5 py-2 text-xs font-semibold text-white bg-[#00C6A6] hover:bg-[#00a88d] rounded-xl shadow-2xs cursor-pointer inline-flex items-center gap-1.5 transition-colors"
            >
              <CheckSquare className="w-4 h-4" />
              <span>{taskToEdit ? 'Save Changes' : 'Create Task'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
