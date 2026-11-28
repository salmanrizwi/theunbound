import {
  Booking,
  BookingInvoice,
  BookingOperationsPermissions,
  BookingStatus,
  BookingStatusHistoryItem,
  BookingStatusManagementMode,
  BookingStatusUpdateSource,
  BookingVoucher,
  PassengerComplianceDocument,
  SupplierAllocationRecord,
  User
} from '../types';

// ============================================================================
// CENTRAL BOOKING LIFECYCLE, ARCHIVE, DELETION & MANUAL STATUS OVERRIDE ENGINE
// Single Source of Truth — Shared by Frontend UI, AppDatabase & Express Backend
// ============================================================================

export const VALID_BOOKING_STATUSES: ReadonlyArray<{
  value: BookingStatus;
  label: string;
  description: string;
}> = [
  { value: 'DRAFT', label: 'Draft', description: 'Unfinished draft booking' },
  { value: 'NEW', label: 'New', description: 'Newly submitted booking awaiting initial triage' },
  { value: 'PENDING_CONFIRMATION', label: 'Pending Confirmation', description: 'Awaiting initial confirmation review' },
  { value: 'TO_BE_PROCESSED', label: 'To Be Processed', description: 'Queued for operations allocation' },
  { value: 'PROCESSING', label: 'Processing', description: 'Active supplier allocation & verification in progress' },
  { value: 'IN_PROGRESS', label: 'In Progress', description: 'Ground operations actively underway' },
  { value: 'WAITING_FOR_UPDATE', label: 'Waiting for Update', description: 'On hold pending supplier, agent, or guest update' },
  { value: 'CONFIRMED', label: 'Confirmed', description: 'Confirmed operational booking' },
  { value: 'COMPLETED', label: 'Completed', description: 'Travel & post-trip lifecycle completed' },
  { value: 'CANCELLED', label: 'Cancelled', description: 'Booking cancelled' }
];

const VALID_STATUS_SET = new Set<string>(VALID_BOOKING_STATUSES.map(s => s.value));

const AUTOMATED_SOURCES: ReadonlySet<string> = new Set([
  'PAYMENT_AUTOMATION',
  'SUPPLIER_AUTOMATION',
  'PIPELINE_AUTOMATION',
  'COMPLETION_AUTOMATION',
  'CANCELLATION_AUTOMATION',
  'CONFIRMATION_OVERRIDE',
  'SCHEDULED_JOB',
  'SYSTEM_AUTOMATION'
]);

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

export interface BookingLifecyclePermissions {
  canViewBookings: boolean;
  canManageStatus: boolean;
  canManageBookingStatus: boolean;
  canOverrideStatus: boolean;
  canReleaseOverride: boolean;
  canReleaseStatusOverride: boolean;
  canArchiveBooking: boolean;
  canRestoreArchivedBooking: boolean;
  canSoftDeleteBooking: boolean;
  canRestoreDeletedBooking: boolean;
  canHardDeleteBooking: boolean;
  canViewDeletedBookings: boolean;
  canViewArchivedBookings: boolean;
}

export function resolveBookingLifecyclePermissions(
  user: Partial<User> | Record<string, any> | null | undefined
): BookingLifecyclePermissions {
  const denyAll: BookingLifecyclePermissions = {
    canViewBookings: false,
    canManageStatus: false,
    canManageBookingStatus: false,
    canOverrideStatus: false,
    canReleaseOverride: false,
    canReleaseStatusOverride: false,
    canArchiveBooking: false,
    canRestoreArchivedBooking: false,
    canSoftDeleteBooking: false,
    canRestoreDeletedBooking: false,
    canHardDeleteBooking: false,
    canViewDeletedBookings: false,
    canViewArchivedBookings: false
  };

  if (!user) return denyAll;

  const email = String(user.email || '').trim().toLowerCase();
  const role = String(user.role || (user as any).userType || '').toUpperCase();

  if (MASTER_ADMIN_EMAILS.has(email) || role === 'SUPER_ADMIN') {
    return {
      canViewBookings: true,
      canManageStatus: true,
      canManageBookingStatus: true,
      canOverrideStatus: true,
      canReleaseOverride: true,
      canReleaseStatusOverride: true,
      canArchiveBooking: true,
      canRestoreArchivedBooking: true,
      canSoftDeleteBooking: true,
      canRestoreDeletedBooking: true,
      canHardDeleteBooking: true,
      canViewDeletedBookings: true,
      canViewArchivedBookings: true
    };
  }

  // Strictly block all external roles regardless of client-side flags
  if (
    role === 'B2B_AGENT' ||
    role === 'AGENT' ||
    role === 'AGENCY_OWNER' ||
    role === 'BUYER' ||
    role === 'VIEWER' ||
    role === 'PUBLIC' ||
    !role
  ) {
    return denyAll;
  }

  if (user.approvalStatus && user.approvalStatus !== 'APPROVED') {
    return denyAll;
  }

  const perms = user.permissions || {};
  const ops: Partial<BookingOperationsPermissions> = perms.bookingOperations || {};
  const cmsOpsEnabled = perms.cmsOperations?.enabled !== false && perms.cmsOperations?.bookingManagement !== false;

  if (role === 'ADMIN') {
    const canManage = ops.manage_booking_status !== false;
    const canOverride = ops.override_booking_status !== false;
    return {
      canViewBookings: true,
      canManageStatus: canManage,
      canManageBookingStatus: canManage,
      canOverrideStatus: canOverride,
      canReleaseOverride: canOverride,
      canReleaseStatusOverride: canOverride,
      canArchiveBooking: ops.archive_booking !== false,
      canRestoreArchivedBooking: ops.restore_booking !== false && ops.archive_booking !== false,
      canSoftDeleteBooking: ops.delete_booking !== false && perms.canDeleteRecords !== false,
      canRestoreDeletedBooking: ops.restore_booking !== false && ops.delete_booking !== false,
      canHardDeleteBooking: Boolean(ops.hard_delete_booking === true),
      canViewDeletedBookings: ops.delete_booking !== false || ops.restore_booking !== false,
      canViewArchivedBookings: true
    };
  }

  if (role === 'TEAM_MEMBER' || role === 'DMC_STAFF') {
    if (!cmsOpsEnabled && ops.view === false) {
      return denyAll;
    }
    const canDelete = Boolean(ops.delete_booking === true || perms.canDeleteRecords === true);
    const canArchive = ops.archive_booking !== undefined ? Boolean(ops.archive_booking) : Boolean(ops.edit !== false);
    const canManageStatus = ops.manage_booking_status !== undefined ? Boolean(ops.manage_booking_status) : Boolean(ops.edit !== false);
    const canOverrideStatus = ops.override_booking_status !== undefined ? Boolean(ops.override_booking_status) : canManageStatus;
    const canRestore = ops.restore_booking !== undefined ? Boolean(ops.restore_booking) : canArchive;

    return {
      canViewBookings: ops.view !== false,
      canManageStatus,
      canManageBookingStatus: canManageStatus,
      canOverrideStatus,
      canReleaseOverride: canOverrideStatus,
      canReleaseStatusOverride: canOverrideStatus,
      canArchiveBooking: canArchive,
      canRestoreArchivedBooking: canRestore,
      canSoftDeleteBooking: canDelete,
      canRestoreDeletedBooking: Boolean(ops.restore_booking === true && canDelete),
      canHardDeleteBooking: false, // Team members can NEVER permanently hard-delete bookings
      canViewDeletedBookings: canDelete,
      canViewArchivedBookings: ops.view !== false
    };
  }

  return denyAll;
}

export function isValidBookingStatusValue(status: unknown): status is BookingStatus {
  return typeof status === 'string' && VALID_STATUS_SET.has(status.trim().toUpperCase());
}

export function isAutomatedBookingStatusSource(source: unknown): boolean {
  return typeof source === 'string' && AUTOMATED_SOURCES.has(source.trim().toUpperCase());
}

export function resolveBookingStatusManagementMode(
  booking: Partial<Booking> | null | undefined
): BookingStatusManagementMode {
  if (!booking) return 'AUTO';
  if (booking.statusManagementMode === 'MANUAL') return 'MANUAL';
  if (booking.statusManagementMode === 'AUTO' && booking.manualStatusOverride !== true) return 'AUTO';
  if (booking.manualStatusOverride === true) return 'MANUAL';
  return 'AUTO';
}

export function isBookingManualOverrideActive(
  booking: Partial<Booking> | null | undefined
): boolean {
  return resolveBookingStatusManagementMode(booking) === 'MANUAL';
}

export function mapBookingCustomerFacingStatus(status: BookingStatus | string): string {
  switch (status) {
    case 'NEW':
    case 'PENDING_CONFIRMATION':
      return 'Booking Received';
    case 'TO_BE_PROCESSED':
    case 'PROCESSING':
    case 'IN_PROGRESS':
      return 'Processing';
    case 'WAITING_FOR_UPDATE':
      return 'Awaiting Confirmation';
    case 'CONFIRMED':
      return 'Confirmed';
    case 'COMPLETED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
    case 'DRAFT':
      return 'Draft';
    default:
      return 'Processing';
  }
}

export interface BookingStatusUpdateRequest {
  modeAction: 'MANUAL_UPDATE' | 'AUTOMATED_EVENT' | 'RELEASE_OVERRIDE';
  targetStatus?: BookingStatus;
  source: BookingStatusUpdateSource;
  actor: {
    uid: string;
    name: string;
    role: string;
  };
  reason?: string;
  relatedReference?: string;
  idempotencyKey?: string;
  expectedStatusVersion?: number;
  timestamp?: string;
}

export type BookingStatusUpdateResult =
  | {
      ok: true;
      idempotentReplay: boolean;
      applied: boolean;
      blockedByManualOverride: boolean;
      booking: Booking;
      historyEntry: BookingStatusHistoryItem;
      message: string;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
    };

function makeHistoryId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Authoritative pure domain state-transition evaluator enforcing:
 * 1. Explicit Admin manual override priority over ALL automated workflow transitions
 * 2. Explicit release ("Resume Automatic Status Updates") preserving current status
 * 3. Optimistic concurrency control (`statusVersion`)
 * 4. Idempotency deduplication (`idempotencyKey`)
 * 5. Complete immutable audit/status-history entry generation (applied & blocked)
 */
export function evaluateAndApplyBookingStatusUpdate(
  booking: Booking,
  request: BookingStatusUpdateRequest
): BookingStatusUpdateResult {
  if (!booking) {
    return { ok: false, statusCode: 404, error: 'Booking record not found.' };
  }

  if (booking.isDeleted) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Cannot modify booking status while the booking is deleted. Restore the booking first.'
    };
  }

  const existingHistory = Array.isArray(booking.statusHistory) ? booking.statusHistory : [];
  if (request.idempotencyKey) {
    const replayEntry = existingHistory.find(
      h => h.idempotencyKey && h.idempotencyKey === request.idempotencyKey
    );
    if (replayEntry) {
      return {
        ok: true,
        idempotentReplay: true,
        applied: replayEntry.applied !== false && replayEntry.transitionResult !== 'BLOCKED_MANUAL_OVERRIDE',
        blockedByManualOverride: replayEntry.transitionResult === 'BLOCKED_MANUAL_OVERRIDE',
        booking: JSON.parse(JSON.stringify(booking)),
        historyEntry: replayEntry,
        message: 'Idempotent replay of prior status transition.'
      };
    }
  }

  const currentVersion = Number(booking.statusVersion || 1);
  if (
    request.expectedStatusVersion !== undefined &&
    Number.isFinite(Number(request.expectedStatusVersion)) &&
    Number(request.expectedStatusVersion) !== currentVersion
  ) {
    return {
      ok: false,
      statusCode: 409,
      error: `Booking status version conflict: expected v${request.expectedStatusVersion}, current v${currentVersion}. Reload latest booking state and retry.`
    };
  }

  const timestamp = request.timestamp || new Date().toISOString();
  const currentMode = resolveBookingStatusManagementMode(booking);
  const currentStatus = booking.status;
  const clone: Booking = JSON.parse(JSON.stringify(booking));

  // -------------------------------------------------------------------------
  // 1. RELEASE OVERRIDE ("Resume Automatic Status Updates") — preserves status
  // -------------------------------------------------------------------------
  if (request.modeAction === 'RELEASE_OVERRIDE') {
    const nextVersion = currentVersion + 1;
    const reason =
      request.reason?.trim() ||
      'Admin released manual status override and resumed automatic status updates.';

    const historyEntry: BookingStatusHistoryItem = {
      id: makeHistoryId('sh-rel'),
      bookingId: clone.id,
      previousStatus: currentStatus,
      newStatus: currentStatus,
      previousMode: currentMode,
      newMode: 'AUTO',
      source: request.source || 'ADMIN',
      changedBy: request.actor.uid,
      changedByName: request.actor.name,
      changedByRole: request.actor.role,
      timestamp,
      reason,
      relatedReference: request.relatedReference,
      idempotencyKey: request.idempotencyKey,
      applied: true,
      transitionResult: 'APPLIED'
    };

    clone.statusManagementMode = 'AUTO';
    clone.manualStatusOverride = false;
    clone.overrideReleasedAt = timestamp;
    clone.overrideReleasedBy = request.actor.uid;
    clone.overrideReleasedByName = request.actor.name;
    clone.overrideReleaseReason = reason;
    clone.lastStatusUpdatedAt = timestamp;
    clone.lastStatusUpdatedBy = request.actor.uid;
    clone.lastStatusUpdatedByName = request.actor.name;
    clone.lastStatusUpdateSource = request.source || 'ADMIN';
    clone.statusVersion = nextVersion;
    clone.updatedAt = timestamp;
    clone.statusHistory = [historyEntry, ...existingHistory];

    clone.timeline = [
      {
        id: makeHistoryId('tl-rel'),
        title: `Status Mode → Automatic (Status Preserved: ${currentStatus})`,
        description: reason,
        timestamp,
        type: 'STATUS_CHANGE',
        actorName: request.actor.name,
        actorRole: request.actor.role,
        performedBy: request.actor.uid,
        metadata: {
          previousMode: currentMode,
          newMode: 'AUTO',
          statusPreserved: currentStatus
        }
      },
      ...(clone.timeline || [])
    ];

    return {
      ok: true,
      idempotentReplay: false,
      applied: true,
      blockedByManualOverride: false,
      booking: clone,
      historyEntry,
      message: `Manual status override released. Booking remains "${currentStatus}" and automatic status updates have resumed.`
    };
  }

  // Validate target status for MANUAL_UPDATE / AUTOMATED_EVENT
  if (!isValidBookingStatusValue(request.targetStatus)) {
    return {
      ok: false,
      statusCode: 400,
      error: `Invalid booking status "${String(request.targetStatus || '')}". Must use an existing valid BookingStatus.`
    };
  }
  const targetStatus = request.targetStatus.trim().toUpperCase() as BookingStatus;

  // -------------------------------------------------------------------------
  // 2. AUTOMATED WORKFLOW EVENT — STRICTLY BLOCKED WHEN MANUAL OVERRIDE ACTIVE
  // -------------------------------------------------------------------------
  if (request.modeAction === 'AUTOMATED_EVENT' || isAutomatedBookingStatusSource(request.source)) {
    if (currentMode === 'MANUAL') {
      const blockedReason = `Automatic status transition (${request.source} → ${targetStatus}) blocked because Admin Manual Status Override is active (locked at "${currentStatus}").`;
      const historyEntry: BookingStatusHistoryItem = {
        id: makeHistoryId('sh-blk'),
        bookingId: clone.id,
        previousStatus: currentStatus,
        newStatus: targetStatus,
        previousMode: 'MANUAL',
        newMode: 'MANUAL',
        source: request.source,
        changedBy: request.actor.uid || 'system',
        changedByName: request.actor.name || 'Workflow Automation',
        changedByRole: request.actor.role || 'SYSTEM',
        timestamp,
        reason: request.reason?.trim() || blockedReason,
        relatedReference: request.relatedReference,
        idempotencyKey: request.idempotencyKey,
        applied: false,
        transitionResult: 'BLOCKED_MANUAL_OVERRIDE',
        blockedReason
      };

      // Status, customerFacingStatus, and manual override remain strictly unchanged.
      // Append the blocked transition attempt to immutable statusHistory for full traceability.
      clone.statusHistory = [historyEntry, ...existingHistory];

      return {
        ok: true,
        idempotentReplay: false,
        applied: false,
        blockedByManualOverride: true,
        booking: clone,
        historyEntry,
        message: blockedReason
      };
    }

    // Automatic mode is active -> apply automated transition
    const nextVersion = currentVersion + 1;
    const reason =
      request.reason?.trim() ||
      `Automatic workflow transition (${request.source}): ${currentStatus} → ${targetStatus}`;

    const historyEntry: BookingStatusHistoryItem = {
      id: makeHistoryId('sh-auto'),
      bookingId: clone.id,
      previousStatus: currentStatus,
      newStatus: targetStatus,
      previousMode: 'AUTO',
      newMode: 'AUTO',
      source: request.source,
      changedBy: request.actor.uid || 'system',
      changedByName: request.actor.name || 'Workflow Automation',
      changedByRole: request.actor.role || 'SYSTEM',
      timestamp,
      reason,
      relatedReference: request.relatedReference,
      idempotencyKey: request.idempotencyKey,
      applied: true,
      transitionResult: 'APPLIED'
    };

    clone.status = targetStatus;
    clone.customerFacingStatus = mapBookingCustomerFacingStatus(targetStatus);
    clone.statusManagementMode = 'AUTO';
    clone.manualStatusOverride = false;
    clone.lastStatusUpdatedAt = timestamp;
    clone.lastStatusUpdatedBy = request.actor.uid || 'system';
    clone.lastStatusUpdatedByName = request.actor.name || 'Workflow Automation';
    clone.lastStatusUpdateSource = request.source;
    clone.statusVersion = nextVersion;
    clone.updatedAt = timestamp;
    clone.statusHistory = [historyEntry, ...existingHistory];

    clone.timeline = [
      {
        id: makeHistoryId('tl-auto'),
        title: `Booking Status → ${targetStatus}`,
        description: reason,
        timestamp,
        type: 'STATUS_CHANGE',
        actorName: request.actor.name || 'Workflow Automation',
        actorRole: request.actor.role || 'SYSTEM',
        performedBy: request.actor.uid || 'system'
      },
      ...(clone.timeline || [])
    ];

    return {
      ok: true,
      idempotentReplay: false,
      applied: true,
      blockedByManualOverride: false,
      booking: clone,
      historyEntry,
      message: `Booking status automatically updated to "${targetStatus}".`
    };
  }

  // -------------------------------------------------------------------------
  // 3. ADMIN MANUAL STATUS UPDATE — ACTIVATES PERSISTENT MANUAL OVERRIDE
  // -------------------------------------------------------------------------
  const nextVersion = currentVersion + 1;
  const reason =
    request.reason?.trim() ||
    `Admin manually set booking status from ${currentStatus} to ${targetStatus} (Manual Override Enabled).`;

  const historyEntry: BookingStatusHistoryItem = {
    id: makeHistoryId('sh-man'),
    bookingId: clone.id,
    previousStatus: currentStatus,
    newStatus: targetStatus,
    previousMode: currentMode,
    newMode: 'MANUAL',
    source: request.source || 'ADMIN',
    changedBy: request.actor.uid,
    changedByName: request.actor.name,
    changedByRole: request.actor.role,
    timestamp,
    reason,
    relatedReference: request.relatedReference,
    idempotencyKey: request.idempotencyKey,
    applied: true,
    transitionResult: 'APPLIED'
  };

  clone.status = targetStatus;
  clone.customerFacingStatus = mapBookingCustomerFacingStatus(targetStatus);
  clone.statusManagementMode = 'MANUAL';
  clone.manualStatusOverride = true;
  clone.manualStatusOverrideAt = timestamp;
  clone.manualStatusOverrideBy = request.actor.uid;
  clone.manualStatusOverrideByName = request.actor.name;
  clone.manualStatusOverrideReason = reason;
  clone.lastStatusUpdatedAt = timestamp;
  clone.lastStatusUpdatedBy = request.actor.uid;
  clone.lastStatusUpdatedByName = request.actor.name;
  clone.lastStatusUpdateSource = request.source || 'ADMIN';
  clone.statusVersion = nextVersion;
  clone.updatedAt = timestamp;
  clone.statusHistory = [historyEntry, ...existingHistory];

  clone.timeline = [
    {
      id: makeHistoryId('tl-man'),
      title: `Booking Status → ${targetStatus} (Admin Manual Override)`,
      description: reason,
      timestamp,
      type: 'STATUS_CHANGE',
      actorName: request.actor.name,
      actorRole: request.actor.role,
      performedBy: request.actor.uid,
      metadata: {
        statusManagementMode: 'MANUAL',
        manualStatusOverride: true
      }
    },
    ...(clone.timeline || [])
  ];

  return {
    ok: true,
    idempotentReplay: false,
    applied: true,
    blockedByManualOverride: false,
    booking: clone,
    historyEntry,
    message: `Booking status manually updated to "${targetStatus}". Automatic status overwrites are now locked until released.`
  };
}

/**
 * Protects authoritative status, manual override flags, archive, and soft-delete flags
 * from stale or background `saveBooking()` payloads (e.g., concurrent payment/supplier/agent saves).
 */
export function mergeAuthoritativeLifecycleProtection(
  incomingBooking: Booking,
  existingRecord: Booking | undefined,
  options?: { allowLifecycleFieldWrite?: boolean }
): Booking {
  if (!existingRecord) {
    return {
      ...incomingBooking,
      statusManagementMode: resolveBookingStatusManagementMode(incomingBooking),
      manualStatusOverride: isBookingManualOverrideActive(incomingBooking),
      statusVersion: Number(incomingBooking.statusVersion || 1)
    };
  }

  const existingMode = resolveBookingStatusManagementMode(existingRecord);
  const existingVersion = Number(existingRecord.statusVersion || 1);
  const incomingVersion = Number(incomingBooking.statusVersion || 1);

  if (options?.allowLifecycleFieldWrite) {
    return {
      ...incomingBooking,
      statusManagementMode: resolveBookingStatusManagementMode(incomingBooking),
      manualStatusOverride: isBookingManualOverrideActive(incomingBooking),
      statusVersion: Math.max(existingVersion, incomingVersion)
    };
  }

  const shouldPreserveAuthoritativeStatus =
    existingMode === 'MANUAL' ||
    incomingVersion < existingVersion;

  if (!shouldPreserveAuthoritativeStatus) {
    return {
      ...incomingBooking,
      statusManagementMode: resolveBookingStatusManagementMode(incomingBooking),
      manualStatusOverride: isBookingManualOverrideActive(incomingBooking),
      statusVersion: Math.max(existingVersion, incomingVersion)
    };
  }

  return {
    ...incomingBooking,
    status: existingRecord.status,
    customerFacingStatus: existingRecord.customerFacingStatus,
    statusManagementMode: existingRecord.statusManagementMode,
    manualStatusOverride: existingRecord.manualStatusOverride,
    manualStatusOverrideAt: existingRecord.manualStatusOverrideAt,
    manualStatusOverrideBy: existingRecord.manualStatusOverrideBy,
    manualStatusOverrideByName: existingRecord.manualStatusOverrideByName,
    manualStatusOverrideReason: existingRecord.manualStatusOverrideReason,
    overrideReleasedAt: existingRecord.overrideReleasedAt,
    overrideReleasedBy: existingRecord.overrideReleasedBy,
    overrideReleasedByName: existingRecord.overrideReleasedByName,
    overrideReleaseReason: existingRecord.overrideReleaseReason,
    lastStatusUpdatedAt: existingRecord.lastStatusUpdatedAt,
    lastStatusUpdatedBy: existingRecord.lastStatusUpdatedBy,
    lastStatusUpdatedByName: existingRecord.lastStatusUpdatedByName,
    lastStatusUpdateSource: existingRecord.lastStatusUpdateSource,
    statusVersion: existingVersion,
    statusHistory:
      existingRecord.statusHistory && existingRecord.statusHistory.length >= (incomingBooking.statusHistory?.length || 0)
        ? existingRecord.statusHistory
        : incomingBooking.statusHistory,
    isArchived: existingRecord.isArchived,
    archivedAt: existingRecord.archivedAt,
    archivedBy: existingRecord.archivedBy,
    archivedByName: existingRecord.archivedByName,
    archiveReason: existingRecord.archiveReason,
    isDeleted: existingRecord.isDeleted,
    deletedAt: existingRecord.deletedAt,
    deletedBy: existingRecord.deletedBy,
    deletedByName: existingRecord.deletedByName,
    deletionReason: existingRecord.deletionReason,
    deletionType: existingRecord.deletionType
  };
}

// ============================================================================
// ARCHIVE, RESTORE & CONTROLLED DELETION DEPENDENCY GUARD
// ============================================================================

export interface BookingDeletionDependencyReport {
  bookingId: string;
  bookingReference: string;
  hasProtectedDependencies: boolean;
  canSoftDelete: boolean;
  canHardDelete: boolean;
  summary: {
    paymentProofsCount: number;
    verifiedPaymentsCount: number;
    invoicesCount: number;
    supplierAllocationsCount: number;
    vouchersCount: number;
    complianceDocumentsCount: number;
    supplierRequestsCount: number;
    auditAndHistoryCount: number;
  };
  blockingReasons: string[];
}

export function inspectBookingDeletionDependencies(
  booking: Booking,
  linked?: {
    invoices?: BookingInvoice[];
    vouchers?: BookingVoucher[];
    allocations?: SupplierAllocationRecord[];
    passengerDocs?: PassengerComplianceDocument[];
    supplierRequests?: Array<{ id?: string }>;
  }
): BookingDeletionDependencyReport {
  const paymentProofs = booking.paymentProofs || [];
  const verifiedPayments = paymentProofs.filter(p => p.verificationStatus === 'VERIFIED');
  const paidInstallments = (booking.paymentSchedule?.installments || []).filter(i => Number(i.paidAmount || 0) > 0);

  const invoiceIds = new Set<string>();
  (booking.proformaInvoiceIds || []).forEach(id => id && invoiceIds.add(id));
  (booking.uploadedInvoices || []).forEach(inv => inv?.id && invoiceIds.add(inv.id));
  (linked?.invoices || [])
    .filter(inv => inv.status !== 'DELETED')
    .forEach(inv => invoiceIds.add(inv.id));

  const allocationIds = new Set<string>();
  (booking.items || [])
    .filter(it => Boolean(it.supplierId || it.supplierName || it.consolidatedAllocationId))
    .forEach(it => allocationIds.add(it.consolidatedAllocationId || it.id));
  (booking.consolidatedAllocations || [])
    .filter(a => a.status !== 'CANCELLED' && a.status !== 'REMOVED')
    .forEach(a => allocationIds.add(a.id));
  (linked?.allocations || [])
    .filter(a => a.status !== 'CANCELLED' && a.status !== 'REMOVED')
    .forEach(a => allocationIds.add(a.id));

  const voucherIds = new Set<string>();
  if (booking.completeBookingVoucherId) voucherIds.add(booking.completeBookingVoucherId);
  (booking.activityVoucherIds || []).forEach(id => id && voucherIds.add(id));
  (booking.vouchersList || [])
    .filter(v => v.status !== 'CANCELLED')
    .forEach(v => voucherIds.add(v.id));
  (linked?.vouchers || [])
    .filter(v => v.status !== 'CANCELLED')
    .forEach(v => voucherIds.add(v.id));

  const complianceDocIds = new Set<string>();
  (booking.documentIds || []).forEach(id => id && complianceDocIds.add(id));
  (booking.passengers || []).forEach(p => {
    const paxAny = p as any;
    if (p.passportFrontUrl || p.passportBackUrl || p.panCardUrl || paxAny.visaUrl || paxAny.visaCopyUrl) {
      complianceDocIds.add(p.id);
    }
  });
  (linked?.passengerDocs || []).forEach(d => d?.id && complianceDocIds.add(d.id));

  const supplierReqIds = new Set<string>();
  (booking.supplierRequests || []).forEach((r: any, idx: number) => supplierReqIds.add(r?.id || `embedded-${idx}`));
  (linked?.supplierRequests || []).forEach((r, idx) => supplierReqIds.add(r?.id || `linked-${idx}`));
  const supplierRequestsCount = supplierReqIds.size;
  const auditAndHistoryCount =
    (booking.statusHistory?.length || 0) +
    (booking.serviceItemActivities?.length || 0) +
    (booking.proformaInvoiceAuditHistory?.length || 0);

  const summary = {
    paymentProofsCount: paymentProofs.length + paidInstallments.length,
    verifiedPaymentsCount: verifiedPayments.length + paidInstallments.length,
    invoicesCount: invoiceIds.size,
    supplierAllocationsCount: allocationIds.size,
    vouchersCount: voucherIds.size,
    complianceDocumentsCount: complianceDocIds.size,
    supplierRequestsCount,
    auditAndHistoryCount
  };

  const blockingReasons: string[] = [];
  if (summary.paymentProofsCount > 0 || Number(booking.paidAmount || booking.amountPaid || 0) > 0) {
    blockingReasons.push(
      `Linked payment record(s) exist (${Math.max(summary.paymentProofsCount, 1)} tranche/proof record).`
    );
  }
  if (summary.invoicesCount > 0) {
    blockingReasons.push(`Linked proforma/tax invoice(s) exist (${summary.invoicesCount}).`);
  }
  if (summary.supplierAllocationsCount > 0) {
    blockingReasons.push(`Linked supplier allocation(s) exist (${summary.supplierAllocationsCount}).`);
  }
  if (summary.vouchersCount > 0) {
    blockingReasons.push(`Issued booking/service voucher(s) exist (${summary.vouchersCount}).`);
  }
  if (summary.complianceDocumentsCount > 0) {
    blockingReasons.push(`Passenger compliance document(s) exist (${summary.complianceDocumentsCount}).`);
  }
  if (summary.supplierRequestsCount > 0) {
    blockingReasons.push(`Linked supplier request(s) exist (${summary.supplierRequestsCount}).`);
  }

  const hasProtectedDependencies = blockingReasons.length > 0;

  return {
    bookingId: booking.id,
    bookingReference: booking.bookingReference,
    hasProtectedDependencies,
    canSoftDelete: !booking.isDeleted,
    canHardDelete: !hasProtectedDependencies,
    summary,
    blockingReasons
  };
}

export function buildArchiveBookingState(
  booking: Booking,
  actor: { uid: string; name: string; role: string },
  reason?: string,
  timestamp = new Date().toISOString()
): Booking {
  const clone: Booking = JSON.parse(JSON.stringify(booking));
  const cleanReason = reason?.trim() || 'Archived by Admin operations';
  clone.isArchived = true;
  clone.archivedAt = timestamp;
  clone.archivedBy = actor.uid;
  clone.archivedByName = actor.name;
  clone.archiveReason = cleanReason;
  clone.updatedAt = timestamp;
  // Status, statusManagementMode, manual override, payments, allocations, docs remain 100% preserved
  clone.timeline = [
    {
      id: makeHistoryId('tl-arch'),
      title: 'Booking Archived',
      description: `Booking archived without modifying financial, supplier, or status records. Reason: ${cleanReason}`,
      timestamp,
      type: 'STATUS_CHANGE',
      actorName: actor.name,
      actorRole: actor.role,
      performedBy: actor.uid
    },
    ...(clone.timeline || [])
  ];
  return clone;
}

export function buildRestoreArchivedBookingState(
  booking: Booking,
  actor: { uid: string; name: string; role: string },
  reason?: string,
  timestamp = new Date().toISOString()
): Booking {
  const clone: Booking = JSON.parse(JSON.stringify(booking));
  const cleanReason = reason?.trim() || 'Restored from Archived Bookings by Admin';
  clone.isArchived = false;
  clone.restoredFromArchiveAt = timestamp;
  clone.restoredFromArchiveBy = actor.uid;
  clone.updatedAt = timestamp;
  // Preserves status, manual override, financials, supplier allocations, documents
  clone.timeline = [
    {
      id: makeHistoryId('tl-unarch'),
      title: 'Archived Booking Restored',
      description: `Booking restored to active pipeline (Status preserved: ${clone.status}, Mode: ${resolveBookingStatusManagementMode(clone)}). Reason: ${cleanReason}`,
      timestamp,
      type: 'STATUS_CHANGE',
      actorName: actor.name,
      actorRole: actor.role,
      performedBy: actor.uid
    },
    ...(clone.timeline || [])
  ];
  return clone;
}

export function buildSoftDeleteBookingState(
  booking: Booking,
  actor: { uid: string; name: string; role: string },
  reason: string,
  timestamp = new Date().toISOString()
): Booking {
  const cleanReason = reason?.trim();
  if (!cleanReason) {
    throw new Error('A mandatory deletion reason is required.');
  }
  const clone: Booking = JSON.parse(JSON.stringify(booking));
  clone.isDeleted = true;
  clone.deletedAt = timestamp;
  clone.deletedBy = actor.uid;
  clone.deletedByName = actor.name;
  clone.deletionReason = cleanReason;
  clone.deletionType = 'SOFT';
  clone.updatedAt = timestamp;
  clone.timeline = [
    {
      id: makeHistoryId('tl-sdel'),
      title: 'Booking Soft-Deleted',
      description: `Booking moved to restricted Deleted Bookings archive (linked financial & audit records preserved). Reason: ${cleanReason}`,
      timestamp,
      type: 'STATUS_CHANGE',
      actorName: actor.name,
      actorRole: actor.role,
      performedBy: actor.uid
    },
    ...(clone.timeline || [])
  ];
  return clone;
}

export function buildRestoreDeletedBookingState(
  booking: Booking,
  actor: { uid: string; name: string; role: string },
  reason?: string,
  timestamp = new Date().toISOString()
): Booking {
  const clone: Booking = JSON.parse(JSON.stringify(booking));
  const cleanReason = reason?.trim() || 'Restored from Deleted Bookings by Admin';
  clone.isDeleted = false;
  clone.restoredFromDeleteAt = timestamp;
  clone.restoredFromDeleteBy = actor.uid;
  clone.deletionType = undefined;
  clone.updatedAt = timestamp;
  clone.timeline = [
    {
      id: makeHistoryId('tl-rdel'),
      title: 'Deleted Booking Restored',
      description: `Booking restored from Deleted Bookings (Status preserved: ${clone.status}, Mode: ${resolveBookingStatusManagementMode(clone)}). Reason: ${cleanReason}`,
      timestamp,
      type: 'STATUS_CHANGE',
      actorName: actor.name,
      actorRole: actor.role,
      performedBy: actor.uid
    },
    ...(clone.timeline || [])
  ];
  return clone;
}
