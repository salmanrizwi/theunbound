import type { User } from '../types';
import { auth } from './firebase';
import { AppDatabase } from './db';
import {
  executeBookingPipelineQuery,
  executeOperationalHorizonQuery,
  type BookingPipelineBucket,
  type BookingPipelineQueryParams,
  type BookingPipelineQueryResult,
  type BookingPipelineSortField,
  type OperationalHorizonQueryParams,
  type OperationalHorizonQueryResult,
  type SupplierAllocationFilter
} from './bookingManagementEngine';
import {
  auditAndReconcileBookingProductCategories,
  type CategoryReconciliationReport
} from './productCategorySyncService';
import { resolveBookingLifecyclePermissions } from './bookingStatusEngine';
import { hasBookingOperationsPermission } from './permissionEngine';

async function getBearerToken(): Promise<string | null> {
  try {
    const current = auth?.currentUser;
    if (!current) return null;
    return await current.getIdToken();
  } catch {
    return null;
  }
}

function canCallerSeeInternalCosts(user: User | null): boolean {
  if (!user) return false;
  const role = String(user.role || '').toUpperCase();
  return (
    role === 'ADMIN' ||
    role === 'SUPER_ADMIN' ||
    role === 'OPS_MANAGER' ||
    role === 'OPERATIONS_MANAGER' ||
    role === 'FINANCE' ||
    role === 'DMC_STAFF' ||
    hasBookingOperationsPermission(user, 'manage_supplier_prices')
  );
}

export class BookingPipelineQueryError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly collection?: string;

  constructor(params: {
    message: string;
    status: number;
    code: string;
    collection?: string;
  }) {
    super(params.message);
    this.name = 'BookingPipelineQueryError';
    this.status = params.status;
    this.code = params.code;
    this.collection = params.collection;
  }
}

async function parseApiErrorResponse(
  res: Response,
  fallbackMessage: string
): Promise<BookingPipelineQueryError> {
  let message = fallbackMessage;
  let code =
    res.status === 401
      ? 'UNAUTHENTICATED'
      : res.status === 403
        ? 'PERMISSION_DENIED'
        : res.status === 504
          ? 'DEADLINE_EXCEEDED'
          : `HTTP_${res.status}`;
  let collection: string | undefined;

  try {
    const body = await res.json();
    if (body && typeof body === 'object') {
      if (typeof body.error === 'string' && body.error.trim()) {
        message = body.error.trim();
      }
      if (typeof body.code === 'string' && body.code.trim()) {
        code = body.code.trim();
      }
      if (typeof body.collection === 'string' && body.collection.trim()) {
        collection = body.collection.trim();
      }
    }
  } catch {
    // Non-JSON error body
  }

  return new BookingPipelineQueryError({
    message,
    status: res.status,
    code,
    collection
  });
}

/**
 * Fetches lightweight Booking Pipeline summaries via server-side filtering &
 * cursor pagination.
 *
 * When authenticated with Firebase Auth, any server/Firestore/permission/network
 * failure is logged and thrown as `BookingPipelineQueryError` so the UI NEVER
 * silently masks a retrieval error behind a misleading empty booking list.
 * Local `AppDatabase` execution is used ONLY when no Firebase Auth session token
 * is present (e.g. offline/local unit tests).
 */
export async function queryBookingPipelineAsync(
  params: BookingPipelineQueryParams,
  currentUser: User | null
): Promise<BookingPipelineQueryResult & { source: 'SERVER' | 'LOCAL' }> {
  const token = await getBearerToken();
  if (token) {
    const qs = new URLSearchParams();
    if (params.bucket) qs.set('bucket', params.bucket);
    if (params.search) qs.set('search', params.search);
    if (params.status && params.status !== 'ALL') qs.set('status', params.status);
    if (params.destination && params.destination !== 'ALL') qs.set('destination', params.destination);
    if (params.agency && params.agency !== 'ALL') qs.set('agency', params.agency);
    if (params.accountManager && params.accountManager !== 'ALL') qs.set('accountManager', params.accountManager);
    if (params.supplierAllocation && params.supplierAllocation !== 'ALL') {
      qs.set('supplierAllocation', params.supplierAllocation);
    }
    if (params.travelDateFrom) qs.set('travelDateFrom', params.travelDateFrom);
    if (params.travelDateTo) qs.set('travelDateTo', params.travelDateTo);
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    if (params.sortDir) qs.set('sortDir', params.sortDir);
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.cursor) qs.set('cursor', params.cursor);

    let res: Response;
    try {
      res = await fetch(`/api/admin/bookings/pipeline?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
    } catch (err: any) {
      const networkErr = new BookingPipelineQueryError({
        message: err?.message || 'Unable to reach the Booking Pipeline API. Please check your connection and retry.',
        status: 0,
        code: 'NETWORK_ERROR',
        collection: 'bookings'
      });
      console.error('[BookingPipeline] Network retrieval error:', {
        code: networkErr.code,
        message: networkErr.message
      });
      throw networkErr;
    }

    if (!res.ok) {
      const apiErr = await parseApiErrorResponse(
        res,
        `Failed to retrieve bookings (HTTP ${res.status}).`
      );
      console.error('[BookingPipeline] Retrieval failed:', {
        status: apiErr.status,
        code: apiErr.code,
        collection: apiErr.collection || 'bookings',
        message: apiErr.message
      });
      throw apiErr;
    }

    const data = (await res.json()) as BookingPipelineQueryResult;
    return { ...data, source: 'SERVER' };
  }

  const db = AppDatabase.getInstance();
  const perms = resolveBookingLifecyclePermissions(currentUser);
  const allBookings = [
    ...db.getAllBookings(),
    ...(perms.canViewArchivedBookings ? db.getArchivedBookings(currentUser) : []),
    ...(perms.canViewDeletedBookings ? db.getDeletedBookings(currentUser) : [])
  ];
  const uniqueMap = new Map(allBookings.map(b => [b.id, b]));
  const result = executeBookingPipelineQuery(Array.from(uniqueMap.values()), params, {
    canViewInternalCosts: canCallerSeeInternalCosts(currentUser),
    canViewArchived: perms.canViewArchivedBookings,
    canViewDeleted: perms.canViewDeletedBookings,
    products: db.getProducts(),
    hotels: db.getHotels()
  });

  return { ...result, source: 'LOCAL' };
}

/**
 * Fetches Operational Horizon & Ground Dispatch scheduled items via server-side
 * filtering & cursor pagination, falling back cleanly to local `AppDatabase`.
 */
export async function queryOperationalHorizonAsync(
  params: OperationalHorizonQueryParams,
  currentUser: User | null
): Promise<OperationalHorizonQueryResult & { source: 'SERVER' | 'LOCAL' }> {
  const token = await getBearerToken();
  if (token) {
    try {
      const qs = new URLSearchParams();
      if (params.datePreset) qs.set('datePreset', params.datePreset);
      if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
      if (params.dateTo) qs.set('dateTo', params.dateTo);
      if (params.productCategory && params.productCategory !== 'ALL') {
        qs.set('productCategory', params.productCategory);
      }
      if (params.destination && params.destination !== 'ALL') qs.set('destination', params.destination);
      if (params.hub && params.hub !== 'ALL') qs.set('hub', params.hub);
      if (params.supplierId && params.supplierId !== 'ALL') qs.set('supplierId', params.supplierId);
      if (params.bookingStatus && params.bookingStatus !== 'ALL') qs.set('bookingStatus', params.bookingStatus);
      if (params.confirmationStatus && params.confirmationStatus !== 'ALL') {
        qs.set('confirmationStatus', params.confirmationStatus);
      }
      if (params.operationalStatus && params.operationalStatus !== 'ALL') {
        qs.set('operationalStatus', params.operationalStatus);
      }
      if (params.assignedTeamMember && params.assignedTeamMember !== 'ALL') {
        qs.set('assignedTeamMember', params.assignedTeamMember);
      }
      if (params.quickFilter && params.quickFilter !== 'ALL') qs.set('quickFilter', params.quickFilter);
      if (params.search) qs.set('search', params.search);
      if (params.sortBy) qs.set('sortBy', params.sortBy);
      if (params.sortDir) qs.set('sortDir', params.sortDir);
      if (params.pageSize) qs.set('pageSize', String(params.pageSize));
      if (params.cursor) qs.set('cursor', params.cursor);

      const res = await fetch(`/api/admin/bookings/horizon?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = (await res.json()) as OperationalHorizonQueryResult;
        return { ...data, source: 'SERVER' };
      }
    } catch {
      // Fallback seamlessly
    }
  }

  const db = AppDatabase.getInstance();
  const result = executeOperationalHorizonQuery(
    db.getAllBookings(),
    db.getCalendarTasks(),
    db.getProducts(),
    db.getHotels(),
    params,
    {
      canViewInternalCosts: canCallerSeeInternalCosts(currentUser)
    }
  );
  return { ...result, source: 'LOCAL' };
}

/**
 * Runs Admin-only Product Category integrity audit & non-destructive
 * reconciliation (dry-run by default; applies ONLY unambiguous product-backed
 * mismatches when `dryRun: false`).
 */
export async function runBookingCategoryAuditAsync(
  options: { dryRun: boolean },
  currentUser: User | null
): Promise<Omit<CategoryReconciliationReport, 'updatedBookings'> & { source: 'SERVER' | 'LOCAL' }> {
  const token = await getBearerToken();
  if (token) {
    try {
      const res = await fetch('/api/admin/bookings/audit-categories', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ dryRun: options.dryRun })
      });
      if (res.ok) {
        const data = await res.json();
        return { ...data, source: 'SERVER' };
      }
    } catch {
      // Fallback to local audit
    }
  }

  const db = AppDatabase.getInstance();
  const report = auditAndReconcileBookingProductCategories(
    db.getAllBookings(),
    db.getProducts(),
    db.getHotels(),
    { applyFixes: !options.dryRun }
  );

  if (!options.dryRun && report.updatedBookings.length > 0) {
    for (const updated of report.updatedBookings) {
      db.saveBooking(updated, currentUser);
    }
  }

  const { updatedBookings: _ignored, ...rest } = report;
  return { ...rest, source: 'LOCAL' };
}

// ============================================================================
// SESSION STATE PERSISTENCE (RESTORE FILTERS, PAGINATION & SCROLL POSITION)
// ============================================================================

const PIPELINE_SESSION_KEY = 'theunbound_booking_pipeline_state_v1';
const HORIZON_SESSION_KEY = 'theunbound_operational_horizon_state_v1';

export interface BookingPipelineSessionState {
  bucket: BookingPipelineBucket;
  search: string;
  status: string;
  destination: string;
  agency: string;
  accountManager: string;
  supplierAllocation: SupplierAllocationFilter;
  travelDateFrom: string;
  travelDateTo: string;
  sortBy: BookingPipelineSortField;
  sortDir: 'asc' | 'desc';
  pageSize: number;
  pageIndex: number;
  scrollY: number;
}

export function loadBookingPipelineSessionState(): Partial<BookingPipelineSessionState> | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(PIPELINE_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveBookingPipelineSessionState(state: Partial<BookingPipelineSessionState>): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(PIPELINE_SESSION_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

export function loadHorizonSessionState(): Record<string, any> | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(HORIZON_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveHorizonSessionState(state: Record<string, any>): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(HORIZON_SESSION_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}
