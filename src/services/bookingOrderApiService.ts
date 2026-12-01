import {
  BookingOrder,
  BookingOrderDocumentArtifact,
  BookingOrderStatus,
  User
} from '../types';
import { auth as firebaseAuth } from './firebase';
import { AppDatabase } from './db';
import { EmailNotificationService } from './emailNotificationService';
import {
  recordBookingOrderEmailOutcome,
  saveBookingOrderVersion,
  updateBookingOrderStatus
} from './bookingOrderEngine';
import { resolveBookingOrderPermissions } from './permissionEngine';
import { fetchWithTimeout } from '../utils/networkTimeout';

async function getFirebaseIdToken(): Promise<string | null> {
  try {
    const current = firebaseAuth?.currentUser;
    if (!current) return null;
    return await current.getIdToken();
  } catch {
    return null;
  }
}

function getWorkspaceAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return sessionStorage.getItem('google_access_token') || localStorage.getItem('google_access_token') || null;
}

export async function fetchBookingOrdersViaApiAsync(
  bookingId: string,
  user: User | null
): Promise<BookingOrder[]> {
  const perms = resolveBookingOrderPermissions(user);
  if (!perms.canView) return [];

  const db = AppDatabase.getInstance();
  try {
    const token = await getFirebaseIdToken();
    if (token) {
      const res = await fetchWithTimeout(`/api/admin/booking-orders/${encodeURIComponent(bookingId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 8000
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.orders)) {
          db.syncBookingOrdersFromServer(data.orders, bookingId);
          return data.orders;
        }
      }
    }
  } catch {
    // Fallback to local / Firestore cache
  }
  return db.getBookingOrdersForBooking(bookingId, user);
}

export async function saveBookingOrderViaApiAsync(params: {
  order: BookingOrder;
  user: User | null;
  editReason?: string;
  targetStatus?: BookingOrderStatus;
}): Promise<{
  ok: boolean;
  error?: string;
  changed?: boolean;
  versionIncremented?: boolean;
  changeSummary?: string[];
  order?: BookingOrder;
}> {
  const perms = resolveBookingOrderPermissions(params.user);
  const db = AppDatabase.getInstance();
  const existingLocal = db.getBookingOrderById(params.order.id, params.user);
  if (existingLocal && !perms.canEdit) {
    return { ok: false, error: 'Forbidden: You do not have permission to edit Booking Orders.' };
  }
  if (!existingLocal && !perms.canCreate) {
    return { ok: false, error: 'Forbidden: You do not have permission to create Booking Orders.' };
  }

  try {
    const token = await getFirebaseIdToken();
    if (token) {
      const res = await fetchWithTimeout('/api/admin/booking-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          order: params.order,
          editReason: params.editReason,
          targetStatus: params.targetStatus
        }),
        timeoutMs: 10000
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.order) {
        db.upsertBookingOrder(data.order, params.user);
        return {
          ok: true,
          changed: data.changed,
          versionIncremented: data.versionIncremented,
          changeSummary: data.changeSummary || [],
          order: data.order
        };
      }
      if (res.status >= 400 && res.status < 500) {
        return { ok: false, error: data.error || 'Failed to save Booking Order.' };
      }
    }
  } catch {
    // Fallback below keeps local + Firestore client write reliable when server proxy unreachable
  }

  const saved = saveBookingOrderVersion({
    existingOrder: existingLocal,
    candidateOrder: params.order,
    actor: params.user,
    editReason: params.editReason,
    targetStatus: params.targetStatus
  });
  if (saved.changed) {
    db.upsertBookingOrder(saved.order, params.user);
  }
  return {
    ok: true,
    changed: saved.changed,
    versionIncremented: saved.versionIncremented,
    changeSummary: saved.changeSummary,
    order: saved.order
  };
}

export async function updateBookingOrderStatusViaApiAsync(params: {
  orderId: string;
  status: BookingOrderStatus;
  reason?: string;
  supplierConfirmationRef?: string;
  user: User | null;
}): Promise<{ ok: boolean; error?: string; order?: BookingOrder }> {
  const perms = resolveBookingOrderPermissions(params.user);
  if (params.status === 'CANCELLED' && !perms.canCancel) {
    return { ok: false, error: 'Forbidden: You do not have permission to cancel Booking Orders.' };
  }
  if (params.status === 'CONFIRMED' && !perms.canConfirm) {
    return { ok: false, error: 'Forbidden: You do not have permission to confirm Booking Orders.' };
  }
  if (!perms.canEdit && !perms.canCancel && !perms.canConfirm) {
    return { ok: false, error: 'Forbidden: Insufficient Booking Order permissions.' };
  }

  const db = AppDatabase.getInstance();
  try {
    const token = await getFirebaseIdToken();
    if (token) {
      const res = await fetchWithTimeout(`/api/admin/booking-orders/${encodeURIComponent(params.orderId)}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          status: params.status,
          reason: params.reason,
          supplierConfirmationRef: params.supplierConfirmationRef
        }),
        timeoutMs: 10000
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.order) {
        db.upsertBookingOrder(data.order, params.user);
        return { ok: true, order: data.order };
      }
      if (res.status >= 400 && res.status < 500) {
        return { ok: false, error: data.error || 'Status update rejected.' };
      }
    }
  } catch {
    // Fallback below
  }

  const existing = db.getBookingOrderById(params.orderId, params.user);
  if (!existing) return { ok: false, error: 'Booking Order not found.' };
  const next = updateBookingOrderStatus(existing, params.status, params.user, {
    reason: params.reason,
    supplierConfirmationRef: params.supplierConfirmationRef
  });
  db.upsertBookingOrder(next, params.user);
  return { ok: true, order: next };
}

export async function recordBookingOrderDocumentViaApiAsync(params: {
  orderId: string;
  artifact: BookingOrderDocumentArtifact;
  user: User | null;
}): Promise<{ ok: boolean; order?: BookingOrder }> {
  const db = AppDatabase.getInstance();
  try {
    const token = await getFirebaseIdToken();
    if (token) {
      const res = await fetchWithTimeout(`/api/admin/booking-orders/${encodeURIComponent(params.orderId)}/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ artifact: params.artifact }),
        timeoutMs: 10000
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.order) {
        db.upsertBookingOrder(data.order, params.user);
        return { ok: true, order: data.order };
      }
    }
  } catch {
    // Fallback locally
  }

  const existing = db.getBookingOrderById(params.orderId, params.user);
  if (!existing) return { ok: false };
  const updated: BookingOrder = {
    ...existing,
    documents: [params.artifact, ...(existing.documents || [])],
    updatedAt: new Date().toISOString()
  };
  db.upsertBookingOrder(updated, params.user);
  return { ok: true, order: updated };
}

export async function dispatchBookingOrderEmailViaApiAsync(params: {
  order: BookingOrder;
  to: string;
  cc?: string[];
  subject: string;
  htmlBody: string;
  textBody?: string;
  attachments?: Array<{ filename: string; mimeType: string; contentBase64: string }>;
  attachedFormats: Array<'PDF' | 'XLSX'>;
  user: User | null;
  idempotencyKey?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  provider?: string;
  messageId?: string;
  simulated?: boolean;
  order?: BookingOrder;
}> {
  const perms = resolveBookingOrderPermissions(params.user);
  if (!perms.canSendEmail) {
    return { ok: false, error: 'Forbidden: You do not have permission to email Booking Orders.' };
  }

  const db = AppDatabase.getInstance();
  try {
    const token = await getFirebaseIdToken();
    const workspaceToken = getWorkspaceAccessToken();
    if (token) {
      const res = await fetchWithTimeout(
        `/api/admin/booking-orders/${encodeURIComponent(params.order.id)}/email-dispatch`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            to: params.to,
            cc: params.cc,
            subject: params.subject,
            htmlBody: params.htmlBody,
            textBody: params.textBody,
            attachments: params.attachments,
            attachedFormats: params.attachedFormats,
            idempotencyKey: params.idempotencyKey,
            clientWorkspaceToken: workspaceToken
          }),
          timeoutMs: 15000
        }
      );
      const data = await res.json().catch(() => ({}));
      if (data.order) {
        db.upsertBookingOrder(data.order, params.user);
      }
      if (res.ok && data.success) {
        return {
          ok: true,
          provider: data.provider,
          messageId: data.messageId,
          simulated: Boolean(data.simulated),
          order: data.order
        };
      }
      return {
        ok: false,
        error: data.error || `Failed to dispatch email (${res.status}).`,
        order: data.order
      };
    }
  } catch {
    // Fall through to EmailNotificationService fallback if server auth token absent in standalone test
  }

  const emailSvc = EmailNotificationService.getInstance();
  const sendRes = await emailSvc.sendViaGmailApi(
    params.to,
    params.subject,
    params.htmlBody,
    {
      bookingId: params.order.bookingId,
      bookingOrderId: params.order.id,
      recipientType: 'SUPPLIER',
      eventType: 'BOOKING_ORDER_EMAIL_SENT',
      sentBy: params.user?.id,
      sentByName: params.user?.displayName || params.user?.name,
      cc: params.cc,
      idempotencyKey: params.idempotencyKey,
      attachments: params.attachments
    },
    params.textBody
  );

  const nextOrder = recordBookingOrderEmailOutcome({
    order: params.order,
    recipientEmail: params.to,
    ccEmails: params.cc,
    subject: params.subject,
    attachedFormats: params.attachedFormats,
    actor: params.user,
    success: sendRes.success,
    provider: sendRes.provider,
    messageId: sendRes.messageId,
    error: sendRes.error,
    idempotencyKey: params.idempotencyKey
  });
  db.upsertBookingOrder(nextOrder, params.user);

  if (!sendRes.success) {
    return { ok: false, error: sendRes.error || 'Email delivery failed.', order: nextOrder };
  }

  return {
    ok: true,
    provider: sendRes.provider,
    messageId: sendRes.messageId,
    order: nextOrder
  };
}
