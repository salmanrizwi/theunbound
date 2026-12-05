import React, { useState, useEffect } from 'react';
import { X, AlertTriangle, Archive, Trash2, CheckCircle2, Lock } from 'lucide-react';
import type { Booking, BookingStatus, User } from '../../types';
import {
  archiveBookingViaApiAsync,
  checkBookingDeletionDependenciesViaApiAsync,
  deleteBookingViaApiAsync,
  releaseBookingStatusOverrideViaApiAsync,
  updateBookingStatusViaApiAsync
} from '../../services/bookingLifecycleApiService';
import {
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions,
  type BookingDeletionDependencyReport
} from '../../services/bookingStatusEngine';

const ALL_STATUSES: BookingStatus[] = [
  'PENDING_CONFIRMATION',
  'CONFIRMED',
  'PROCESSING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED'
] as BookingStatus[];

// ============================================================================
// 1. BOOKING STATUS CONTROL MODAL
// ============================================================================

interface BookingStatusControlModalProps {
  isOpen: boolean;
  booking: Booking;
  currentUser: User | null;
  onClose: () => void;
  onUpdated: (booking: Booking) => void;
}

export const BookingStatusControlModal: React.FC<BookingStatusControlModalProps> = ({
  isOpen,
  booking,
  currentUser,
  onClose,
  onUpdated
}) => {
  const [targetStatus, setTargetStatus] = useState<BookingStatus>(booking.status);
  const [reason, setReason] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const isManualOverride = isBookingManualOverrideActive(booking);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    setError(null);
    const res = await updateBookingStatusViaApiAsync({
      bookingId: booking.id,
      targetStatus,
      modeAction: 'MANUAL_UPDATE',
      reason: reason.trim() || 'Updated by Admin from Booking Pipeline',
      user: currentUser
    });
    setIsBusy(false);
    if (res.ok === false) {
      setError(res.error);
      return;
    }
    onUpdated(res.booking);
  };

  const handleReleaseOverride = async () => {
    setIsBusy(true);
    setError(null);
    const res = await releaseBookingStatusOverrideViaApiAsync({
      bookingId: booking.id,
      reason: reason.trim() || 'Released manual status override',
      user: currentUser
    });
    setIsBusy(false);
    if (res.ok === false) {
      setError(res.error);
      return;
    }
    onUpdated(res.booking);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#00A88C]" />
              <span>Update Booking Status</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">{booking.bookingReference}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {error}
            </div>
          )}

          {isManualOverride && (
            <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                Manual status override is currently active.
              </span>
              <button
                type="button"
                disabled={isBusy}
                onClick={handleReleaseOverride}
                className="text-xs font-semibold underline cursor-pointer shrink-0"
              >
                Release
              </button>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Booking Status</label>
            <select
              value={targetStatus}
              onChange={e => setTargetStatus(e.target.value as BookingStatus)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            >
              {ALL_STATUSES.map(st => (
                <option key={st} value={st}>
                  {st.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Audit Reason</label>
            <textarea
              rows={3}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Explain why the booking status is being updated..."
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="px-4 py-2 rounded-lg bg-[#00C6A6] hover:bg-[#00b093] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {isBusy ? 'Saving...' : 'Save Status'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// 2. BOOKING ARCHIVE MODAL
// ============================================================================

interface BookingArchiveModalProps {
  isOpen: boolean;
  booking: Booking;
  currentUser: User | null;
  onClose: () => void;
  onArchived: (booking: Booking) => void;
}

export const BookingArchiveModal: React.FC<BookingArchiveModalProps> = ({
  isOpen,
  booking,
  currentUser,
  onClose,
  onArchived
}) => {
  const [reason, setReason] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    setError(null);
    const res = await archiveBookingViaApiAsync({
      bookingId: booking.id,
      reason: reason.trim() || 'Archived from Booking Pipeline',
      user: currentUser
    });
    setIsBusy(false);
    if (res.ok === false) {
      setError(res.error);
      return;
    }
    onArchived(res.booking);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Archive className="w-4 h-4 text-slate-600" />
              <span>Archive Booking</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">{booking.bookingReference}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleArchive} className="p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {error}
            </div>
          )}

          <p className="text-xs text-slate-600 leading-relaxed">
            Archiving removes this booking from the active operational pipeline while preserving all service items, supplier allocations, invoices, vouchers and audit history. It can be restored at any time.
          </p>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Archive Reason</label>
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g., Completed trip / historical record"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {isBusy ? 'Archiving...' : 'Archive Booking'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// 3. BOOKING DELETE MODAL (SOFT / HARD DELETE WITH DEPENDENCY CHECK)
// ============================================================================

interface BookingDeleteModalProps {
  isOpen: boolean;
  booking: Booking;
  currentUser: User | null;
  onClose: () => void;
  onDeleted: (result: { deletionType: 'SOFT' | 'HARD' }) => void;
}

export const BookingDeleteModal: React.FC<BookingDeleteModalProps> = ({
  isOpen,
  booking,
  currentUser,
  onClose,
  onDeleted
}) => {
  const perms = resolveBookingLifecyclePermissions(currentUser);
  const [deletionType, setDeletionType] = useState<'SOFT' | 'HARD'>('SOFT');
  const [reason, setReason] = useState('');
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [deps, setDeps] = useState<BookingDeletionDependencyReport | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    checkBookingDeletionDependenciesViaApiAsync({
      bookingId: booking.id,
      user: currentUser
    }).then(res => {
      if (active && res.ok) setDeps(res.report);
    });
    return () => {
      active = false;
    };
  }, [isOpen, booking.id, currentUser]);

  if (!isOpen) return null;

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Please provide a reason for deleting this booking.');
      return;
    }
    setIsBusy(true);
    setError(null);
    const res = await deleteBookingViaApiAsync({
      bookingId: booking.id,
      reason: reason.trim(),
      deletionType,
      confirmPermanentDelete: deletionType === 'HARD' && confirmPermanent,
      user: currentUser
    });
    setIsBusy(false);
    if (res.ok === false) {
      setError(res.error);
      return;
    }
    onDeleted({ deletionType: res.deletionType });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-rose-700 flex items-center gap-2">
              <Trash2 className="w-4 h-4" />
              <span>Delete Booking</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">{booking.bookingReference}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleDelete} className="p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {error}
            </div>
          )}

          {deps && deps.hasBlockingDependencies && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Linked operational records detected</div>
                <div className="mt-0.5 text-amber-800">
                  {deps.blockingReasons.join(' ')}
                </div>
              </div>
            </div>
          )}

          {perms.canHardDeleteBooking && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">Deletion Type</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDeletionType('SOFT')}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer ${
                    deletionType === 'SOFT'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Soft Delete (Restorable)
                </button>
                <button
                  type="button"
                  disabled={Boolean(deps?.hasBlockingDependencies)}
                  onClick={() => setDeletionType('HARD')}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40 ${
                    deletionType === 'HARD'
                      ? 'border-rose-700 bg-rose-700 text-white'
                      : 'border-slate-200 bg-white text-rose-700'
                  }`}
                >
                  Permanent Delete
                </button>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Deletion Reason (Required)</label>
            <textarea
              rows={3}
              required
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Explain why this booking is being deleted..."
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-[#00C6A6]"
            />
          </div>

          {deletionType === 'HARD' && (
            <label className="flex items-center gap-2 text-xs text-rose-800 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmPermanent}
                onChange={e => setConfirmPermanent(e.target.checked)}
                className="rounded border-rose-300 text-rose-600 focus:ring-rose-500"
              />
              <span>I confirm permanent removal of this booking record.</span>
            </label>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy || (deletionType === 'HARD' && !confirmPermanent)}
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {isBusy ? 'Deleting...' : deletionType === 'HARD' ? 'Delete Permanently' : 'Move to Deleted'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
