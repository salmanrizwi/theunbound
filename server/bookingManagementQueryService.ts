import { Router, type Request, type Response } from 'express';
import type { Booking, CalendarTask, Hotel, Product } from '../src/types';
import {
  extractBearerToken,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken
} from './firebaseServerAuth';
import { fromFirestoreDocument, toFirestoreFields } from './marginGovernanceService';
import { resolveBookingLifecyclePermissions } from '../src/services/bookingStatusEngine';
import {
  executeBookingPipelineQuery,
  executeOperationalHorizonQuery,
  type BookingPipelineBucket,
  type BookingPipelineSortField,
  type SupplierAllocationFilter
} from '../src/services/bookingManagementEngine';
import { auditAndReconcileBookingProductCategories } from '../src/services/productCategorySyncService';
import type { HorizonDatePreset } from '../src/components/Bookings/horizon/horizonTypes';

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

const INTERNAL_STAFF_ROLES = new Set([
  'ADMIN',
  'SUPER_ADMIN',
  'OPS_MANAGER',
  'OPERATIONS_MANAGER',
  'TEAM_MEMBER',
  'DMC_STAFF',
  'ACCOUNT_MANAGER',
  'FINANCE'
]);

const COST_VISIBLE_ROLES = new Set([
  'ADMIN',
  'SUPER_ADMIN',
  'OPS_MANAGER',
  'OPERATIONS_MANAGER',
  'FINANCE',
  'DMC_STAFF'
]);

export interface VerifiedBookingQueryCaller {
  uid: string;
  email: string;
  name: string;
  role: string;
  idToken: string;
  isAdmin: boolean;
  canViewInternalCosts: boolean;
  canViewArchived: boolean;
  canViewDeleted: boolean;
}

type AuthResult =
  | { ok: true; caller: VerifiedBookingQueryCaller }
  | { ok: false; status: number; error: string };

async function verifyBookingQueryCaller(req: Request): Promise<AuthResult> {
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
    const res = await fetch(`${getServerFirestoreBaseUrl()}/users/${encodeURIComponent(uid)}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(5000)
    });
    if (res.ok) {
      userDoc = fromFirestoreDocument(await res.json());
    }
  } catch {
    // Optional profile document lookup
  }

  const resolvedRole = String(
    userDoc?.role ||
      userDoc?.userType ||
      (MASTER_ADMIN_EMAILS.has(email) ? 'SUPER_ADMIN' : 'B2B_AGENT')
  ).toUpperCase();

  if (!INTERNAL_STAFF_ROLES.has(resolvedRole) && !MASTER_ADMIN_EMAILS.has(email)) {
    return {
      ok: false,
      status: 403,
      error:
        'Forbidden: Internal Booking Management and Operational Horizon records are restricted to authorised staff.'
    };
  }

  const lifecyclePerms = resolveBookingLifecyclePermissions({
    ...(userDoc || {}),
    id: uid,
    email,
    role: resolvedRole
  });

  const isAdmin =
    resolvedRole === 'ADMIN' ||
    resolvedRole === 'SUPER_ADMIN' ||
    MASTER_ADMIN_EMAILS.has(email);

  const canViewInternalCosts =
    isAdmin ||
    COST_VISIBLE_ROLES.has(resolvedRole) ||
    Boolean(userDoc?.permissions?.manage_supplier_prices || userDoc?.permissions?.view_supplier_costs);

  return {
    ok: true,
    caller: {
      uid,
      email: email || userDoc?.email || '',
      name: userDoc?.name || userDoc?.displayName || displayName || email || 'Staff',
      role: resolvedRole,
      idToken,
      isAdmin,
      canViewInternalCosts,
      canViewArchived: lifecyclePerms.canViewArchivedBookings,
      canViewDeleted: lifecyclePerms.canViewDeletedBookings
    }
  };
}

export class FirestoreQueryError extends Error {
  public readonly httpStatus: number;
  public readonly firebaseCode: string;
  public readonly collectionName: string;

  constructor(params: {
    message: string;
    httpStatus: number;
    firebaseCode: string;
    collectionName: string;
  }) {
    super(params.message);
    this.name = 'FirestoreQueryError';
    this.httpStatus = params.httpStatus;
    this.firebaseCode = params.firebaseCode;
    this.collectionName = params.collectionName;
  }
}

export function parseFirestoreRestError(
  status: number,
  rawBody: string,
  collectionName: string
): FirestoreQueryError {
  let firebaseCode = status === 401
    ? 'UNAUTHENTICATED'
    : status === 403
      ? 'PERMISSION_DENIED'
      : status === 404
        ? 'NOT_FOUND'
        : 'FIRESTORE_ERROR';
  let firebaseMessage = `Firestore query failed for "${collectionName}" (HTTP ${status}).`;

  try {
    const parsed = JSON.parse(rawBody);
    const errObj = Array.isArray(parsed)
      ? parsed.find((entry: any) => entry?.error)?.error
      : parsed?.error;
    if (errObj && typeof errObj === 'object') {
      if (typeof errObj.status === 'string' && errObj.status.trim()) {
        firebaseCode = errObj.status.trim();
      }
      if (typeof errObj.message === 'string' && errObj.message.trim()) {
        firebaseMessage = errObj.message.trim();
      }
    }
  } catch {
    if (rawBody && rawBody.trim()) {
      firebaseMessage = `${firebaseMessage} ${rawBody.trim().slice(0, 200)}`;
    }
  }

  return new FirestoreQueryError({
    message: firebaseMessage,
    httpStatus: status,
    firebaseCode,
    collectionName
  });
}

export function parseFirestoreRunQueryResponse<T>(rows: unknown): T[] {
  if (!Array.isArray(rows)) return [];
  const results: T[] = [];

  for (const row of rows as Array<{ document?: any }>) {
    const rawDoc = row?.document;
    if (!rawDoc) continue;
    const parsed = fromFirestoreDocument(rawDoc);
    if (!parsed) continue;

    if (!parsed.id && typeof rawDoc?.name === 'string') {
      const parts = rawDoc.name.split('/');
      parsed.id = parts[parts.length - 1];
    }
    if (!parsed.createdAt && typeof rawDoc?.createTime === 'string') {
      parsed.createdAt = rawDoc.createTime;
    }
    if (!parsed.updatedAt) {
      if (typeof rawDoc?.updateTime === 'string') {
        parsed.updatedAt = rawDoc.updateTime;
      } else if (parsed.createdAt) {
        parsed.updatedAt = parsed.createdAt;
      }
    }
    results.push(parsed as T);
  }

  return results;
}

/**
 * Queries a Firestore top-level collection using `documents:runQuery` so Firebase
 * Security Rules are evaluated against the caller's verified Firebase ID token.
 * (Note: `GET .../documents/{collection}` is the IAM-only `documents.list` RPC
 * and returns HTTP 403 PERMISSION_DENIED for Firebase Auth user tokens.)
 *
 * NEVER silently swallows non-OK HTTP responses or network failures.
 */
export async function fetchFirestoreCollectionAll<T>(
  collectionName: string,
  idToken: string,
  maxDocs = 1500
): Promise<T[]> {
  const url = `${getServerFirestoreBaseUrl()}:runQuery`;
  let res: globalThis.Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collectionName }],
          limit: maxDocs
        }
      }),
      signal: AbortSignal.timeout(12000)
    });
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const queryErr = new FirestoreQueryError({
      message: isTimeout
        ? `Firestore query for "${collectionName}" timed out.`
        : err?.message || `Network error querying Firestore collection "${collectionName}".`,
      httpStatus: isTimeout ? 504 : 502,
      firebaseCode: isTimeout ? 'DEADLINE_EXCEEDED' : 'UNAVAILABLE',
      collectionName
    });
    console.error('[BOOKING-PIPELINE] Firestore runQuery transport error:', {
      collection: collectionName,
      httpStatus: queryErr.httpStatus,
      firebaseCode: queryErr.firebaseCode,
      message: queryErr.message
    });
    throw queryErr;
  }

  if (!res.ok) {
    const rawBody = await res.text().catch(() => '');
    const queryErr = parseFirestoreRestError(res.status, rawBody, collectionName);
    console.error('[BOOKING-PIPELINE] Firestore runQuery failed:', {
      collection: collectionName,
      httpStatus: queryErr.httpStatus,
      firebaseCode: queryErr.firebaseCode,
      message: queryErr.message
    });
    throw queryErr;
  }

  const payload = await res.json();
  return parseFirestoreRunQueryResponse<T>(payload);
}

async function patchFirestoreDocument(
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  idToken: string
): Promise<void> {
  const cleanPayload = JSON.parse(JSON.stringify(data));
  const url = `${getServerFirestoreBaseUrl()}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ fields: toFirestoreFields(cleanPayload) }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore patch failed for ${collectionName}/${docId} (${res.status}): ${errText}`);
  }
}

export interface BookingQueryStoreAdapter {
  listBookings(idToken: string): Promise<Booking[]>;
  listProducts(idToken: string): Promise<Product[]>;
  listHotels(idToken: string): Promise<Hotel[]>;
  listCalendarTasks(idToken: string): Promise<CalendarTask[]>;
  saveBooking(booking: Booking, idToken: string): Promise<void>;
  saveAuditLog(entry: Record<string, any>, idToken: string): Promise<void>;
}

class FirestoreBookingQueryStore implements BookingQueryStoreAdapter {
  listBookings(idToken: string): Promise<Booking[]> {
    return fetchFirestoreCollectionAll<Booking>('bookings', idToken);
  }
  listProducts(idToken: string): Promise<Product[]> {
    return fetchFirestoreCollectionAll<Product>('products', idToken);
  }
  listHotels(idToken: string): Promise<Hotel[]> {
    return fetchFirestoreCollectionAll<Hotel>('hotels', idToken);
  }
  listCalendarTasks(idToken: string): Promise<CalendarTask[]> {
    return fetchFirestoreCollectionAll<CalendarTask>('calendar_tasks', idToken, 500);
  }
  saveBooking(booking: Booking, idToken: string): Promise<void> {
    return patchFirestoreDocument('bookings', booking.id, booking as any, idToken);
  }
  async saveAuditLog(entry: Record<string, any>, idToken: string): Promise<void> {
    try {
      await patchFirestoreDocument('audit_logs', String(entry.id || `audit_${Date.now()}`), entry, idToken);
    } catch {
      // Non-fatal audit mirror fallback
    }
  }
}

function sendQueryErrorResponse(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof FirestoreQueryError) {
    const status =
      err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 504
        ? err.httpStatus
        : err.httpStatus >= 500
          ? 502
          : 500;
    return res.status(status).json({
      error: err.message,
      code: err.firebaseCode,
      collection: err.collectionName
    });
  }

  const message = err instanceof Error ? err.message : fallbackMessage;
  console.error('[BOOKING-PIPELINE] Unexpected error:', message);
  return res.status(500).json({
    error: message || fallbackMessage,
    code: 'INTERNAL_ERROR'
  });
}

/**
 * Express Router mounted at `/api/admin/bookings` (BEFORE `/:bookingId/*`).
 * Provides:
 * - GET /pipeline          (server-side filtered, sorted, cursor-paginated lightweight Booking summaries)
 * - GET /horizon           (server-side filtered, sorted, cursor-paginated Operational Horizon Scheduled Items)
 * - POST /audit-categories (Admin-only non-destructive Product Category integrity audit & reconciliation)
 */
export function createAdminBookingManagementQueryRouter(
  storeOverride?: BookingQueryStoreAdapter
): Router {
  const router = Router();
  const store = storeOverride || new FirestoreBookingQueryStore();

  router.get('/pipeline', async (req: Request, res: Response) => {
    const auth = await verifyBookingQueryCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({
        error: auth.error,
        code: auth.status === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED'
      });
    }

    try {
      const rawBucket = String(req.query.bucket || 'ACTIVE').toUpperCase();
      const bucket: BookingPipelineBucket =
        rawBucket === 'ARCHIVED' || rawBucket === 'DELETED' ? rawBucket : 'ACTIVE';

      if (bucket === 'DELETED' && !auth.caller.canViewDeleted) {
        return res.status(403).json({
          error: 'Forbidden: Deleted bookings require Super Admin access.',
          code: 'PERMISSION_DENIED'
        });
      }
      if (bucket === 'ARCHIVED' && !auth.caller.canViewArchived) {
        return res.status(403).json({
          error: 'Forbidden: Archived bookings require authorised access.',
          code: 'PERMISSION_DENIED'
        });
      }

      // `bookings` is authoritative and MUST throw on failure (never fake empty list).
      // `products` and `hotels` are optional category enrichment catalogs that degrade gracefully.
      const [bookingsResult, productsResult, hotelsResult] = await Promise.allSettled([
        store.listBookings(auth.caller.idToken),
        store.listProducts(auth.caller.idToken),
        store.listHotels(auth.caller.idToken)
      ]);

      if (bookingsResult.status === 'rejected') {
        throw bookingsResult.reason;
      }

      const bookings = bookingsResult.value;
      const products = productsResult.status === 'fulfilled' ? productsResult.value : [];
      const hotels = hotelsResult.status === 'fulfilled' ? hotelsResult.value : [];

      if (productsResult.status === 'rejected') {
        console.warn('[BOOKING-PIPELINE] Optional products lookup degraded:', productsResult.reason?.message || productsResult.reason);
      }
      if (hotelsResult.status === 'rejected') {
        console.warn('[BOOKING-PIPELINE] Optional hotels lookup degraded:', hotelsResult.reason?.message || hotelsResult.reason);
      }

      const result = executeBookingPipelineQuery(
        bookings,
        {
          bucket,
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          destination: typeof req.query.destination === 'string' ? req.query.destination : undefined,
          agency: typeof req.query.agency === 'string' ? req.query.agency : undefined,
          accountManager: typeof req.query.accountManager === 'string' ? req.query.accountManager : undefined,
          supplierAllocation: (typeof req.query.supplierAllocation === 'string'
            ? req.query.supplierAllocation
            : 'ALL') as SupplierAllocationFilter,
          travelDateFrom: typeof req.query.travelDateFrom === 'string' ? req.query.travelDateFrom : undefined,
          travelDateTo: typeof req.query.travelDateTo === 'string' ? req.query.travelDateTo : undefined,
          sortBy: (typeof req.query.sortBy === 'string' ? req.query.sortBy : 'updatedAt') as BookingPipelineSortField,
          sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
          pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
          cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null
        },
        {
          canViewInternalCosts: auth.caller.canViewInternalCosts,
          canViewArchived: auth.caller.canViewArchived,
          canViewDeleted: auth.caller.canViewDeleted,
          products,
          hotels
        }
      );

      return res.json(result);
    } catch (err: unknown) {
      return sendQueryErrorResponse(res, err, 'Failed to query booking pipeline.');
    }
  });

  router.get('/horizon', async (req: Request, res: Response) => {
    const auth = await verifyBookingQueryCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({
        error: auth.error,
        code: auth.status === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED'
      });
    }

    try {
      const [bookingsResult, tasksResult, productsResult, hotelsResult] = await Promise.allSettled([
        store.listBookings(auth.caller.idToken),
        store.listCalendarTasks(auth.caller.idToken),
        store.listProducts(auth.caller.idToken),
        store.listHotels(auth.caller.idToken)
      ]);

      if (bookingsResult.status === 'rejected') {
        throw bookingsResult.reason;
      }

      const bookings = bookingsResult.value;
      const tasks = tasksResult.status === 'fulfilled' ? tasksResult.value : [];
      const products = productsResult.status === 'fulfilled' ? productsResult.value : [];
      const hotels = hotelsResult.status === 'fulfilled' ? hotelsResult.value : [];

      if (tasksResult.status === 'rejected') {
        console.warn('[OPERATIONAL-HORIZON] Optional calendar_tasks lookup degraded:', tasksResult.reason?.message || tasksResult.reason);
      }
      if (productsResult.status === 'rejected') {
        console.warn('[OPERATIONAL-HORIZON] Optional products lookup degraded:', productsResult.reason?.message || productsResult.reason);
      }
      if (hotelsResult.status === 'rejected') {
        console.warn('[OPERATIONAL-HORIZON] Optional hotels lookup degraded:', hotelsResult.reason?.message || hotelsResult.reason);
      }

      const result = executeOperationalHorizonQuery(
        bookings,
        tasks,
        products,
        hotels,
        {
          datePreset: (typeof req.query.datePreset === 'string'
            ? req.query.datePreset
            : 'UPCOMING') as HorizonDatePreset,
          dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          productCategory: typeof req.query.productCategory === 'string' ? req.query.productCategory : 'ALL',
          destination: typeof req.query.destination === 'string' ? req.query.destination : 'ALL',
          hub: typeof req.query.hub === 'string' ? req.query.hub : 'ALL',
          supplierId: typeof req.query.supplierId === 'string' ? req.query.supplierId : 'ALL',
          bookingStatus: typeof req.query.bookingStatus === 'string' ? req.query.bookingStatus : 'ALL',
          confirmationStatus: typeof req.query.confirmationStatus === 'string' ? req.query.confirmationStatus : 'ALL',
          operationalStatus: typeof req.query.operationalStatus === 'string' ? req.query.operationalStatus : 'ALL',
          assignedTeamMember: typeof req.query.assignedTeamMember === 'string' ? req.query.assignedTeamMember : 'ALL',
          quickFilter: typeof req.query.quickFilter === 'string' ? req.query.quickFilter : 'ALL',
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          sortBy: (typeof req.query.sortBy === 'string' ? req.query.sortBy : 'serviceDate') as any,
          sortDir: req.query.sortDir === 'desc' ? 'desc' : 'asc',
          pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
          cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null
        },
        {
          canViewInternalCosts: auth.caller.canViewInternalCosts
        }
      );

      return res.json(result);
    } catch (err: unknown) {
      return sendQueryErrorResponse(res, err, 'Failed to query operational horizon.');
    }
  });

  router.post('/audit-categories', async (req: Request, res: Response) => {
    const auth = await verifyBookingQueryCaller(req);
    if (auth.ok === false) {
      return res.status(auth.status).json({
        error: auth.error,
        code: auth.status === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED'
      });
    }
    if (!auth.caller.isAdmin) {
      return res.status(403).json({
        error: 'Forbidden: Product Category reconciliation is restricted to Admin users.',
        code: 'PERMISSION_DENIED'
      });
    }

    const dryRun = req.body?.dryRun !== false;

    try {
      const [bookings, products, hotels] = await Promise.all([
        store.listBookings(auth.caller.idToken),
        store.listProducts(auth.caller.idToken),
        store.listHotels(auth.caller.idToken)
      ]);

      const report = auditAndReconcileBookingProductCategories(bookings, products, hotels, {
        applyFixes: !dryRun
      });

      if (!dryRun && report.updatedBookings.length > 0) {
        for (const updated of report.updatedBookings) {
          await store.saveBooking(updated, auth.caller.idToken);
        }
        await store.saveAuditLog(
          {
            id: `cat_reconcile_${Date.now()}`,
            action: 'BOOKING_PRODUCT_CATEGORY_RECONCILIATION',
            actorUid: auth.caller.uid,
            actorEmail: auth.caller.email,
            actorName: auth.caller.name,
            timestamp: report.auditedAt,
            fixedCount: report.fixedCount,
            flaggedForAdminReviewCount: report.flaggedForAdminReviewCount,
            updatedBookingIds: report.updatedBookings.map(b => b.id)
          },
          auth.caller.idToken
        );
      }

      return res.json({
        auditedAt: report.auditedAt,
        dryRun: report.dryRun,
        totalBookingsAudited: report.totalBookingsAudited,
        totalServiceItemsAudited: report.totalServiceItemsAudited,
        alignedCount: report.alignedCount,
        fixedCount: report.fixedCount,
        flaggedForAdminReviewCount: report.flaggedForAdminReviewCount,
        historicalDriftCount: report.historicalDriftCount,
        findings: report.findings
      });
    } catch (err: unknown) {
      return sendQueryErrorResponse(res, err, 'Failed to run product category reconciliation.');
    }
  });

  return router;
}
