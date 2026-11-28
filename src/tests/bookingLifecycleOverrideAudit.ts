import assert from 'assert';
import { AppDatabase } from '../services/db';
import {
  Booking,
  BookingInvoice,
  BookingVoucher,
  PassengerComplianceDocument,
  SupplierAllocationRecord,
  User
} from '../types';
import {
  BookingLifecycleTransactionManager,
  InMemoryBookingLifecycleStore
} from '../../server/bookingLifecycleService';
import {
  evaluateAndApplyBookingStatusUpdate,
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions
} from '../services/bookingStatusEngine';
import { toB2BAgentBookingDTO } from '../services/permissionEngine';
import { DashboardMetricsService } from '../services/dashboardMetricsService';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] || null,
    get length() {
      return store.size;
    }
  };
}

if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = createMemoryStorage();
}

const masterAdmin: User = {
  id: 'master-admin-01',
  name: 'Master Admin',
  email: 'business@theunbound.in',
  role: 'SUPER_ADMIN',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const opsAdmin: User = {
  id: 'ops-admin-01',
  name: 'Operations Admin',
  email: 'ops.admin@theunbound.in',
  role: 'ADMIN',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00.000Z',
  permissions: {
    cmsOperations: {
      enabled: true,
      bookingManagement: true,
      supplierAllocation: true,
      customerManagement: true,
      leadInbox: true,
      quoteManagement: true,
      actionCenter: true,
      liveDashboard: true,
      availabilityCalendar: true,
      operationalReports: true
    },
    bookingOperations: {
      view: true,
      edit: true,
      assign_booking_agent: true,
      assign_team_member: true,
      manage_booking_status: true,
      override_booking_status: true,
      archive_booking: true,
      restore_booking: true,
      delete_booking: true,
      hard_delete_booking: false
    },
    canDeleteRecords: true
  } as any
};

const restrictedTeamMember: User = {
  id: 'staff-restricted-01',
  name: 'Junior Staff',
  email: 'junior.staff@theunbound.in',
  role: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00.000Z',
  permissions: {
    cmsOperations: { enabled: true, bookingManagement: true },
    bookingOperations: {
      view: true,
      edit: false,
      manage_booking_status: false,
      override_booking_status: false,
      archive_booking: false,
      restore_booking: false,
      delete_booking: false,
      hard_delete_booking: false
    },
    canDeleteRecords: false
  } as any
};

const b2bAgent: User = {
  id: 'agent-audit-01',
  name: 'Partner Agent',
  email: 'partner@agency.example',
  role: 'B2B_AGENT',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00.000Z'
};

function makeSeedBooking(id: string, ref: string, override?: Partial<Booking>): Booking {
  const nowIso = new Date().toISOString();
  return {
    id,
    bookingReference: ref,
    userId: b2bAgent.id,
    submittedByUserId: b2bAgent.id,
    submittingAgentId: b2bAgent.id,
    assignedAgentId: b2bAgent.id,
    agentId: b2bAgent.id,
    agentName: b2bAgent.name,
    agencyName: 'Tokyo Partner Travels',
    destination: 'Japan',
    destinationName: 'Tokyo & Kyoto Circuit',
    travelStartDate: '2026-12-10',
    travelEndDate: '2026-12-17',
    currency: 'INR',
    totalAmount: 250000,
    current_selling_price: 250000,
    original_selling_price: 250000,
    originalBookingAmount: 250000,
    finalCustomerSellingPrice: 250000,
    supplierTotalCost: 190000,
    supplierCost: 190000,
    totalNetCost: 190000,
    paidAmount: 0,
    amountPaid: 0,
    balanceDue: 250000,
    status: 'TO_BE_PROCESSED',
    paymentStatus: 'PENDING_PAYMENT',
    supplierAllocationStatus: 'UNALLOCATED',
    sourceType: 'B2B_PORTAL',
    customer: {
      name: 'Rohan Sharma',
      leadTravelerName: 'Rohan Sharma',
      email: 'rohan@example.com',
      phone: '+91-9999900000',
      totalAdults: 2,
      totalChildren: 0
    },
    items: [
      {
        id: `${id}-item-1`,
        productId: 'prod-1',
        productName: 'Tokyo Private Airport Transfer',
        category: 'TRANSFER',
        serviceDate: '2026-12-10',
        totalPax: 2,
        adults: 2,
        children: 0,
        quantity: 1,
        unitPrice: 125000,
        totalPrice: 250000,
        netCost: 190000,
        supplierCost: 190000,
        supplierPrice: 190000,
        supplierCurrency: 'INR',
        supplierId: 'sup-1',
        supplierName: 'Nippon Fleet Co',
        supplierConfirmationStatus: 'Pending'
      } as any
    ],
    passengers: [],
    paymentProofs: [],
    timeline: [],
    createdAt: nowIso,
    submittedAt: nowIso,
    updatedAt: nowIso,
    ...override
  } as Booking;
}

async function runAudit() {
  let checks = 0;
  const pass = (label: string) => {
    checks += 1;
    console.log(`PASS [${checks}]: ${label}`);
  };

  // =========================================================================
  // PART 1: Server Transaction Manager + InMemory Store
  // =========================================================================
  const store = new InMemoryBookingLifecycleStore();
  const tx = new BookingLifecycleTransactionManager(store);

  const bk1 = makeSeedBooking('bk-tx-001', 'TUB-TX-001');
  await store.saveBooking(bk1);

  const adminCaller = {
    uid: opsAdmin.id,
    email: opsAdmin.email,
    name: opsAdmin.name,
    role: opsAdmin.role,
    permissions: resolveBookingLifecyclePermissions(opsAdmin),
    idToken: 'mock-token'
  };

  const superCaller = {
    uid: masterAdmin.id,
    email: masterAdmin.email,
    name: masterAdmin.name,
    role: masterAdmin.role,
    permissions: resolveBookingLifecyclePermissions(masterAdmin),
    idToken: 'mock-super-token'
  };

  const restrictedCaller = {
    uid: restrictedTeamMember.id,
    email: restrictedTeamMember.email,
    name: restrictedTeamMember.name,
    role: restrictedTeamMember.role,
    permissions: resolveBookingLifecyclePermissions(restrictedTeamMember),
    idToken: 'mock-restricted-token'
  };

  // 1. Restricted staff cannot manually update status
  const deniedManual = await tx.updateStatus({
    bookingId: bk1.id,
    targetStatus: 'CONFIRMED',
    modeAction: 'MANUAL_UPDATE',
    source: 'ADMIN',
    caller: restrictedCaller
  });
  assert.strictEqual(deniedManual.ok, false);
  assert.strictEqual((deniedManual as any).status, 403);
  pass('Restricted team member blocked from manual status update');

  // 2. Admin manually updates status -> activates MANUAL override
  const manualRes = await tx.updateStatus({
    bookingId: bk1.id,
    targetStatus: 'CONFIRMED',
    modeAction: 'MANUAL_UPDATE',
    source: 'ADMIN',
    reason: 'Direct supplier confirmation received on call',
    idempotencyKey: 'idem-manual-1',
    caller: adminCaller
  });
  assert.strictEqual(manualRes.ok, true);
  if (manualRes.ok) {
    assert.strictEqual(manualRes.applied, true);
    assert.strictEqual(manualRes.booking.status, 'CONFIRMED');
    assert.strictEqual(manualRes.booking.statusManagementMode, 'MANUAL');
    assert.strictEqual(manualRes.booking.manualStatusOverride, true);
    assert.strictEqual(manualRes.booking.statusVersion, 2);
  }
  pass('Admin manual status update sets statusManagementMode=MANUAL & increments statusVersion');

  // 3. Idempotent replay does not duplicate history
  const replayRes = await tx.updateStatus({
    bookingId: bk1.id,
    targetStatus: 'CONFIRMED',
    modeAction: 'MANUAL_UPDATE',
    source: 'ADMIN',
    idempotencyKey: 'idem-manual-1',
    caller: adminCaller
  });
  assert.strictEqual(replayRes.ok, true);
  if (replayRes.ok) {
    assert.strictEqual(replayRes.idempotentReplay, true);
  }
  const histAfterReplay = await store.listStatusHistory(bk1.id);
  assert.strictEqual(histAfterReplay.length, 1);
  pass('Idempotency key deduplicates status update replays');

  // 4. Optimistic concurrency mismatch rejected
  const staleVersionRes = await tx.updateStatus({
    bookingId: bk1.id,
    targetStatus: 'PROCESSING',
    modeAction: 'MANUAL_UPDATE',
    source: 'ADMIN',
    expectedStatusVersion: 1,
    caller: adminCaller
  });
  assert.strictEqual(staleVersionRes.ok, false);
  assert.strictEqual((staleVersionRes as any).status, 409);
  pass('Optimistic concurrency conflict rejects stale expectedStatusVersion');

  // 5. All automated workflow sources are blocked while MANUAL override is active
  const autoSources: Array<{
    source: any;
    attempted: Booking['status'];
  }> = [
    { source: 'PAYMENT_AUTOMATION', attempted: 'PROCESSING' },
    { source: 'SUPPLIER_AUTOMATION', attempted: 'WAITING_FOR_UPDATE' },
    { source: 'COMPLETION_AUTOMATION', attempted: 'COMPLETED' },
    { source: 'CANCELLATION_AUTOMATION', attempted: 'CANCELLED' },
    { source: 'SCHEDULED_JOB', attempted: 'IN_PROGRESS' }
  ];

  for (const item of autoSources) {
    const autoRes = await tx.updateStatus({
      bookingId: bk1.id,
      targetStatus: item.attempted,
      modeAction: 'AUTOMATED_EVENT',
      source: item.source,
      caller: adminCaller
    });
    assert.strictEqual(autoRes.ok, true);
    if (autoRes.ok) {
      assert.strictEqual(autoRes.applied, false);
      assert.strictEqual(autoRes.blockedByManualOverride, true);
      assert.strictEqual(autoRes.booking.status, 'CONFIRMED');
      assert.strictEqual(autoRes.booking.statusManagementMode, 'MANUAL');
      assert.strictEqual(autoRes.historyEntry.transitionResult, 'BLOCKED_MANUAL_OVERRIDE');
    }
  }
  const storedAfterAutoBlocks = await store.getBooking(bk1.id);
  assert.strictEqual(storedAfterAutoBlocks?.status, 'CONFIRMED');
  const blockedHist = await store.listStatusHistory(bk1.id);
  assert.strictEqual(blockedHist.filter(h => h.transitionResult === 'BLOCKED_MANUAL_OVERRIDE').length, 5);
  pass('Payment/Supplier/Completion/Cancellation/Scheduled automated transitions blocked under MANUAL override with immutable audit entries');

  // 6. Concurrent manual override + automated update serialize cleanly
  const bkConcurrent = makeSeedBooking('bk-tx-conc', 'TUB-CONC-001');
  await store.saveBooking(bkConcurrent);
  const [cManual, cAuto] = await Promise.all([
    tx.updateStatus({
      bookingId: bkConcurrent.id,
      targetStatus: 'WAITING_FOR_UPDATE',
      modeAction: 'MANUAL_UPDATE',
      source: 'ADMIN',
      reason: 'Lock at waiting',
      caller: adminCaller
    }),
    tx.updateStatus({
      bookingId: bkConcurrent.id,
      targetStatus: 'CONFIRMED',
      modeAction: 'AUTOMATED_EVENT',
      source: 'SUPPLIER_AUTOMATION',
      caller: adminCaller
    })
  ]);
  assert.strictEqual(cManual.ok, true);
  assert.strictEqual(cAuto.ok, true);
  const concFinal = await store.getBooking(bkConcurrent.id);
  assert.strictEqual(concFinal?.status, 'WAITING_FOR_UPDATE');
  assert.strictEqual(concFinal?.statusManagementMode, 'MANUAL');
  pass('Concurrent manual override and automated update serialize safely with manual override winning');

  // 7. Release override preserves current status, then subsequent automated event applies
  const relRes = await tx.releaseOverride({
    bookingId: bk1.id,
    reason: 'Resume automated pipeline after confirmation call',
    caller: adminCaller
  });
  assert.strictEqual(relRes.ok, true);
  if (relRes.ok) {
    assert.strictEqual(relRes.booking.status, 'CONFIRMED'); // Preserved!
    assert.strictEqual(relRes.booking.statusManagementMode, 'AUTO');
    assert.strictEqual(relRes.booking.manualStatusOverride, false);
  }
  const postReleaseAuto = await tx.updateStatus({
    bookingId: bk1.id,
    targetStatus: 'COMPLETED',
    modeAction: 'AUTOMATED_EVENT',
    source: 'COMPLETION_AUTOMATION',
    caller: adminCaller
  });
  assert.strictEqual(postReleaseAuto.ok, true);
  if (postReleaseAuto.ok) {
    assert.strictEqual(postReleaseAuto.applied, true);
    assert.strictEqual(postReleaseAuto.blockedByManualOverride, false);
    assert.strictEqual(postReleaseAuto.booking.status, 'COMPLETED');
  }
  pass('Release override preserves current status immediately and allows subsequent automatic status transitions');

  // 8. Archive & Restore preserve manual override, status, and financials
  const bkArch = makeSeedBooking('bk-tx-arch', 'TUB-ARCH-001', {
    status: 'WAITING_FOR_UPDATE',
    statusManagementMode: 'MANUAL',
    manualStatusOverride: true,
    paidAmount: 100000
  });
  await store.saveBooking(bkArch);
  const archRes = await tx.archiveBooking({
    bookingId: bkArch.id,
    reason: 'Seasonal archival',
    caller: adminCaller
  });
  assert.strictEqual(archRes.ok, true);
  if (archRes.ok) {
    assert.strictEqual(archRes.booking.isArchived, true);
    assert.strictEqual(archRes.booking.status, 'WAITING_FOR_UPDATE');
    assert.strictEqual(archRes.booking.statusManagementMode, 'MANUAL');
    assert.strictEqual(archRes.booking.paidAmount, 100000);
  }
  const unarchRes = await tx.restoreArchivedBooking({
    bookingId: bkArch.id,
    caller: adminCaller
  });
  assert.strictEqual(unarchRes.ok, true);
  if (unarchRes.ok) {
    assert.strictEqual(unarchRes.booking.isArchived, false);
    assert.strictEqual(unarchRes.booking.status, 'WAITING_FOR_UPDATE');
    assert.strictEqual(unarchRes.booking.statusManagementMode, 'MANUAL');
    assert.strictEqual(unarchRes.booking.paidAmount, 100000);
  }
  pass('Archive & Restore preserve status, manual override state, and financials');

  // 9. Controlled Deletion: Dependency Guard, Mandatory Reason, Soft Delete, Restore, Super Admin Hard Delete
  const bkDeps = makeSeedBooking('bk-tx-deps', 'TUB-DEPS-001', {
    paidAmount: 50000,
    amountPaid: 50000,
    paymentProofs: [
      {
        id: 'pay-1',
        bookingId: 'bk-tx-deps',
        trancheLabel: 'Deposit',
        amount: 50000,
        currency: 'INR',
        method: 'BANK_TRANSFER',
        verificationStatus: 'VERIFIED',
        uploadedAt: '2026-11-28T05:00:00.000Z',
        uploadedBy: opsAdmin.id
      } as any
    ]
  });
  await store.saveBooking(bkDeps);
  store.invoices.push({ id: 'inv-1', bookingId: bkDeps.id } as BookingInvoice);
  store.vouchers.push({ id: 'vch-1', bookingId: bkDeps.id } as BookingVoucher);
  store.allocations.push({ id: 'alloc-1', bookingId: bkDeps.id } as SupplierAllocationRecord);
  store.passengerDocs.push({ id: 'pdoc-1', bookingId: bkDeps.id } as PassengerComplianceDocument);

  const missingReasonDel = await tx.deleteBooking({
    bookingId: bkDeps.id,
    reason: '   ',
    deletionType: 'SOFT',
    caller: adminCaller
  });
  assert.strictEqual(missingReasonDel.ok, false);
  assert.strictEqual((missingReasonDel as any).status, 400);

  const nonSuperHardDel = await tx.deleteBooking({
    bookingId: bkDeps.id,
    reason: 'Attempting hard delete as non-super admin',
    deletionType: 'HARD',
    confirmPermanentDelete: true,
    caller: adminCaller
  });
  assert.strictEqual(nonSuperHardDel.ok, false);
  assert.strictEqual((nonSuperHardDel as any).status, 403);

  const blockedHardDelDeps = await tx.deleteBooking({
    bookingId: bkDeps.id,
    reason: 'Super admin attempting hard delete with protected dependencies',
    deletionType: 'HARD',
    confirmPermanentDelete: true,
    caller: superCaller
  });
  assert.strictEqual(blockedHardDelDeps.ok, false);
  assert.strictEqual((blockedHardDelDeps as any).status, 409);

  const softDelOk = await tx.deleteBooking({
    bookingId: bkDeps.id,
    reason: 'Duplicate entry created in error',
    deletionType: 'SOFT',
    caller: adminCaller
  });
  assert.strictEqual(softDelOk.ok, true);
  assert.strictEqual(store.invoices.length, 1);
  assert.strictEqual(store.vouchers.length, 1);
  assert.strictEqual(store.allocations.length, 1);
  assert.strictEqual(store.passengerDocs.length, 1);
  const softStored = await store.getBooking(bkDeps.id);
  assert.strictEqual(softStored?.isDeleted, true);
  assert.strictEqual(softStored?.deletionReason, 'Duplicate entry created in error');

  const restoreDelRes = await tx.restoreDeletedBooking({
    bookingId: bkDeps.id,
    reason: 'Restored after audit verification',
    caller: adminCaller
  });
  assert.strictEqual(restoreDelRes.ok, true);
  if (restoreDelRes.ok) {
    assert.strictEqual(restoreDelRes.booking.isDeleted, false);
  }
  pass('Controlled deletion enforces mandatory reason, Super Admin RBAC, dependency guard, soft-delete preservation, and restore');

  const bkCleanHard = makeSeedBooking('bk-tx-hard', 'TUB-HARD-001', { items: [] });
  await store.saveBooking(bkCleanHard);
  const cleanHardDel = await tx.deleteBooking({
    bookingId: bkCleanHard.id,
    reason: 'Clean test booking removal',
    deletionType: 'HARD',
    confirmPermanentDelete: true,
    caller: superCaller
  });
  assert.strictEqual(cleanHardDel.ok, true);
  assert.strictEqual(await store.getBooking(bkCleanHard.id), null);
  pass('Super Admin permanent hard deletion succeeds when zero protected dependencies exist and explicit confirmation provided');

  // =========================================================================
  // PART 2: AppDatabase Operational Integration & Override Resistance
  // =========================================================================
  const db = AppDatabase.getInstance();
  const dbBookingId = `bk-db-audit-${Date.now()}`;
  const dbBooking = makeSeedBooking(dbBookingId, `TUB-DBA-${Math.floor(1000 + Math.random() * 9000)}`, {
    status: 'NEW',
    paymentProofs: [
      {
        id: 'pr-audit-1',
        bookingId: dbBookingId,
        trancheLabel: 'Full Payment',
        amount: 250000,
        currency: 'INR',
        method: 'BANK_TRANSFER',
        verificationStatus: 'PENDING_VERIFICATION',
        uploadedAt: '2026-11-28T05:00:00.000Z',
        uploadedBy: b2bAgent.id
      } as any
    ]
  });
  db.saveBooking(dbBooking, opsAdmin);

  // Admin manually sets status to PROCESSING -> locks override
  const manualDbRes = db.updateBookingStatusWithResult(
    dbBookingId,
    'PROCESSING',
    opsAdmin,
    'Manual hold during supplier negotiation',
    { modeAction: 'MANUAL_UPDATE', source: 'ADMIN' }
  );
  assert.strictEqual(manualDbRes.ok, true);
  if (manualDbRes.ok) {
    assert.strictEqual(manualDbRes.booking.status, 'PROCESSING');
    assert.strictEqual(manualDbRes.booking.statusManagementMode, 'MANUAL');
    assert.strictEqual(manualDbRes.booking.manualStatusOverride, true);
  }

  // Trigger verifyBookingPayment (real payment must still verify, status MUST NOT flip away from PROCESSING)
  db.verifyBookingPayment(dbBookingId, 'pr-audit-1', 'VERIFIED', 'Bank slip reconciled', opsAdmin);
  const afterPay = db.getBookingById(dbBookingId, opsAdmin);
  assert.strictEqual(afterPay?.paymentStatus, 'PAID');
  assert.strictEqual(afterPay?.status, 'PROCESSING');
  assert.strictEqual(afterPay?.statusManagementMode, 'MANUAL');

  // Trigger confirmServiceItem on only service item -> item becomes Confirmed, main status MUST STAY PROCESSING
  const confItemRes = db.confirmServiceItem(dbBookingId, dbBooking.items[0].id, opsAdmin);
  assert.strictEqual(confItemRes.success, true);
  const afterSupplier = db.getBookingById(dbBookingId, opsAdmin);
  assert.strictEqual(afterSupplier?.items[0].supplierConfirmationStatus, 'Confirmed');
  assert.strictEqual(afterSupplier?.supplierAllocationStatus, 'FULLY_CONFIRMED_BY_SUPPLIERS');
  assert.strictEqual(afterSupplier?.status, 'PROCESSING');
  assert.strictEqual(afterSupplier?.statusManagementMode, 'MANUAL');

  // Trigger overrideBookingConfirmation & updateBookingSupplierOps & direct saveBooking attempting overwrite
  db.overrideBookingConfirmation(dbBookingId, 'Manual confirmation check', opsAdmin);
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.status, 'PROCESSING');

  db.updateBookingSupplierOps(dbBookingId, { status: 'CONFIRMED' }, opsAdmin);
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.status, 'PROCESSING');

  const staleSaveAttempt = JSON.parse(JSON.stringify(afterSupplier!)) as Booking;
  staleSaveAttempt.status = 'COMPLETED';
  staleSaveAttempt.statusManagementMode = 'AUTO';
  staleSaveAttempt.manualStatusOverride = false;
  db.saveBooking(staleSaveAttempt, opsAdmin);
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.status, 'PROCESSING');
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.statusManagementMode, 'MANUAL');
  pass('AppDatabase payment verification, supplier confirmation, supplier ops, confirmation override, and stale saveBooking never overwrite active manual status override');

  // Release override in AppDatabase -> status preserved, then automated event updates
  const relDbRes = db.releaseBookingStatusOverride(dbBookingId, opsAdmin, 'Unlock for auto completion');
  assert.strictEqual(relDbRes.ok, true);
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.status, 'PROCESSING');
  assert.strictEqual(db.getBookingById(dbBookingId, opsAdmin)?.statusManagementMode, 'AUTO');

  const autoAfterRelease = db.applyAutomatedBookingStatusEvent(
    dbBookingId,
    'CONFIRMED',
    'SUPPLIER_AUTOMATION',
    {
      actor: opsAdmin,
      reason: 'All suppliers confirmed after override release'
    }
  );
  assert.strictEqual(autoAfterRelease.ok, true);
  assert.strictEqual(autoAfterRelease.applied, true);
  assert.strictEqual(autoAfterRelease.booking?.status, 'CONFIRMED');
  pass('AppDatabase releaseBookingStatusOverride preserves status then permits subsequent automated status updates');

  // Archive -> hidden from getAllBookings & DashboardMetrics, visible in getArchivedBookings, Restore -> returns to active
  const dbArchiveRes = db.archiveBooking(dbBookingId, opsAdmin, 'Closeout archive');
  assert.strictEqual(dbArchiveRes.ok, true);
  assert.strictEqual(db.getAllBookings().some(b => b.id === dbBookingId), false);
  assert.strictEqual(db.getArchivedBookings(opsAdmin).some(b => b.id === dbBookingId), true);
  assert.strictEqual(isBookingManualOverrideActive(db.getBookingById(dbBookingId, opsAdmin, { includeArchived: true })), false);

  const dbUnarchRes = db.restoreArchivedBooking(dbBookingId, opsAdmin, 'Reopen');
  assert.strictEqual(dbUnarchRes.ok, true);
  assert.strictEqual(db.getAllBookings().some(b => b.id === dbBookingId), true);
  pass('AppDatabase archive & restore update active/archived visibility cleanly');

  // Soft delete via secureDeleteRecordAsync -> hidden from getAllBookings, getBookingsForUser, B2B Agent getBookingById, and DashboardMetrics; visible in getDeletedBookings(admin)
  const secureDelRes = await db.secureDeleteRecordAsync('Booking', dbBookingId, opsAdmin);
  assert.strictEqual(secureDelRes.success, true);
  assert.strictEqual(db.getAllBookings().some(b => b.id === dbBookingId), false);
  assert.strictEqual(db.getBookingsForUser(b2bAgent).some(b => b.id === dbBookingId), false);
  assert.strictEqual(db.getBookingById(dbBookingId, b2bAgent, { includeDeleted: true }), null);
  assert.strictEqual(db.getBookingById(dbBookingId, restrictedTeamMember, { includeDeleted: true }), null);
  assert.strictEqual(db.getDeletedBookings(opsAdmin).some(b => b.id === dbBookingId), true);
  assert.strictEqual(db.getDeletedBookings(restrictedTeamMember).length, 0);
  pass('AppDatabase soft deletion enforces visibility isolation across active queries, B2B agents, and unpermitted staff');

  // =========================================================================
  // PART 3: DashboardMetricsService Excludes Archived & Soft-Deleted Bookings
  // =========================================================================
  const metricsSvc = DashboardMetricsService.getInstance();
  const comparison = metricsSvc.getDateInterval('THIS_MONTH');
  const todayStr = new Date().toISOString().split('T')[0];

  const metricActive = makeSeedBooking('m-act', 'TUB-M-1', {
    status: 'CONFIRMED',
    totalAmount: 100000,
    current_selling_price: 100000,
    finalCustomerSellingPrice: 100000,
    supplierTotalCost: 80000,
    paidAmount: 100000,
    amountPaid: 100000,
    balanceDue: 0,
    paymentStatus: 'PAID',
    vouchersList: [{ id: 'v-act-1', status: 'GENERATED' } as any],
    missingDocuments: []
  });
  const metricArchived = makeSeedBooking('m-arch', 'TUB-M-2', {
    status: 'CONFIRMED',
    isArchived: true,
    items: [],
    travelStartDate: todayStr,
    totalAmount: 900000,
    current_selling_price: 900000,
    finalCustomerSellingPrice: 900000,
    supplierTotalCost: 500000,
    paidAmount: 900000,
    amountPaid: 900000,
    paymentStatus: 'PAID'
  });
  const metricDeleted = makeSeedBooking('m-del', 'TUB-M-3', {
    status: 'CONFIRMED',
    isDeleted: true,
    items: [],
    travelStartDate: todayStr,
    totalAmount: 800000,
    current_selling_price: 800000,
    finalCustomerSellingPrice: 800000,
    paymentStatus: 'PENDING_PAYMENT'
  });

  const metricBookings = [metricActive, metricArchived, metricDeleted];
  const km = metricsSvc.calculateKeyMetrics({
    bookings: metricBookings,
    leads: [],
    quotes: [],
    users: [],
    suppliers: [],
    currentUser: masterAdmin,
    comparison,
    baseCurrency: 'INR'
  });
  assert.strictEqual(km.totalBookings.current, 1);
  assert.strictEqual(km.totalBookings.confirmed, 1);

  const bp = metricsSvc.calculateBusinessPerformance({
    bookings: metricBookings,
    leads: [],
    quotes: [],
    products: [],
    comparison,
    granularity: 'MONTHLY',
    baseCurrency: 'INR',
    isAuthorizedForFinance: true
  });
  assert.strictEqual(bp.funnel.bookings, 1);

  const na = metricsSvc.calculateNeedsAttention({
    leads: [],
    quotes: [],
    bookings: metricBookings,
    tasks: [],
    suppliers: []
  });
  assert.strictEqual(na.length, 0);

  const ot = metricsSvc.calculateOperationsToday({
    bookings: metricBookings,
    suppliers: [],
    todayDate: new Date()
  });
  assert.strictEqual(ot.arrivals.length, 0);

  const sysIssues = metricsSvc.calculateSystemAnalysisIssues({
    bookings: metricBookings,
    leads: [],
    quotes: [],
    suppliers: []
  });
  assert.strictEqual(sysIssues.length, 0);
  pass('DashboardMetricsService strictly excludes archived and soft-deleted bookings from all KPI, funnel, attention, today, and issue calculations');

  // =========================================================================
  // PART 4: External DTO Zero Leakage of Internal Override/Archive/Delete Metadata
  // =========================================================================
  const sensitiveBooking = makeSeedBooking('bk-dto-01', 'TUB-DTO-01', {
    status: 'CONFIRMED',
    statusManagementMode: 'MANUAL',
    manualStatusOverride: true,
    manualStatusOverrideBy: masterAdmin.id,
    manualStatusOverrideByName: masterAdmin.name,
    manualStatusOverrideReason: 'Internal commercial exception',
    isArchived: true,
    archiveReason: 'Internal audit archive',
    isDeleted: false,
    timeline: [
      {
        id: 'tl-1',
        title: 'Status Mode -> Manual Override',
        description: 'Internal override note',
        timestamp: '2026-11-28T06:00:00.000Z',
        type: 'STATUS_CHANGE',
        actorName: 'Master Admin'
      },
      {
        id: 'tl-2',
        title: 'Booking Confirmed',
        description: 'Your itinerary is confirmed.',
        timestamp: '2026-11-28T06:05:00.000Z',
        type: 'STATUS_CHANGE',
        actorName: 'Operations'
      }
    ]
  });
  const extDto = toB2BAgentBookingDTO(sensitiveBooking) as any;
  assert.strictEqual(extDto.statusManagementMode, undefined);
  assert.strictEqual(extDto.manualStatusOverride, undefined);
  assert.strictEqual(extDto.manualStatusOverrideReason, undefined);
  assert.strictEqual(extDto.isArchived, undefined);
  assert.strictEqual(extDto.archiveReason, undefined);
  assert.strictEqual(extDto.statusHistory, undefined);
  assert.strictEqual(extDto.customerTimeline.length, 1);
  assert.strictEqual(extDto.customerTimeline[0].title, 'Booking Confirmed');
  pass('toB2BAgentBookingDTO strictly isolates internal status override, archive, and delete metadata');

  // Verify static safety against evaluateAndApplyBookingStatusUpdate on deleted booking
  const deletedStatusAttempt = evaluateAndApplyBookingStatusUpdate(metricDeleted, {
    modeAction: 'MANUAL_UPDATE',
    targetStatus: 'CONFIRMED',
    source: 'ADMIN',
    actor: { uid: opsAdmin.id, name: opsAdmin.name, role: opsAdmin.role }
  });
  assert.strictEqual(deletedStatusAttempt.ok, false);
  pass('Deleted booking rejects status mutation until restored');

  console.log(`\nALL ${checks} BOOKING LIFECYCLE, ARCHIVE, DELETION & OVERRIDE AUDIT CHECKS PASSED!`);
}

runAudit().catch((err) => {
  console.error('AUDIT FAILED:', err);
  process.exit(1);
});
