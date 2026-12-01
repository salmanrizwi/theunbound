import { Router, Request, Response } from 'express';
import {
  CartAddedByRole,
  QuarantinedLegacyCartItem,
  QuoteItem,
  UserCartItemDocument
} from '../src/types';
import {
  buildUserCartItemDocument,
  isValidCartDocumentId,
  sanitizeCartItemId,
  USER_CART_SCHEMA_VERSION
} from '../src/services/userCartService';
import { fromFirestoreDocument, toFirestoreFields } from './marginGovernanceService';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  getServerFirestoreDatabasePath,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';

function getFirestoreBaseUrl(): string {
  return getServerFirestoreBaseUrl();
}

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

// ============================================================================
// VERIFIED CALLER IDENTITY & STRICT AUTHORISATION
// ============================================================================

export interface VerifiedCartCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  userType: string;
  approvalStatus: string;
  agencyId: string | null;
  isAuthorisedCartAdmin: boolean;
  userDoc: Record<string, any> | null;
  idToken: string;
}

export type CartCallerVerifier = (
  req: Request
) => Promise<
  { ok: true; caller: VerifiedCartCaller } | { ok: false; status: number; error: string }
>;

export function computeIsAuthorisedCartAdmin(params: {
  email: string;
  role: string;
  userType?: string;
  approvalStatus: string;
  userDoc?: Record<string, any> | null;
}): boolean {
  const normalizedEmail = params.email.trim().toLowerCase();
  if (MASTER_ADMIN_EMAILS.has(normalizedEmail)) return true;

  const role = String(params.role || '').toUpperCase();
  const userType = String(params.userType || role).toUpperCase();
  if (
    role === 'BUYER' ||
    userType === 'BUYER' ||
    role === 'B2B_AGENT' ||
    role === 'AGENT' ||
    role === 'AGENCY_OWNER' ||
    role === 'VIEWER' ||
    role === 'PUBLIC'
  ) {
    return false;
  }

  if (params.approvalStatus !== 'APPROVED') return false;
  if (role === 'SUPER_ADMIN') return true;

  const perms = params.userDoc?.permissions;
  if (perms && perms.canAccessCMS === false) return false;

  if (role === 'ADMIN') {
    if (perms?.canManageAgentCarts === false) return false;
    if (perms?.cmsFinance?.enabled === false && perms?.canManageAgentCarts !== true) return false;
    if (perms?.cmsFinance?.accountManagement === false && perms?.canManageAgentCarts !== true) return false;
    return true;
  }

  if (role === 'TEAM_MEMBER' || role === 'DMC_STAFF') {
    return perms?.canManageAgentCarts === true;
  }

  return false;
}

export async function verifyAuthenticatedCartCaller(
  req: Request
): Promise<
  { ok: true; caller: VerifiedCartCaller } | { ok: false; status: number; error: string }
> {
  const bearer = extractBearerToken(req);
  if (!bearer.ok) {
    return bearer;
  }
  const idToken = bearer.idToken;

  const verified = await verifyServerFirebaseIdToken(idToken);
  if (!verified.ok) {
    return verified;
  }
  const { uid, email, displayName } = verified.token;

  if (!isValidCartDocumentId(uid)) {
    return { ok: false, status: 401, error: 'Invalid authenticated user identifier.' };
  }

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
    // Optional for newly provisioned master admin accounts
  }

  const role = String(
    userDoc?.role || (MASTER_ADMIN_EMAILS.has(email) ? 'ADMIN' : 'B2B_AGENT')
  ).toUpperCase();
  const userType = String(userDoc?.userType || role).toUpperCase();
  const approvalStatus = String(userDoc?.approvalStatus || 'APPROVED').toUpperCase();

  if (role === 'BUYER' || userType === 'BUYER') {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: B2B cart access is restricted to approved B2B Agents and authorised Administrators.'
    };
  }

  const isAdmin = computeIsAuthorisedCartAdmin({
    email,
    role,
    userType,
    approvalStatus,
    userDoc
  });
  if (!isAdmin && approvalStatus !== 'APPROVED') {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: User account must be APPROVED to access the B2B cart.'
    };
  }

  const rawAgency = userDoc?.companyId || userDoc?.agencyId || null;
  const agencyId =
    typeof rawAgency === 'string' && rawAgency.trim().length > 0
      ? rawAgency.trim().slice(0, 128)
      : null;

  return {
    ok: true,
    caller: {
      uid,
      email: email || String(userDoc?.email || '').trim().toLowerCase(),
      name: String(userDoc?.name || userDoc?.displayName || displayName || email || 'User').slice(0, 160),
      role,
      userType,
      approvalStatus,
      agencyId,
      isAuthorisedCartAdmin: isAdmin,
      userDoc,
      idToken
    }
  };
}

// ============================================================================
// STORE ADAPTER (PRODUCTION FIRESTORE REST + IN-MEMORY TESTABLE ADAPTER)
// ============================================================================

export interface UserCartApiStoreAdapter {
  getUserProfile(uid: string, token: string): Promise<Record<string, any> | null>;
  listUserCart(ownerUid: string, token: string): Promise<UserCartItemDocument[]>;
  getUserCartItem(
    ownerUid: string,
    cartItemId: string,
    token: string
  ): Promise<UserCartItemDocument | null>;
  saveUserCartItem(
    ownerUid: string,
    docData: UserCartItemDocument,
    token: string,
    createOnly?: boolean
  ): Promise<void>;
  deleteUserCartItem(ownerUid: string, cartItemId: string, token: string): Promise<void>;
  clearUserCart(ownerUid: string, token: string): Promise<number>;
  listQuarantinedItems(token: string): Promise<QuarantinedLegacyCartItem[]>;
  getQuarantinedItem(recordId: string, token: string): Promise<QuarantinedLegacyCartItem | null>;
  saveQuarantinedItem(record: QuarantinedLegacyCartItem, token: string): Promise<void>;
  saveAuditLog(log: Record<string, any>, token: string): Promise<void>;
}

async function fsGetPath(docPath: string, token: string): Promise<Record<string, any> | null> {
  const url = `${getFirestoreBaseUrl()}/${docPath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(6000)
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(`Firestore get failed (${res.status}): ${errText}`);
    err.status = res.status;
    throw err;
  }
  return fromFirestoreDocument(await res.json());
}

interface ListedFirestoreDoc {
  name: string;
  data: Record<string, any>;
}

async function fsListAllDocs(
  collectionPath: string,
  token: string,
  pageSize = 300
): Promise<ListedFirestoreDoc[]> {
  const results: ListedFirestoreDoc[] = [];
  let pageToken = '';
  const safePageSize = Math.min(Math.max(1, pageSize), 1000);

  for (let page = 0; page < 50; page++) {
    const queryParams = new URLSearchParams({ pageSize: String(safePageSize) });
    if (pageToken) {
      queryParams.set('pageToken', pageToken);
    }
    const url = `${getFirestoreBaseUrl()}/${collectionPath}?${queryParams.toString()}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000)
    });
    if (res.status === 404) return results;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err: any = new Error(`Firestore list failed (${res.status}): ${errText}`);
      err.status = res.status;
      throw err;
    }
    const json = (await res.json()) as any;
    const docs = Array.isArray(json.documents) ? json.documents : [];
    for (const d of docs) {
      const data = fromFirestoreDocument(d);
      if (data) {
        results.push({
          name: String(d?.name || ''),
          data
        });
      }
    }
    if (!json.nextPageToken) break;
    pageToken = String(json.nextPageToken);
  }

  return results;
}

async function fsListPath(
  collectionPath: string,
  token: string,
  maxDocs = 500
): Promise<Record<string, any>[]> {
  const docs = await fsListAllDocs(collectionPath, token, maxDocs);
  return docs.map((d) => d.data);
}

/**
 * Queries `users/{ownerUid}/cart` using Firestore REST `:runQuery` with an explicit
 * `ownerUid == ownerUid` field filter so Pillar-8 `allow list` rules
 * (`resource.data.ownerUid == request.auth.uid`) succeed for B2B Agents as well as Admins.
 */
export async function fsQueryUserCart(
  ownerUid: string,
  token: string,
  limit = 500
): Promise<ListedFirestoreDoc[]> {
  const url = `${getFirestoreBaseUrl()}/users/${encodeURIComponent(ownerUid)}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'cart' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'ownerUid' },
            op: 'EQUAL',
            value: { stringValue: ownerUid }
          }
        },
        limit
      }
    }),
    signal: AbortSignal.timeout(10000)
  });

  if (res.status === 404) return [];
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(`Firestore runQuery failed (${res.status}): ${errText}`);
    err.status = res.status;
    throw err;
  }

  const rows = (await res.json()) as any[];
  if (!Array.isArray(rows)) return [];

  const results: ListedFirestoreDoc[] = [];
  for (const row of rows) {
    const doc = row?.document;
    if (!doc) continue;
    const data = fromFirestoreDocument(doc);
    if (data) {
      results.push({
        name: String(doc.name || ''),
        data
      });
    }
  }
  return results;
}

async function fsWritePath(
  docPath: string,
  data: Record<string, any>,
  token: string,
  createOnly = false
): Promise<void> {
  const cleanPayload = JSON.parse(JSON.stringify(data));
  const query = createOnly ? '?currentDocument.exists=false' : '';
  const url = `${getFirestoreBaseUrl()}/${docPath}${query}`;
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
    const err: any = new Error(`Firestore write failed (${res.status}): ${errText}`);
    err.status = res.status;
    throw err;
  }
}

async function fsDeletePath(docPath: string, token: string): Promise<void> {
  const url = `${getFirestoreBaseUrl()}/${docPath}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(6000)
  });
  if (res.status === 404) return;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(`Firestore delete failed (${res.status}): ${errText}`);
    err.status = res.status;
    throw err;
  }
}

const FIRESTORE_BATCH_DELETE_CHUNK_SIZE = 450;

async function fsCommitBatchDeletes(docNames: string[], token: string): Promise<number> {
  if (!docNames || docNames.length === 0) return 0;
  let deleted = 0;
  const commitUrl = `${getFirestoreBaseUrl()}:commit`;

  for (let i = 0; i < docNames.length; i += FIRESTORE_BATCH_DELETE_CHUNK_SIZE) {
    const chunk = docNames.slice(i, i + FIRESTORE_BATCH_DELETE_CHUNK_SIZE);
    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        writes: chunk.map((docName) => ({ delete: docName }))
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err: any = new Error(`Firestore batch delete commit failed (${res.status}): ${errText}`);
      err.status = res.status;
      throw err;
    }
    deleted += chunk.length;
  }

  return deleted;
}

export class FirestoreUserCartApiStore implements UserCartApiStoreAdapter {
  async getUserProfile(uid: string, token: string): Promise<Record<string, any> | null> {
    return fsGetPath(`users/${encodeURIComponent(uid)}`, token);
  }

  async listUserCart(ownerUid: string, token: string): Promise<UserCartItemDocument[]> {
    const docs = await fsQueryUserCart(ownerUid, token, 500);
    return (docs.map((d) => d.data) as UserCartItemDocument[])
      .filter((d) => d && d.ownerUid === ownerUid && d.status === 'ACTIVE')
      .sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
  }

  async getUserCartItem(
    ownerUid: string,
    cartItemId: string,
    token: string
  ): Promise<UserCartItemDocument | null> {
    const doc = await fsGetPath(
      `users/${encodeURIComponent(ownerUid)}/cart/${encodeURIComponent(cartItemId)}`,
      token
    );
    if (!doc) return null;
    if (doc.ownerUid !== ownerUid) return null;
    return doc as UserCartItemDocument;
  }

  async saveUserCartItem(
    ownerUid: string,
    docData: UserCartItemDocument,
    token: string,
    createOnly = false
  ): Promise<void> {
    await fsWritePath(
      `users/${encodeURIComponent(ownerUid)}/cart/${encodeURIComponent(docData.cartItemId)}`,
      docData as any,
      token,
      createOnly
    );
  }

  async deleteUserCartItem(ownerUid: string, cartItemId: string, token: string): Promise<void> {
    const docPath = `users/${encodeURIComponent(ownerUid)}/cart/${encodeURIComponent(cartItemId)}`;
    const existing = await fsGetPath(docPath, token);
    if (existing && existing.ownerUid && existing.ownerUid !== ownerUid) {
      const err: any = new Error('Forbidden: Cannot delete cart item owned by another user.');
      err.status = 403;
      throw err;
    }
    await fsDeletePath(docPath, token);
  }

  async clearUserCart(ownerUid: string, token: string): Promise<number> {
    const collectionPath = `users/${encodeURIComponent(ownerUid)}/cart`;
    const dbRootPath = getServerFirestoreDatabasePath();
    let totalDeleted = 0;

    // Loop chunked queries + batch deletes until zero owner-matched documents remain
    for (let iteration = 0; iteration < 50; iteration++) {
      const docs = await fsQueryUserCart(ownerUid, token, FIRESTORE_BATCH_DELETE_CHUNK_SIZE);
      const docNamesToDelete = docs
        .filter(({ data }) => !data?.ownerUid || data.ownerUid === ownerUid)
        .map(({ name, data }) => {
          if (name) return name;
          const id = sanitizeCartItemId(String(data?.cartItemId || ''));
          return `${dbRootPath}/${collectionPath}/${encodeURIComponent(id)}`;
        })
        .filter(Boolean);

      if (docNamesToDelete.length === 0) break;

      try {
        const deletedChunk = await fsCommitBatchDeletes(docNamesToDelete, token);
        totalDeleted += deletedChunk;
      } catch (err: any) {
        if (err && typeof err === 'object') {
          err.partialDeletedCount = totalDeleted;
        }
        throw err;
      }

      if (docs.length < FIRESTORE_BATCH_DELETE_CHUNK_SIZE) {
        // Verify one final pass only if we deleted a full chunk; short chunk means done
        break;
      }
    }

    return totalDeleted;
  }

  async listQuarantinedItems(token: string): Promise<QuarantinedLegacyCartItem[]> {
    const docs = await fsListPath('quarantined_legacy_cart_items', token);
    return (docs as QuarantinedLegacyCartItem[]).sort((a, b) =>
      String(b.discoveredAt || '').localeCompare(String(a.discoveredAt || ''))
    );
  }

  async getQuarantinedItem(
    recordId: string,
    token: string
  ): Promise<QuarantinedLegacyCartItem | null> {
    const doc = await fsGetPath(`quarantined_legacy_cart_items/${encodeURIComponent(recordId)}`, token);
    return doc ? (doc as QuarantinedLegacyCartItem) : null;
  }

  async saveQuarantinedItem(record: QuarantinedLegacyCartItem, token: string): Promise<void> {
    await fsWritePath(
      `quarantined_legacy_cart_items/${encodeURIComponent(record.id)}`,
      record as any,
      token,
      false
    );
  }

  async saveAuditLog(log: Record<string, any>, token: string): Promise<void> {
    const id = sanitizeCartItemId(String(log.id || `audit_cart_${Date.now()}`));
    await fsWritePath(`audit_logs/${encodeURIComponent(id)}`, { ...log, id }, token, true);
  }
}

export class InMemoryUserCartApiStore implements UserCartApiStoreAdapter {
  public users = new Map<string, Record<string, any>>();
  public carts = new Map<string, Map<string, UserCartItemDocument>>();
  public quarantine = new Map<string, QuarantinedLegacyCartItem>();
  public auditLogs: Record<string, any>[] = [];

  private ensureBucket(uid: string): Map<string, UserCartItemDocument> {
    if (!this.carts.has(uid)) {
      this.carts.set(uid, new Map());
    }
    return this.carts.get(uid)!;
  }

  async getUserProfile(uid: string): Promise<Record<string, any> | null> {
    const u = this.users.get(uid);
    return u ? JSON.parse(JSON.stringify(u)) : null;
  }

  async listUserCart(ownerUid: string): Promise<UserCartItemDocument[]> {
    const bucket = this.ensureBucket(ownerUid);
    return Array.from(bucket.values())
      .filter((d) => d.ownerUid === ownerUid && d.status === 'ACTIVE')
      .map((d) => JSON.parse(JSON.stringify(d)))
      .sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)));
  }

  async getUserCartItem(ownerUid: string, cartItemId: string): Promise<UserCartItemDocument | null> {
    const doc = this.ensureBucket(ownerUid).get(cartItemId);
    if (!doc || doc.ownerUid !== ownerUid) return null;
    return JSON.parse(JSON.stringify(doc));
  }

  async saveUserCartItem(
    ownerUid: string,
    docData: UserCartItemDocument,
    _token: string,
    createOnly = false
  ): Promise<void> {
    const bucket = this.ensureBucket(ownerUid);
    if (createOnly && bucket.has(docData.cartItemId)) {
      const err: any = new Error('Cart item already exists.');
      err.status = 409;
      throw err;
    }
    bucket.set(docData.cartItemId, JSON.parse(JSON.stringify(docData)));
  }

  async deleteUserCartItem(ownerUid: string, cartItemId: string): Promise<void> {
    const bucket = this.ensureBucket(ownerUid);
    const existing = bucket.get(cartItemId);
    if (existing && existing.ownerUid !== ownerUid) {
      const err: any = new Error('Forbidden: Cannot delete cart item owned by another user.');
      err.status = 403;
      throw err;
    }
    bucket.delete(cartItemId);
  }

  async clearUserCart(ownerUid: string): Promise<number> {
    const bucket = this.ensureBucket(ownerUid);
    const count = bucket.size;
    bucket.clear();
    return count;
  }

  async listQuarantinedItems(): Promise<QuarantinedLegacyCartItem[]> {
    return Array.from(this.quarantine.values())
      .map((r) => JSON.parse(JSON.stringify(r)))
      .sort((a, b) => String(b.discoveredAt).localeCompare(String(a.discoveredAt)));
  }

  async getQuarantinedItem(recordId: string): Promise<QuarantinedLegacyCartItem | null> {
    const r = this.quarantine.get(recordId);
    return r ? JSON.parse(JSON.stringify(r)) : null;
  }

  async saveQuarantinedItem(record: QuarantinedLegacyCartItem): Promise<void> {
    this.quarantine.set(record.id, JSON.parse(JSON.stringify(record)));
  }

  async saveAuditLog(log: Record<string, any>): Promise<void> {
    this.auditLogs.push(JSON.parse(JSON.stringify(log)));
  }
}

// ============================================================================
// VALIDATION HELPERS
// ============================================================================

const IMMUTABLE_CART_FIELDS = ['ownerUid', 'addedByUid', 'addedByRole', 'addedAt', 'cartItemId'] as const;

function parseQuoteItemFromRequestBody(body: any): QuoteItem | null {
  if (!body || typeof body !== 'object') return null;
  const candidate =
    body.itemPayload && typeof body.itemPayload === 'object'
      ? body.itemPayload
      : body.quoteItem && typeof body.quoteItem === 'object'
      ? body.quoteItem
      : body;

  if (!candidate || typeof candidate !== 'object') return null;
  if (!candidate.product || typeof candidate.product !== 'object') return null;

  const prod = candidate.product;
  if (!prod.id && !candidate.productId) return null;

  return candidate as QuoteItem;
}

function mapStoreErrorStatus(err: any): number {
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600) {
    return err.status;
  }
  const msg = String(err?.message || '');
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('401')) return 401;
  if (msg.includes('404')) return 404;
  return 500;
}

// ============================================================================
// ROUTER 1: AUTHENTICATED USER OWN-CART API (/api/cart)
// ============================================================================

export function createUserCartRouter(options?: {
  store?: UserCartApiStoreAdapter;
  verifyCaller?: CartCallerVerifier;
}): Router {
  const router = Router();
  const store = options?.store || new FirestoreUserCartApiStore();
  const verifyCaller = options?.verifyCaller || verifyAuthenticatedCartCaller;
  const lastClearedAtByUid = new Map<string, string>();
  const revisionByUid = new Map<string, number>();
  const activeClearByUid = new Map<
    string,
    Promise<{ removedCount: number; clearedAt: string; revision: number }>
  >();

  const bumpRevision = (uid: string): number => {
    const next = (revisionByUid.get(uid) || 0) + 1;
    revisionByUid.set(uid, next);
    return next;
  };

  // GET /api/cart — Strictly loads authenticated caller's own UID cart ONLY.
  // Explicitly ignores/rejects cross-user ownerUid/agencyId override attempts.
  router.get('/', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const { caller } = auth;

    // Security check: reject explicit IDOR query attempts targeting another user
    const requestedOwnerUid =
      typeof req.query.ownerUid === 'string' ? req.query.ownerUid.trim() : '';
    const requestedUserId =
      typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    if (
      (requestedOwnerUid && requestedOwnerUid !== caller.uid) ||
      (requestedUserId && requestedUserId !== caller.uid)
    ) {
      return res.status(403).json({
        error: 'Forbidden: Cross-user cart access is prohibited. Users may only access their own cart.'
      });
    }

    try {
      const items = await store.listUserCart(caller.uid, caller.idToken);
      return res.status(200).json({
        ownerUid: caller.uid,
        schemaVersion: USER_CART_SCHEMA_VERSION,
        count: items.length,
        items,
        lastClearedAt: lastClearedAtByUid.get(caller.uid) || null,
        revision: revisionByUid.get(caller.uid) || 0
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to load authenticated user cart.'
      });
    }
  });

  // POST /api/cart/items — Add/upsert an item strictly into caller's own UID cart.
  router.post('/items', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const { caller } = auth;
    if (activeClearByUid.has(caller.uid)) {
      return res.status(409).json({
        error: 'Cart clear is currently in progress. Please wait for clearing to finish before adding items.'
      });
    }
    const body = req.body || {};

    // Reject cross-user ownership spoofing immediately with 403
    if (body.ownerUid !== undefined && String(body.ownerUid).trim() !== caller.uid) {
      return res.status(403).json({
        error: 'Forbidden: Cannot add a cart item with an ownerUid different from the authenticated user.'
      });
    }
    if (body.addedByUid !== undefined && String(body.addedByUid).trim() !== caller.uid) {
      return res.status(403).json({
        error: 'Forbidden: addedByUid must match the authenticated user.'
      });
    }
    if (
      body.addedByRole !== undefined &&
      String(body.addedByRole).trim().toUpperCase() !== 'B2B_AGENT'
    ) {
      return res.status(403).json({
        error: 'Forbidden: Self-added cart items must record addedByRole as B2B_AGENT. Use the Admin endpoint for on-behalf-of additions.'
      });
    }

    const quoteItem = parseQuoteItemFromRequestBody(body);
    if (!quoteItem) {
      return res.status(400).json({
        error: 'Invalid cart item payload: a valid product object and productId are required.'
      });
    }

    // Also guard against nested ownerUid mismatch inside itemPayload
    if (quoteItem.ownerUid && quoteItem.ownerUid !== caller.uid) {
      return res.status(403).json({
        error: 'Forbidden: Nested itemPayload.ownerUid does not match authenticated user.'
      });
    }

    try {
      const targetId = sanitizeCartItemId(body.cartItemId || quoteItem.id);
      const existing = await store.getUserCartItem(caller.uid, targetId, caller.idToken);

      const docData = buildUserCartItemDocument({
        ownerUid: caller.uid,
        agencyId: caller.agencyId,
        quoteItem: { ...quoteItem, id: targetId },
        addedByUid: caller.uid,
        addedByRole: 'B2B_AGENT',
        addedByName: caller.name,
        addedByEmail: caller.email,
        existingDoc: existing
      });

      await store.saveUserCartItem(caller.uid, docData, caller.idToken, false);
      return res.status(existing ? 200 : 201).json({
        ownerUid: caller.uid,
        item: docData
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to save cart item.'
      });
    }
  });

  // PATCH /api/cart/items/:cartItemId — Update mutable fields on caller's own cart item.
  router.patch('/items/:cartItemId', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const { caller } = auth;
    if (activeClearByUid.has(caller.uid)) {
      return res.status(409).json({
        error: 'Cart clear is currently in progress. Please wait for clearing to finish before updating items.'
      });
    }
    const cartItemId = String(req.params.cartItemId || '').trim();
    if (!isValidCartDocumentId(cartItemId)) {
      return res.status(400).json({ error: 'Invalid cartItemId parameter.' });
    }

    const body = req.body || {};

    try {
      const existing = await store.getUserCartItem(caller.uid, cartItemId, caller.idToken);
      if (!existing) {
        return res.status(404).json({
          error: 'Cart item not found in the authenticated user cart.'
        });
      }

      // Enforce immutability of ownership & provenance fields
      for (const field of IMMUTABLE_CART_FIELDS) {
        if (body[field] !== undefined && body[field] !== (existing as any)[field]) {
          return res.status(403).json({
            error: `Forbidden: Field "${field}" is immutable on cart items and cannot be modified.`
          });
        }
      }
      if (body.itemPayload?.ownerUid && body.itemPayload.ownerUid !== existing.ownerUid) {
        return res.status(403).json({
          error: 'Forbidden: Cannot reassign cart item ownership.'
        });
      }

      const mergedQuoteItem: QuoteItem = {
        ...existing.itemPayload,
        ...(body.itemPayload && typeof body.itemPayload === 'object' ? body.itemPayload : {}),
        ...(body.pax || body.passengerConfig
          ? { pax: { ...existing.itemPayload.pax, ...(body.pax || body.passengerConfig) } }
          : {}),
        ...(typeof body.selectedServiceDate === 'string'
          ? { travelDate: body.selectedServiceDate }
          : {}),
        ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
        id: existing.cartItemId
      };

      const updatedDoc = buildUserCartItemDocument({
        ownerUid: caller.uid,
        agencyId: existing.agencyId ?? caller.agencyId,
        quoteItem: mergedQuoteItem,
        addedByUid: existing.addedByUid,
        addedByRole: existing.addedByRole,
        addedByName: existing.addedByName,
        addedByEmail: existing.addedByEmail,
        adminNote: existing.adminNote,
        existingDoc: existing
      });

      if (typeof body.quantity === 'number' && Number.isFinite(body.quantity) && body.quantity >= 1) {
        updatedDoc.quantity = Math.floor(body.quantity);
      }

      await store.saveUserCartItem(caller.uid, updatedDoc, caller.idToken, false);
      return res.status(200).json({
        ownerUid: caller.uid,
        item: updatedDoc
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to update cart item.'
      });
    }
  });

  // DELETE /api/cart/items/:cartItemId — Remove an item strictly from caller's own cart.
  router.delete('/items/:cartItemId', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const { caller } = auth;
    const cartItemId = String(req.params.cartItemId || '').trim();
    if (!isValidCartDocumentId(cartItemId)) {
      return res.status(400).json({ error: 'Invalid cartItemId parameter.' });
    }

    try {
      await store.deleteUserCartItem(caller.uid, cartItemId, caller.idToken);
      const deletedAt = new Date().toISOString();
      const revision = bumpRevision(caller.uid);
      return res.status(200).json({
        deleted: true,
        ownerUid: caller.uid,
        cartItemId,
        deletedAt,
        revision
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to delete cart item.'
      });
    }
  });

  // DELETE /api/cart — Clear strictly the authenticated caller's own cart ONLY.
  router.delete('/', async (req: Request, res: Response) => {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const { caller } = auth;

    try {
      let clearPromise = activeClearByUid.get(caller.uid);
      if (!clearPromise) {
        clearPromise = (async () => {
          const removedCount = await store.clearUserCart(caller.uid, caller.idToken);
          const clearedAt = new Date().toISOString();
          lastClearedAtByUid.set(caller.uid, clearedAt);
          const revision = bumpRevision(caller.uid);
          return { removedCount, clearedAt, revision };
        })();
        activeClearByUid.set(caller.uid, clearPromise);
      }

      const result = await clearPromise;
      return res.status(200).json({
        cleared: true,
        ownerUid: caller.uid,
        removedCount: result.removedCount,
        clearedAt: result.clearedAt,
        revision: result.revision
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to clear user cart.'
      });
    } finally {
      activeClearByUid.delete(caller.uid);
    }
  });

  return router;
}

// ============================================================================
// ROUTER 2: AUTHORISED ADMIN AGENT-CART & QUARANTINE API (/api/admin)
// ============================================================================

export function createAdminUserCartRouter(options?: {
  store?: UserCartApiStoreAdapter;
  verifyCaller?: CartCallerVerifier;
}): Router {
  const router = Router();
  const store = options?.store || new FirestoreUserCartApiStore();
  const verifyCaller = options?.verifyCaller || verifyAuthenticatedCartCaller;

  async function requireAuthorisedAdmin(
    req: Request,
    res: Response
  ): Promise<VerifiedCartCaller | null> {
    const auth = await verifyCaller(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return null;
    }
    if (!auth.caller.isAuthorisedCartAdmin) {
      res.status(403).json({
        error: 'Forbidden: Only authorised CMS Administrators (ADMIN / SUPER_ADMIN) may manage agent carts or review quarantined cart items.'
      });
      return null;
    }
    return auth.caller;
  }

  // GET /api/admin/agents/:targetUid/cart — Inspect a specific target agent's isolated cart
  router.get('/agents/:targetUid/cart', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const targetUid = String(req.params.targetUid || '').trim();
    if (!isValidCartDocumentId(targetUid)) {
      return res.status(400).json({ error: 'Invalid targetUid parameter.' });
    }

    try {
      const targetUser = await store.getUserProfile(targetUid, admin.idToken);
      if (!targetUser) {
        return res.status(404).json({ error: `Target agent UID "${targetUid}" does not exist.` });
      }
      const items = await store.listUserCart(targetUid, admin.idToken);
      return res.status(200).json({
        targetUid,
        targetName: targetUser.name || targetUser.displayName || targetUser.email || targetUid,
        agencyId: targetUser.companyId || targetUser.agencyId || null,
        count: items.length,
        items
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to load target agent cart.'
      });
    }
  });

  // POST /api/admin/agents/:targetUid/cart/items — Admin adds item explicitly to targetUid's cart
  router.post('/agents/:targetUid/cart/items', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const targetUid = String(req.params.targetUid || '').trim();
    if (!isValidCartDocumentId(targetUid)) {
      return res.status(400).json({
        error: 'Explicit target B2B Agent UID is required to add an item on behalf of an agent.'
      });
    }

    const body = req.body || {};
    const quoteItem = parseQuoteItemFromRequestBody(body);
    if (!quoteItem) {
      return res.status(400).json({
        error: 'Invalid cart item payload: a valid product object and productId are required.'
      });
    }

    try {
      const targetUser = await store.getUserProfile(targetUid, admin.idToken);
      if (!targetUser) {
        return res.status(404).json({ error: `Target agent UID "${targetUid}" was not found.` });
      }
      const targetRole = String(targetUser.role || targetUser.userType || '').toUpperCase();
      if (targetRole === 'BUYER') {
        return res.status(400).json({
          error: 'Invalid target user: Cart items cannot be assigned to BUYER accounts.'
        });
      }

      const targetAgencyId =
        typeof targetUser.companyId === 'string' && targetUser.companyId.trim()
          ? targetUser.companyId.trim()
          : typeof targetUser.agencyId === 'string' && targetUser.agencyId.trim()
          ? targetUser.agencyId.trim()
          : null;

      const cartItemId = sanitizeCartItemId(
        body.cartItemId || `admin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      );
      const adminNote =
        typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 1000) : '';

      const docData = buildUserCartItemDocument({
        ownerUid: targetUid,
        agencyId: targetAgencyId,
        quoteItem: { ...quoteItem, id: cartItemId },
        addedByUid: admin.uid,
        addedByRole: 'ADMIN' as CartAddedByRole,
        addedByName: admin.name,
        addedByEmail: admin.email,
        adminNote
      });

      await store.saveUserCartItem(targetUid, docData, admin.idToken, true);

      // Record immutable audit trail
      const auditId = sanitizeCartItemId(`audit_cart_admin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      await store.saveAuditLog(
        {
          id: auditId,
          userId: admin.uid,
          userName: admin.name,
          userEmail: admin.email,
          userRole: admin.role,
          action: 'ADMIN_ADDED_AGENT_CART_ITEM',
          module: 'B2B_CART',
          recordId: cartItemId,
          targetUid,
          targetEmail: targetUser.email || '',
          productId: docData.productId,
          productName: docData.productName,
          details: `Admin ${admin.name} (${admin.uid}) added "${docData.productName}" to agent ${targetUser.name || targetUid} (UID: ${targetUid}) cart. Note: ${adminNote || 'N/A'}`,
          timestamp: docData.addedAt
        },
        admin.idToken
      );

      return res.status(201).json({
        ownerUid: targetUid,
        addedByUid: admin.uid,
        addedByRole: 'ADMIN',
        item: docData
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to add item to target agent cart.'
      });
    }
  });

  // PATCH /api/admin/agents/:targetUid/cart/items/:cartItemId — Admin edits item config in target agent's cart
  router.patch('/agents/:targetUid/cart/items/:cartItemId', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const targetUid = String(req.params.targetUid || '').trim();
    const cartItemId = String(req.params.cartItemId || '').trim();
    if (!isValidCartDocumentId(targetUid) || !isValidCartDocumentId(cartItemId)) {
      return res.status(400).json({ error: 'Invalid targetUid or cartItemId parameter.' });
    }

    const body = req.body || {};
    if (body.ownerUid && body.ownerUid !== targetUid) {
      return res.status(403).json({
        error: 'Forbidden: ownerUid on an existing cart item is immutable and cannot be changed.'
      });
    }

    try {
      const targetUser = await store.getUserProfile(targetUid, admin.idToken);
      if (!targetUser) {
        return res.status(404).json({ error: `Target agent UID "${targetUid}" does not exist.` });
      }
      const existing = await store.getUserCartItem(targetUid, cartItemId, admin.idToken);
      if (!existing) {
        return res.status(404).json({ error: `Cart item "${cartItemId}" not found for target agent "${targetUid}".` });
      }
      if (existing.ownerUid !== targetUid) {
        return res.status(403).json({ error: 'Forbidden: Existing cart item ownerUid mismatch.' });
      }

      const incomingQuoteItem = parseQuoteItemFromRequestBody(body);
      const mergedQuoteItem: QuoteItem = {
        ...existing.itemPayload,
        ...(incomingQuoteItem || {}),
        ...(body.pax || body.passengerConfig
          ? { pax: { ...existing.itemPayload.pax, ...(body.pax || body.passengerConfig) } }
          : {}),
        ...(typeof body.selectedServiceDate === 'string'
          ? { travelDate: body.selectedServiceDate }
          : {}),
        ...(typeof body.serviceTime === 'string'
          ? { serviceTime: body.serviceTime }
          : {}),
        ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
        ...(body.selectedOptions && typeof body.selectedOptions === 'object'
          ? { selected_options: { ...(existing.itemPayload.selected_options || {}), ...body.selectedOptions } }
          : {}),
        id: existing.cartItemId
      };

      const adminNote =
        typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 1000) : existing.adminNote;

      const updatedDoc = buildUserCartItemDocument({
        ownerUid: targetUid,
        agencyId: existing.agencyId ?? targetUser.companyId ?? targetUser.agencyId ?? null,
        quoteItem: mergedQuoteItem,
        addedByUid: existing.addedByUid,
        addedByRole: existing.addedByRole,
        addedByName: existing.addedByName,
        addedByEmail: existing.addedByEmail,
        adminNote,
        existingDoc: existing
      });

      if (typeof body.quantity === 'number' && Number.isFinite(body.quantity) && body.quantity >= 1) {
        updatedDoc.quantity = Math.floor(body.quantity);
      }

      await store.saveUserCartItem(targetUid, updatedDoc, admin.idToken, false);

      const nowIso = updatedDoc.updatedAt;
      const auditId = sanitizeCartItemId(`audit_cart_upd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      await store.saveAuditLog(
        {
          id: auditId,
          userId: admin.uid,
          userName: admin.name,
          userEmail: admin.email,
          userRole: admin.role,
          action: 'ADMIN_UPDATED_AGENT_CART_ITEM',
          module: 'B2B_CART',
          recordId: cartItemId,
          targetUid,
          targetEmail: targetUser.email || '',
          productId: updatedDoc.productId,
          productName: updatedDoc.productName,
          before: {
            selectedServiceDate: existing.selectedServiceDate,
            quantity: existing.quantity,
            passengerConfig: existing.passengerConfig,
            selectedOptions: existing.selectedOptions
          },
          after: {
            selectedServiceDate: updatedDoc.selectedServiceDate,
            quantity: updatedDoc.quantity,
            passengerConfig: updatedDoc.passengerConfig,
            selectedOptions: updatedDoc.selectedOptions
          },
          details: `Admin ${admin.name} (${admin.uid}) updated "${updatedDoc.productName}" (${cartItemId}) in target agent UID ${targetUid} cart.`,
          timestamp: nowIso
        },
        admin.idToken
      );

      return res.status(200).json({
        ownerUid: targetUid,
        updatedByUid: admin.uid,
        item: updatedDoc
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to update target agent cart item.'
      });
    }
  });

  // DELETE /api/admin/agents/:targetUid/cart/items/:cartItemId — Admin removes item from target agent's cart
  router.delete('/agents/:targetUid/cart/items/:cartItemId', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const targetUid = String(req.params.targetUid || '').trim();
    const cartItemId = String(req.params.cartItemId || '').trim();
    if (!isValidCartDocumentId(targetUid) || !isValidCartDocumentId(cartItemId)) {
      return res.status(400).json({ error: 'Invalid targetUid or cartItemId parameter.' });
    }

    try {
      const beforeDoc = await store.getUserCartItem(targetUid, cartItemId, admin.idToken).catch(() => null);
      await store.deleteUserCartItem(targetUid, cartItemId, admin.idToken);
      const auditId = sanitizeCartItemId(`audit_cart_rm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      await store.saveAuditLog(
        {
          id: auditId,
          userId: admin.uid,
          userName: admin.name,
          userEmail: admin.email,
          userRole: admin.role,
          action: 'ADMIN_REMOVED_AGENT_CART_ITEM',
          module: 'B2B_CART',
          recordId: cartItemId,
          targetUid,
          productId: beforeDoc?.productId || null,
          productName: beforeDoc?.productName || null,
          before: beforeDoc
            ? {
                productId: beforeDoc.productId,
                productName: beforeDoc.productName,
                selectedServiceDate: beforeDoc.selectedServiceDate,
                passengerConfig: beforeDoc.passengerConfig
              }
            : null,
          after: null,
          details: `Admin ${admin.name} (${admin.uid}) removed cart item ${cartItemId} (${beforeDoc?.productName || 'Item'}) from target agent UID ${targetUid}.`,
          timestamp: new Date().toISOString()
        },
        admin.idToken
      );

      return res.status(200).json({
        deleted: true,
        targetUid,
        cartItemId
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to remove target agent cart item.'
      });
    }
  });

  // DELETE /api/admin/agents/:targetUid/cart — Admin clears strictly target agent's isolated cart
  router.delete('/agents/:targetUid/cart', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const targetUid = String(req.params.targetUid || '').trim();
    if (!isValidCartDocumentId(targetUid)) {
      return res.status(400).json({ error: 'Invalid targetUid parameter.' });
    }

    try {
      const targetUser = await store.getUserProfile(targetUid, admin.idToken);
      if (!targetUser) {
        return res.status(404).json({ error: `Target agent UID "${targetUid}" does not exist.` });
      }
      const beforeItems = await store.listUserCart(targetUid, admin.idToken);
      const removedCount = await store.clearUserCart(targetUid, admin.idToken);
      const clearedAt = new Date().toISOString();

      const auditId = sanitizeCartItemId(`audit_cart_clr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      await store.saveAuditLog(
        {
          id: auditId,
          userId: admin.uid,
          userName: admin.name,
          userEmail: admin.email,
          userRole: admin.role,
          action: 'ADMIN_CLEARED_AGENT_CART',
          module: 'B2B_CART',
          recordId: targetUid,
          targetUid,
          targetEmail: targetUser.email || '',
          before: {
            count: beforeItems.length,
            cartItemIds: beforeItems.map((i) => i.cartItemId)
          },
          after: { count: 0 },
          details: `Admin ${admin.name} (${admin.uid}) cleared ${removedCount} item(s) from target agent ${targetUser.name || targetUid} (UID: ${targetUid}) cart.`,
          timestamp: clearedAt
        },
        admin.idToken
      );

      return res.status(200).json({
        cleared: true,
        targetUid,
        removedCount,
        clearedAt
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to clear target agent cart.'
      });
    }
  });

  // GET /api/admin/cart/quarantine — List quarantined legacy shared cart records
  router.get('/cart/quarantine', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    try {
      const records = await store.listQuarantinedItems(admin.idToken);
      return res.status(200).json({
        count: records.length,
        records
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to load quarantined legacy cart records.'
      });
    }
  });

  // POST /api/admin/cart/quarantine/:recordId/assign — Assign quarantined item to an explicit target agent UID
  router.post('/cart/quarantine/:recordId/assign', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const recordId = String(req.params.recordId || '').trim();
    const targetUid = String(req.body?.targetUid || '').trim();
    const adminNote =
      typeof req.body?.adminNote === 'string' ? req.body.adminNote.trim().slice(0, 1000) : '';

    if (!isValidCartDocumentId(recordId) || !isValidCartDocumentId(targetUid)) {
      return res.status(400).json({ error: 'Valid recordId and targetUid are required.' });
    }

    try {
      const record = await store.getQuarantinedItem(recordId, admin.idToken);
      if (!record) {
        return res.status(404).json({ error: `Quarantined record "${recordId}" not found.` });
      }
      if (record.status !== 'QUARANTINED') {
        return res.status(409).json({
          error: `Quarantined record "${recordId}" has already been processed (${record.status}).`
        });
      }

      const targetUser = await store.getUserProfile(targetUid, admin.idToken);
      if (!targetUser) {
        return res.status(404).json({ error: `Target agent UID "${targetUid}" not found.` });
      }

      const cartItemId = sanitizeCartItemId(`qassign_${recordId}_${Date.now()}`);
      const docData = buildUserCartItemDocument({
        ownerUid: targetUid,
        agencyId: targetUser.companyId || targetUser.agencyId || null,
        quoteItem: { ...(record.rawItemPayload as QuoteItem), id: cartItemId },
        addedByUid: admin.uid,
        addedByRole: 'ADMIN',
        addedByName: admin.name,
        addedByEmail: admin.email,
        adminNote: adminNote || `Assigned from quarantined legacy record ${recordId}`
      });

      await store.saveUserCartItem(targetUid, docData, admin.idToken, true);

      const updatedRecord: QuarantinedLegacyCartItem = {
        ...record,
        status: 'ASSIGNED',
        assignedToUid: targetUid,
        assignedToName: String(targetUser.name || targetUser.displayName || targetUid),
        assignedByUid: admin.uid,
        assignedAt: new Date().toISOString(),
        adminNotes: adminNote || record.adminNotes
      };
      await store.saveQuarantinedItem(updatedRecord, admin.idToken);

      return res.status(200).json({
        record: updatedRecord,
        assignedItem: docData
      });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to assign quarantined legacy cart record.'
      });
    }
  });

  // POST /api/admin/cart/quarantine/:recordId/archive — Archive quarantined legacy cart record
  router.post('/cart/quarantine/:recordId/archive', async (req: Request, res: Response) => {
    const admin = await requireAuthorisedAdmin(req, res);
    if (!admin) return;

    const recordId = String(req.params.recordId || '').trim();
    const reason =
      typeof req.body?.reason === 'string'
        ? req.body.reason.trim().slice(0, 1000)
        : 'Archived by Admin after legacy cart isolation review';

    if (!isValidCartDocumentId(recordId)) {
      return res.status(400).json({ error: 'Valid recordId is required.' });
    }

    try {
      const record = await store.getQuarantinedItem(recordId, admin.idToken);
      if (!record) {
        return res.status(404).json({ error: `Quarantined record "${recordId}" not found.` });
      }
      const updatedRecord: QuarantinedLegacyCartItem = {
        ...record,
        status: 'ARCHIVED',
        archivedByUid: admin.uid,
        archivedAt: new Date().toISOString(),
        adminNotes: reason
      };
      await store.saveQuarantinedItem(updatedRecord, admin.idToken);
      return res.status(200).json({ record: updatedRecord });
    } catch (err: any) {
      return res.status(mapStoreErrorStatus(err)).json({
        error: err?.message || 'Failed to archive quarantined legacy cart record.'
      });
    }
  });

  return router;
}
