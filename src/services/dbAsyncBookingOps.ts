import { doc, runTransaction } from 'firebase/firestore';
import { auth, db as firestoreDb } from './firebase';
import { performanceMonitor } from './performanceMonitor';
import { withBoundedTimeout } from './quotationOperationsService';
import { isInternalStaff, hasBookingOperationsPermission } from './permissionEngine';
import {
  ServiceItemDayMoveWarning,
  applyBookingServiceItemArrangement,
  applyBookingDayNarrativeUpdate,
  canEditBookingDayNarrative,
  UpdateBookingDayNarrativeParams
} from './bookingOperationsSyncService';
import { cleanForFirestore } from './db';
import type {
  Booking,
  BookingActivityTimelineEvent,
  BookingDayNarrativeAuditRecord,
  BookingItem,
  BookingOrder,
  BookingVoucher,
  ItineraryDayMetadata,
  ServiceItemItineraryChangeRecord,
  User
} from '../types';

export async function executeCommitBookingServiceItemArrangementAsync(
  dbHost: any,
  bookingId: string,
  proposedItems: BookingItem[],
  user: User | null,
  options?: {
    expectedUpdatedAt?: string;
    reason?: string;
    idempotencyKey?: string;
    firestoreCommitOverride?: (payload: {
      bookingId: string;
      expectedUpdatedAt?: string;
      candidateBooking: Booking;
    }) => Promise<{ serverBooking?: Booking } | void>;
  }
): Promise<{
  success: boolean;
  changed: boolean;
  booking?: Booking;
  auditRecords: ServiceItemItineraryChangeRecord[];
  warnings: ServiceItemDayMoveWarning[];
  affectedVoucherIds: string[];
  persistedToFirestore: boolean;
  code?: 'FORBIDDEN' | 'NOT_FOUND' | 'IN_FLIGHT' | 'CONCURRENT_MODIFICATION' | 'VALIDATION_ERROR' | 'FIRESTORE_ERROR';
  error?: string;
}> {
  // 1. Strict RBAC Enforcement
  if (!user || !isInternalStaff(user) || !hasBookingOperationsPermission(user, 'manage_service_items')) {
    return {
      success: false,
      changed: false,
      auditRecords: [],
      warnings: [],
      affectedVoucherIds: [],
      persistedToFirestore: false,
      code: 'FORBIDDEN',
      error: 'Forbidden: Only authorised internal Admin / Operations users can reorder or move booking service items.'
    };
  }

  // 2. Idempotency deduplication (prevents duplicate updates from retries / double-clicks)
  const idemKey = options?.idempotencyKey ? `${bookingId}::${options.idempotencyKey}` : '';
  if (idemKey && dbHost.completedArrangementIdempotency.has(idemKey)) {
    return dbHost.completedArrangementIdempotency.get(idemKey)!;
  }

  // 3. In-flight concurrency lock per booking
  if (dbHost.inFlightServiceItemArrangements.has(bookingId)) {
    return {
      success: false,
      changed: false,
      auditRecords: [],
      warnings: [],
      affectedVoucherIds: [],
      persistedToFirestore: false,
      code: 'IN_FLIGHT',
      error: 'An itinerary ordering update is already being saved for this booking. Please wait for it to finish.'
    };
  }

  dbHost.inFlightServiceItemArrangements.add(bookingId);
  try {
    const all: Booking[] = dbHost.getAllBookingsRaw();
    const idx = all.findIndex((b: Booking) => b.id === bookingId || b.bookingReference === bookingId);
    if (idx < 0) {
      return {
        success: false,
        changed: false,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        persistedToFirestore: false,
        code: 'NOT_FOUND',
        error: `Booking "${bookingId}" not found.`
      };
    }

    const currentBooking = all[idx];

    // 4. Local optimistic concurrency check
    if (
      options?.expectedUpdatedAt &&
      currentBooking.updatedAt &&
      currentBooking.updatedAt !== options.expectedUpdatedAt
    ) {
      const expectedMs = Date.parse(options.expectedUpdatedAt);
      const currentMs = Date.parse(currentBooking.updatedAt);
      if (!Number.isNaN(expectedMs) && !Number.isNaN(currentMs) && currentMs > expectedMs) {
        return {
          success: false,
          changed: false,
          auditRecords: [],
          warnings: [],
          affectedVoucherIds: [],
          persistedToFirestore: false,
          code: 'CONCURRENT_MODIFICATION',
          error: 'This booking was updated by another Admin while you were editing. Please reload the latest booking arrangement and retry.'
        };
      }
    }

    // 5. Pure integrity validation & arrangement calculation
    const applied = applyBookingServiceItemArrangement(currentBooking, proposedItems, user, {
      reason: options?.reason
    });
    if (!applied.success || !applied.updatedBooking) {
      return {
        success: false,
        changed: false,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        persistedToFirestore: false,
        code: 'VALIDATION_ERROR',
        error: applied.error || 'Failed to validate service item arrangement.'
      };
    }
    if (!applied.changed) {
      return {
        success: true,
        changed: false,
        booking: currentBooking,
        auditRecords: [],
        warnings: [],
        affectedVoucherIds: [],
        persistedToFirestore: false
      };
    }

    const actorName = user.displayName || user.name || 'Operations Admin';
    const nowIso = applied.updatedBooking.updatedAt;
    const activityEvents: BookingActivityTimelineEvent[] = applied.auditRecords.map((rec, i) => ({
      eventId: `act-seq-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`,
      bookingId: currentBooking.id,
      bookingItemId: rec.serviceItemId,
      serviceItemName: rec.serviceItemName,
      eventType: rec.changeType === 'MOVE_DAY' ? 'SERVICE_ITEM_MOVED_DAY' : 'SERVICE_ITEM_REORDERED',
      previousValue: `Day ${rec.previousDayNumber ?? '?'} (#${rec.previousSequence ?? '?'})`,
      newValue: `Day ${rec.newDayNumber ?? '?'} (#${rec.newSequence})`,
      actorId: user.id || 'admin',
      actorRole: user.role || 'ADMIN',
      actorName,
      timestamp: nowIso,
      metadata: {
        previousItineraryDayId: rec.previousItineraryDayId,
        newItineraryDayId: rec.newItineraryDayId,
        previousSequence: rec.previousSequence,
        newSequence: rec.newSequence,
        reason: rec.reason,
        warnings: rec.warnings
      },
      description:
        rec.changeType === 'MOVE_DAY'
          ? `Moved "${rec.serviceItemName}" from Day ${rec.previousDayNumber ?? '?'} (#${rec.previousSequence ?? '?'}) to Day ${rec.newDayNumber ?? '?'} (#${rec.newSequence})${rec.reason ? ` — ${rec.reason}` : ''}`
          : `Reordered "${rec.serviceItemName}" within Day ${rec.newDayNumber ?? '?'} from #${rec.previousSequence ?? '?'} to #${rec.newSequence}${rec.reason ? ` — ${rec.reason}` : ''}`
    }));

    const timelineAdditions = activityEvents.map(ev => ({
      id: ev.eventId,
      title: ev.description || 'Service Item Arrangement Updated',
      description: ev.description || 'Service item sequence updated.',
      timestamp: ev.timestamp,
      actor: ev.actorName || ev.actorId,
      type: 'OPERATIONAL' as const
    }));

    let committedBooking: Booking = {
      ...applied.updatedBooking,
      serviceItemActivities: [
        ...activityEvents,
        ...(applied.updatedBooking.serviceItemActivities || [])
      ],
      timeline: [
        ...timelineAdditions,
        ...(applied.updatedBooking.timeline || [])
      ]
    };

    const effectiveEmail = auth.currentUser?.email || user.email || 'business@theunbound.in';
    const effectiveUid = auth.currentUser?.uid || user.id || 'usr-admin-business';
    const effectiveRole = user.role || 'ADMIN';

    // 6. Atomic Firestore Transaction (never mutates local cache until confirmed)
    let persistedToFirestore = false;
    if (options?.firestoreCommitOverride) {
      try {
        const overrideRes = await options.firestoreCommitOverride({
          bookingId: currentBooking.id,
          expectedUpdatedAt: options.expectedUpdatedAt,
          candidateBooking: committedBooking
        });
        if (overrideRes && overrideRes.serverBooking) {
          committedBooking = overrideRes.serverBooking;
        }
        persistedToFirestore = true;
      } catch (err: any) {
        const isConflict = err?.code === 'CONCURRENT_MODIFICATION';
        return {
          success: false,
          changed: false,
          auditRecords: [],
          warnings: [],
          affectedVoucherIds: [],
          persistedToFirestore: false,
          code: isConflict ? 'CONCURRENT_MODIFICATION' : 'FIRESTORE_ERROR',
          error: err?.message || 'Firestore transaction failed. All pending changes have been safely rolled back.'
        };
      }
    } else if (typeof window !== 'undefined') {
      try {
        const bookingRef = doc(firestoreDb, 'bookings', currentBooking.id);
        const txResult = await withBoundedTimeout(
          runTransaction(firestoreDb, async (tx) => {
            const snap = await tx.get(bookingRef);
            let finalForWrite = committedBooking;

            if (snap.exists()) {
              const serverData = snap.data() as Booking;
              const serverUpdatedAt = serverData?.updatedAt;
              if (
                options?.expectedUpdatedAt &&
                serverUpdatedAt &&
                serverUpdatedAt !== options.expectedUpdatedAt
              ) {
                const expMs = Date.parse(options.expectedUpdatedAt);
                const srvMs = Date.parse(serverUpdatedAt);
                if (!Number.isNaN(expMs) && !Number.isNaN(srvMs) && srvMs > expMs) {
                  throw Object.assign(
                    new Error('Another Admin updated this booking in Firestore while you were editing. Reload the booking to review the latest order before saving.'),
                    { code: 'CONCURRENT_MODIFICATION' }
                  );
                }
              }

              const mergedBase: Booking = {
                ...currentBooking,
                ...serverData,
                id: currentBooking.id
              };
              const reApplied = applyBookingServiceItemArrangement(mergedBase, proposedItems, user, {
                reason: options?.reason,
                timestamp: nowIso
              });
              if (!reApplied.success || !reApplied.updatedBooking) {
                throw Object.assign(
                  new Error(reApplied.error || 'Server state conflict during booking item reorder.'),
                  { code: 'VALIDATION_ERROR' }
                );
              }
              finalForWrite = {
                ...reApplied.updatedBooking,
                serviceItemActivities: [
                  ...activityEvents,
                  ...(reApplied.updatedBooking.serviceItemActivities || [])
                ],
                timeline: [
                  ...timelineAdditions,
                  ...(reApplied.updatedBooking.timeline || [])
                ]
              };
            }

            const firestorePayload = cleanForFirestore({
              ...finalForWrite,
              updatedBy: effectiveUid,
              updatedByRole: effectiveRole,
              updatedByEmail: effectiveEmail,
              isDeleted: false
            });
            tx.set(bookingRef, firestorePayload, { merge: true });
            return finalForWrite;
          }),
          12000,
          `Firestore transaction (bookings/${currentBooking.id})`,
          'FIRESTORE_TX_TIMEOUT'
        );

        committedBooking = txResult;
        persistedToFirestore = true;
        performanceMonitor.recordFirestoreWrite(1);
      } catch (err: any) {
        const code =
          err?.code === 'CONCURRENT_MODIFICATION'
            ? 'CONCURRENT_MODIFICATION'
            : err?.code === 'VALIDATION_ERROR'
            ? 'VALIDATION_ERROR'
            : 'FIRESTORE_ERROR';
        console.error(`[DB] Service item arrangement transaction failed (${currentBooking.id}):`, err);
        return {
          success: false,
          changed: false,
          auditRecords: [],
          warnings: [],
          affectedVoucherIds: [],
          persistedToFirestore: false,
          code,
          error:
            code === 'CONCURRENT_MODIFICATION'
              ? err.message
              : `Unable to persist service item arrangement to Firestore (${err?.message || 'transaction failed'}). No changes were saved.`
        };
      }
    }

    // 7. Commit locally ONLY AFTER Firestore confirmation (or deterministic server/Node test mode)
    const latestAll: Booking[] = dbHost.getAllBookingsRaw();
    const latestIdx = latestAll.findIndex((b: Booking) => b.id === committedBooking.id);
    if (latestIdx >= 0) {
      latestAll[latestIdx] = committedBooking;
    } else {
      latestAll.unshift(committedBooking);
    }
    dbHost.setItem('bookings', latestAll);

    // Update affected standalone voucher documents' outdated markers ONLY (never overwrite snapshots)
    if (applied.affectedVoucherIds.length > 0) {
      const allVouchers: BookingVoucher[] = dbHost.getItem('vouchers', []);
      let vouchersMutated = false;
      const updatedVouchers = allVouchers.map(v => {
        if (!applied.affectedVoucherIds.includes(v.id)) return v;
        const matchingOnBooking = (committedBooking.vouchersList || []).find(bv => bv.id === v.id);
        if (!matchingOnBooking) return v;
        vouchersMutated = true;
        const nextV: BookingVoucher = {
          ...v,
          isOutdated: true,
          outdatedReason: matchingOnBooking.outdatedReason
        };
        dbHost.syncFirestoreDoc('vouchers', nextV.id, {
          isOutdated: true,
          outdatedReason: nextV.outdatedReason
        });
        return nextV;
      });
      if (vouchersMutated) {
        dbHost.setItem('vouchers', updatedVouchers);
      }
    }

    // 8. Global System Audit Log
    const hasDayMove = applied.auditRecords.some(r => r.changeType === 'MOVE_DAY');
    const summaryLines = applied.auditRecords
      .slice(0, 6)
      .map(r =>
        r.changeType === 'MOVE_DAY'
          ? `${r.serviceItemName}: Day ${r.previousDayNumber ?? '?'} #${r.previousSequence ?? '?'} -> Day ${r.newDayNumber ?? '?'} #${r.newSequence}`
          : `${r.serviceItemName}: Day ${r.newDayNumber ?? '?'} #${r.previousSequence ?? '?'} -> #${r.newSequence}`
      )
      .join('; ');
    dbHost.logAudit(
      user,
      hasDayMove ? 'SERVICE_ITEM_MOVED_DAY' : 'SERVICE_ITEM_REORDERED',
      'Booking',
      committedBooking.id,
      `Updated service item arrangement on booking ${committedBooking.bookingReference}: ${summaryLines}${options?.reason ? ` (Reason: ${options.reason})` : ''}`
    );

    const finalResult = {
      success: true,
      changed: true,
      booking: committedBooking,
      auditRecords: applied.auditRecords,
      warnings: applied.warnings,
      affectedVoucherIds: applied.affectedVoucherIds,
      persistedToFirestore
    };
    if (idemKey) {
      dbHost.completedArrangementIdempotency.set(idemKey, finalResult);
    }
    return finalResult;
  } finally {
    dbHost.inFlightServiceItemArrangements.delete(bookingId);
  }
}

export async function executeUpdateBookingItineraryDayNarrativeAsync(
  dbHost: any,
  bookingId: string,
  params: UpdateBookingDayNarrativeParams,
  user: User | null,
  options?: {
    firestoreCommitOverride?: (bookingDoc: Booking) => Promise<void>;
  }
): Promise<{
  success: boolean;
  changed: boolean;
  booking?: Booking;
  targetDay?: ItineraryDayMetadata;
  auditRecord?: BookingDayNarrativeAuditRecord;
  affectedVoucherIds: string[];
  affectedBookingOrderIds: string[];
  persistedToFirestore: boolean;
  code?: 'UNAUTHORIZED' | 'NOT_FOUND' | 'VALIDATION_ERROR' | 'NO_CHANGES' | 'FIRESTORE_ERROR';
  error?: string;
}> {
  if (!canEditBookingDayNarrative(user) || !user) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedBookingOrderIds: [],
      persistedToFirestore: false,
      code: 'UNAUTHORIZED',
      error: 'Only authorized internal Admin staff with booking edit permissions can edit Day-Wise Narrative & Overview.'
    };
  }

  const all: Booking[] = dbHost.getAllBookingsRaw();
  const idx = all.findIndex((b: Booking) => b.id === bookingId || b.bookingReference === bookingId);
  if (idx < 0) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedBookingOrderIds: [],
      persistedToFirestore: false,
      code: 'NOT_FOUND',
      error: 'Booking not found.'
    };
  }

  const currentBooking = all[idx];
  const nowIso = new Date().toISOString();

  const applied = applyBookingDayNarrativeUpdate(currentBooking, params, user, { timestamp: nowIso });
  if (!applied.success) {
    return {
      success: false,
      changed: false,
      affectedVoucherIds: [],
      affectedBookingOrderIds: [],
      persistedToFirestore: false,
      code: applied.code || 'VALIDATION_ERROR',
      error: applied.error || 'Unable to validate Day-Wise Narrative & Overview update.'
    };
  }

  if (!applied.changed || !applied.updatedBooking || !applied.auditRecord || !applied.targetDay) {
    return {
      success: true,
      changed: false,
      booking: currentBooking,
      targetDay: applied.targetDay,
      affectedVoucherIds: [],
      affectedBookingOrderIds: [],
      persistedToFirestore: false,
      code: 'NO_CHANGES'
    };
  }

  const auditRec = applied.auditRecord;
  const adminName = user.name || user.email || user.id;
  const dayLabel = `Day ${String(auditRec.dayNumber).padStart(2, '0')}${auditRec.destinationName ? ` — ${auditRec.destinationName}` : ''}`;
  const activityEvent: BookingActivityTimelineEvent = {
    eventId: `ev-day-narr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    bookingId: currentBooking.id,
    eventType: 'DAY_NARRATIVE_UPDATED',
    previousValue: auditRec.previousNarrative || '(Empty)',
    newValue: auditRec.updatedNarrative || '(Cleared)',
    actorId: user.id,
    actorRole: user.role,
    actorName: adminName,
    timestamp: nowIso,
    description: `Updated Day-Wise Narrative & Overview for ${dayLabel} (v${auditRec.revisionVersion})${auditRec.editReason ? ` — Reason: ${auditRec.editReason}` : ''}`,
    metadata: {
      itineraryDayId: auditRec.itineraryDayId,
      dayNumber: auditRec.dayNumber,
      revisionVersion: auditRec.revisionVersion,
      affectedVoucherIds: applied.affectedVoucherIds
    }
  };

  const timelineEntry = {
    id: activityEvent.eventId,
    timestamp: nowIso,
    title: `Day ${auditRec.dayNumber} Narrative & Overview Updated (v${auditRec.revisionVersion})`,
    description: `${adminName} updated Day-Wise Narrative & Overview for ${dayLabel}${auditRec.editReason ? ` (${auditRec.editReason})` : ''}.${applied.affectedVoucherIds.length > 0 ? ` ${applied.affectedVoucherIds.length} issued voucher(s) flagged for revision while preserving historical snapshots.` : ''}`,
    actor: adminName,
    type: 'OPERATIONAL' as const
  };

  const candidateBooking: Booking = {
    ...applied.updatedBooking,
    serviceItemActivities: [activityEvent, ...(applied.updatedBooking.serviceItemActivities || [])],
    timeline: [timelineEntry, ...(applied.updatedBooking.timeline || [])]
  };

  const fbUser = auth?.currentUser;
  const effectiveUid = fbUser?.uid || user.id;
  const effectiveEmail = fbUser?.email || user.email;
  const effectiveRole = user.role;

  let persistedToFirestore = false;
  let committedBooking = candidateBooking;

  if (options?.firestoreCommitOverride) {
    try {
      await options.firestoreCommitOverride(candidateBooking);
      persistedToFirestore = true;
    } catch (err: any) {
      return {
        success: false,
        changed: false,
        affectedVoucherIds: [],
        affectedBookingOrderIds: [],
        persistedToFirestore: false,
        code: 'FIRESTORE_ERROR',
        error: `Firestore persistence failed: ${err?.message || 'Unable to save Day-Wise Narrative & Overview.'}`
      };
    }
  } else if (firestoreDb && fbUser) {
    try {
      const bookingRef = doc(firestoreDb, 'bookings', currentBooking.id);
      const txResult = await withBoundedTimeout(
        runTransaction(firestoreDb, async tx => {
          const snap = await tx.get(bookingRef);
          const serverData = snap.exists() ? (snap.data() as Booking) : null;

          let finalForWrite = candidateBooking;
          if (serverData && serverData.updatedAt && serverData.updatedAt !== currentBooking.updatedAt) {
            const reApplied = applyBookingDayNarrativeUpdate(serverData, params, user, { timestamp: nowIso });
            if (!reApplied.success || !reApplied.updatedBooking) {
              const err: any = new Error(reApplied.error || 'Day-Wise Narrative validation failed against latest booking state.');
              err.code = 'VALIDATION_ERROR';
              throw err;
            }
            finalForWrite = {
              ...reApplied.updatedBooking,
              serviceItemActivities: [
                activityEvent,
                ...(reApplied.updatedBooking.serviceItemActivities || [])
              ],
              timeline: [
                timelineEntry,
                ...(reApplied.updatedBooking.timeline || [])
              ]
            };
          }

          const firestorePayload = cleanForFirestore({
            ...finalForWrite,
            updatedBy: effectiveUid,
            updatedByRole: effectiveRole,
            updatedByEmail: effectiveEmail,
            isDeleted: false
          });
          tx.set(bookingRef, firestorePayload, { merge: true });
          return finalForWrite;
        }),
        12000,
        `Firestore transaction (bookings/${currentBooking.id})`,
        'FIRESTORE_TX_TIMEOUT'
      );

      committedBooking = txResult;
      persistedToFirestore = true;
      performanceMonitor.recordFirestoreWrite(1);
    } catch (err: any) {
      const code = err?.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'FIRESTORE_ERROR';
      console.error(`[DB] Day-Wise Narrative transaction failed (${currentBooking.id}):`, err);
      return {
        success: false,
        changed: false,
        affectedVoucherIds: [],
        affectedBookingOrderIds: [],
        persistedToFirestore: false,
        code,
        error: `Unable to persist Day-Wise Narrative & Overview to Firestore (${err?.message || 'transaction failed'}). No changes were saved.`
      };
    }
  }

  // Commit locally ONLY AFTER Firestore confirmation (or deterministic test/offline mode)
  const latestAll: Booking[] = dbHost.getAllBookingsRaw();
  const latestIdx = latestAll.findIndex((b: Booking) => b.id === committedBooking.id);
  if (latestIdx >= 0) {
    latestAll[latestIdx] = committedBooking;
  } else {
    latestAll.unshift(committedBooking);
  }
  dbHost.setItem('bookings', latestAll);

  // Flag affected standalone voucher documents as outdated WITHOUT altering their historical snapshots
  if (applied.affectedVoucherIds.length > 0) {
    const allVouchers: BookingVoucher[] = dbHost.getItem('vouchers', []);
    let vouchersMutated = false;
    const updatedVouchers = allVouchers.map(v => {
      if (!applied.affectedVoucherIds.includes(v.id)) return v;
      const matchingOnBooking = (committedBooking.vouchersList || []).find(bv => bv.id === v.id);
      if (!matchingOnBooking) return v;
      vouchersMutated = true;
      const nextV: BookingVoucher = {
        ...v,
        isOutdated: true,
        outdatedReason: matchingOnBooking.outdatedReason
      };
      dbHost.syncFirestoreDoc('vouchers', nextV.id, {
        isOutdated: true,
        outdatedReason: nextV.outdatedReason
      });
      return nextV;
    });
    if (vouchersMutated) {
      dbHost.setItem('vouchers', updatedVouchers);
    }
  }

  // Flag affected active issued Booking Orders as outdated WITHOUT modifying their issued historical snapshots
  const affectedBookingOrderIds: string[] = [];
  const affectedItemSet = new Set(applied.affectedServiceItemIds);
  const allOrders: BookingOrder[] = dbHost.getItem('booking_orders', []);
  let ordersMutated = false;
  const orderOutdatedReason = `Day ${auditRec.dayNumber} Narrative & Overview was updated by ${adminName} (v${auditRec.revisionVersion}). Historical order remains preserved; create a revised Booking Order to include the updated day narrative.`;
  const nextOrders = allOrders.map(order => {
    if (order.bookingId !== committedBooking.id) return order;
    if (order.status === 'CANCELLED' || order.status === 'SUPERSEDED') return order;
    const referencesEditedDay =
      (order.items || []).some(it => {
        const itDayId = (it.itineraryDayId || it.dayId || '').trim();
        return (
          itDayId === auditRec.itineraryDayId ||
          (!itDayId && it.dayNumber === auditRec.dayNumber) ||
          affectedItemSet.has(it.serviceItemId)
        );
      }) ||
      (order.serviceItemIds || []).some(sid => affectedItemSet.has(sid));
    if (!referencesEditedDay) return order;

    affectedBookingOrderIds.push(order.id);
    ordersMutated = true;
    const flaggedOrder: BookingOrder = {
      ...order,
      isOutdated: true,
      outdatedReason: orderOutdatedReason,
      outdatedAt: nowIso
    };
    dbHost.syncFirestoreDoc('booking_orders', flaggedOrder.id, {
      isOutdated: true,
      outdatedReason: orderOutdatedReason,
      outdatedAt: nowIso
    });
    return flaggedOrder;
  });
  if (ordersMutated) {
    dbHost.setItem('booking_orders', nextOrders);
  }

  // System Audit Log
  dbHost.logAudit(
    user,
    'DAY_NARRATIVE_UPDATED',
    'Booking',
    committedBooking.id,
    `Updated Day-Wise Narrative & Overview for ${dayLabel} (v${auditRec.revisionVersion}) on booking ${committedBooking.bookingReference}${auditRec.editReason ? ` — Reason: ${auditRec.editReason}` : ''}`
  );

  return {
    success: true,
    changed: true,
    booking: committedBooking,
    targetDay: applied.targetDay,
    auditRecord: auditRec,
    affectedVoucherIds: applied.affectedVoucherIds,
    affectedBookingOrderIds,
    persistedToFirestore
  };
}
