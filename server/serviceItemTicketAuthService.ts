import { Router, Request, Response } from 'express';
import firebaseAppletConfig from '../firebase-applet-config.json';
import {
  extractBearerToken,
  getServerFirebaseConfig,
  getServerFirestoreBaseUrl,
  verifyServerFirebaseIdToken,
  type VerifiedFirebaseIdTokenResult
} from './firebaseServerAuth';
import { fromFirestoreDocument } from './marginGovernanceService';

export type TicketAuthAction = 'VIEW' | 'UPLOAD' | 'EDIT' | 'REPLACE' | 'DELETE';

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

const INTERNAL_STAFF_ROLES = new Set([
  'SUPER_ADMIN',
  'ADMIN',
  'TEAM_MEMBER',
  'DMC_STAFF',
  'OPERATIONS',
  'MANAGEMENT'
]);

const EXPLICIT_EXTERNAL_ROLES = new Set([
  'B2B_AGENT',
  'AGENT',
  'BUYER',
  'VIEWER',
  'PUBLIC'
]);

const ALLOWED_TICKET_EXTENSIONS = new Set(['jpg', 'jpeg', 'pdf', 'xlsx']);
const ALLOWED_TICKET_MIMES = new Set([
  'image/jpeg',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);
const MAX_TICKET_SIZE_BYTES = 25 * 1024 * 1024;

export interface TicketStorageRuleCompatibility {
  expectedToPassDeployedRules: boolean;
  matchedRuleBranch:
    | 'BOOTSTRAP_SUPER_ADMIN_EMAIL'
    | 'CUSTOM_CLAIM_ADMIN'
    | 'CUSTOM_CLAIM_INTERNAL_STAFF'
    | 'VERIFIED_CORPORATE_STAFF_EMAIL'
    | 'NONE';
  blockingReasons: string[];
  requiresCustomClaimsForStorageRules: boolean;
}

export interface TicketAuthorizationDecision {
  authorized: boolean;
  httpStatus: number;
  errorCode?: string;
  reason?: string;
  action: TicketAuthAction;
  actor: {
    uid: string;
    email: string;
    emailVerified: boolean;
    firestoreRole: string;
    approvalStatus: string;
    customClaimRole: string | null;
    customClaimInternalStaff: boolean;
    isBootstrapSuperAdmin: boolean;
  };
  bookingAccess: {
    checked: boolean;
    bookingId?: string;
    bookingExists?: boolean;
    restrictedToAssignedOnly: boolean;
    assignedMatch: boolean;
    serviceItemId?: string;
    serviceItemConfirmed?: boolean;
  };
  storageRuleCompatibility: TicketStorageRuleCompatibility;
  storageBucket: string;
  projectId: string;
}

export interface TicketAuthEvaluationInput {
  action: TicketAuthAction;
  token: VerifiedFirebaseIdTokenResult;
  userDoc: Record<string, any> | null;
  bookingDoc?: Record<string, any> | null;
  bookingId?: string;
  serviceItemId?: string;
  file?: {
    filename?: string;
    mimeType?: string;
    fileSize?: number;
  };
}

function getConfiguredStorageBucket(): string {
  const raw =
    process.env.FIREBASE_STORAGE_BUCKET ||
    (firebaseAppletConfig as Record<string, any>)?.storageBucket ||
    `${getServerFirebaseConfig().projectId}.firebasestorage.app`;
  return String(raw).replace(/^gs:\/\//i, '').trim();
}

function isServiceItemConfirmedRecord(item: Record<string, any> | null | undefined): boolean {
  if (!item) return false;
  const alloc = String(item.allocationStatus || '').trim().toLowerCase();
  const sup = String(item.supplierStatus || '').trim().toUpperCase();
  const conf = String(item.supplierConfirmationStatus || '').trim().toLowerCase();
  const op = String(item.operationalStatus || '').trim().toLowerCase();

  if (
    alloc === 'cancelled' ||
    alloc === 'removed' ||
    alloc === 'amendment required' ||
    sup === 'CANCELLED' ||
    sup === 'AMENDMENT_REQUESTED' ||
    op === 'cancelled'
  ) {
    return false;
  }

  return (
    alloc === 'supplier confirmed' ||
    alloc === 'completed' ||
    sup === 'CONFIRMED_BY_SUPPLIER' ||
    conf === 'confirmed' ||
    op === 'confirmed' ||
    op === 'completed'
  );
}

function evaluateStorageRuleCompatibility(params: {
  token: VerifiedFirebaseIdTokenResult;
  bookingId?: string;
}): TicketStorageRuleCompatibility {
  const { token, bookingId } = params;
  const claims = (token.claims || {}) as Record<string, any>;
  const email = String(token.email || '').trim().toLowerCase();
  const claimRole = typeof claims.role === 'string' ? claims.role.trim().toUpperCase() : '';
  const claimUserType = typeof claims.userType === 'string' ? claims.userType.trim().toUpperCase() : '';
  const claimApproval = typeof claims.approvalStatus === 'string' ? claims.approvalStatus.trim().toUpperCase() : '';
  const claimIsInternal = claims.isInternalStaff === true;
  const claimRevoked = claims.ticketAccessRevoked === true;
  const claimRestricted = claims.restrictedToAssignedBookings === true;
  const claimAllowedBookings = Array.isArray(claims.allowedBookingIds)
    ? (claims.allowedBookingIds as unknown[]).map(v => String(v))
    : null;

  const blockingReasons: string[] = [];

  if (EXPLICIT_EXTERNAL_ROLES.has(claimRole) || EXPLICIT_EXTERNAL_ROLES.has(claimUserType)) {
    blockingReasons.push(`Firebase Auth custom claim marks account as external role (${claimRole || claimUserType}).`);
  }
  if (claimApproval && claimApproval !== 'APPROVED') {
    blockingReasons.push(`Firebase Auth custom claim approvalStatus is "${claimApproval}" (requires "APPROVED").`);
  }
  if (claimRevoked) {
    blockingReasons.push('Firebase Auth custom claim ticketAccessRevoked is true.');
  }

  let matchedRuleBranch: TicketStorageRuleCompatibility['matchedRuleBranch'] = 'NONE';
  if (blockingReasons.length === 0) {
    if (BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email)) {
      matchedRuleBranch = 'BOOTSTRAP_SUPER_ADMIN_EMAIL';
    } else if (claimRole === 'SUPER_ADMIN' || claimRole === 'ADMIN') {
      matchedRuleBranch = 'CUSTOM_CLAIM_ADMIN';
    } else if (INTERNAL_STAFF_ROLES.has(claimRole) || claimIsInternal) {
      matchedRuleBranch = 'CUSTOM_CLAIM_INTERNAL_STAFF';
    } else if (token.emailVerified && /^[^@]+@theunbound\.(in|com)$/.test(email)) {
      matchedRuleBranch = 'VERIFIED_CORPORATE_STAFF_EMAIL';
    } else {
      blockingReasons.push(
        email.endsWith('@theunbound.in') || email.endsWith('@theunbound.com')
          ? 'Corporate staff email is not verified in Firebase Auth (email_verified == false) and no internal staff custom claim is set.'
          : 'Non-corporate internal staff account requires Firebase Auth custom claim (role / isInternalStaff) for Firebase Storage rules because Storage rules cannot read named Firestore databases.'
      );
    }
  }

  if (
    blockingReasons.length === 0 &&
    bookingId &&
    (claimRestricted || (claimAllowedBookings && claimAllowedBookings.length > 0))
  ) {
    if (!claimAllowedBookings || !claimAllowedBookings.includes(bookingId)) {
      blockingReasons.push(`Booking "${bookingId}" is not in Firebase Auth allowedBookingIds claim.`);
    }
  }

  return {
    expectedToPassDeployedRules: blockingReasons.length === 0 && matchedRuleBranch !== 'NONE',
    matchedRuleBranch,
    blockingReasons,
    requiresCustomClaimsForStorageRules:
      matchedRuleBranch === 'NONE' &&
      !BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email) &&
      !(token.emailVerified && /^[^@]+@theunbound\.(in|com)$/.test(email))
  };
}

/**
 * Pure, deterministic server-side authorization evaluator against authoritative
 * Firebase ID Token + named Firestore `users/{uid}` + `bookings/{bookingId}` records.
 * Used both by the live Express endpoints and by automated security tests.
 */
export function evaluateServiceItemTicketAuthorization(
  input: TicketAuthEvaluationInput
): TicketAuthorizationDecision {
  const { action, token, userDoc, bookingDoc, bookingId, serviceItemId, file } = input;
  const { projectId } = getServerFirebaseConfig();
  const storageBucket = getConfiguredStorageBucket();

  const email = String(token.email || '').trim().toLowerCase();
  const claims = (token.claims || {}) as Record<string, any>;
  const customClaimRole = typeof claims.role === 'string' ? claims.role.trim().toUpperCase() : null;
  const customClaimInternalStaff = claims.isInternalStaff === true;
  const isBootstrapSuperAdmin = BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email);

  const rawFirestoreRole = String(
    userDoc?.role || userDoc?.userType || (isBootstrapSuperAdmin ? 'SUPER_ADMIN' : '')
  )
    .trim()
    .toUpperCase();
  const approvalStatus = String(
    userDoc?.approvalStatus || (isBootstrapSuperAdmin ? 'APPROVED' : userDoc ? 'APPROVED' : 'UNPROVISIONED')
  )
    .trim()
    .toUpperCase();

  const storageRuleCompatibility = evaluateStorageRuleCompatibility({
    token,
    bookingId
  });

  const baseActor = {
    uid: token.uid,
    email,
    emailVerified: token.emailVerified,
    firestoreRole: rawFirestoreRole || 'UNKNOWN',
    approvalStatus,
    customClaimRole,
    customClaimInternalStaff,
    isBootstrapSuperAdmin
  };

  const deny = (
    httpStatus: number,
    errorCode: string,
    reason: string,
    bookingAccessOverrides?: Partial<TicketAuthorizationDecision['bookingAccess']>
  ): TicketAuthorizationDecision => ({
    authorized: false,
    httpStatus,
    errorCode,
    reason,
    action,
    actor: baseActor,
    bookingAccess: {
      checked: Boolean(bookingId),
      bookingId,
      bookingExists: bookingDoc ? true : bookingDoc === null ? false : undefined,
      restrictedToAssignedOnly: false,
      assignedMatch: false,
      serviceItemId,
      ...bookingAccessOverrides
    },
    storageRuleCompatibility,
    storageBucket,
    projectId
  });

  // 1. Explicit external roles are NEVER authorised for internal tickets
  if (
    EXPLICIT_EXTERNAL_ROLES.has(rawFirestoreRole) ||
    (customClaimRole && EXPLICIT_EXTERNAL_ROLES.has(customClaimRole))
  ) {
    return deny(
      403,
      'EXTERNAL_ROLE_DENIED',
      `Permission denied: role "${rawFirestoreRole || customClaimRole}" is not permitted to access internal service item tickets.`
    );
  }

  // 2. Account must be an authorised internal staff role (from authoritative Firestore profile or Super Admin bootstrap)
  const isSuperAdmin = isBootstrapSuperAdmin || rawFirestoreRole === 'SUPER_ADMIN';
  if (!isSuperAdmin && !INTERNAL_STAFF_ROLES.has(rawFirestoreRole)) {
    return deny(
      403,
      'ROLE_NOT_AUTHORIZED',
      userDoc
        ? `Permission denied: Firestore user role "${rawFirestoreRole || 'UNASSIGNED'}" is not an authorised internal operations role.`
        : 'Permission denied: no authoritative internal staff profile found in Firestore users/{uid}.'
    );
  }

  // 3. Account must be APPROVED / ACTIVE (Super Admin bootstrap exempt only if doc not explicitly suspended/deleted)
  const accountStatus = String(userDoc?.status || 'ACTIVE').trim().toUpperCase();
  if (accountStatus === 'DELETED' || accountStatus === 'SUSPENDED' || accountStatus === 'INACTIVE') {
    return deny(
      403,
      'ACCOUNT_INACTIVE',
      `Permission denied: user account status is "${accountStatus}".`
    );
  }
  if (!isSuperAdmin && approvalStatus !== 'APPROVED') {
    return deny(
      403,
      'ACCOUNT_NOT_APPROVED',
      `Permission denied: user account approval status is "${approvalStatus}".`
    );
  }

  // 4. Granular CMS Operations & bookingOperations permission check (applies to ADMIN and TEAM_MEMBER/DMC_STAFF)
  const perms = (userDoc?.permissions || {}) as Record<string, any>;
  const bookingOps = (perms.bookingOperations || {}) as Record<string, any>;

  if (!isSuperAdmin) {
    if (perms.cmsOperations && typeof perms.cmsOperations === 'object' && perms.cmsOperations.enabled === false) {
      return deny(
        403,
        'CMS_OPERATIONS_DISABLED',
        'Permission denied: CMS Operations access is disabled on your user profile.'
      );
    }

    const actionToPermKey: Record<TicketAuthAction, { key: string; defaultForAdmin: boolean; defaultForTeam: boolean }> = {
      VIEW: { key: 'view_service_item_tickets', defaultForAdmin: true, defaultForTeam: true },
      UPLOAD: { key: 'upload_service_item_tickets', defaultForAdmin: true, defaultForTeam: true },
      EDIT: { key: 'edit_service_item_tickets', defaultForAdmin: true, defaultForTeam: true },
      REPLACE: { key: 'replace_service_item_tickets', defaultForAdmin: true, defaultForTeam: true },
      DELETE: { key: 'delete_service_item_tickets', defaultForAdmin: true, defaultForTeam: false }
    };

    const spec = actionToPermKey[action];
    const isAdmin = rawFirestoreRole === 'ADMIN';
    const hasExplicitSetting = spec.key in bookingOps;
    let actionPermitted = hasExplicitSetting
      ? Boolean(bookingOps[spec.key])
      : isAdmin
        ? spec.defaultForAdmin
        : spec.defaultForTeam;

    if (action === 'DELETE' && !actionPermitted && perms.canDeleteRecords === true) {
      actionPermitted = true;
    }

    if (!actionPermitted) {
      return deny(
        403,
        'TICKET_PERMISSION_REVOKED',
        `Permission denied: your account lacks the "${spec.key}" booking operations permission.`
      );
    }
  }

  // 5. Booking existence & booking-level assignment scope check
  const restrictedToAssignedOnly = !isSuperAdmin && Boolean(bookingOps.assigned_bookings_only);
  const explicitAllowedBookingIds =
    !isSuperAdmin && Array.isArray(perms.allowedBookingIds)
      ? (perms.allowedBookingIds as unknown[]).map(v => String(v))
      : null;

  let assignedMatch = !restrictedToAssignedOnly && !explicitAllowedBookingIds;
  let serviceItemConfirmed: boolean | undefined;

  if (bookingId) {
    if (!bookingDoc) {
      return deny(
        404,
        'BOOKING_NOT_FOUND',
        `Booking "${bookingId}" was not found or is not accessible to your account.`,
        { bookingExists: false, restrictedToAssignedOnly, assignedMatch: false }
      );
    }

    if (restrictedToAssignedOnly || explicitAllowedBookingIds) {
      const assignedIds = new Set(
        [
          bookingDoc.assignedTeamMemberId,
          bookingDoc.assignedStaffId
        ]
          .map(v => String(v || '').trim())
          .filter(Boolean)
      );
      const assignedEmails = new Set(
        [
          bookingDoc.assignedTeamMemberEmailSnapshot,
          bookingDoc.assignedStaffEmail
        ]
          .map(v => String(v || '').trim().toLowerCase())
          .filter(Boolean)
      );

      const userIds = new Set(
        [token.uid, userDoc?.id, userDoc?.uid]
          .map(v => String(v || '').trim())
          .filter(Boolean)
      );

      const idMatched = Array.from(userIds).some(id => assignedIds.has(id));
      const emailMatched = Boolean(email) && assignedEmails.has(email);
      const explicitMatched = Boolean(explicitAllowedBookingIds && explicitAllowedBookingIds.includes(bookingId));

      assignedMatch = idMatched || emailMatched || explicitMatched;
      if (!assignedMatch) {
        return deny(
          403,
          'BOOKING_ACCESS_RESTRICTED',
          'Permission denied: your account is restricted to assigned bookings only, and this booking is not assigned to you.',
          { bookingExists: true, restrictedToAssignedOnly: true, assignedMatch: false }
        );
      }
    }

    // 6. Service item existence & confirmation check for UPLOAD / REPLACE
    if (serviceItemId && (action === 'UPLOAD' || action === 'REPLACE')) {
      const items = Array.isArray(bookingDoc.items) ? (bookingDoc.items as Record<string, any>[]) : [];
      const item = items.find(it => String(it?.id || '') === serviceItemId);
      if (!item) {
        return deny(
          404,
          'SERVICE_ITEM_NOT_FOUND',
          `Service item "${serviceItemId}" was not found on booking "${bookingId}".`,
          { bookingExists: true, restrictedToAssignedOnly, assignedMatch, serviceItemConfirmed: false }
        );
      }
      serviceItemConfirmed = isServiceItemConfirmedRecord(item);
      if (!serviceItemConfirmed) {
        return deny(
          400,
          'SERVICE_ITEM_NOT_CONFIRMED',
          'Tickets can only be uploaded for supplier-confirmed service items.',
          { bookingExists: true, restrictedToAssignedOnly, assignedMatch, serviceItemConfirmed: false }
        );
      }
    }
  }

  // 7. File metadata validation for UPLOAD / REPLACE
  if (file && (action === 'UPLOAD' || action === 'REPLACE')) {
    const filename = String(file.filename || '').trim();
    const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : '';
    if (!ext || !ALLOWED_TICKET_EXTENSIONS.has(ext)) {
      return deny(
        400,
        'FILE_TYPE_NOT_SUPPORTED',
        `File type not supported: ".${ext || 'unknown'}". Allowed formats: JPG, JPEG, PDF, and XLSX only.`
      );
    }
    const mime = String(file.mimeType || '').trim().toLowerCase();
    const normalizedMime = mime === 'image/jpg' ? 'image/jpeg' : mime;
    if (normalizedMime && !ALLOWED_TICKET_MIMES.has(normalizedMime)) {
      return deny(
        400,
        'FILE_MIME_NOT_SUPPORTED',
        `MIME type "${mime}" is not permitted for service item tickets.`
      );
    }
    if (typeof file.fileSize === 'number') {
      if (file.fileSize <= 0 || file.fileSize > MAX_TICKET_SIZE_BYTES) {
        return deny(
          400,
          'FILE_SIZE_INVALID',
          `File size (${file.fileSize} bytes) must be between 1 byte and 25 MB.`
        );
      }
    }
  }

  return {
    authorized: true,
    httpStatus: 200,
    action,
    actor: baseActor,
    bookingAccess: {
      checked: Boolean(bookingId),
      bookingId,
      bookingExists: bookingDoc ? true : undefined,
      restrictedToAssignedOnly,
      assignedMatch,
      serviceItemId,
      serviceItemConfirmed
    },
    storageRuleCompatibility,
    storageBucket,
    projectId
  };
}

async function fetchFirestoreDocumentAsCaller(
  collection: string,
  docId: string,
  idToken: string
): Promise<{ status: number; data: Record<string, any> | null }> {
  const url = `${getServerFirestoreBaseUrl()}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(6000)
    });
    if (res.status === 404) {
      return { status: 404, data: null };
    }
    if (!res.ok) {
      return { status: res.status, data: null };
    }
    return { status: 200, data: fromFirestoreDocument(await res.json()) };
  } catch {
    return { status: 0, data: null };
  }
}

async function probeLiveStorageBucketStatus(): Promise<{
  bucket: string;
  projectId: string;
  exists: boolean;
  httpStatus: number | null;
  detail: string;
}> {
  const { projectId } = getServerFirebaseConfig();
  const bucket = getConfiguredStorageBucket();
  try {
    const res = await fetch(
      `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?maxResults=1`,
      { method: 'GET', signal: AbortSignal.timeout(5000) }
    );
    const exists = res.status === 200 || res.status === 401 || res.status === 403;
    return {
      bucket,
      projectId,
      exists,
      httpStatus: res.status,
      detail: exists
        ? `Bucket "${bucket}" is provisioned and reachable (HTTP ${res.status}).`
        : `Bucket "${bucket}" returned HTTP ${res.status} (not provisioned or misconfigured).`
    };
  } catch (err: any) {
    return {
      bucket,
      projectId,
      exists: false,
      httpStatus: null,
      detail: err?.message || 'Unable to probe Firebase Storage bucket.'
    };
  }
}

export function createAdminServiceItemTicketRouter(): Router {
  const router = Router();

  /**
   * POST /api/admin/service-item-tickets/authorize-upload
   * Authoritatively verifies the caller's Firebase ID token, Firestore `users/{uid}` role/approval/permissions,
   * target `bookings/{bookingId}` assignment scope, Service Item confirmation state, file constraints,
   * and Firebase Storage Rules compatibility BEFORE a client SDK upload starts.
   */
  router.post('/authorize-upload', async (req: Request, res: Response): Promise<void> => {
    const bearer = extractBearerToken(req);
    if (!('idToken' in bearer)) {
      res.status(bearer.status).json({ authorized: false, errorCode: 'AUTH_REQUIRED', error: bearer.error });
      return;
    }

    const verified = await verifyServerFirebaseIdToken(bearer.idToken);
    if (!('token' in verified)) {
      res.status(verified.status).json({ authorized: false, errorCode: 'AUTH_INVALID', error: verified.error });
      return;
    }

    const body = (req.body || {}) as Record<string, any>;
    const rawAction = String(body.action || 'UPLOAD').trim().toUpperCase();
    const action: TicketAuthAction = (['VIEW', 'UPLOAD', 'EDIT', 'REPLACE', 'DELETE'].includes(rawAction)
      ? rawAction
      : 'UPLOAD') as TicketAuthAction;
    const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
    const serviceItemId = typeof body.serviceItemId === 'string' ? body.serviceItemId.trim() : '';

    if (!bookingId) {
      res.status(400).json({
        authorized: false,
        errorCode: 'INVALID_REQUEST',
        error: 'bookingId is required.'
      });
      return;
    }

    const [userFetch, bookingFetch] = await Promise.all([
      fetchFirestoreDocumentAsCaller('users', verified.token.uid, bearer.idToken),
      fetchFirestoreDocumentAsCaller('bookings', bookingId, bearer.idToken)
    ]);

    const decision = evaluateServiceItemTicketAuthorization({
      action,
      token: verified.token,
      userDoc: userFetch.data,
      bookingDoc: bookingFetch.data,
      bookingId,
      serviceItemId: serviceItemId || undefined,
      file: body.file && typeof body.file === 'object' ? body.file : undefined
    });

    res.status(decision.httpStatus).json({
      ...decision,
      error: decision.authorized ? undefined : decision.reason
    });
  });

  /**
   * GET /api/admin/service-item-tickets/diagnostics
   * Authenticated internal staff diagnostic endpoint checking live bucket reachability
   * and the caller's own token/Firestore authorization status (never exposes tokens/secrets).
   */
  router.get('/diagnostics', async (req: Request, res: Response): Promise<void> => {
    const bearer = extractBearerToken(req);
    if (!('idToken' in bearer)) {
      res.status(bearer.status).json({ authorized: false, error: bearer.error });
      return;
    }

    const verified = await verifyServerFirebaseIdToken(bearer.idToken);
    if (!('token' in verified)) {
      res.status(verified.status).json({ authorized: false, error: verified.error });
      return;
    }

    const [userFetch, bucketStatus] = await Promise.all([
      fetchFirestoreDocumentAsCaller('users', verified.token.uid, bearer.idToken),
      probeLiveStorageBucketStatus()
    ]);

    const decision = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: verified.token,
      userDoc: userFetch.data
    });

    if (!decision.authorized) {
      res.status(403).json({
        authorized: false,
        errorCode: decision.errorCode,
        error: decision.reason
      });
      return;
    }

    res.status(200).json({
      authorized: true,
      actor: decision.actor,
      storageRuleCompatibility: decision.storageRuleCompatibility,
      bucket: bucketStatus,
      firestoreDatabaseId: getServerFirebaseConfig().firestoreDatabaseId
    });
  });

  return router;
}
