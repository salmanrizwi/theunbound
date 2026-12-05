import { Router, Request, Response } from 'express';
import {
  Booking,
  BookingOrder,
  BookingOrderDocumentArtifact,
  BookingOrderStatus,
  User
} from '../src/types';
import {
  recordBookingOrderEmailOutcome,
  saveBookingOrderVersion,
  updateBookingOrderStatus
} from '../src/services/bookingOrderEngine';
import {
  buildRfc2822MimeMessage,
  EmailAttachmentPayload,
  getServerAccessToken
} from './integrationsService';
import { fromFirestoreDocument, toFirestoreFields } from './marginGovernanceService';
import { getServerFirestoreBaseUrl } from './firebaseServerAuth';
import {
  InternalCallerVerifier,
  verifyInternalOperationsCaller
} from './supplierAllocationService';

function isValidDocumentId(id: string): boolean {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= 140 && !id.includes('/');
}

async function fetchFirestoreDoc<T>(
  collection: string,
  docId: string,
  idToken: string
): Promise<T | null> {
  const res = await fetch(
    `${getServerFirestoreBaseUrl()}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(8000)
    }
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore read failed for ${collection}/${docId} (${res.status})`);
  }
  return fromFirestoreDocument(await res.json()) as T;
}

async function listFirestoreCollection<T>(
  collection: string,
  idToken: string,
  pageSize = 300
): Promise<T[]> {
  const res = await fetch(`${getServerFirestoreBaseUrl()}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        limit: pageSize
      }
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error('[BOOKING-ORDERS] Firestore runQuery failed:', {
      collection,
      status: res.status,
      detail: errText.slice(0, 200)
    });
    return [];
  }
  const rows = (await res.json()) as Array<{ document?: any }>;
  const docs: T[] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!row?.document) continue;
      const parsed = fromFirestoreDocument(row.document);
      if (parsed) docs.push(parsed as T);
    }
  }
  return docs;
}

async function writeFirestoreDoc(
  collection: string,
  docId: string,
  payload: Record<string, any>,
  idToken: string
): Promise<void> {
  const cleanPayload = JSON.parse(JSON.stringify(payload));
  const res = await fetch(
    `${getServerFirestoreBaseUrl()}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields: toFirestoreFields(cleanPayload) }),
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore write failed for ${collection}/${docId} (${res.status}): ${errText}`);
  }
}

function callerAsUser(caller: { uid: string; email: string; name: string; role: string }): User {
  return {
    id: caller.uid,
    email: caller.email,
    name: caller.name,
    displayName: caller.name,
    role: (caller.role as User['role']) || 'TEAM_MEMBER',
    approvalStatus: 'APPROVED',
    createdAt: new Date().toISOString()
  };
}

export interface BookingOrderPersistenceAdapter {
  getDoc: <T>(collection: string, docId: string, idToken: string) => Promise<T | null>;
  listCollection: <T>(collection: string, idToken: string) => Promise<T[]>;
  writeDoc: (collection: string, docId: string, payload: Record<string, any>, idToken: string) => Promise<void>;
}

const DEFAULT_PERSISTENCE: BookingOrderPersistenceAdapter = {
  getDoc: fetchFirestoreDoc,
  listCollection: listFirestoreCollection,
  writeDoc: writeFirestoreDoc
};

export type EmailDispatchAdapter = (params: {
  to: string;
  ccList: string[];
  subject: string;
  htmlBody: string;
  textBody?: string;
  attachments?: EmailAttachmentPayload[];
  clientWorkspaceToken?: string | null;
}) => Promise<{
  success: boolean;
  provider?: string;
  messageId?: string;
  simulated?: boolean;
  error?: string;
  statusCode?: number;
}>;

const DEFAULT_EMAIL_DISPATCHER: EmailDispatchAdapter = async (params) => {
  const tokenResult = await getServerAccessToken(params.clientWorkspaceToken || null);
  if (tokenResult.status === 'SIMULATED') {
    return {
      success: true,
      provider: 'TRANSACTIONAL_RELAY',
      messageId: `tx-bo-${Date.now()}`,
      simulated: true
    };
  }
  if (!tokenResult.token) {
    return {
      success: false,
      statusCode: tokenResult.status === 'CONFIG_ERROR' ? 400 : 401,
      error:
        tokenResult.error ||
        'Google Workspace Gmail authorization required to dispatch Supplier Booking Order email.'
    };
  }

  const sender = process.env.GOOGLE_WORKSPACE_EMAIL || 'Travel Operations <business@theunbound.in>';
  const mime = buildRfc2822MimeMessage({
    to: params.to,
    ccList: params.ccList,
    sender,
    subject: params.subject,
    htmlBody: params.htmlBody,
    textBody: params.textBody,
    attachments: params.attachments
  });
  const raw = Buffer.from(mime, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenResult.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(15000)
  });

  if (!sendRes.ok) {
    const errText = await sendRes.text().catch(() => '');
    return {
      success: false,
      statusCode: 502,
      error: `Gmail API rejected dispatch (${sendRes.status}): ${errText}`
    };
  }

  const sendData = (await sendRes.json()) as any;
  return {
    success: true,
    provider: 'GMAIL_API',
    messageId: sendData.id,
    simulated: false
  };
};

// ============================================================================
// ADMIN SUPPLIER BOOKING ORDERS EXPRESS ROUTER
// Strictly protected: Internal Admin / Operations only (B2B Agents & Buyers -> 403)
// ============================================================================

export function createAdminBookingOrderRouter(opts?: {
  customVerifier?: InternalCallerVerifier;
  persistence?: BookingOrderPersistenceAdapter;
  emailDispatcher?: EmailDispatchAdapter;
}): Router {
  const router = Router();
  const verifyCaller = opts?.customVerifier || verifyInternalOperationsCaller;
  const store = opts?.persistence || DEFAULT_PERSISTENCE;
  const emailDispatcher = opts?.emailDispatcher || DEFAULT_EMAIL_DISPATCHER;

  /**
   * GET /api/admin/booking-orders/:bookingId
   * Lists all Booking Orders associated with a booking.
   */
  router.get('/:bookingId', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (auth.ok === false) return res.status(auth.status).json({ error: auth.error });

    try {
      const bookingId = String(req.params.bookingId || '');
      if (!isValidDocumentId(bookingId)) {
        return res.status(400).json({ error: 'Valid bookingId is required.' });
      }
      const all = await store.listCollection<BookingOrder>('booking_orders', auth.caller.idToken);
      const matching = all
        .filter(o => o.bookingId === bookingId || o.bookingReference === bookingId)
        .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

      return res.json({ success: true, orders: matching });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch Booking Orders.' });
    }
  });

  /**
   * POST /api/admin/booking-orders
   * Creates or saves an edited Supplier Booking Order with diff-gated versioning (v1, v2...).
   * Never mutates booking prices or quotation records.
   */
  router.post('/', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (auth.ok === false) return res.status(auth.status).json({ error: auth.error });

    try {
      const { order, editReason, targetStatus } = req.body || {};
      if (!order || !isValidDocumentId(order.id) || !isValidDocumentId(order.bookingId)) {
        return res.status(400).json({ error: 'Valid Booking Order payload with id and bookingId is required.' });
      }
      if (!Array.isArray(order.items) || order.items.length === 0) {
        return res.status(400).json({ error: 'Booking Order must include at least one Service Item.' });
      }

      const [existingOrder, booking] = await Promise.all([
        store.getDoc<BookingOrder>('booking_orders', order.id, auth.caller.idToken),
        store.getDoc<Booking>('bookings', order.bookingId, auth.caller.idToken)
      ]);

      if (!booking) {
        return res.status(404).json({ error: 'Linked Booking not found.' });
      }

      const actorUser = callerAsUser(auth.caller);
      const result = saveBookingOrderVersion({
        existingOrder: existingOrder || null,
        candidateOrder: order as BookingOrder,
        actor: actorUser,
        editReason,
        targetStatus
      });

      if (!result.changed && existingOrder) {
        return res.json({
          success: true,
          changed: false,
          versionIncremented: false,
          order: existingOrder
        });
      }

      await store.writeDoc('booking_orders', result.order.id, result.order, auth.caller.idToken);

      // Update non-destructive back-reference IDs on booking & covered items
      const existingIds = new Set(booking.bookingOrderIds || []);
      if (result.order.status !== 'CANCELLED') {
        existingIds.add(result.order.id);
      }
      const itemSet = new Set(result.order.serviceItemIds || []);
      const updatedBooking: Booking = {
        ...booking,
        bookingOrderIds: Array.from(existingIds),
        items: (booking.items || []).map(it => {
          if (!itemSet.has(it.id)) return it;
          const itemOrders = new Set(it.bookingOrderIds || []);
          itemOrders.add(result.order.id);
          return { ...it, bookingOrderIds: Array.from(itemOrders) };
        }),
        updatedAt: new Date().toISOString()
      };
      await store.writeDoc('bookings', booking.id, updatedBooking, auth.caller.idToken);

      return res.status(existingOrder ? 200 : 201).json({
        success: true,
        changed: result.changed,
        versionIncremented: result.versionIncremented,
        changeSummary: result.changeSummary,
        order: result.order
      });
    } catch (err: any) {
      console.error('[BOOKING-ORDER-API] save failed:', err);
      return res.status(500).json({ error: err?.message || 'Failed to save Booking Order.' });
    }
  });

  /**
   * PATCH /api/admin/booking-orders/:orderId/status
   * Updates Booking Order status (CONFIRMED, AWAITING_CONFIRMATION, AMENDMENT_REQUIRED, CANCELLED, etc.)
   */
  router.patch('/:orderId/status', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (auth.ok === false) return res.status(auth.status).json({ error: auth.error });

    try {
      const orderId = String(req.params.orderId || '');
      const { status, reason, supplierConfirmationRef } = req.body || {};
      if (!isValidDocumentId(orderId)) {
        return res.status(400).json({ error: 'Valid orderId is required.' });
      }
      const validStatuses: BookingOrderStatus[] = [
        'DRAFT',
        'GENERATED',
        'SENT_TO_SUPPLIER',
        'AWAITING_CONFIRMATION',
        'CONFIRMED',
        'AMENDMENT_REQUIRED',
        'SUPERSEDED',
        'CANCELLED'
      ];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: 'Valid Booking Order status is required.' });
      }

      const existing = await store.getDoc<BookingOrder>('booking_orders', orderId, auth.caller.idToken);
      if (!existing) {
        return res.status(404).json({ error: 'Booking Order not found.' });
      }

      const updated = updateBookingOrderStatus(existing, status, callerAsUser(auth.caller), {
        reason,
        supplierConfirmationRef
      });

      await store.writeDoc('booking_orders', updated.id, updated, auth.caller.idToken);
      return res.json({ success: true, order: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update Booking Order status.' });
    }
  });

  /**
   * POST /api/admin/booking-orders/:orderId/documents
   * Appends PDF/XLSX generated document metadata (filename, version, storage path, URL).
   */
  router.post('/:orderId/documents', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (auth.ok === false) return res.status(auth.status).json({ error: auth.error });

    try {
      const orderId = String(req.params.orderId || '');
      const { artifact } = req.body || {};
      if (!isValidDocumentId(orderId) || !artifact || !artifact.filename || !artifact.format) {
        return res.status(400).json({ error: 'Valid orderId and document artifact metadata are required.' });
      }

      const existing = await store.getDoc<BookingOrder>('booking_orders', orderId, auth.caller.idToken);
      if (!existing) {
        return res.status(404).json({ error: 'Booking Order not found.' });
      }

      const cleanArtifact: BookingOrderDocumentArtifact = {
        ...artifact,
        id: artifact.id || `bodoc-${Date.now()}`,
        generatedBy: auth.caller.uid,
        generatedByName: auth.caller.name,
        generatedAt: artifact.generatedAt || new Date().toISOString()
      };

      const updated: BookingOrder = {
        ...existing,
        documents: [cleanArtifact, ...(existing.documents || [])],
        updatedBy: auth.caller.uid,
        updatedByName: auth.caller.name,
        updatedAt: new Date().toISOString()
      };

      await store.writeDoc('booking_orders', updated.id, updated, auth.caller.idToken);
      return res.json({ success: true, order: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to record Booking Order document.' });
    }
  });

  /**
   * POST /api/admin/booking-orders/:orderId/email-dispatch
   * Sends Supplier Booking Order email with optional PDF & XLSX binary attachments.
   * Transitions status to SENT_TO_SUPPLIER strictly ONLY on confirmed provider acceptance.
   */
  router.post('/:orderId/email-dispatch', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (auth.ok === false) return res.status(auth.status).json({ error: auth.error });

    try {
      const orderId = String(req.params.orderId || '');
      const {
        to,
        cc,
        subject,
        htmlBody,
        textBody,
        attachments,
        attachedFormats = [],
        idempotencyKey,
        clientWorkspaceToken
      } = req.body || {};

      if (!isValidDocumentId(orderId)) {
        return res.status(400).json({ error: 'Valid orderId is required.' });
      }
      const cleanTo = String(to || '').trim();
      if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
        return res.status(400).json({ error: 'Valid supplier recipient email address is required.' });
      }
      if (!String(subject || '').trim() || !String(htmlBody || '').trim()) {
        return res.status(400).json({ error: 'Email subject and HTML body are required.' });
      }

      const existing = await store.getDoc<BookingOrder>('booking_orders', orderId, auth.caller.idToken);
      if (!existing) {
        return res.status(404).json({ error: 'Booking Order not found.' });
      }

      const ccList: string[] = Array.isArray(cc)
        ? cc.map((c: any) => String(c).trim()).filter(c => c.includes('@'))
        : typeof cc === 'string' && cc.trim()
        ? cc.split(',').map(c => c.trim()).filter(c => c.includes('@'))
        : [];

      const validAttachments: EmailAttachmentPayload[] = Array.isArray(attachments)
        ? attachments.filter((a: any) => a && a.filename && a.contentBase64)
        : [];

      const dispatchResult = await emailDispatcher({
        to: cleanTo,
        ccList,
        subject: String(subject).trim(),
        htmlBody: String(htmlBody),
        textBody: textBody ? String(textBody) : undefined,
        attachments: validAttachments,
        clientWorkspaceToken
      });

      const updatedOrder = recordBookingOrderEmailOutcome({
        order: existing,
        recipientEmail: cleanTo,
        ccEmails: ccList,
        subject: String(subject).trim(),
        attachedFormats,
        actor: callerAsUser(auth.caller),
        success: dispatchResult.success,
        provider: dispatchResult.provider,
        messageId: dispatchResult.messageId,
        error: dispatchResult.error,
        idempotencyKey
      });

      await store.writeDoc('booking_orders', updatedOrder.id, updatedOrder, auth.caller.idToken);

      if (!dispatchResult.success) {
        return res.status(dispatchResult.statusCode || 502).json({
          success: false,
          error: dispatchResult.error || 'Email delivery failed.',
          order: updatedOrder
        });
      }

      return res.json({
        success: true,
        provider: dispatchResult.provider,
        messageId: dispatchResult.messageId,
        simulated: Boolean(dispatchResult.simulated),
        order: updatedOrder
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to dispatch Booking Order email.' });
    }
  });

  return router;
}
