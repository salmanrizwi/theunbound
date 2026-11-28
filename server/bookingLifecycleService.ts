import { Router, Request, Response } from 'express';
import {
  Booking,
  BookingInvoice,
  BookingStatus,
  BookingStatusHistoryItem,
  BookingStatusUpdateSource,
  BookingVoucher,
  PassengerComplianceDocument,
  SupplierAllocationRecord
} from '../src/types';
import {
  BookingDeletionDependencyReport,
  BookingLifecyclePermissions,
  buildArchiveBookingState,
  buildRestoreArchivedBookingState,
  buildRestoreDeletedBookingState,
  buildSoftDeleteBookingState,
  evaluateAndApplyBookingStatusUpdate,
  inspectBookingDeletionDependencies,
  isAutomatedBookingStatusSource,
  resolveBookingLifecyclePermissions
} from '../src/services/bookingStatusEngine';
import { fromFirestoreDocument, toFirestoreFields } from './marginGovernanceService';
import { fsQueryCollectionByField } from './bookingManualDiscountService';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

function getFirestoreBaseUrl(): string {
  return getServerFirestoreBaseUrl();
}

export interface VerifiedBookingLifecycleCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  userDoc: Record<string, any> | null;
  idToken: string;
  permissions: BookingLifecyclePermissions;
}

type CallerAuthResult =
  | { ok: true; caller: VerifiedBookingLifecycleCaller }
  | { ok: false; status: number; error: string };

async function verifyLifecycleCaller(req: Request): Promise<CallerAuthResult> {
  const bearer = extractBearerToken(req);
  if (bearer.ok === false) {
    return bearer;
  }
  const idToken = bearer.idToken;

  const verified = await verifyServerFirebaseIdToken(idToken);
  if (verified.ok === false) {
    return verified;
  }
  const { uid, email, displayName } = verified.token;

  let userDoc: Record<string, any> | null = null;
  try {
    const userRes = await fetch(`${getFirestoreBaseUrl()}/users/${encodeURIComponent(uid)}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(5000)
    });
    if (userRes.ok) {
      userDoc = fromFirestoreDocument(await userRes.json());
    }
  } catch {
    // Optional profile document lookup
  }

  const resolvedRole = String(
    userDoc?.role ||
      userDoc?.userType ||
      (MASTER_ADMIN_EMAILS.has(email) ? 'SUPER_ADMIN' : 'B2B_AGENT')
  ).toUpperCase();

  const permissions = resolveBookingLifecyclePermissions({
    ...(userDoc || {}),
    id: uid,
    email,
    role: resolvedRole
  });

  if (!permissions.canViewBookings) {
    return {
      ok: false,
      status: 403,
      error:
        'Forbidden: Booking lifecycle management, status overrides, archiving, and deletion are strictly restricted to authorised internal staff.'
    };
  }

  return {
    ok: true,
    caller: {
      uid,
      email: email || userDoc?.email || '',
      name: userDoc?.name || userDoc?.displayName || displayName || email || 'Admin',
      role: resolvedRole,
      userDoc,
      idToken,
      permissions
    }
  };
}

// ============================================================================
// STORE ADAPTER (PRODUCTION FIRESTORE REST + IN-MEMORY TESTABLE ADAPTER)
// ============================================================================

export interface BookingLifecycleStoreAdapter {
  getBooking(bookingId: string, token: string): Promise<Booking | null>;
  saveBooking(booking: Booking, token: string): Promise<void>;
  deleteBookingPermanently(bookingId: string, token: string): Promise<void>;
  listStatusHistory(bookingId: string, token: string): Promise<BookingStatusHistoryItem[]>;
  saveStatusHistoryEntry(entry: BookingStatusHistoryItem, token: string): Promise<void>;
  listLinkedInvoices(bookingId: string, token: string): Promise<BookingInvoice[]>;
  listLinkedVouchers(bookingId: string, token: string): Promise<BookingVoucher[]>;
  listLinkedAllocations(bookingId: string, token: string): Promise<SupplierAllocationRecord[]>;
  listLinkedPassengerDocs(bookingId: string, token: string): Promise<PassengerComplianceDocument[]>;
  saveAuditLog(log: Record<string, any>, token: string): Promise<void>;
}

async function fsGetBookingDoc(docId: string, token: string): Promise<Record<string, any> | null> {
  const url = `${getFirestoreBaseUrl()}/bookings/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(6000)
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore get failed for bookings/${docId} (${res.status}): ${errText}`);
  }
  return fromFirestoreDocument(await res.json());
}

async function fsPatchDoc(
  collectionId: string,
  docId: string,
  data: Record<string, any>,
  token: string,
  createOnly = false
): Promise<void> {
  const cleanPayload = JSON.parse(JSON.stringify(data));
  const query = createOnly ? '?currentDocument.exists=false' : '';
  const url = `${getFirestoreBaseUrl()}/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}${query}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields: toFirestoreFields(cleanPayload) }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore write failed for ${collectionId}/${docId} (${res.status}): ${errText}`);
  }
}

async function fsDeleteDoc(collectionId: string, docId: string, token: string): Promise<void> {
  const url = `${getFirestoreBaseUrl()}/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000)
  });
  if (res.status === 404) return;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore delete failed for ${collectionId}/${docId} (${res.status}): ${errText}`);
  }
}

export class FirestoreBookingLifecycleStore implements BookingLifecycleStoreAdapter {
  async getBooking(bookingId: string, token: string): Promise<Booking | null> {
    const direct = await fsGetBookingDoc(bookingId, token);
    if (direct) return direct as Booking;
    const byRef = await fsQueryCollectionByField('bookings', 'bookingReference', bookingId, token, 5);
    return (byRef[0] as Booking) || null;
  }

  async saveBooking(booking: Booking, token: string): Promise<void> {
    await fsPatchDoc('bookings', booking.id, booking as any, token, false);
  }

  async deleteBookingPermanently(bookingId: string, token: string): Promise<void> {
    await fsDeleteDoc('bookings', bookingId, token);
  }

  async listStatusHistory(bookingId: string, token: string): Promise<BookingStatusHistoryItem[]> {
    try {
      const items = await fsQueryCollectionByField(
        'booking_status_history',
        'bookingId',
        bookingId,
        token
      );
      return (items as BookingStatusHistoryItem[]).sort((a, b) =>
        String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
      );
    } catch {
      return [];
    }
  }

  async saveStatusHistoryEntry(entry: BookingStatusHistoryItem, token: string): Promise<void> {
    await fsPatchDoc('booking_status_history', entry.id, entry as any, token, true);
  }

  async listLinkedInvoices(bookingId: string, token: string): Promise<BookingInvoice[]> {
    try {
      return (await fsQueryCollectionByField('invoices', 'bookingId', bookingId, token)) as BookingInvoice[];
    } catch {
      return [];
    }
  }

  async listLinkedVouchers(bookingId: string, token: string): Promise<BookingVoucher[]> {
    try {
      return (await fsQueryCollectionByField('vouchers', 'bookingId', bookingId, token)) as BookingVoucher[];
    } catch {
      return [];
    }
  }

  async listLinkedAllocations(bookingId: string, token: string): Promise<SupplierAllocationRecord[]> {
    try {
      return (await fsQueryCollectionByField(
        'supplier_allocations',
        'bookingId',
        bookingId,
        token
      )) as SupplierAllocationRecord[];
    } catch {
      return [];
    }
  }

  async listLinkedPassengerDocs(bookingId: string, token: string): Promise<PassengerComplianceDocument[]> {
    try {
      return (await fsQueryCollectionByField(
        'booking_passenger_documents',
        'bookingId',
        bookingId,
        token
      )) as PassengerComplianceDocument[];
    } catch {
      return [];
    }
  }

  async saveAuditLog(log: Record<string, any>, token: string): Promise<void> {
    const id = log.id || `audit-blc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await fsPatchDoc('audit_logs', id, { ...log, id }, token, false);
  }
}

export class InMemoryBookingLifecycleStore implements BookingLifecycleStoreAdapter {
  public bookings = new Map<string, Booking>();
  public statusHistory = new Map<string, BookingStatusHistoryItem>();
  public invoices: BookingInvoice[] = [];
  public vouchers: BookingVoucher[] = [];
  public allocations: SupplierAllocationRecord[] = [];
  public passengerDocs: PassengerComplianceDocument[] = [];
  public auditLogs: Record<string, any>[] = [];

  async getBooking(bookingId: string): Promise<Booking | null> {
    const direct = this.bookings.get(bookingId);
    if (direct) return JSON.parse(JSON.stringify(direct));
    for (const b of this.bookings.values()) {
      if (b.bookingReference === bookingId) return JSON.parse(JSON.stringify(b));
    }
    return null;
  }

  async saveBooking(booking: Booking): Promise<void> {
    this.bookings.set(booking.id, JSON.parse(JSON.stringify(booking)));
  }

  async deleteBookingPermanently(bookingId: string): Promise<void> {
    this.bookings.delete(bookingId);
  }

  async listStatusHistory(bookingId: string): Promise<BookingStatusHistoryItem[]> {
    return Array.from(this.statusHistory.values())
      .filter(h => h.bookingId === bookingId)
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
      .map(h => JSON.parse(JSON.stringify(h)));
  }

  async saveStatusHistoryEntry(entry: BookingStatusHistoryItem): Promise<void> {
    if (this.statusHistory.has(entry.id)) {
      throw new Error(`Immutable status history conflict: ${entry.id} already exists.`);
    }
    this.statusHistory.set(entry.id, JSON.parse(JSON.stringify(entry)));
  }

  async listLinkedInvoices(bookingId: string): Promise<BookingInvoice[]> {
    return this.invoices.filter(i => i.bookingId === bookingId);
  }

  async listLinkedVouchers(bookingId: string): Promise<BookingVoucher[]> {
    return this.vouchers.filter(v => v.bookingId === bookingId);
  }

  async listLinkedAllocations(bookingId: string): Promise<SupplierAllocationRecord[]> {
    return this.allocations.filter(a => a.bookingId === bookingId);
  }

  async listLinkedPassengerDocs(bookingId: string): Promise<PassengerComplianceDocument[]> {
    return this.passengerDocs.filter(d => d.bookingId === bookingId);
  }

  async saveAuditLog(log: Record<string, any>): Promise<void> {
    this.auditLogs.push(JSON.parse(JSON.stringify(log)));
  }
}

// ============================================================================
// TRANSACTION MANAGER WITH PER-BOOKING LOCK, CONCURRENCY & IDEMPOTENCY
// ============================================================================

export class BookingLifecycleTransactionManager {
  private readonly bookingLocks = new Map<string, Promise<void>>();
  private readonly store: BookingLifecycleStoreAdapter;

  constructor(store: BookingLifecycleStoreAdapter) {
    this.store = store;
  }

  private async withBookingLock<T>(bookingId: string, task: () => Promise<T>): Promise<T> {
    const prior = this.bookingLocks.get(bookingId) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    const chained = prior.then(() => current);
    this.bookingLocks.set(bookingId, chained);

    await prior;
    try {
      return await task();
    } finally {
      release();
      if (this.bookingLocks.get(bookingId) === chained) {
        this.bookingLocks.delete(bookingId);
      }
    }
  }

  public async updateStatus(params: {
    bookingId: string;
    targetStatus: BookingStatus;
    modeAction?: 'MANUAL_UPDATE' | 'AUTOMATED_EVENT';
    source?: BookingStatusUpdateSource;
    reason?: string;
    relatedReference?: string;
    idempotencyKey?: string;
    expectedStatusVersion?: number;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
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
    | { ok: false; status: number; error: string }
  > {
    const { bookingId, caller } = params;
    const source: BookingStatusUpdateSource = params.source || 'ADMIN';
    const modeAction =
      params.modeAction || (isAutomatedBookingStatusSource(source) ? 'AUTOMATED_EVENT' : 'MANUAL_UPDATE');

    if (modeAction === 'MANUAL_UPDATE') {
      if (!caller.permissions.canManageStatus || !caller.permissions.canOverrideStatus) {
        return {
          ok: false,
          status: 403,
          error: 'Forbidden: Missing permission to manually update or override booking status.'
        };
      }
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) {
        return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      }

      // Check idempotency across immutable history ledger as well as embedded booking history
      const ledgerHistory = await this.store.listStatusHistory(existing.id, caller.idToken);
      if (params.idempotencyKey) {
        const ledgerReplay = ledgerHistory.find(
          h => h.idempotencyKey && h.idempotencyKey === params.idempotencyKey
        );
        if (ledgerReplay) {
          return {
            ok: true,
            idempotentReplay: true,
            applied: ledgerReplay.applied !== false && ledgerReplay.transitionResult !== 'BLOCKED_MANUAL_OVERRIDE',
            blockedByManualOverride: ledgerReplay.transitionResult === 'BLOCKED_MANUAL_OVERRIDE',
            booking: existing,
            historyEntry: ledgerReplay,
            message: 'Idempotent replay of prior status transition.'
          };
        }
      }

      const evalResult = evaluateAndApplyBookingStatusUpdate(existing, {
        modeAction,
        targetStatus: params.targetStatus,
        source,
        actor: {
          uid: caller.uid,
          name: caller.name,
          role: caller.role
        },
        reason: params.reason,
        relatedReference: params.relatedReference,
        idempotencyKey: params.idempotencyKey,
        expectedStatusVersion: params.expectedStatusVersion
      });

      if (evalResult.ok === false) {
        return {
          ok: false,
          status: evalResult.statusCode,
          error: evalResult.error
        };
      }

      if (!evalResult.idempotentReplay) {
        await this.store.saveBooking(evalResult.booking, caller.idToken);
        await this.store.saveStatusHistoryEntry(evalResult.historyEntry, caller.idToken);
        await this.store.saveAuditLog(
          {
            id: `audit-st-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            userId: caller.uid,
            userName: caller.name,
            userRole: caller.role,
            action: evalResult.blockedByManualOverride
              ? 'BOOKING_AUTO_STATUS_BLOCKED_BY_MANUAL_OVERRIDE'
              : modeAction === 'MANUAL_UPDATE'
              ? 'BOOKING_STATUS_MANUAL_OVERRIDE'
              : 'BOOKING_STATUS_AUTO_UPDATED',
            entityType: 'Booking',
            entityId: evalResult.booking.id,
            bookingReference: evalResult.booking.bookingReference,
            details: evalResult.message,
            metadata: {
              previousStatus: evalResult.historyEntry.previousStatus,
              newStatus: evalResult.historyEntry.newStatus,
              previousMode: evalResult.historyEntry.previousMode,
              newMode: evalResult.historyEntry.newMode,
              source: evalResult.historyEntry.source,
              transitionResult: evalResult.historyEntry.transitionResult,
              idempotencyKey: params.idempotencyKey
            },
            timestamp: evalResult.historyEntry.timestamp
          },
          caller.idToken
        );
      }

      return {
        ok: true,
        idempotentReplay: evalResult.idempotentReplay,
        applied: evalResult.applied,
        blockedByManualOverride: evalResult.blockedByManualOverride,
        booking: evalResult.booking,
        historyEntry: evalResult.historyEntry,
        message: evalResult.message
      };
    });
  }

  public async releaseOverride(params: {
    bookingId: string;
    reason?: string;
    idempotencyKey?: string;
    expectedStatusVersion?: number;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
  }): Promise<
    | {
        ok: true;
        idempotentReplay: boolean;
        booking: Booking;
        historyEntry: BookingStatusHistoryItem;
        message: string;
      }
    | { ok: false; status: number; error: string }
  > {
    const { bookingId, caller } = params;
    if (!caller.permissions.canReleaseOverride) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: Missing permission to release booking manual status override.'
      };
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) {
        return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      }

      const evalResult = evaluateAndApplyBookingStatusUpdate(existing, {
        modeAction: 'RELEASE_OVERRIDE',
        source: 'ADMIN',
        actor: {
          uid: caller.uid,
          name: caller.name,
          role: caller.role
        },
        reason: params.reason,
        idempotencyKey: params.idempotencyKey,
        expectedStatusVersion: params.expectedStatusVersion
      });

      if (evalResult.ok === false) {
        return { ok: false, status: evalResult.statusCode, error: evalResult.error };
      }

      if (!evalResult.idempotentReplay) {
        await this.store.saveBooking(evalResult.booking, caller.idToken);
        await this.store.saveStatusHistoryEntry(evalResult.historyEntry, caller.idToken);
        await this.store.saveAuditLog(
          {
            id: `audit-rel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            userId: caller.uid,
            userName: caller.name,
            userRole: caller.role,
            action: 'BOOKING_MANUAL_STATUS_OVERRIDE_RELEASED',
            entityType: 'Booking',
            entityId: evalResult.booking.id,
            bookingReference: evalResult.booking.bookingReference,
            details: evalResult.message,
            timestamp: evalResult.historyEntry.timestamp
          },
          caller.idToken
        );
      }

      return {
        ok: true,
        idempotentReplay: evalResult.idempotentReplay,
        booking: evalResult.booking,
        historyEntry: evalResult.historyEntry,
        message: evalResult.message
      };
    });
  }

  public async archiveBooking(params: {
    bookingId: string;
    reason?: string;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
  }): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }> {
    const { bookingId, caller } = params;
    if (!caller.permissions.canArchiveBooking) {
      return { ok: false, status: 403, error: 'Forbidden: Missing permission to archive bookings.' };
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      if (existing.isDeleted) {
        return { ok: false, status: 409, error: 'Cannot archive a deleted booking.' };
      }
      if (existing.isArchived) {
        return { ok: true, booking: existing };
      }

      const updated = buildArchiveBookingState(
        existing,
        { uid: caller.uid, name: caller.name, role: caller.role },
        params.reason
      );
      await this.store.saveBooking(updated, caller.idToken);
      await this.store.saveAuditLog(
        {
          id: `audit-arch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          userId: caller.uid,
          userName: caller.name,
          userRole: caller.role,
          action: 'BOOKING_ARCHIVED',
          entityType: 'Booking',
          entityId: updated.id,
          bookingReference: updated.bookingReference,
          details: `Archived booking ${updated.bookingReference}. Reason: ${updated.archiveReason}`,
          timestamp: updated.archivedAt
        },
        caller.idToken
      );
      return { ok: true, booking: updated };
    });
  }

  public async restoreArchivedBooking(params: {
    bookingId: string;
    reason?: string;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
  }): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }> {
    const { bookingId, caller } = params;
    if (!caller.permissions.canRestoreArchivedBooking) {
      return { ok: false, status: 403, error: 'Forbidden: Missing permission to restore archived bookings.' };
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      if (existing.isDeleted) {
        return { ok: false, status: 409, error: 'Booking is deleted. Use Deleted Bookings restore instead.' };
      }
      if (!existing.isArchived) {
        return { ok: true, booking: existing };
      }

      const updated = buildRestoreArchivedBookingState(
        existing,
        { uid: caller.uid, name: caller.name, role: caller.role },
        params.reason
      );
      await this.store.saveBooking(updated, caller.idToken);
      await this.store.saveAuditLog(
        {
          id: `audit-unarch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          userId: caller.uid,
          userName: caller.name,
          userRole: caller.role,
          action: 'BOOKING_RESTORED_FROM_ARCHIVE',
          entityType: 'Booking',
          entityId: updated.id,
          bookingReference: updated.bookingReference,
          details: `Restored archived booking ${updated.bookingReference} (status preserved: ${updated.status}).`,
          timestamp: updated.restoredFromArchiveAt
        },
        caller.idToken
      );
      return { ok: true, booking: updated };
    });
  }

  public async checkDependencies(params: {
    bookingId: string;
    caller: Pick<VerifiedBookingLifecycleCaller, 'permissions' | 'idToken'>;
  }): Promise<
    | { ok: true; report: BookingDeletionDependencyReport }
    | { ok: false; status: number; error: string }
  > {
    const existing = await this.store.getBooking(params.bookingId, params.caller.idToken);
    if (!existing) {
      return { ok: false, status: 404, error: `Booking "${params.bookingId}" not found.` };
    }
    const [invoices, vouchers, allocations, passengerDocs] = await Promise.all([
      this.store.listLinkedInvoices(existing.id, params.caller.idToken),
      this.store.listLinkedVouchers(existing.id, params.caller.idToken),
      this.store.listLinkedAllocations(existing.id, params.caller.idToken),
      this.store.listLinkedPassengerDocs(existing.id, params.caller.idToken)
    ]);
    const report = inspectBookingDeletionDependencies(existing, {
      invoices,
      vouchers,
      allocations,
      passengerDocs
    });
    return { ok: true, report };
  }

  public async deleteBooking(params: {
    bookingId: string;
    reason: string;
    deletionType?: 'SOFT' | 'HARD';
    confirmPermanentDelete?: boolean;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
  }): Promise<
    | {
        ok: true;
        deletionType: 'SOFT' | 'HARD';
        booking?: Booking;
        dependencyReport: BookingDeletionDependencyReport;
        message: string;
      }
    | { ok: false; status: number; error: string; dependencyReport?: BookingDeletionDependencyReport }
  > {
    const { bookingId, caller } = params;
    const requestedType: 'SOFT' | 'HARD' = params.deletionType === 'HARD' ? 'HARD' : 'SOFT';

    if (requestedType === 'HARD') {
      if (!caller.permissions.canHardDeleteBooking) {
        return {
          ok: false,
          status: 403,
          error: 'Forbidden: Permanent hard deletion requires Super Admin permission.'
        };
      }
      if (!params.confirmPermanentDelete) {
        return {
          ok: false,
          status: 400,
          error: 'Separate explicit confirmation is required for permanent deletion.'
        };
      }
    } else if (!caller.permissions.canSoftDeleteBooking) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: Missing permission to delete bookings.'
      };
    }

    const cleanReason = String(params.reason || '').trim();
    if (!cleanReason) {
      return { ok: false, status: 400, error: 'A mandatory deletion reason is required.' };
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) {
        return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      }

      const [invoices, vouchers, allocations, passengerDocs] = await Promise.all([
        this.store.listLinkedInvoices(existing.id, caller.idToken),
        this.store.listLinkedVouchers(existing.id, caller.idToken),
        this.store.listLinkedAllocations(existing.id, caller.idToken),
        this.store.listLinkedPassengerDocs(existing.id, caller.idToken)
      ]);

      const dependencyReport = inspectBookingDeletionDependencies(existing, {
        invoices,
        vouchers,
        allocations,
        passengerDocs
      });

      if (requestedType === 'HARD') {
        if (dependencyReport.hasProtectedDependencies) {
          return {
            ok: false,
            status: 409,
            error:
              'Permanent hard deletion blocked: booking has protected financial, supplier, voucher, or compliance dependencies. Use soft deletion instead.',
            dependencyReport
          };
        }

        const now = new Date().toISOString();
        await this.store.deleteBookingPermanently(existing.id, caller.idToken);
        await this.store.saveAuditLog(
          {
            id: `audit-hdel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            userId: caller.uid,
            userName: caller.name,
            userRole: caller.role,
            action: 'BOOKING_HARD_DELETED',
            entityType: 'Booking',
            entityId: existing.id,
            bookingReference: existing.bookingReference,
            details: `Permanently deleted zero-dependency booking ${existing.bookingReference}. Reason: ${cleanReason}`,
            timestamp: now
          },
          caller.idToken
        );

        return {
          ok: true,
          deletionType: 'HARD',
          dependencyReport,
          message: `Booking ${existing.bookingReference} permanently deleted.`
        };
      }

      // Soft deletion preserves linked financial, supplier, invoice, voucher & audit records
      const updated = buildSoftDeleteBookingState(
        existing,
        { uid: caller.uid, name: caller.name, role: caller.role },
        cleanReason
      );
      await this.store.saveBooking(updated, caller.idToken);
      await this.store.saveAuditLog(
        {
          id: `audit-sdel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          userId: caller.uid,
          userName: caller.name,
          userRole: caller.role,
          action: 'BOOKING_SOFT_DELETED',
          entityType: 'Booking',
          entityId: updated.id,
          bookingReference: updated.bookingReference,
          details: `Soft-deleted booking ${updated.bookingReference} (protected records preserved). Reason: ${cleanReason}`,
          metadata: { dependencySummary: dependencyReport.summary },
          timestamp: updated.deletedAt
        },
        caller.idToken
      );

      return {
        ok: true,
        deletionType: 'SOFT',
        booking: updated,
        dependencyReport,
        message: `Booking ${updated.bookingReference} soft-deleted. Linked financial and audit records remain preserved.`
      };
    });
  }

  public async restoreDeletedBooking(params: {
    bookingId: string;
    reason?: string;
    caller: Pick<VerifiedBookingLifecycleCaller, 'uid' | 'email' | 'name' | 'role' | 'permissions' | 'idToken'>;
  }): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }> {
    const { bookingId, caller } = params;
    if (!caller.permissions.canRestoreDeletedBooking) {
      return { ok: false, status: 403, error: 'Forbidden: Missing permission to restore deleted bookings.' };
    }

    return this.withBookingLock(bookingId, async () => {
      const existing = await this.store.getBooking(bookingId, caller.idToken);
      if (!existing) return { ok: false, status: 404, error: `Booking "${bookingId}" not found.` };
      if (!existing.isDeleted) {
        return { ok: true, booking: existing };
      }

      const updated = buildRestoreDeletedBookingState(
        existing,
        { uid: caller.uid, name: caller.name, role: caller.role },
        params.reason
      );
      await this.store.saveBooking(updated, caller.idToken);
      await this.store.saveAuditLog(
        {
          id: `audit-rdel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          userId: caller.uid,
          userName: caller.name,
          userRole: caller.role,
          action: 'BOOKING_RESTORED_FROM_DELETE',
          entityType: 'Booking',
          entityId: updated.id,
          bookingReference: updated.bookingReference,
          details: `Restored soft-deleted booking ${updated.bookingReference} (status preserved: ${updated.status}).`,
          timestamp: updated.restoredFromDeleteAt
        },
        caller.idToken
      );
      return { ok: true, booking: updated };
    });
  }

  public async getStatusHistory(params: {
    bookingId: string;
    caller: Pick<VerifiedBookingLifecycleCaller, 'permissions' | 'idToken'>;
  }): Promise<
    | { ok: true; history: BookingStatusHistoryItem[] }
    | { ok: false; status: number; error: string }
  > {
    const existing = await this.store.getBooking(params.bookingId, params.caller.idToken);
    if (!existing) {
      return { ok: false, status: 404, error: `Booking "${params.bookingId}" not found.` };
    }
    const ledger = await this.store.listStatusHistory(existing.id, params.caller.idToken);
    const mergedMap = new Map<string, BookingStatusHistoryItem>();
    for (const entry of existing.statusHistory || []) {
      if (entry?.id) mergedMap.set(entry.id, entry);
    }
    for (const entry of ledger) {
      if (entry?.id) mergedMap.set(entry.id, entry);
    }
    const history = Array.from(mergedMap.values()).sort((a, b) =>
      String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
    );
    return { ok: true, history };
  }
}

// ============================================================================
// EXPRESS ROUTER: /api/admin/bookings/*
// ============================================================================

export function createAdminBookingLifecycleRouter(
  managerOverride?: BookingLifecycleTransactionManager
): Router {
  const router = Router();
  const manager =
    managerOverride || new BookingLifecycleTransactionManager(new FirestoreBookingLifecycleStore());

  router.post('/:bookingId/status', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.updateStatus({
      bookingId: String(req.params.bookingId || ''),
      targetStatus: req.body?.status || req.body?.targetStatus,
      modeAction: req.body?.modeAction,
      source: req.body?.source,
      reason: req.body?.reason,
      relatedReference: req.body?.relatedReference,
      idempotencyKey: req.body?.idempotencyKey,
      expectedStatusVersion: req.body?.expectedStatusVersion,
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.post('/:bookingId/release-override', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.releaseOverride({
      bookingId: String(req.params.bookingId || ''),
      reason: req.body?.reason,
      idempotencyKey: req.body?.idempotencyKey,
      expectedStatusVersion: req.body?.expectedStatusVersion,
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.post('/:bookingId/archive', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.archiveBooking({
      bookingId: String(req.params.bookingId || ''),
      reason: req.body?.reason,
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.post('/:bookingId/restore', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.restoreArchivedBooking({
      bookingId: String(req.params.bookingId || ''),
      reason: req.body?.reason,
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.get('/:bookingId/dependencies', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.checkDependencies({
      bookingId: String(req.params.bookingId || ''),
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.post('/:bookingId/delete', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.deleteBooking({
      bookingId: String(req.params.bookingId || ''),
      reason: req.body?.reason,
      deletionType: req.body?.deletionType,
      confirmPermanentDelete: Boolean(req.body?.confirmPermanentDelete),
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({
        error: result.error,
        dependencyReport: result.dependencyReport
      });
    }
    return res.json(result);
  });

  router.post('/:bookingId/restore-deleted', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.restoreDeletedBooking({
      bookingId: String(req.params.bookingId || ''),
      reason: req.body?.reason,
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  router.get('/:bookingId/status-history', async (req: Request, res: Response) => {
    const auth = await verifyLifecycleCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const result = await manager.getStatusHistory({
      bookingId: String(req.params.bookingId || ''),
      caller: auth.caller
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  return router;
}
