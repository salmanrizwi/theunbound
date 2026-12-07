import React, { useState } from 'react';
import { Booking, User, BookingStatus } from '../../../types';
import { AppDatabase } from '../../../services/db';
import { formatCurrency } from '../../../services/pricingEngine';
import { isInternalStaff, isExternalUser, canEditSubmittedBooking } from '../../../services/permissionEngine';
import {
  BookingDeletionDependencyReport,
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions,
  VALID_BOOKING_STATUSES
} from '../../../services/bookingStatusEngine';
import {
  archiveBookingViaApiAsync,
  checkBookingDeletionDependenciesViaApiAsync,
  deleteBookingViaApiAsync,
  fetchBookingStatusHistoryViaApiAsync,
  releaseBookingStatusOverrideViaApiAsync,
  restoreArchivedBookingViaApiAsync,
  restoreDeletedBookingViaApiAsync,
  updateBookingStatusViaApiAsync
} from '../../../services/bookingLifecycleApiService';
import { resolveAuthoritativeBookingFinancials } from '../../../services/bookingManualDiscountEngine';
import { 
  Calendar, 
  Users, 
  CreditCard, 
  Building2, 
  User as UserIcon, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  FileText, 
  ArrowRight, 
  Plane, 
  ShieldCheck, 
  Edit3, 
  CheckSquare, 
  FileCheck2,
  DollarSign,
  TrendingUp,
  Lock,
  Unlock,
  X,
  History,
  UserCheck,
  UserPlus,
  Archive,
  RotateCcw,
  Trash2,
  ShieldAlert,
  BookOpen
} from 'lucide-react';
import { BookingStatusHistoryItem } from '../../../types';
import { resolveBookingItineraryDays } from '../../../services/bookingOperationsSyncService';
import { RichTextRenderer } from '../../common/RichTextRenderer';

interface DeskOverviewSectionProps {
  booking: Booking;
  currentUser: User | null;
  onNavigateToSection: (section: any) => void;
  onRefresh: () => void;
  onBookingDeleted?: () => void;
}

export const DeskOverviewSection: React.FC<DeskOverviewSectionProps> = ({
  booking,
  currentUser,
  onNavigateToSection,
  onRefresh,
  onBookingDeleted
}) => {
  const db = AppDatabase.getInstance();

  const isInternal = isInternalStaff(currentUser);
  const isExternal = isExternalUser(currentUser);
  const isSubmitted = booking.status !== 'DRAFT';
  const lifecyclePerms = React.useMemo(() => resolveBookingLifecyclePermissions(currentUser), [currentUser]);
  const manualOverrideActive = isBookingManualOverrideActive(booking);

  // Calculation helpers (Single Authoritative Pricing Snapshot Source)
  const authoritativeFinancials = resolveAuthoritativeBookingFinancials(booking);
  const paymentSummary = db.calculateBookingPaymentSummary(booking);
  const percentagePaid = authoritativeFinancials.revisedBookingAmount > 0
    ? Math.min(100, (authoritativeFinancials.verifiedPaidAmount / authoritativeFinancials.revisedBookingAmount) * 100)
    : 0;
  const readiness = db.checkBookingConfirmationReadiness(booking);
  const bookingTasks = db.getTasksForBooking(booking.id);
  const openTasks = bookingTasks.filter(t => t.status !== 'COMPLETED');
  
  const totalItems = booking.items?.length || 0;
  const allocatedItems = booking.items?.filter(it => Boolean(it.supplierId || it.supplierName)).length || 0;
  const confirmedItems = booking.items?.filter(it => it.supplierConfirmationStatus === 'Confirmed').length || 0;

  const maxPax = (booking.customer?.totalAdults || 0) + (booking.customer?.totalChildren || 0) || 
    booking.items?.reduce((max, it) => Math.max(max, it.totalPax), 0) || 1;
  const registeredPax = booking.passengers?.length || 0;

  // Inline Feedback Banner (replaces window.alert)
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Travel Dates Edit Modal State
  const [isDatesModalOpen, setIsDatesModalOpen] = useState(false);
  const [editStartDate, setEditStartDate] = useState(booking.travelStartDate || '');
  const [editEndDate, setEditEndDate] = useState(booking.travelEndDate || '');
  const [dateChangeReason, setDateChangeReason] = useState('');

  // Status Change & Manual Override State
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [newStatus, setNewStatus] = useState<BookingStatus>(booking.status);
  const [statusReason, setStatusReason] = useState('');
  const [isStatusBusy, setIsStatusBusy] = useState(false);
  const [isReleaseOverrideModalOpen, setIsReleaseOverrideModalOpen] = useState(false);
  const [releaseOverrideReason, setReleaseOverrideReason] = useState('');
  const [isStatusHistoryModalOpen, setIsStatusHistoryModalOpen] = useState(false);
  const [statusHistoryItems, setStatusHistoryItems] = useState<BookingStatusHistoryItem[]>(booking.statusHistory || []);
  const [isLoadingStatusHistory, setIsLoadingStatusHistory] = useState(false);

  // Archive / Restore Confirmation Modal State
  const [isArchiveModalOpen, setIsArchiveModalOpen] = useState(false);
  const [archiveReasonInput, setArchiveReasonInput] = useState('');
  const [isRestoreArchiveModalOpen, setIsRestoreArchiveModalOpen] = useState(false);
  const [isRestoreDeletedModalOpen, setIsRestoreDeletedModalOpen] = useState(false);
  const [isLifecycleBusy, setIsLifecycleBusy] = useState(false);

  // Two-Step Controlled Deletion Modal State
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteTypeChoice, setDeleteTypeChoice] = useState<'SOFT' | 'HARD'>('SOFT');
  const [deletionReasonInput, setDeletionReasonInput] = useState('');
  const [hardDeleteConfirmText, setHardDeleteConfirmText] = useState('');
  const [deleteDepsReport, setDeleteDepsReport] = useState<BookingDeletionDependencyReport | null>(null);
  const [isLoadingDeleteDeps, setIsLoadingDeleteDeps] = useState(false);

  // In-app Unassign Confirm Modals (replaces window.confirm)
  const [confirmUnassignAgentOpen, setConfirmUnassignAgentOpen] = useState(false);
  const [confirmUnassignTeamMemberOpen, setConfirmUnassignTeamMemberOpen] = useState(false);

  // B2B Agent Booking Assignment State
  const [selectedBookingAgentId, setSelectedBookingAgentId] = useState('');
  const [isAssigningBookingAgent, setIsAssigningBookingAgent] = useState(false);

  // Internal Team Member Operational Owner Assignment State
  const [selectedTeamMemberId, setSelectedTeamMemberId] = useState('');
  const [teamMemberNotes, setTeamMemberNotes] = useState('');
  const [isAssigningTeamMember, setIsAssigningTeamMember] = useState(false);
  const [showAssignmentHistoryModal, setShowAssignmentHistoryModal] = useState(false);

  React.useEffect(() => {
    setNewStatus(booking.status);
    setStatusHistoryItems(booking.statusHistory || []);
  }, [booking.id, booking.status, booking.statusHistory]);

  const b2bAgents = React.useMemo(() => {
    return db.getUsers().filter(u => u.role === 'B2B_AGENT' && u.approvalStatus === 'APPROVED');
  }, [db]);

  const internalTeamMembers = React.useMemo(() => {
    return db.getEligibleInternalTeamMembers();
  }, [db, booking.assignedTeamMemberId, booking.updatedAt]);

  const handleAssignBookingAgent = () => {
    if (!selectedBookingAgentId) return;
    try {
      db.assignBookingToAgent(booking.id, selectedBookingAgentId, currentUser);
      setIsAssigningBookingAgent(false);
      setSelectedBookingAgentId('');
      setActionFeedback({ type: 'success', message: 'B2B partner agent assigned to booking.' });
      onRefresh();
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err?.message || 'Failed to assign agent to booking' });
    }
  };

  const handleConfirmUnassignBookingAgent = () => {
    try {
      db.unassignBooking(booking.id, currentUser, 'Unassigned from Operations Desk');
      setConfirmUnassignAgentOpen(false);
      setActionFeedback({ type: 'success', message: 'B2B partner agent unassigned from booking.' });
      onRefresh();
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err?.message || 'Failed to unassign B2B agent' });
    }
  };

  const handleAssignTeamMember = () => {
    if (!selectedTeamMemberId) return;
    try {
      db.assignBookingInternalTeamMember(booking.id, selectedTeamMemberId, currentUser, teamMemberNotes);
      setIsAssigningTeamMember(false);
      setSelectedTeamMemberId('');
      setTeamMemberNotes('');
      setActionFeedback({ type: 'success', message: 'Operational owner assigned.' });
      onRefresh();
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err?.message || 'Failed to assign internal team member' });
    }
  };

  const handleConfirmUnassignTeamMember = () => {
    try {
      db.unassignBookingTeamMember(booking.id, currentUser, 'Unassigned from Operations Desk');
      setConfirmUnassignTeamMemberOpen(false);
      setActionFeedback({ type: 'success', message: 'Operational owner unassigned.' });
      onRefresh();
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err?.message || 'Failed to unassign operational owner' });
    }
  };

  // Save Booking Travel Dates (Authoritative)
  const handleSaveTravelDates = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editStartDate || !editEndDate) return;

    const all = db.getAllBookings();
    const b = all.find(item => item.id === booking.id) || booking;

    const prevStart = b.travelStartDate;
    const prevEnd = b.travelEndDate;
    b.travelStartDate = editStartDate;
    b.travelEndDate = editEndDate;
    b.updatedAt = new Date().toISOString();

    db.recordBookingActivity({
      eventId: `act-${Date.now()}`,
      bookingId: b.id,
      eventType: 'OTHER',
      previousValue: `${prevStart} to ${prevEnd}`,
      newValue: `${editStartDate} to ${editEndDate}`,
      actorId: currentUser?.id || 'staff',
      actorRole: currentUser?.role || 'TEAM_MEMBER',
      actorName: currentUser?.displayName || currentUser?.name || 'Operations Lead',
      timestamp: new Date().toISOString(),
      description: `Travel dates updated from ${prevStart} - ${prevEnd} to ${editStartDate} - ${editEndDate}. Reason: ${dateChangeReason || 'Schedule adjustment'}`
    }, currentUser);

    db.saveBooking(b, currentUser);
    setIsDatesModalOpen(false);
    setActionFeedback({ type: 'success', message: 'Travel dates updated.' });
    onRefresh();
  };

  const handleOpenStatusConfirmModal = () => {
    setActionFeedback(null);
    setIsStatusModalOpen(true);
  };

  const handleConfirmManualStatusUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsStatusBusy(true);
    setActionFeedback(null);
    const res = await updateBookingStatusViaApiAsync({
      bookingId: booking.id,
      targetStatus: newStatus,
      modeAction: 'MANUAL_UPDATE',
      source: 'ADMIN',
      reason: statusReason.trim() || undefined,
      expectedStatusVersion: booking.statusVersion,
      user: currentUser
    });
    setIsStatusBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsStatusModalOpen(false);
    setStatusReason('');
    setActionFeedback({
      type: 'success',
      message: `${res.message} Automated workflow updates will not overwrite this status while Manual Override is active.`
    });
    onRefresh();
  };

  const handleConfirmReleaseOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsStatusBusy(true);
    setActionFeedback(null);
    const res = await releaseBookingStatusOverrideViaApiAsync({
      bookingId: booking.id,
      reason: releaseOverrideReason.trim() || undefined,
      expectedStatusVersion: booking.statusVersion,
      user: currentUser
    });
    setIsStatusBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsReleaseOverrideModalOpen(false);
    setReleaseOverrideReason('');
    setActionFeedback({
      type: 'success',
      message: res.message
    });
    onRefresh();
  };

  const handleOpenStatusHistoryModal = async () => {
    setIsStatusHistoryModalOpen(true);
    setIsLoadingStatusHistory(true);
    const res = await fetchBookingStatusHistoryViaApiAsync({
      bookingId: booking.id,
      user: currentUser
    });
    setIsLoadingStatusHistory(false);
    if (res.ok) {
      setStatusHistoryItems(res.history);
    }
  };

  const handleConfirmArchiveBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLifecycleBusy(true);
    setActionFeedback(null);
    const res = await archiveBookingViaApiAsync({
      bookingId: booking.id,
      reason: archiveReasonInput.trim() || undefined,
      user: currentUser
    });
    setIsLifecycleBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsArchiveModalOpen(false);
    setArchiveReasonInput('');
    setActionFeedback({
      type: 'success',
      message: 'Booking archived. It has been removed from the active booking list while all financials, allocations, and audit records remain preserved.'
    });
    onRefresh();
  };

  const handleConfirmRestoreArchive = async () => {
    setIsLifecycleBusy(true);
    setActionFeedback(null);
    const res = await restoreArchivedBookingViaApiAsync({
      bookingId: booking.id,
      reason: 'Restored from Booking Overview Desk',
      user: currentUser
    });
    setIsLifecycleBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsRestoreArchiveModalOpen(false);
    setActionFeedback({
      type: 'success',
      message: 'Archived booking restored to the active booking list with its status and override state intact.'
    });
    onRefresh();
  };

  const handleConfirmRestoreDeleted = async () => {
    setIsLifecycleBusy(true);
    setActionFeedback(null);
    const res = await restoreDeletedBookingViaApiAsync({
      bookingId: booking.id,
      reason: 'Restored from Booking Overview Desk',
      user: currentUser
    });
    setIsLifecycleBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsRestoreDeletedModalOpen(false);
    setActionFeedback({
      type: 'success',
      message: 'Soft-deleted booking restored.'
    });
    onRefresh();
  };

  const handleOpenDeleteWorkflow = async () => {
    setIsDeleteModalOpen(true);
    setDeleteStep(1);
    setDeleteTypeChoice('SOFT');
    setDeletionReasonInput('');
    setHardDeleteConfirmText('');
    setDeleteDepsReport(null);
    setIsLoadingDeleteDeps(true);
    const res = await checkBookingDeletionDependenciesViaApiAsync({
      bookingId: booking.id,
      user: currentUser
    });
    setIsLoadingDeleteDeps(false);
    if (res.ok) {
      setDeleteDepsReport(res.report);
    }
  };

  const handleExecuteDelete = async () => {
    if (!deletionReasonInput.trim()) {
      setActionFeedback({ type: 'error', message: 'A mandatory deletion reason is required.' });
      return;
    }
    setIsLifecycleBusy(true);
    setActionFeedback(null);
    const res = await deleteBookingViaApiAsync({
      bookingId: booking.id,
      reason: deletionReasonInput.trim(),
      deletionType: deleteTypeChoice,
      confirmPermanentDelete: deleteTypeChoice === 'HARD' && hardDeleteConfirmText.trim().toUpperCase() === 'DELETE',
      user: currentUser
    });
    setIsLifecycleBusy(false);
    if (res.ok === false) {
      setActionFeedback({ type: 'error', message: res.error });
      return;
    }
    setIsDeleteModalOpen(false);
    if (onBookingDeleted) {
      onBookingDeleted();
    } else {
      onRefresh();
    }
  };

  return (
    <div id="desk-overview-section" className="space-y-6">
      {actionFeedback && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
            actionFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span className="font-semibold">{actionFeedback.message}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="text-xs font-bold underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 0. ADMIN BOOKING STATUS, OVERRIDE & LIFECYCLE CONTROL PANEL (INTERNAL ONLY) */}
      {isInternal && (
        <div
          id="admin-booking-lifecycle-panel"
          className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-5"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#008f77]" />
                  <span>Admin Booking Status &amp; Lifecycle Control</span>
                </h3>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                    booking.status === 'CONFIRMED'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : booking.status === 'CANCELLED'
                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  Current Status: {booking.status}
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${
                    manualOverrideActive
                      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                      : 'bg-teal-50 text-[#008f77] border-teal-200'
                  }`}
                >
                  {manualOverrideActive ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  {manualOverrideActive ? 'Manual Override Active (Protected)' : 'Automatic Workflow Mode'}
                </span>
              </div>
              {manualOverrideActive && (
                <p className="text-[11px] text-indigo-800 mt-1.5">
                  Manually set by <strong>{booking.manualStatusOverrideByName || 'Admin'}</strong>
                  {booking.manualStatusOverrideAt
                    ? ` on ${new Date(booking.manualStatusOverrideAt).toLocaleString()}`
                    : ''}.
                  {booking.manualStatusOverrideReason
                    ? ` Reason: "${booking.manualStatusOverrideReason}".`
                    : ''}{' '}
                  System events (payments, supplier confirmations, scheduled jobs) will not overwrite this status until released.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleOpenStatusHistoryModal}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <History className="w-3.5 h-3.5" />
                <span>Status History ({(booking.statusHistory || []).length})</span>
              </button>

              {manualOverrideActive && lifecyclePerms.canReleaseOverride && (
                <button
                  type="button"
                  id="btn-release-status-override"
                  onClick={() => setIsReleaseOverrideModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Resume Automatic Status Updates</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            {/* Manual Status Update Form */}
            {lifecyclePerms.canManageStatus && (
              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-4">
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Select Booking Status
                  </label>
                  <select
                    id="select-admin-booking-status"
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value as BookingStatus)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#008f77]"
                  >
                    {VALID_BOOKING_STATUSES.map(st => (
                      <option key={st.value} value={st.value}>
                        {st.label} ({st.value})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-5">
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Internal Reason / Note (Optional)
                  </label>
                  <input
                    id="input-admin-status-reason"
                    type="text"
                    value={statusReason}
                    onChange={(e) => setStatusReason(e.target.value)}
                    placeholder="e.g. Verified offline via supplier contract..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-[#008f77]"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="button"
                    id="btn-update-booking-status"
                    onClick={handleOpenStatusConfirmModal}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    Update Status
                  </button>
                </div>
              </div>
            )}

            {/* Archive / Restore / Delete Actions */}
            <div className={`${lifecyclePerms.canManageStatus ? 'lg:col-span-5' : 'lg:col-span-12'} flex flex-wrap items-center justify-start lg:justify-end gap-2`}>
              {!booking.isArchived && !booking.isDeleted && lifecyclePerms.canArchiveBooking && (
                <button
                  type="button"
                  id="btn-archive-booking"
                  onClick={() => {
                    setArchiveReasonInput('');
                    setIsArchiveModalOpen(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Archive Booking</span>
                </button>
              )}

              {booking.isArchived && !booking.isDeleted && lifecyclePerms.canRestoreArchivedBooking && (
                <button
                  type="button"
                  id="btn-restore-archived-booking"
                  onClick={() => setIsRestoreArchiveModalOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Archived Booking</span>
                </button>
              )}

              {booking.isDeleted && lifecyclePerms.canRestoreDeletedBooking && (
                <button
                  type="button"
                  id="btn-restore-deleted-booking"
                  onClick={() => setIsRestoreDeletedModalOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Deleted Booking</span>
                </button>
              )}

              {(!booking.isDeleted && lifecyclePerms.canSoftDeleteBooking) ||
              (booking.isDeleted && lifecyclePerms.canHardDeleteBooking) ? (
                <button
                  type="button"
                  id="btn-delete-booking"
                  onClick={handleOpenDeleteWorkflow}
                  className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Booking</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* 0b. B2B AGENT SUBMITTED READ-ONLY BANNER */}
      {isExternal && isSubmitted && (
        <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-sky-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-sky-100 text-sky-700 shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider text-sky-900">
                Submitted Booking (Read-Only)
              </h4>
              <p className="text-xs text-sky-800 mt-0.5">
                This booking has been submitted and is now read-only. Please contact the internal team if a correction is required.
              </p>
            </div>
          </div>
          <button
            onClick={() => onNavigateToSection('PASSENGERS')}
            className="px-3.5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold shrink-0 transition-colors cursor-pointer self-start sm:self-center flex items-center gap-1.5"
          >
            <span>Upload Documents</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 1. KEY OPERATIONAL READINESS / DOCUMENTATION BANNER */}
      {isInternal && !readiness.canConfirm && booking.status !== 'CONFIRMED' && booking.status !== 'CANCELLED' && (
        <div className="p-5 rounded-3xl bg-amber-50 border border-amber-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-2xl bg-amber-100 text-amber-700 shrink-0 mt-0.5">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-black text-amber-900">
                Action Items Required for Final Confirmation ({readiness.blockingReasons.length} Pending)
              </h4>
              <ul className="text-xs text-amber-800 mt-1.5 space-y-1 list-disc list-inside">
                {readiness.blockingReasons.map((reason, idx) => (
                  <li key={idx} className="leading-relaxed">{reason}</li>
                ))}
              </ul>
            </div>
          </div>
          <button
            onClick={() => {
              if (allocatedItems < totalItems) onNavigateToSection('SERVICES');
              else if (paymentSummary.paidAmount === 0) onNavigateToSection('PAYMENTS');
              else onNavigateToSection('PASSENGERS');
            }}
            className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shrink-0 shadow-xs cursor-pointer flex items-center gap-1.5 self-start md:self-center transition-colors"
          >
            <span>Resolve Next Item</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* External User: Documentation Incomplete Banner */}
      {isExternal && registeredPax < maxPax && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-amber-100 text-amber-700 shrink-0">
              <FileCheck2 className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider text-amber-900">
                Passenger Documentation Required ({registeredPax}/{maxPax} Profiles Added)
              </h4>
              <p className="text-xs text-amber-800 mt-0.5">
                Please add all traveler details and upload passport and PAN copies to expedite confirmation.
              </p>
            </div>
          </div>
          <button
            onClick={() => onNavigateToSection('PASSENGERS')}
            className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shrink-0 transition-colors cursor-pointer self-start sm:self-center flex items-center gap-1.5"
          >
            <span>Manage Passengers</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. PROGRESS METRICS GRID */}
      {isInternal ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Supplier Allocation Progress */}
          <div 
            onClick={() => onNavigateToSection('SERVICES')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-teal-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Supplier Allocation</span>
              <span className="p-1.5 rounded-xl bg-teal-50 text-[#008f77] group-hover:bg-[#008f77] group-hover:text-white transition-colors">
                <Building2 className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">{allocatedItems}</span>
              <span className="text-xs font-bold text-slate-400">/ {totalItems} Services</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className="bg-[#008f77] h-2 rounded-full transition-all duration-500"
                style={{ width: `${totalItems > 0 ? (allocatedItems / totalItems) * 100 : 0}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              {totalItems - allocatedItems === 0 ? 'All services allocated' : `${totalItems - allocatedItems} unallocated services`}
            </span>
          </div>

          {/* Confirmation Progress */}
          <div 
            onClick={() => onNavigateToSection('SERVICES')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-emerald-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Supplier Confirmation</span>
              <span className="p-1.5 rounded-xl bg-emerald-50 text-emerald-700 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                <CheckCircle2 className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">{confirmedItems}</span>
              <span className="text-xs font-bold text-slate-400">/ {totalItems} Confirmed</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className="bg-emerald-600 h-2 rounded-full transition-all duration-500"
                style={{ width: `${totalItems > 0 ? (confirmedItems / totalItems) * 100 : 0}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              {totalItems - confirmedItems === 0 ? '100% supplier confirmed' : `${totalItems - confirmedItems} pending confirmation`}
            </span>
          </div>

          {/* Payment Collection Progress */}
          <div 
            onClick={() => onNavigateToSection('PAYMENTS')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-blue-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Payments & Collection</span>
              <span className="p-1.5 rounded-xl bg-blue-50 text-blue-700 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                <CreditCard className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">
                {formatCurrency(paymentSummary.paidAmount, booking.currency)}
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className={`h-2 rounded-full transition-all duration-500 ${
                  paymentSummary.pendingAmount <= 0 ? 'bg-emerald-600' : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, percentagePaid)}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              {paymentSummary.pendingAmount <= 0 
                ? 'Fully Settled' 
                : `Pending: ${formatCurrency(paymentSummary.pendingAmount, booking.currency)}`}
            </span>
          </div>

          {/* Tasks & Follow-Ups */}
          <div 
            onClick={() => onNavigateToSection('TASKS')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-purple-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Tasks & Follow-Ups</span>
              <span className="p-1.5 rounded-xl bg-purple-50 text-purple-700 group-hover:bg-purple-600 group-hover:text-white transition-colors">
                <CheckSquare className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">{openTasks.length}</span>
              <span className="text-xs font-bold text-slate-400">Open ({bookingTasks.length} total)</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className="bg-purple-600 h-2 rounded-full transition-all duration-500"
                style={{ width: `${bookingTasks.length > 0 ? ((bookingTasks.length - openTasks.length) / bookingTasks.length) * 100 : 100}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              {openTasks.length === 0 ? 'All tasks complete' : `${openTasks.length} action items pending`}
            </span>
          </div>
        </div>
      ) : (
        /* External B2B Agent Metrics Grid - Clean, commercial-free & documentation focused */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Booking Confirmation Status */}
          <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Booking Status</span>
              <span className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                <ShieldCheck className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-black text-slate-900">
                {booking.customerFacingStatus || (booking.status === 'CONFIRMED' ? 'Confirmed' : 'Processing')}
              </span>
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-3">
              Ref: <span className="font-mono text-slate-700">{booking.bookingReference || booking.id}</span>
            </span>
          </div>

          {/* Passenger Documentation Status */}
          <div 
            onClick={() => onNavigateToSection('PASSENGERS')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-teal-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Passenger Manifest</span>
              <span className="p-1.5 rounded-xl bg-teal-50 text-[#008f77] group-hover:bg-[#008f77] group-hover:text-white transition-colors">
                <Users className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">{registeredPax}</span>
              <span className="text-xs font-bold text-slate-400">/ {maxPax} Passengers</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className={`h-2 rounded-full transition-all duration-500 ${registeredPax >= maxPax ? 'bg-emerald-600' : 'bg-amber-500'}`}
                style={{ width: `${Math.min(100, (registeredPax / Math.max(1, maxPax)) * 100)}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              {registeredPax >= maxPax ? 'All passenger profiles added' : `${maxPax - registeredPax} profiles remaining`}
            </span>
          </div>

          {/* Client Selling Price & Payments */}
          <div 
            onClick={() => onNavigateToSection('PAYMENTS')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-blue-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Client Payments</span>
              <span className="p-1.5 rounded-xl bg-blue-50 text-blue-700 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                <CreditCard className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">
                {formatCurrency(paymentSummary.paidAmount, booking.currency)}
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 mt-3 overflow-hidden">
              <div 
                className={`h-2 rounded-full transition-all duration-500 ${
                  paymentSummary.pendingAmount <= 0 ? 'bg-emerald-600' : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, percentagePaid)}%` }}
              />
            </div>
            <span className="text-[10px] text-slate-400 font-bold block mt-2">
              Total: {formatCurrency(paymentSummary.totalAmount, booking.currency)} ({percentagePaid.toFixed(0)}% paid)
            </span>
          </div>

          {/* Travel Dates & Destination */}
          <div 
            onClick={() => onNavigateToSection('SERVICES')}
            className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs hover:border-teal-400 transition-all cursor-pointer group"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Trip Itinerary</span>
              <span className="p-1.5 rounded-xl bg-teal-50 text-[#008f77] group-hover:bg-[#008f77] group-hover:text-white transition-colors">
                <Plane className="w-4 h-4" />
              </span>
            </div>
            <div className="flex items-baseline gap-2 truncate">
              <span className="text-base font-black text-slate-900 truncate">
                {booking.destinationName || booking.destination || 'Japan Tour'}
              </span>
            </div>
            <span className="text-xs text-slate-500 font-mono block mt-2">
              {booking.travelStartDate || 'TBA'}
            </span>
            <span className="text-[10px] text-[#008f77] font-bold block mt-1">
              View Itinerary Services →
            </span>
          </div>
        </div>
      )}

      {/* 3. CORE DETAILS & STAKEHOLDERS (3 COLUMNS) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Customer & Guest Contacts */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                <UserIcon className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                Customer & Guests
              </h3>
            </div>
            <button
              onClick={() => onNavigateToSection('PASSENGERS')}
              className="text-[11px] font-bold text-[#008f77] hover:underline cursor-pointer flex items-center gap-1"
            >
              <span>Manifest</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Lead Traveler</span>
              <span className="font-bold text-slate-900 text-sm">
                {booking.customer?.leadTravelerName || 'Guest'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-slate-600">
              <div>
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Phone</span>
                <span className="font-mono">{booking.customer?.phone || 'N/A'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Email</span>
                <span className="truncate block font-mono">{booking.customer?.email || 'N/A'}</span>
              </div>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-600">
              <span>Registered Pax: <strong>{registeredPax} / {maxPax}</strong></span>
              <span className="text-[11px] font-bold text-slate-500">
                {booking.customer?.totalAdults || 1}A • {booking.customer?.totalChildren || 0}C
              </span>
            </div>
          </div>
        </div>

        {/* B2B Agent & Booking Origin */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                <Building2 className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                Channel & Origin
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono text-[10px] font-bold">
              {booking.sourceType || booking.source || 'MANUAL'}
            </span>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Submitting Channel / Partner</span>
              <span className="font-bold text-slate-900 text-sm">
                {booking.submittingAgentAgencySnapshot || booking.agencyName || booking.submittingAgentNameSnapshot || booking.agentName || 'Direct VIP Client'}
              </span>
              {booking.submittingAgentNameSnapshot && (
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Submitted by: <strong>{booking.submittingAgentNameSnapshot}</strong>
                  {booking.submittedByUserId && <span className="font-mono text-[10px] ml-1">({booking.submittedByUserId})</span>}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-slate-600">
              <div>
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Agent Contact</span>
                <span>{booking.customer?.bookerName || booking.agentName || 'Direct Booker'}</span>
              </div>
              {isInternal && (
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Linked Lead</span>
                  <span className="font-mono text-[#008f77] font-bold">
                    {booking.leadNumber || booking.leadId || 'Direct'}
                  </span>
                </div>
              )}
            </div>

            {/* B2B Agent Portal Visibility & Assignment (Internal Staff Only) */}
            {isInternal && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Portal Assigned Agent</span>
                  <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider ${
                    booking.assignedAgentId 
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' 
                      : 'bg-slate-100 text-slate-600'
                  }`}>
                    {booking.assignedAgentId ? 'Visible in Agent Portal' : (booking.submittedByUserId ? 'Visible (Submitter)' : 'Internal Only')}
                  </span>
                </div>

                {booking.assignedAgentId ? (
                  <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-100 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-emerald-950 block">
                        {booking.assignedAgentNameSnapshot || 'Partner Agent'}
                      </span>
                      <span className="text-[10px] text-emerald-700 block">
                        Agency: {booking.assignedAgentAgencySnapshot || 'B2B Partner'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmUnassignAgentOpen(true)}
                      className="px-2 py-1 rounded bg-white text-rose-600 hover:bg-rose-50 border border-rose-200 text-[10px] font-bold cursor-pointer"
                    >
                      Unassign
                    </button>
                  </div>
                ) : (
                  <div>
                    {!isAssigningBookingAgent ? (
                      <button
                        type="button"
                        onClick={() => setIsAssigningBookingAgent(true)}
                        className="text-[11px] font-bold text-[#008f77] hover:underline cursor-pointer flex items-center gap-1"
                      >
                        + Assign to B2B Partner Agent
                      </button>
                    ) : (
                      <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                        <select
                          value={selectedBookingAgentId}
                          onChange={(e) => setSelectedBookingAgentId(e.target.value)}
                          className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none"
                        >
                          <option value="">-- Choose Agent --</option>
                          {b2bAgents.map(ag => (
                            <option key={ag.id} value={ag.id}>
                              {ag.name} ({ag.agencyName || 'Independent'})
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setIsAssigningBookingAgent(false);
                              setSelectedBookingAgentId('');
                            }}
                            className="px-2 py-0.5 text-[10px] font-bold text-slate-500 hover:text-slate-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!selectedBookingAgentId}
                            onClick={handleAssignBookingAgent}
                            className="px-2.5 py-0.5 rounded bg-[#008f77] text-white text-[10px] font-bold disabled:opacity-50"
                          >
                            Confirm
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Assigned Internal Team Member (Operational Owner) */}
            {isInternal && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Assigned Operational Owner</span>
                  <div className="flex items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider ${
                      booking.assignmentStatus === 'assigned'
                        ? 'bg-teal-50 text-[#008f77] border border-teal-200'
                        : booking.assignmentStatus === 'reassigned'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}>
                      {booking.assignmentStatus === 'assigned'
                        ? 'Assigned'
                        : booking.assignmentStatus === 'reassigned'
                        ? 'Reassigned'
                        : 'Pending Internal Assignment'}
                    </span>
                    {booking.assignmentHistory && booking.assignmentHistory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAssignmentHistoryModal(true)}
                        className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                        title="View Assignment Audit History"
                      >
                        <History className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {booking.assignedTeamMemberId ? (
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900 block flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-[#008f77]" />
                        {booking.assignedTeamMemberNameSnapshot || booking.assignedTeamMemberName || 'Internal Staff'}
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        {booking.assignedTeamMemberEmailSnapshot || 'Operations Owner'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsAssigningTeamMember(true)}
                        className="px-2 py-1 rounded bg-white text-[#008f77] hover:bg-teal-50 border border-teal-200 text-[10px] font-bold cursor-pointer"
                      >
                        Reassign
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmUnassignTeamMemberOpen(true)}
                        className="px-2 py-1 rounded bg-white text-rose-600 hover:bg-rose-50 border border-rose-200 text-[10px] font-bold cursor-pointer"
                      >
                        Unassign
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    {!isAssigningTeamMember ? (
                      <button
                        type="button"
                        onClick={() => setIsAssigningTeamMember(true)}
                        className="text-[11px] font-bold text-amber-600 hover:underline cursor-pointer flex items-center"
                      >
                        Assign Internal Operational Owner
                      </button>
                    ) : null}
                  </div>
                )}

                {/* Team Member Assignment Inline Box */}
                {isAssigningTeamMember && (
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 mt-2">
                    <label className="text-[10px] font-bold text-slate-700 block uppercase">
                      Select Operational Staff Member
                    </label>
                    <select
                      value={selectedTeamMemberId}
                      onChange={(e) => setSelectedTeamMemberId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none"
                    >
                      <option value="">-- Choose Team Member --</option>
                      {internalTeamMembers.length === 0 ? (
                        <option value="" disabled>No active team members available</option>
                      ) : (
                        internalTeamMembers.map(tm => (
                          <option key={tm.id} value={tm.id}>
                            {tm.name} ({tm.role || 'Operations'}) - {tm.email}
                          </option>
                        ))
                      )}
                    </select>

                    <input
                      type="text"
                      value={teamMemberNotes}
                      onChange={(e) => setTeamMemberNotes(e.target.value)}
                      placeholder="Optional handover / operational note..."
                      className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none"
                    />

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIsAssigningTeamMember(false);
                          setSelectedTeamMemberId('');
                          setTeamMemberNotes('');
                        }}
                        className="px-2 py-0.5 text-[10px] font-bold text-slate-500 hover:text-slate-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!selectedTeamMemberId}
                        onClick={handleAssignTeamMember}
                        className="px-2.5 py-0.5 rounded bg-[#008f77] text-white text-[10px] font-bold disabled:opacity-50"
                      >
                        Save Assignment
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {!isInternal && (
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-600">
                <span>Operational Desk Handler:</span>
                <span className="font-bold text-slate-800">{booking.assignedTeamMemberName || 'TheUnbound Operations Team'}</span>
              </div>
            )}
          </div>
        </div>

        {/* Authoritative Travel Schedule & Logistics */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                <Calendar className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                Travel Schedule & Hub
              </h3>
            </div>
            {isInternal && canEditSubmittedBooking(currentUser, booking) && (
              <button
                onClick={() => setIsDatesModalOpen(true)}
                className="text-[11px] font-bold text-[#008f77] hover:underline cursor-pointer flex items-center gap-1"
              >
                <Edit3 className="w-3 h-3" />
                <span>Edit Dates</span>
              </button>
            )}
          </div>

          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Travel Start</span>
                <span className="font-mono font-bold text-slate-900 text-sm">
                  {booking.travelStartDate || 'Pending'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block uppercase font-bold">Travel End</span>
                <span className="font-mono font-bold text-slate-900 text-sm">
                  {booking.travelEndDate || 'Pending'}
                </span>
              </div>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block uppercase font-bold">Primary Destination</span>
              <span className="font-bold text-slate-800">
                {booking.destinationName || booking.destination || 'Japan'}
              </span>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-600">
              <span>Arrival Flight:</span>
              <span className="font-mono font-bold text-slate-800">
                {booking.arrivalFlightNumber || 'TBA'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4. FINANCIAL & PROFITABILITY HEALTH (INTERNAL ONLY) */}
      {isInternal && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                <TrendingUp className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                Commercial Pricing & Profitability Snapshot
              </h3>
            </div>
            <span className="text-[11px] text-slate-400 font-mono">
              Authoritative Currency: {booking.currency || 'USD'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100">
              <span className="text-[10px] font-black uppercase text-slate-400 block">
                {authoritativeFinancials.hasManualDiscount ? 'Revised Customer Price' : 'Total Customer Price'}
              </span>
              <span className="text-lg font-black text-slate-900 mt-1 block font-mono">
                {formatCurrency(authoritativeFinancials.revisedBookingAmount, authoritativeFinancials.currency)}
              </span>
              {authoritativeFinancials.hasManualDiscount ? (
                <span className="text-[10px] text-indigo-700 font-bold block mt-0.5">
                  Orig {formatCurrency(authoritativeFinancials.originalBookingAmount, authoritativeFinancials.currency)} • Disc -{formatCurrency(authoritativeFinancials.adminManualDiscountTotal, authoritativeFinancials.currency)}
                </span>
              ) : (
                <span className="text-[10px] text-slate-500 font-bold block mt-0.5">
                  Authoritative Selling (Snap v{authoritativeFinancials.latestSnapshotVersion})
                </span>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100">
              <span className="text-[10px] font-black uppercase text-slate-400 block">Total Supplier Cost</span>
              <span className="text-lg font-black text-slate-800 mt-1 block font-mono">
                {formatCurrency(authoritativeFinancials.supplierNettCost, authoritativeFinancials.currency)}
              </span>
              <span className="text-[10px] text-slate-500 font-bold block mt-0.5">Protected Commercial Buy</span>
            </div>

            <div className={`p-4 rounded-2xl border ${authoritativeFinancials.isLossMaking ? 'bg-rose-50/60 border-rose-200' : 'bg-emerald-50/60 border-emerald-100'}`}>
              <span className={`text-[10px] font-black uppercase block ${authoritativeFinancials.isLossMaking ? 'text-rose-800' : 'text-emerald-800'}`}>
                Remaining Margin
              </span>
              <span className={`text-lg font-black mt-1 block font-mono ${authoritativeFinancials.isLossMaking ? 'text-rose-800' : 'text-emerald-800'}`}>
                {formatCurrency(authoritativeFinancials.remainingTheUnboundMargin, authoritativeFinancials.currency)}
              </span>
              <span className={`text-[10px] font-bold block mt-0.5 ${authoritativeFinancials.isLossMaking ? 'text-rose-700' : 'text-emerald-700'}`}>
                {authoritativeFinancials.grossMarginPercent.toFixed(1)}% Margin
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100">
              <span className="text-[10px] font-black uppercase text-slate-400 block">Verified Collections</span>
              <span className="text-lg font-black text-[#008f77] mt-1 block font-mono">
                {formatCurrency(authoritativeFinancials.verifiedPaidAmount, authoritativeFinancials.currency)}
              </span>
              <span className="text-[10px] text-slate-500 font-bold block mt-0.5">
                {authoritativeFinancials.isOverpaid
                  ? `Credit ${formatCurrency(authoritativeFinancials.creditBalance, authoritativeFinancials.currency)}`
                  : `Balance ${formatCurrency(authoritativeFinancials.outstandingBalance, authoritativeFinancials.currency)} (${percentagePaid.toFixed(0)}%)`}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* 4b. DAY-WISE ITINERARY NARRATIVE & OVERVIEW SUMMARY (SYNCHRONISED PER ITINERARY DAY) */}
      {(() => {
        const overviewDays = resolveBookingItineraryDays(booking).filter(
          d => Boolean(d.narrativeOverviewHtml || d.narrativeOverview || d.overview)
        );
        if (overviewDays.length === 0) return null;
        return (
          <div
            id="booking-overview-day-narratives"
            className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                  <BookOpen className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                    Day-Wise Itinerary Narrative &amp; Overview
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Authoritative day-level overview synchronised with Service &amp; Product, Booking Orders, and Vouchers
                  </p>
                </div>
              </div>
              {isInternal && (
                <button
                  type="button"
                  onClick={() => onNavigateToSection('SERVICES')}
                  className="text-[11px] font-bold text-[#008f77] hover:underline cursor-pointer inline-flex items-center gap-1"
                >
                  <span>Manage in Service &amp; Product</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="space-y-3">
              {overviewDays.map(day => {
                const loc = [day.hubName, day.destinationName]
                  .filter((v, idx, arr) => Boolean(v) && arr.findIndex(x => x?.toLowerCase() === v?.toLowerCase()) === idx)
                  .join(', ');
                return (
                  <div
                    key={day.itineraryDayId}
                    data-overview-day-id={day.itineraryDayId}
                    className="p-4 rounded-2xl bg-slate-50/70 border border-slate-200/80 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-black uppercase tracking-wider">
                          Day {String(day.dayNumber).padStart(2, '0')}
                        </span>
                        {loc && (
                          <span className="text-xs font-bold text-slate-800">{loc}</span>
                        )}
                        {day.theme && (
                          <span className="text-[11px] font-semibold text-[#008972]">
                            • {day.theme}
                          </span>
                        )}
                        {day.isAdminNarrativeOverride && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-[#008972] text-[10px] font-bold">
                            Revised v{day.narrativeRevisionVersion || 2}
                          </span>
                        )}
                      </div>
                      {day.date && (
                        <span className="text-[11px] font-mono text-slate-500">
                          {day.date}
                        </span>
                      )}
                    </div>
                    <RichTextRenderer
                      content={day.narrativeOverviewHtml || day.narrativeOverview || day.overview}
                      className="text-xs text-slate-700 leading-relaxed"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* 5. MODAL: EDIT TRAVEL DATES */}
      {isDatesModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#008f77]" />
                Update Authoritative Travel Dates
              </h3>
              <button
                onClick={() => setIsDatesModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTravelDates} className="space-y-4">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Travel Start Date *</label>
                <input
                  type="date"
                  required
                  value={editStartDate}
                  onChange={e => setEditStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Travel End Date *</label>
                <input
                  type="date"
                  required
                  value={editEndDate}
                  onChange={e => setEditEndDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Audit Change Justification *</label>
                <textarea
                  rows={2}
                  required
                  value={dateChangeReason}
                  onChange={e => setDateChangeReason(e.target.value)}
                  placeholder="e.g. Flight schedule change requested by agent..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsDatesModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold cursor-pointer"
                >
                  Save Travel Dates
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* 6. MODAL: ASSIGNMENT HISTORY AUDIT TRAIL */}
      {showAssignmentHistoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-teal-50 text-[#008f77]">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    Booking Assignment History
                  </h3>
                  <p className="text-xs text-slate-500">
                    Authoritative ownership audit trail for Booking #{booking.bookingReference || booking.id.slice(0, 8)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowAssignmentHistoryModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-3 pr-1 grow">
              {(!booking.assignmentHistory || booking.assignmentHistory.length === 0) ? (
                <div className="p-8 text-center text-slate-400 text-xs font-medium">
                  No prior assignment history recorded.
                </div>
              ) : (
                booking.assignmentHistory.map((item, index) => (
                  <div key={item.id || index} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider ${
                        item.eventType === 'INITIAL_ASSIGNMENT'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : item.eventType === 'REASSIGNMENT'
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : item.eventType === 'UNASSIGNED'
                          ? 'bg-rose-50 text-rose-700 border border-rose-200'
                          : 'bg-blue-50 text-blue-700 border border-blue-200'
                      }`}>
                        {(item.eventType || 'ASSIGNMENT').replace(/_/g, ' ')}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {new Date(item.timestamp).toLocaleString()}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Assigned Staff</span>
                        <span className="font-semibold text-slate-800">
                          {item.assignedTeamMemberNameSnapshot || 'Unassigned'}
                        </span>
                        {item.assignedTeamMemberEmailSnapshot && (
                          <span className="text-[10px] text-slate-400 block">
                            {item.assignedTeamMemberEmailSnapshot}
                          </span>
                        )}
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">B2B Agent</span>
                        <span className="font-semibold text-slate-800">
                          {item.agentNameSnapshot || 'Not Assigned'}
                        </span>
                        {item.agentAgencySnapshot && (
                          <span className="text-[10px] text-slate-400 block">
                            Agency: {item.agentAgencySnapshot}
                          </span>
                        )}
                      </div>
                    </div>

                    {item.notes && (
                      <div className="pt-2 border-t border-slate-200/60 text-xs text-slate-600 italic">
                        "{item.notes}"
                      </div>
                    )}

                    <div className="text-[10px] text-slate-400 pt-1 flex items-center justify-between border-t border-slate-100">
                      <span>Action by: {item.assignedByUserNameSnapshot || 'System / Admin'}</span>
                      <span className="font-mono text-slate-400">{item.assignedByUserId}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowAssignmentHistoryModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Close History
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. MODAL: CONFIRM MANUAL BOOKING STATUS UPDATE */}
      {isStatusModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmManualStatusUpdate}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Lock className="w-4 h-4 text-indigo-700" />
                Confirm Manual Booking Status Update
              </h3>
              <button
                type="button"
                onClick={() => setIsStatusModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-semibold">Previous Status</span>
                <span className="font-mono font-bold text-slate-800">{booking.status}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-semibold">New Selected Status</span>
                <span className="font-mono font-black text-[#008f77]">{newStatus}</span>
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-slate-200">
                <span className="text-slate-500 font-semibold">Status Management Mode</span>
                <span className="font-bold text-indigo-700">MANUAL OVERRIDE</span>
              </div>
            </div>

            {newStatus === 'CONFIRMED' && !readiness.canConfirm && (
              <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                <p className="font-bold">Operational Readiness Advisory:</p>
                <p>{(readiness.blockingReasons || []).join('; ')}. Confirming manually will override workflow readiness gates.</p>
              </div>
            )}

            <p className="text-xs text-slate-600 leading-relaxed">
              The system will remember this manual status override and prevent automated payment, supplier, or scheduled workflow events from overwriting <strong>{newStatus}</strong> until an authorized Admin releases the override.
            </p>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Internal Reason / Audit Note
              </label>
              <textarea
                rows={2}
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="Optional internal explanation for status change..."
                className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isStatusBusy}
                onClick={() => setIsStatusModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                id="btn-confirm-manual-status-save"
                disabled={isStatusBusy}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isStatusBusy ? 'Saving...' : 'Confirm Status Update'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 8. MODAL: RELEASE MANUAL STATUS OVERRIDE */}
      {isReleaseOverrideModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReleaseOverride}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Unlock className="w-4 h-4 text-indigo-700" />
                Resume Automatic Status Updates
              </h3>
              <button
                type="button"
                onClick={() => setIsReleaseOverrideModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-700 leading-relaxed">
              Releasing the manual override switches status management back to <strong>Automatic Mode</strong>.
              The current status (<strong>{booking.status}</strong>) will remain unchanged right now, and future automatic payment or supplier workflow events will resume updating the status.
            </p>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Release Note (Optional)
              </label>
              <input
                type="text"
                value={releaseOverrideReason}
                onChange={(e) => setReleaseOverrideReason(e.target.value)}
                placeholder="e.g. Returning booking to automated pipeline..."
                className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isStatusBusy}
                onClick={() => setIsReleaseOverrideModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                id="btn-confirm-release-override"
                disabled={isStatusBusy}
                className="px-4 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isStatusBusy ? 'Releasing...' : 'Resume Automatic Updates'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 9. MODAL: IMMUTABLE STATUS HISTORY LEDGER */}
      {isStatusHistoryModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
              <div>
                <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <History className="w-4 h-4 text-[#008f77]" />
                  Booking Status &amp; Override History
                </h3>
                <p className="text-xs text-slate-500">
                  Immutable log of manual status updates, override releases, and blocked automatic transitions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsStatusHistoryModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-2.5 pr-1 grow">
              {isLoadingStatusHistory ? (
                <div className="p-8 text-center text-xs text-slate-500">Loading status history...</div>
              ) : statusHistoryItems.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No status transition history entries recorded yet for this booking.
                </div>
              ) : (
                statusHistoryItems.map((entry, idx) => {
                  const isBlocked = entry.transitionResult === 'BLOCKED_MANUAL_OVERRIDE' || entry.applied === false;
                  return (
                    <div
                      key={entry.id || idx}
                      className={`p-3.5 rounded-2xl border text-xs space-y-1.5 ${
                        isBlocked
                          ? 'bg-amber-50/70 border-amber-200'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase border ${
                              isBlocked
                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                : entry.source === 'ADMIN'
                                ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                            }`}
                          >
                            {isBlocked ? 'BLOCKED BY MANUAL OVERRIDE' : entry.source || 'SYSTEM'}
                          </span>
                          <span className="font-mono font-bold text-slate-900">
                            {entry.previousStatus} → {isBlocked ? `${entry.newStatus} (Blocked, Kept ${entry.previousStatus})` : entry.newStatus}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-400">
                          {new Date(entry.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                        <span>Mode: <strong>{entry.previousMode || 'AUTO'} → {entry.newMode || 'AUTO'}</strong></span>
                        <span>Actor: <strong>{entry.changedByName || 'System'}</strong>{entry.changedByRole ? ` (${entry.changedByRole})` : ''}</span>
                      </div>
                      {(entry.blockedReason || entry.reason) && (
                        <p className="text-[11px] text-slate-600 italic">"{entry.blockedReason || entry.reason}"</p>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setIsStatusHistoryModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10. MODAL: ARCHIVE BOOKING CONFIRMATION */}
      {isArchiveModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmArchiveBooking}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Archive className="w-4 h-4 text-slate-700" />
                Archive Booking
              </h3>
              <button
                type="button"
                onClick={() => setIsArchiveModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-700 leading-relaxed">
              Are you sure you want to archive booking <strong>{booking.bookingReference}</strong>?
              The booking will be removed from the active booking list, but all records, service items, supplier allocations, payments, manifests, invoices, vouchers, and financial/audit history will be preserved. You can restore it later.
            </p>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Archive Reason (Optional)
              </label>
              <input
                type="text"
                value={archiveReasonInput}
                onChange={(e) => setArchiveReasonInput(e.target.value)}
                placeholder="e.g. Post-trip archival / season closeout..."
                className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isLifecycleBusy}
                onClick={() => setIsArchiveModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                id="btn-confirm-archive-booking"
                disabled={isLifecycleBusy}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isLifecycleBusy ? 'Archiving...' : 'Archive Booking'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 11. MODAL: RESTORE ARCHIVED / DELETED BOOKING */}
      {isRestoreArchiveModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-[#008f77]" />
              Restore Archived Booking
            </h3>
            <p className="text-xs text-slate-700 leading-relaxed">
              Restore <strong>{booking.bookingReference}</strong> back to the active booking list? Existing booking status (<strong>{booking.status}</strong>), manual override state, supplier allocations, and financial records remain intact.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsRestoreArchiveModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isLifecycleBusy}
                onClick={handleConfirmRestoreArchive}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isLifecycleBusy ? 'Restoring...' : 'Restore to Active'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isRestoreDeletedModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-emerald-700" />
              Restore Soft-Deleted Booking
            </h3>
            <p className="text-xs text-slate-700 leading-relaxed">
              Restore soft-deleted booking <strong>{booking.bookingReference}</strong>? All preserved records remain intact.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsRestoreDeletedModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isLifecycleBusy}
                onClick={handleConfirmRestoreDeleted}
                className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isLifecycleBusy ? 'Restoring...' : 'Restore Booking'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 12. MODAL: TWO-STEP CONTROLLED BOOKING DELETION */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-rose-900 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-rose-600" />
                Controlled Booking Deletion (Step {deleteStep} of 2)
              </h3>
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Booking Summary */}
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-2 gap-2">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Booking Reference</span>
                <span className="font-mono font-bold text-slate-900">{booking.bookingReference}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Lead Traveler</span>
                <span className="font-bold text-slate-900">{booking.customer?.leadTravelerName || 'Guest'}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Current Status</span>
                <span className="font-mono font-bold text-slate-800">{booking.status}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Selling Total</span>
                <span className="font-mono font-bold text-slate-900">
                  {formatCurrency(authoritativeFinancials.revisedBookingAmount, authoritativeFinancials.currency)}
                </span>
              </div>
            </div>

            {/* Dependency Inspection */}
            <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 text-xs space-y-2">
              <div className="font-bold text-amber-950">Protected Linked Dependencies Check</div>
              {isLoadingDeleteDeps ? (
                <p className="text-amber-800">Inspecting linked payments, invoices, vouchers, and supplier allocations...</p>
              ) : deleteDepsReport ? (
                <div className="space-y-1.5 text-[11px] text-amber-900">
                  <div className="grid grid-cols-2 gap-1.5">
                    <span>Verified Payments: <strong>{deleteDepsReport.verifiedPaymentsCount}</strong></span>
                    <span>Invoices: <strong>{deleteDepsReport.invoicesCount}</strong></span>
                    <span>Vouchers: <strong>{deleteDepsReport.vouchersCount}</strong></span>
                    <span>Supplier Allocations: <strong>{deleteDepsReport.supplierAllocationsCount}</strong></span>
                    <span>Compliance Docs: <strong>{deleteDepsReport.passengerDocumentsCount}</strong></span>
                    <span>Supplier Requests: <strong>{deleteDepsReport.supplierRequestsCount}</strong></span>
                  </div>
                  {deleteDepsReport.hasProtectedDependencies && (
                    <p className="text-rose-800 font-semibold pt-1 border-t border-amber-200">
                      Protected financial or operational records exist. Permanent hard deletion is blocked; use Soft Delete so audit, payment, and ledger history remain preserved.
                    </p>
                  )}
                </div>
              ) : null}
            </div>

            {deleteStep === 1 ? (
              <div className="space-y-4">
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1.5">
                    Deletion Mode
                  </label>
                  <div className="space-y-2">
                    {!booking.isDeleted && lifecyclePerms.canSoftDeleteBooking && (
                      <label className="flex items-start gap-2.5 p-3 rounded-2xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                        <input
                          type="radio"
                          name="deletionMode"
                          checked={deleteTypeChoice === 'SOFT'}
                          onChange={() => setDeleteTypeChoice('SOFT')}
                          className="mt-0.5"
                        />
                        <div className="text-xs">
                          <span className="font-bold text-slate-900 block">Soft Delete (Recommended)</span>
                          <span className="text-[11px] text-slate-500">
                            Removes booking from active lists, search, and dashboards while preserving linked payments, invoices, vouchers, supplier allocations, and audit logs. Restorable by authorized Admins.
                          </span>
                        </div>
                      </label>
                    )}

                    {lifecyclePerms.canHardDeleteBooking && (
                      <label
                        className={`flex items-start gap-2.5 p-3 rounded-2xl border ${
                          deleteDepsReport?.hasProtectedDependencies
                            ? 'border-slate-200 bg-slate-50 opacity-60 cursor-not-allowed'
                            : 'border-rose-200 bg-rose-50/40 cursor-pointer hover:bg-rose-50/70'
                        }`}
                      >
                        <input
                          type="radio"
                          name="deletionMode"
                          disabled={Boolean(deleteDepsReport?.hasProtectedDependencies)}
                          checked={deleteTypeChoice === 'HARD'}
                          onChange={() => setDeleteTypeChoice('HARD')}
                          className="mt-0.5"
                        />
                        <div className="text-xs">
                          <span className="font-bold text-rose-900 block">Permanent Hard Delete (Master / Super Admin Only)</span>
                          <span className="text-[11px] text-rose-700">
                            {deleteDepsReport?.hasProtectedDependencies
                              ? 'Blocked because linked payments, invoices, vouchers, allocations, or compliance records exist.'
                              : 'Irreversibly deletes the booking record while preserving audit trail.'}
                          </span>
                        </div>
                      </label>
                    )}
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Deletion Reason *
                  </label>
                  <textarea
                    id="input-booking-deletion-reason"
                    rows={2}
                    required
                    value={deletionReasonInput}
                    onChange={(e) => setDeletionReasonInput(e.target.value)}
                    placeholder="Enter mandatory operational / compliance reason for deleting this booking..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsDeleteModalOpen(false)}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    id="btn-delete-step-next"
                    disabled={!deletionReasonInput.trim() || (deleteTypeChoice === 'HARD' && Boolean(deleteDepsReport?.hasProtectedDependencies))}
                    onClick={() => setDeleteStep(2)}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Continue to Confirmation
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
                  <p className="font-bold">
                    {deleteTypeChoice === 'HARD'
                      ? 'Confirm Permanent Hard Deletion'
                      : 'Confirm Soft Deletion'}
                  </p>
                  <p>
                    Reason: <em>"{deletionReasonInput}"</em>
                  </p>
                  <p>
                    {deleteTypeChoice === 'HARD'
                      ? 'This will permanently erase the booking document and cannot be undone.'
                      : 'This will move the booking out of active views into the restricted Deleted Bookings list while retaining all financial and audit records.'}
                  </p>
                </div>

                {deleteTypeChoice === 'HARD' && (
                  <div>
                    <label className="text-[10px] font-bold uppercase text-rose-700 block mb-1">
                      Type DELETE to confirm permanent removal *
                    </label>
                    <input
                      type="text"
                      value={hardDeleteConfirmText}
                      onChange={(e) => setHardDeleteConfirmText(e.target.value)}
                      placeholder="Type DELETE"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-rose-300 text-xs font-mono focus:outline-none focus:border-rose-600"
                    />
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isLifecycleBusy}
                    onClick={() => setDeleteStep(1)}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    id="btn-confirm-execute-delete"
                    disabled={
                      isLifecycleBusy ||
                      (deleteTypeChoice === 'HARD' && hardDeleteConfirmText.trim().toUpperCase() !== 'DELETE')
                    }
                    onClick={handleExecuteDelete}
                    className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isLifecycleBusy
                      ? 'Processing...'
                      : deleteTypeChoice === 'HARD'
                      ? 'Permanently Delete Booking'
                      : 'Confirm Soft Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 13. MODALS: IN-APP UNASSIGN CONFIRMATIONS */}
      {confirmUnassignAgentOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-sm font-black text-slate-900">Unassign B2B Partner Agent</h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to unassign this B2B Agent from this booking? The booking will no longer be visible to them in their portal.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmUnassignAgentOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUnassignBookingAgent}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Unassign Agent
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmUnassignTeamMemberOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-sm font-black text-slate-900">Unassign Operational Owner</h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to unassign the operational owner? The booking will be marked as Pending Internal Assignment.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmUnassignTeamMemberOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUnassignTeamMember}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Unassign Owner
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
