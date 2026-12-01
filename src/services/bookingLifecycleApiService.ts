import {
  Booking,
  BookingStatus,
  BookingStatusHistoryItem,
  BookingStatusUpdateSource,
  User
} from '../types';
import { auth as firebaseAuth } from './firebase';
import { AppDatabase } from './db';
import {
  BookingDeletionDependencyReport,
  resolveBookingLifecyclePermissions
} from './bookingStatusEngine';
import { fetchWithTimeout } from '../utils/networkTimeout';

async function getBearerToken(): Promise<string | null> {
  try {
    const current = firebaseAuth?.currentUser;
    if (!current) return null;
    return await current.getIdToken();
  } catch {
    return null;
  }
}

const bookingLifecycleLocks = new Map<string, Promise<unknown>>();

async function withBookingLifecycleLock<T>(bookingId: string, fn: () => Promise<T>): Promise<T> {
  const previous = bookingLifecycleLocks.get(bookingId) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  bookingLifecycleLocks.set(bookingId, chained);
  try {
    await previous;
    return await fn();
  } finally {
    release();
    if (bookingLifecycleLocks.get(bookingId) === chained) {
      bookingLifecycleLocks.delete(bookingId);
    }
  }
}

export async function updateBookingStatusViaApiAsync(params: {
  bookingId: string;
  targetStatus: BookingStatus;
  modeAction?: 'MANUAL_UPDATE' | 'AUTOMATED_EVENT';
  source?: BookingStatusUpdateSource;
  reason?: string;
  relatedReference?: string;
  idempotencyKey?: string;
  expectedStatusVersion?: number;
  user: User | null;
}): Promise<
  | {
      ok: true;
      idempotentReplay: boolean;
      applied: boolean;
      blockedByManualOverride: boolean;
      booking: Booking;
      historyEntry: BookingStatusHistoryItem;
      message: string;
    }
  | { ok: false; error: string }
> {
  const { bookingId, targetStatus, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  const modeAction = params.modeAction || 'MANUAL_UPDATE';

  if (modeAction === 'MANUAL_UPDATE' && !perms.canManageBookingStatus) {
    return { ok: false, error: 'Forbidden: Missing permission to manually update booking status.' };
  }

  const idempotencyKey =
    params.idempotencyKey ||
    `bk-status-${bookingId}-${targetStatus}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/status`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              status: targetStatus,
              modeAction,
              source: params.source || (modeAction === 'MANUAL_UPDATE' ? 'ADMIN' : 'SYSTEM_AUTOMATION'),
              reason: params.reason,
              relatedReference: params.relatedReference,
              idempotencyKey,
              expectedStatusVersion: params.expectedStatusVersion
            }),
            timeoutMs: 10000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.booking) {
          const synced = db.commitServerBookingLifecycleState(json.booking, json.historyEntry, user);
          return {
            ok: true,
            idempotentReplay: Boolean(json.idempotentReplay),
            applied: Boolean(json.applied),
            blockedByManualOverride: Boolean(json.blockedByManualOverride),
            booking: synced,
            historyEntry: json.historyEntry,
            message:
              json.message ||
              (json.applied
                ? `Booking status updated to ${synced.status}.`
                : 'Automated update blocked because Admin manual status override is active.')
          };
        }
        if (res.status >= 400) {
          return { ok: false, error: json.error || `Booking status update failed (HTTP ${res.status}).` };
        }
      } catch {
        // Fallback below only when backend endpoint is unreachable in standalone mode
      }
    }

    const res = db.updateBookingStatusWithResult(bookingId, targetStatus, user, params.reason, {
      modeAction,
      source: params.source || (modeAction === 'MANUAL_UPDATE' ? 'ADMIN' : 'SYSTEM_AUTOMATION'),
      relatedReference: params.relatedReference,
      idempotencyKey,
      expectedStatusVersion: params.expectedStatusVersion
    });
    if (res.ok === false) {
      return { ok: false, error: res.error };
    }
    return {
      ok: true,
      idempotentReplay: res.idempotentReplay,
      applied: res.applied,
      blockedByManualOverride: res.blockedByManualOverride,
      booking: res.booking,
      historyEntry: res.historyEntry,
      message: res.applied
        ? `Booking status updated to ${res.booking.status}.`
        : 'Automated update blocked because Admin manual status override is active.'
    };
  });
}

export async function releaseBookingStatusOverrideViaApiAsync(params: {
  bookingId: string;
  reason?: string;
  idempotencyKey?: string;
  expectedStatusVersion?: number;
  user: User | null;
}): Promise<
  | { ok: true; booking: Booking; historyEntry?: BookingStatusHistoryItem; message: string }
  | { ok: false; error: string }
> {
  const { bookingId, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canReleaseStatusOverride) {
    return { ok: false, error: 'Forbidden: Missing permission to release Admin manual status override.' };
  }

  const idempotencyKey =
    params.idempotencyKey ||
    `bk-release-${bookingId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/release-override`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              reason: params.reason,
              idempotencyKey,
              expectedStatusVersion: params.expectedStatusVersion
            }),
            timeoutMs: 10000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.booking) {
          const synced = db.commitServerBookingLifecycleState(json.booking, json.historyEntry, user);
          return {
            ok: true,
            booking: synced,
            historyEntry: json.historyEntry,
            message: json.message || 'Automatic status updates resumed.'
          };
        }
        if (res.status >= 400) {
          return { ok: false, error: json.error || `Failed to release override (HTTP ${res.status}).` };
        }
      } catch {
        // Offline / unit-test fallback below
      }
    }

    const res = db.releaseBookingStatusOverride(bookingId, user, params.reason, {
      idempotencyKey,
      expectedStatusVersion: params.expectedStatusVersion
    });
    if (res.ok === false) {
      return { ok: false, error: res.error };
    }
    return {
      ok: true,
      booking: res.booking,
      historyEntry: res.historyEntry,
      message: `Manual status override released. Current status (${res.booking.status}) preserved until the next automatic trigger.`
    };
  });
}

export async function archiveBookingViaApiAsync(params: {
  bookingId: string;
  reason?: string;
  user: User | null;
}): Promise<{ ok: true; booking: Booking } | { ok: false; error: string }> {
  const { bookingId, reason, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canArchiveBooking) {
    return { ok: false, error: 'Forbidden: Missing permission to archive bookings.' };
  }

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/archive`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ reason }),
            timeoutMs: 10000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.booking) {
          const synced = db.commitServerBookingLifecycleState(json.booking, undefined, user);
          return { ok: true, booking: synced };
        }
        if (res.status >= 400) {
          return { ok: false, error: json.error || `Archive failed (HTTP ${res.status}).` };
        }
      } catch {
        // Standalone fallback
      }
    }

    return db.archiveBooking(bookingId, user, reason);
  });
}

export async function restoreArchivedBookingViaApiAsync(params: {
  bookingId: string;
  reason?: string;
  user: User | null;
}): Promise<{ ok: true; booking: Booking } | { ok: false; error: string }> {
  const { bookingId, reason, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canRestoreArchivedBooking) {
    return { ok: false, error: 'Forbidden: Missing permission to restore archived bookings.' };
  }

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/restore`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ reason }),
            timeoutMs: 10000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.booking) {
          const synced = db.commitServerBookingLifecycleState(json.booking, undefined, user);
          return { ok: true, booking: synced };
        }
        if (res.status >= 400) {
          return { ok: false, error: json.error || `Restore failed (HTTP ${res.status}).` };
        }
      } catch {
        // Standalone fallback
      }
    }

    return db.restoreArchivedBooking(bookingId, user, reason);
  });
}

export async function checkBookingDeletionDependenciesViaApiAsync(params: {
  bookingId: string;
  user: User | null;
}): Promise<{ ok: true; report: BookingDeletionDependencyReport } | { ok: false; error: string }> {
  const { bookingId, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canViewBookings) {
    return { ok: false, error: 'Forbidden: Missing permission to inspect booking dependencies.' };
  }

  const token = await getBearerToken();
  if (token) {
    try {
      const res = await fetchWithTimeout(
        `/api/admin/bookings/${encodeURIComponent(bookingId)}/dependencies`,
        {
          headers: { Authorization: `Bearer ${token}` },
          timeoutMs: 8000
        }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok && json.report) {
        return { ok: true, report: json.report };
      }
      if (res.status >= 400) {
        return { ok: false, error: json.error || `Dependency inspection failed (HTTP ${res.status}).` };
      }
    } catch {
      // Fallback below
    }
  }

  return db.inspectBookingDeletionDependencies(bookingId);
}

export async function deleteBookingViaApiAsync(params: {
  bookingId: string;
  reason: string;
  deletionType?: 'SOFT' | 'HARD';
  confirmPermanentDelete?: boolean;
  user: User | null;
}): Promise<
  | {
      ok: true;
      deletionType: 'SOFT' | 'HARD';
      booking?: Booking;
      dependencyReport: BookingDeletionDependencyReport;
      message: string;
    }
  | { ok: false; error: string; dependencyReport?: BookingDeletionDependencyReport }
> {
  const { bookingId, reason, user } = params;
  const deletionType: 'SOFT' | 'HARD' = params.deletionType === 'HARD' ? 'HARD' : 'SOFT';
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);

  if (deletionType === 'HARD' && !perms.canHardDeleteBooking) {
    return { ok: false, error: 'Forbidden: Permanent deletion requires Master / Super Admin permission.' };
  }
  if (deletionType === 'SOFT' && !perms.canSoftDeleteBooking) {
    return { ok: false, error: 'Forbidden: Missing permission to delete bookings.' };
  }

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/delete`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              reason,
              deletionType,
              confirmPermanentDelete: Boolean(params.confirmPermanentDelete)
            }),
            timeoutMs: 12000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          if (deletionType === 'HARD') {
            db.removeHardDeletedBookingFromLocalCache(bookingId);
          } else if (json.booking) {
            db.commitServerBookingLifecycleState(json.booking, undefined, user);
          }
          return {
            ok: true,
            deletionType: json.deletionType || deletionType,
            booking: json.booking,
            dependencyReport: json.dependencyReport,
            message: json.message || 'Booking deleted.'
          };
        }
        if (res.status >= 400) {
          return {
            ok: false,
            error: json.error || `Booking deletion failed (HTTP ${res.status}).`,
            dependencyReport: json.dependencyReport
          };
        }
      } catch {
        // Fallback below on offline/standalone mode
      }
    }

    if (deletionType === 'HARD') {
      return db.hardDeleteBooking(bookingId, user, reason, Boolean(params.confirmPermanentDelete));
    }
    return db.softDeleteBooking(bookingId, user, reason);
  });
}

export async function restoreDeletedBookingViaApiAsync(params: {
  bookingId: string;
  reason?: string;
  user: User | null;
}): Promise<{ ok: true; booking: Booking } | { ok: false; error: string }> {
  const { bookingId, reason, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canRestoreDeletedBooking) {
    return { ok: false, error: 'Forbidden: Missing permission to restore deleted bookings.' };
  }

  return withBookingLifecycleLock(bookingId, async () => {
    const token = await getBearerToken();
    if (token) {
      try {
        const res = await fetchWithTimeout(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/restore-deleted`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ reason }),
            timeoutMs: 10000
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.booking) {
          const synced = db.commitServerBookingLifecycleState(json.booking, undefined, user);
          return { ok: true, booking: synced };
        }
        if (res.status >= 400) {
          return { ok: false, error: json.error || `Failed to restore deleted booking (HTTP ${res.status}).` };
        }
      } catch {
        // Standalone fallback
      }
    }

    return db.restoreDeletedBooking(bookingId, user, reason);
  });
}

export async function fetchBookingStatusHistoryViaApiAsync(params: {
  bookingId: string;
  user: User | null;
}): Promise<{ ok: true; history: BookingStatusHistoryItem[] } | { ok: false; error: string }> {
  const { bookingId, user } = params;
  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(user);
  if (!perms.canViewBookings) {
    return { ok: false, error: 'Forbidden: Internal booking permission required.' };
  }

  const token = await getBearerToken();
  if (token) {
    try {
      const res = await fetchWithTimeout(
        `/api/admin/bookings/${encodeURIComponent(bookingId)}/status-history`,
        {
          headers: { Authorization: `Bearer ${token}` },
          timeoutMs: 8000
        }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok && Array.isArray(json.history)) {
        return { ok: true, history: json.history };
      }
    } catch {
      // Fallback below
    }
  }

  return { ok: true, history: db.getBookingStatusHistory(bookingId) };
}
