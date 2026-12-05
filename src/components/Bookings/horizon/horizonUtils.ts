import { Booking, BookingItem, CalendarTask, Hotel, Product } from '../../../types';
import {
  OperationalItem,
  OperationalCategory,
  OperationalSpecificType,
  HorizonConflict,
  HorizonAttentionFlag,
  HorizonDailyMetrics
} from './horizonTypes';
import {
  resolveStrictProductCategory,
  type StrictResolvedProductCategory
} from '../../../services/productCategorySyncService';
import type { CanonicalCategoryId } from '../../../services/supplierAllocationEngine';

/**
 * Normalizes a date string to YYYY-MM-DD format
 */
export function normalizeDate(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const clean = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  try {
    const d = new Date(clean);
    if (!isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
  } catch {
    // fallback
  }
  return null;
}

/**
 * Adds a number of calendar days to a YYYY-MM-DD date string safely in UTC.
 */
export function addDaysToIsoDate(isoDate: string, daysToAdd: number): string | null {
  const norm = normalizeDate(isoDate);
  if (!norm) return null;
  const [y, m, d] = norm.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd));
  if (isNaN(dt.getTime())) return null;
  return dt.toISOString().split('T')[0];
}

/**
 * Checks if a specific date falls within start and end dates (inclusive)
 */
export function isDateInRange(targetDate: string, startDate?: string | null, endDate?: string | null): boolean {
  if (!startDate) return false;
  const target = normalizeDate(targetDate);
  const start = normalizeDate(startDate);
  if (!target || !start) return false;

  const end = normalizeDate(endDate) || start;
  return target >= start && target <= end;
}

function canonicalToOperationalCategory(canonicalId: CanonicalCategoryId): OperationalCategory {
  switch (canonicalId) {
    case 'HOTEL':
      return 'HOTEL';
    case 'TRANSFER':
      return 'TRANSFER';
    case 'TOUR':
      return 'TOUR';
    case 'ACTIVITY':
      return 'ACTIVITY';
    case 'GUIDE':
      return 'GUIDE';
    case 'VISA':
      return 'VISA';
    case 'YACHT':
      return 'YACHT';
    case 'FERRY':
      return 'FERRY';
    case 'RAIL':
      return 'RAIL';
    case 'RESTAURANT':
      return 'RESTAURANT';
    default:
      return 'OTHER';
  }
}

/**
 * Authoritative Category detector strictly backed by Product Management &
 * Hotel Management records.
 * NEVER infers category from productName, title, or description.
 */
export function detectCategory(
  item: BookingItem,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null,
  bookingStatus?: string
): OperationalCategory {
  const strict = resolveStrictProductCategory(item, productRecord, hotelRecord, {
    bookingStatus,
    respectConfirmedSnapshot: true
  });
  return canonicalToOperationalCategory(strict.canonicalCategoryId);
}

/**
 * Determines the specific operational sub-type for an item on a given date,
 * preserving the EXACT authoritative Product Management category label.
 */
export function determineOperationalType(
  item: BookingItem,
  strictCategory: StrictResolvedProductCategory,
  targetDate: string
): { type: OperationalSpecificType; label: string } {
  const target = normalizeDate(targetDate) || targetDate;
  const checkIn = normalizeDate(item.serviceHotelDetails?.checkInDate || item.serviceDate || item.travelDate);
  const checkOut = normalizeDate(item.serviceHotelDetails?.checkOutDate || item.serviceEndDate);

  const exactLabel = strictCategory.productCategoryLabel;

  switch (strictCategory.productCategoryId) {
    case 'HOTELS': {
      if (checkIn === target) return { type: 'HOTEL_CHECK_IN', label: exactLabel };
      if (checkOut === target) return { type: 'HOTEL_CHECK_OUT', label: exactLabel };
      if (checkIn && checkOut && target > checkIn && target < checkOut) {
        return { type: 'HOTEL_STAY', label: exactLabel };
      }
      return { type: 'HOTEL_CHECK_IN', label: exactLabel };
    }
    case 'TRANSFERS':
      return { type: 'LOCAL_TRANSFER', label: exactLabel };
    case 'PRIVATE_TOURS':
      return { type: 'PRIVATE_TOUR', label: exactLabel };
    case 'GROUP_TOURS':
      return { type: 'GROUP_TOUR', label: exactLabel };
    case 'TICKETS':
      return { type: 'TICKET_EXPERIENCE', label: exactLabel };
    case 'PRIVATE_YACHT':
      return { type: 'PRIVATE_YACHT', label: exactLabel };
    case 'FERRIES':
      return { type: 'FERRY_SERVICE', label: exactLabel };
    case 'RAIL':
    case 'SHINKANSEN':
      return { type: 'RAIL_SERVICE', label: exactLabel };
    case 'RESTAURANT':
      return { type: 'RESTAURANT_DINING', label: exactLabel };
    case 'GUIDES':
      return { type: 'GUIDE_SERVICE', label: exactLabel };
    case 'VISA_ANCILLARY':
      return { type: 'VISA_TASK', label: exactLabel };
    default:
      return { type: 'OTHER', label: exactLabel };
  }
}

/**
 * Resolves the authoritative service date for a Service Item.
 * Strictly uses Service Item date fields or explicit itinerary day offset from
 * booking.travelStartDate. NEVER infers service date from booking.createdAt.
 */
export function resolveAuthoritativeServiceItemDate(
  item: BookingItem,
  booking: Booking
): string | null {
  const direct = normalizeDate(
    item.serviceDate ||
      item.travelDate ||
      item.serviceHotelDetails?.checkInDate ||
      (item as any).pickupDate ||
      (item as any).ticketDate
  );
  if (direct) return direct;

  // If explicit itinerary dayNumber is recorded alongside booking.travelStartDate, compute exact day date
  const dayNum = Number(item.daySequence || item.dayNumber || 0);
  const bkStart = normalizeDate(booking.travelStartDate);
  if (bkStart && Number.isFinite(dayNum) && dayNum >= 1) {
    return addDaysToIsoDate(bkStart, dayNum - 1);
  }

  // Fallback to explicit booking.travelStartDate ONLY (never booking.createdAt!)
  if (bkStart) return bkStart;

  return null;
}

/**
 * Generates a deterministic, clean, readable Schedule ID linked 1:1 to a
 * Booking Service Item (stable across reordering and moving between days).
 */
export function buildStableScheduleId(
  bookingReference: string,
  serviceItemId: string,
  serviceDate: string,
  suffix?: string
): string {
  const refClean = String(bookingReference || 'BK').replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase();
  const itemTail = String(serviceItemId || 'ITEM').replace(/[^A-Za-z0-9]/g, '').slice(-5).toUpperCase();
  const dateCompact = String(serviceDate || '').replace(/-/g, '').slice(2); // YYMMDD
  return suffix
    ? `SCH-${refClean}-${itemTail}-${dateCompact}-${suffix}`
    : `SCH-${refClean}-${itemTail}-${dateCompact}`;
}

/**
 * Computes attention flags for an operational item
 */
function computeAttentionFlags(
  item: BookingItem,
  category: OperationalCategory,
  strictCategory: StrictResolvedProductCategory,
  booking: Booking
): HorizonAttentionFlag[] {
  const flags: HorizonAttentionFlag[] = [];

  if (strictCategory.categoryReviewRequired) {
    flags.push({
      id: 'category-review-required',
      type: 'CATEGORY_REVIEW_REQUIRED',
      label: 'Product Category Review Required',
      description: strictCategory.categoryReviewReason || 'Authoritative Product Management category is missing.',
      severity: 'critical'
    });
  }

  // Check supplier allocation
  if (!item.supplierId && !item.supplierName) {
    flags.push({
      id: 'missing-supplier',
      type: 'MISSING_SUPPLIER',
      label: 'Missing Supplier',
      description: 'No contracted ground supplier allocated to this service.',
      severity: 'critical'
    });
  }

  // Check supplier confirmation
  if (item.supplierId || item.supplierName) {
    const confStatus = item.supplierConfirmationStatus;
    if (confStatus === 'Supplier Reconfirmation Required') {
      flags.push({
        id: 'reconfirmation-required',
        type: 'RECONFIRMATION_REQUIRED',
        label: 'Reconfirmation Required',
        description: 'Supplier pricing or details were modified; reconfirmation required.',
        severity: 'critical'
      });
    } else if (confStatus !== 'Confirmed') {
      flags.push({
        id: 'awaiting-confirmation',
        type: 'AWAITING_CONFIRMATION',
        label: 'Awaiting Confirmation',
        description: 'Awaiting supplier confirmation reference / acknowledgement.',
        severity: 'warning'
      });
    }
  }

  // Check voucher
  if (item.voucherStatus === 'Outdated') {
    flags.push({
      id: 'outdated-voucher',
      type: 'OUTDATED_VOUCHER',
      label: 'Voucher Outdated',
      description: 'Service item was edited after voucher generation; reissue required.',
      severity: 'warning'
    });
  } else if (!item.voucherStatus || item.voucherStatus === 'Not Ready') {
    if (item.supplierConfirmationStatus === 'Confirmed') {
      flags.push({
        id: 'missing-voucher',
        type: 'MISSING_VOUCHER',
        label: 'Voucher Not Issued',
        description: 'Service confirmed with supplier but voucher has not been generated.',
        severity: 'warning'
      });
    }
  }

  // Check transfer specifics
  if (category === 'TRANSFER') {
    const pickupTime = item.serviceTransferDetails?.pickupTime || item.pickupTime || item.serviceTime;
    if (!pickupTime) {
      flags.push({
        id: 'missing-pickup-time',
        type: 'MISSING_REPORTING_TIME',
        label: 'Missing Pickup Time',
        description: 'Reporting / pickup time is not set for this transfer.',
        severity: 'warning'
      });
    }
    const pickupPoint = item.serviceTransferDetails?.pickupPoint || item.pickupLocation;
    if (!pickupPoint) {
      flags.push({
        id: 'missing-pickup-loc',
        type: 'MISSING_PICKUP_LOCATION',
        label: 'Missing Pickup Point',
        description: 'Airport terminal, hotel lobby, or station pickup address is missing.',
        severity: 'warning'
      });
    }
  }

  // Check tour / guide start time
  if (category === 'TOUR' || category === 'GUIDE') {
    const time = item.serviceTime || item.startTime;
    if (!time) {
      flags.push({
        id: 'missing-tour-time',
        type: 'MISSING_REPORTING_TIME',
        label: 'Missing Start Time',
        description: 'Start / meeting time has not been confirmed for this service.',
        severity: 'info'
      });
    }
  }

  // Check operational owner
  if (!booking.operationalOwnerName && !booking.assignedTeamMemberNameSnapshot && !item.assignedTeamMember) {
    flags.push({
      id: 'unassigned-owner',
      type: 'UNASSIGNED_OWNER',
      label: 'Unassigned Internal Owner',
      description: 'No operations team member assigned to oversee execution.',
      severity: 'info'
    });
  }

  return flags;
}

export interface ResolveOperationalItemsOptions {
  products?: Product[];
  hotels?: Hotel[];
  includeAllUpcoming?: boolean;
  ticketCountByServiceItemId?: Map<string, number>;
}

/**
 * Resolves all operational items from bookings and tasks for a given date or
 * range. Strictly backed by authoritative Service Item service dates and exact
 * Product Management categories (zero name inference, zero creation-date
 * fallback, zero duplicate Scheduled Items per serviceItemId+date).
 */
export function resolveOperationalItems(
  bookings: Booking[],
  calendarTasks: CalendarTask[],
  selectedDate: string,
  isRange: boolean = false,
  endDate?: string,
  options?: ResolveOperationalItemsOptions
): OperationalItem[] {
  const normSelected = normalizeDate(selectedDate) || selectedDate;
  const normEnd = options?.includeAllUpcoming
    ? '9999-12-31'
    : isRange && endDate
    ? (normalizeDate(endDate) || endDate)
    : normSelected;

  const productMap = new Map<string, Product>();
  (options?.products || []).forEach(p => {
    if (p?.id) productMap.set(p.id, p);
  });

  const hotelMap = new Map<string, Hotel>();
  (options?.hotels || []).forEach(h => {
    if (h?.id) hotelMap.set(h.id, h);
  });

  const itemsList: OperationalItem[] = [];
  const seenItemDateKeys = new Set<string>();

  // 1. Process active bookings and their service items
  bookings.forEach(booking => {
    if (!booking || booking.isDeleted || booking.isArchived) return;

    const items = booking.items || [];
    const customerName =
      booking.customer?.leadTravelerName ||
      booking.customer?.name ||
      (booking as any).customerName ||
      (booking as any).buyerName ||
      'Guest';
    const agencyName =
      booking.agencyName ||
      booking.customer?.agencyName ||
      booking.agentAgencySnapshot ||
      booking.b2bAgentName ||
      booking.agentNameSnapshot;

    items.forEach(item => {
      if (!item || item.isCancelled) return;

      const productRecord = item.productId ? productMap.get(item.productId) || null : null;
      const hotelRecord = (item.hotelId || item.productId)
        ? hotelMap.get(item.hotelId || item.productId || '') || null
        : null;

      const strictCategory = resolveStrictProductCategory(item, productRecord, hotelRecord, {
        bookingStatus: booking.status,
        respectConfirmedSnapshot: true
      });
      const category = canonicalToOperationalCategory(strictCategory.canonicalCategoryId);

      const checkInDate = normalizeDate(item.serviceHotelDetails?.checkInDate || item.serviceDate || item.travelDate);
      const checkOutDate = normalizeDate(item.serviceHotelDetails?.checkOutDate || item.serviceEndDate);
      const serviceDate = resolveAuthoritativeServiceItemDate(item, booking);

      // NEVER infer from booking.createdAt — skip items without any authoritative service/travel date
      if (!serviceDate && !checkInDate) return;

      const operationalDates: string[] = [];

      if (category === 'HOTEL' && checkInDate && checkOutDate && checkOutDate > checkInDate) {
        let currStr: string | null = checkInDate;
        let safetyCounter = 0;
        while (currStr && currStr <= checkOutDate && safetyCounter < 30) {
          safetyCounter++;
          if (currStr >= normSelected && currStr <= normEnd) {
            operationalDates.push(currStr);
          }
          currStr = addDaysToIsoDate(currStr, 1);
        }
      } else if (serviceDate) {
        if (serviceDate >= normSelected && serviceDate <= normEnd) {
          operationalDates.push(serviceDate);
        }
      }

      operationalDates.forEach(opDate => {
        const dedupeKey = `${booking.id}::${item.id}::${opDate}`;
        if (seenItemDateKeys.has(dedupeKey)) return;
        seenItemDateKeys.add(dedupeKey);

        const { type, label } = determineOperationalType(item, strictCategory, opDate);
        const flags = computeAttentionFlags(item, category, strictCategory, booking);

        const reportingTime = item.serviceTransferDetails?.pickupTime || item.reportingTime || item.pickupTime || item.serviceTime || undefined;
        const startTime =
          item.serviceTime ||
          item.startTime ||
          (type === 'HOTEL_CHECK_IN' ? '15:00' : type === 'HOTEL_CHECK_OUT' ? '11:00' : undefined);

        const hotelSuffix =
          type === 'HOTEL_CHECK_IN'
            ? 'IN'
            : type === 'HOTEL_CHECK_OUT'
            ? 'OUT'
            : type === 'HOTEL_STAY'
            ? 'STAY'
            : undefined;

        const scheduleId = buildStableScheduleId(
          booking.bookingReference,
          item.serviceItemId || item.id,
          opDate,
          hotelSuffix
        );

        const ticketCount =
          options?.ticketCountByServiceItemId?.get(item.id) ??
          options?.ticketCountByServiceItemId?.get(item.serviceItemId || '') ??
          ((item as any).ticketsCount || 0);

        const opItem: OperationalItem = {
          id: `${booking.id}_${item.id}_${opDate}_${type}`,
          scheduleId,
          serviceItemId: item.serviceItemId || item.id,
          productId: item.productId,
          bookingId: booking.id,
          bookingReference: booking.bookingReference,
          bookingStatus: booking.status,
          customerName,
          leadPassengerName: customerName,
          b2bAgentName: booking.agentNameSnapshot || booking.b2bAgentName,
          agencyName,
          category,
          productCategoryLabel: strictCategory.productCategoryLabel,
          productCategoryId: strictCategory.productCategoryId,
          categoryReviewRequired: strictCategory.categoryReviewRequired,
          categoryReviewReason: strictCategory.categoryReviewReason,
          categoryDriftDetected: strictCategory.categoryDriftDetected,
          liveProductCategory: strictCategory.liveProductCategory,
          operationalType: type,
          operationalTypeLabel: label,
          title: item.productName || 'Service Item',
          serviceDate: opDate,
          endDate: checkOutDate || undefined,
          dayNumber: item.daySequence || item.dayNumber,
          reportingTime,
          startTime,
          endTime: item.endTime || undefined,
          destination: item.destinationName || item.destination || booking.destinationName || 'Destination',
          hub: item.cityHub || item.city || item.hub || booking.hubName || '—',
          adults: item.adults ?? (booking.customer?.totalAdults || 1),
          children: item.children ?? (booking.customer?.totalChildren || 0),
          infants: item.infants ?? (booking.customer?.totalInfants || 0),
          totalPax: item.totalPax || (item.adults || booking.customer?.totalAdults || 1) + (item.children || 0),
          supplierId: item.supplierId,
          supplierName: item.supplierNameSnapshot || item.supplierName,
          supplierContact: item.supplierContact || item.supplierPhone,
          supplierPhone: item.supplierPhone,
          supplierEmail: item.supplierEmail,
          supplierConfirmationRef: item.supplierConfirmationRef || item.serviceHotelDetails?.confirmationNumber,
          supplierConfirmationStatus: item.supplierConfirmationStatus || 'Pending',
          operationalStatus: item.operationalStatus || 'Confirmed',
          voucherStatus: item.voucherStatus || 'Ready to Generate',
          voucherCode: item.serviceHotelDetails?.voucherCode || item.serviceSightseeingDetails?.voucherCode,
          pickupLocation:
            item.serviceTransferDetails?.pickupPoint ||
            item.pickupLocation ||
            item.meetingPoint ||
            (type === 'HOTEL_CHECK_IN' ? item.productName : undefined),
          dropoffLocation: item.serviceTransferDetails?.dropoffPoint || item.dropoffLocation,
          driverName: item.serviceTransferDetails?.driverName,
          driverPhone: item.serviceTransferDetails?.driverPhone,
          vehicleType: item.serviceTransferDetails?.vehicleType || item.vehicleType,
          licensePlate: item.serviceTransferDetails?.licensePlate,
          guideName: item.serviceSightseeingDetails?.guideName,
          guidePhone: item.serviceSightseeingDetails?.guidePhone,
          tourLanguage: item.serviceSightseeingDetails?.tourLanguage,
          hotelRoomType: item.serviceHotelDetails?.roomType,
          hotelMealPlan: item.serviceHotelDetails?.mealPlan,
          hotelConfirmationNumber: item.serviceHotelDetails?.confirmationNumber || item.supplierConfirmationRef,
          hotelCheckInDate: checkInDate || undefined,
          hotelCheckOutDate: checkOutDate || undefined,
          assignedTeamMember:
            item.assignedTeamMember ||
            booking.operationalOwnerName ||
            booking.assignedTeamMemberNameSnapshot ||
            (booking as any).accountManagerNameSnapshot,
          assignedTeamMemberId:
            item.assignedTeamMemberId ||
            booking.assignedTeamMemberId ||
            (booking as any).accountManagerId,
          operationalInstructions: item.operationalInstructions || item.importantInstructions,
          customerFacingNotes: item.customerFacingNotes,
          internalOpsNotes: item.internalOpsNotes || item.internalNotes,
          supplierPrice: item.supplierPrice,
          supplierCurrency: item.supplierCurrency,
          ticketCount,
          rawItem: item,
          rawBooking: booking,
          conflicts: [],
          attentionFlags: flags
        };

        itemsList.push(opItem);
      });
    });
  });

  // 2. Process relevant operational CalendarTasks
  calendarTasks.forEach(task => {
    if (task.status === 'COMPLETED' || task.status === 'CANCELLED') return;
    const taskDate = normalizeDate(task.dueDate || task.startDate);
    if (!taskDate || taskDate < normSelected || taskDate > normEnd) return;

    const matchedBooking = bookings.find(b => b.id === task.bookingId || b.bookingReference === task.bookingReference);

    const taskOpItem: OperationalItem = {
      id: `task_${task.id}_${taskDate}`,
      scheduleId: buildStableScheduleId(
        task.bookingReference || matchedBooking?.bookingReference || 'TASK',
        task.id,
        taskDate
      ),
      bookingId: task.bookingId || matchedBooking?.id || '',
      bookingReference: task.bookingReference || matchedBooking?.bookingReference || 'OPS-TASK',
      bookingStatus: matchedBooking?.status || 'CONFIRMED',
      customerName: matchedBooking?.customer?.name || matchedBooking?.customer?.leadTravelerName || 'Operational Task',
      leadPassengerName: matchedBooking?.customer?.leadTravelerName || 'Operations',
      b2bAgentName: matchedBooking?.agentNameSnapshot,
      agencyName: matchedBooking?.agencyName || matchedBooking?.agentAgencySnapshot,
      category: 'TASK',
      productCategoryLabel: 'Operational Task',
      operationalType: 'OPERATIONAL_TASK',
      operationalTypeLabel: 'Operational Task',
      title: task.title || task.taskName || 'Ground Dispatch Task',
      serviceDate: taskDate,
      startTime: task.startTime || task.dueTime,
      reportingTime: task.dueTime,
      destination: matchedBooking?.destinationName || 'Operations',
      hub: matchedBooking?.hubName || '—',
      adults: matchedBooking?.customer?.totalAdults || 1,
      children: matchedBooking?.customer?.totalChildren || 0,
      infants: 0,
      totalPax: matchedBooking?.customer?.totalAdults || 1,
      supplierName: task.supplierId ? 'Linked Supplier' : undefined,
      supplierConfirmationStatus: 'N/A',
      operationalStatus: 'Pending',
      voucherStatus: 'N/A',
      assignedTeamMember: task.assignedToName,
      assignedTeamMemberId: task.assignedTo,
      operationalInstructions: task.description,
      rawBooking:
        matchedBooking ||
        ({
          id: task.bookingId || 'sys-bkg',
          bookingReference: task.bookingReference || 'SYSTEM',
          status: 'CONFIRMED',
          currency: 'USD',
          totalAmount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        } as any),
      rawTask: task,
      conflicts: [],
      attentionFlags: [
        {
          id: `task-flag-${task.id}`,
          type: 'UNASSIGNED_OWNER',
          label: task.slaStatus === 'SLA_BREACHED' ? 'SLA Breached' : 'Task Due',
          description: task.description || 'Operational task due on this date.',
          severity: task.slaStatus === 'SLA_BREACHED' ? 'critical' : 'warning'
        }
      ]
    };

    itemsList.push(taskOpItem);
  });

  // 3. Compute Conflict Checks across items for the same booking on the same date
  const itemsByBookingDate = new Map<string, OperationalItem[]>();
  itemsList.forEach(item => {
    if (!item.bookingId) return;
    const key = `${item.bookingId}_${item.serviceDate}`;
    if (!itemsByBookingDate.has(key)) {
      itemsByBookingDate.set(key, []);
    }
    itemsByBookingDate.get(key)!.push(item);
  });

  itemsByBookingDate.forEach(group => {
    if (group.length <= 1) return;

    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];

        const timeA = a.startTime || a.reportingTime;
        const timeB = b.startTime || b.reportingTime;

        if (timeA && timeB && /^\d{1,2}:\d{2}/.test(timeA) && /^\d{1,2}:\d{2}/.test(timeB)) {
          const [hA, mA] = timeA.split(':').map(Number);
          const [hB, mB] = timeB.split(':').map(Number);
          const minA = hA * 60 + mA;
          const minB = hB * 60 + mB;

          const isHotel = a.category === 'HOTEL' || b.category === 'HOTEL';
          if (!isHotel && Math.abs(minA - minB) < 45) {
            a.conflicts.push({
              id: `conflict-${a.id}-${b.id}`,
              type: 'OVERLAPPING_TIME',
              title: 'Schedule Conflict',
              message: `Service starts at ${timeA}, overlapping with "${b.title}" at ${timeB}.`,
              severity: 'critical',
              conflictingItemRef: b.bookingReference,
              conflictingItemTitle: b.title
            });
            b.conflicts.push({
              id: `conflict-${b.id}-${a.id}`,
              type: 'OVERLAPPING_TIME',
              title: 'Schedule Conflict',
              message: `Service starts at ${timeB}, overlapping with "${a.title}" at ${timeA}.`,
              severity: 'critical',
              conflictingItemRef: a.bookingReference,
              conflictingItemTitle: a.title
            });
          }
        }
      }
    }
  });

  // 4. Deterministic Sort: Service Date -> Time -> Booking Reference -> Title
  return itemsList.sort((a, b) => {
    if (a.serviceDate !== b.serviceDate) {
      return a.serviceDate.localeCompare(b.serviceDate);
    }
    const timeA = a.startTime || a.reportingTime;
    const timeB = b.startTime || b.reportingTime;
    if (timeA && !timeB) return -1;
    if (!timeA && timeB) return 1;
    if (timeA && timeB && timeA !== timeB) {
      return timeA.localeCompare(timeB);
    }
    const refCmp = String(a.bookingReference || a.bookingId || '').localeCompare(
      String(b.bookingReference || b.bookingId || '')
    );
    if (refCmp !== 0) return refCmp;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });
}

/**
 * Computes summary metrics for the given operational items
 */
export function calculateDailyMetrics(items: OperationalItem[]): HorizonDailyMetrics {
  const metrics: HorizonDailyMetrics = {
    totalScheduled: items.length,
    hotelCheckIns: 0,
    hotelCheckOuts: 0,
    hotelStays: 0,
    transfers: 0,
    activitiesAndTours: 0,
    visasAndTasks: 0,
    confirmedServices: 0,
    pendingConfirmations: 0,
    missingSuppliers: 0,
    missingVouchers: 0,
    readyForDispatch: 0,
    inProgress: 0,
    completed: 0,
    cancelled: 0,
    itemsRequiringAttention: 0,
    conflictsCount: 0,
    categoryReviewCount: 0
  };

  items.forEach(item => {
    if (item.operationalType === 'HOTEL_CHECK_IN') metrics.hotelCheckIns++;
    else if (item.operationalType === 'HOTEL_CHECK_OUT') metrics.hotelCheckOuts++;
    else if (item.operationalType === 'HOTEL_STAY') metrics.hotelStays++;

    if (item.category === 'TRANSFER') metrics.transfers++;
    if (
      item.category === 'TOUR' ||
      item.category === 'ACTIVITY' ||
      item.category === 'GUIDE' ||
      item.category === 'YACHT' ||
      item.category === 'FERRY' ||
      item.category === 'RAIL' ||
      item.category === 'RESTAURANT'
    ) {
      metrics.activitiesAndTours++;
    }
    if (item.category === 'VISA' || item.category === 'TASK') metrics.visasAndTasks++;

    const opStatus = (item.operationalStatus || '').toLowerCase();
    const confStatus = (item.supplierConfirmationStatus || '').toLowerCase();

    if (confStatus === 'confirmed' || opStatus === 'confirmed') {
      metrics.confirmedServices++;
    } else {
      metrics.pendingConfirmations++;
    }

    if (opStatus.includes('ready') || opStatus.includes('dispatch')) metrics.readyForDispatch++;
    if (opStatus.includes('in progress') || opStatus.includes('ongoing')) metrics.inProgress++;
    if (opStatus.includes('completed') || opStatus.includes('finished')) metrics.completed++;
    if (opStatus.includes('cancelled')) metrics.cancelled++;

    if (!item.supplierId && !item.supplierName && item.category !== 'TASK') {
      metrics.missingSuppliers++;
    }
    if ((!item.voucherStatus || item.voucherStatus === 'Not Ready' || item.voucherStatus === 'Outdated') && item.category !== 'TASK') {
      metrics.missingVouchers++;
    }

    if (item.attentionFlags.length > 0) metrics.itemsRequiringAttention++;
    if (item.conflicts.length > 0) metrics.conflictsCount++;
    if (item.categoryReviewRequired) metrics.categoryReviewCount++;
  });

  return metrics;
}

export interface TimeSlotGroup {
  id: string;
  label: string;
  subLabel: string;
  timeRange: string;
  iconName: 'sun' | 'cloud-sun' | 'moon' | 'clock';
  items: OperationalItem[];
}

export function groupItemsByTimeSlot(items: OperationalItem[]): TimeSlotGroup[] {
  const morning: OperationalItem[] = [];
  const afternoon: OperationalItem[] = [];
  const evening: OperationalItem[] = [];
  const untimed: OperationalItem[] = [];

  items.forEach(item => {
    const time = item.startTime || item.reportingTime;
    if (!time || !/^\d{1,2}:\d{2}/.test(time)) {
      untimed.push(item);
      return;
    }

    const [h] = time.split(':').map(Number);
    if (h < 12) morning.push(item);
    else if (h < 17) afternoon.push(item);
    else evening.push(item);
  });

  return [
    {
      id: 'morning',
      label: 'Morning Operations',
      subLabel: 'Early pickups, morning services & check-outs',
      timeRange: '05:00 - 11:59',
      iconName: 'sun',
      items: morning
    },
    {
      id: 'afternoon',
      label: 'Afternoon Operations',
      subLabel: 'Midday arrivals, hotel check-ins & scheduled tours',
      timeRange: '12:00 - 16:59',
      iconName: 'cloud-sun',
      items: afternoon
    },
    {
      id: 'evening',
      label: 'Evening & Night Operations',
      subLabel: 'Dinner services, late arrivals & evening dispatches',
      timeRange: '17:00 - 23:59',
      iconName: 'moon',
      items: evening
    },
    {
      id: 'untimed',
      label: 'Flexible / Time Pending',
      subLabel: 'Open-time tickets, stays & services awaiting reporting time',
      timeRange: 'Flexible',
      iconName: 'clock',
      items: untimed
    }
  ];
}

/**
 * Formats a clean text dispatch manifest for copying to clipboard
 */
export function formatDispatchManifestMessage(item: OperationalItem): string {
  const lines: string[] = [];
  lines.push(`THEUNBOUND GROUND DISPATCH MANIFEST`);
  lines.push(`Schedule ID: ${item.scheduleId}`);
  lines.push(`Date: ${item.serviceDate}`);
  if (item.reportingTime || item.startTime) {
    lines.push(`Time: ${item.reportingTime ? `Pickup ${item.reportingTime}` : `Start ${item.startTime}`}`);
  }
  lines.push(`Service: ${item.title}`);
  lines.push(`Product Category: ${item.productCategoryLabel}`);
  lines.push(`Booking Ref: #${item.bookingReference}`);
  lines.push(`Lead Guest: ${item.leadPassengerName} (${item.totalPax} Pax: ${item.adults}A/${item.children}C)`);
  if (item.agencyName) {
    lines.push(`Agency: ${item.agencyName}`);
  }
  if (item.pickupLocation) {
    lines.push(`Pickup / Meeting: ${item.pickupLocation}`);
  }
  if (item.dropoffLocation) {
    lines.push(`Drop-off: ${item.dropoffLocation}`);
  }
  if (item.driverName) {
    lines.push(`Chauffeur: ${item.driverName} ${item.driverPhone ? `(${item.driverPhone})` : ''}`);
  }
  if (item.vehicleType) {
    lines.push(`Vehicle: ${item.vehicleType} ${item.licensePlate ? `[${item.licensePlate}]` : ''}`);
  }
  if (item.guideName) {
    lines.push(`Guide: ${item.guideName} ${item.guidePhone ? `(${item.guidePhone})` : ''} [${item.tourLanguage || 'English'}]`);
  }
  if (item.supplierName) {
    lines.push(`Supplier: ${item.supplierName} ${item.supplierConfirmationRef ? `(Ref: ${item.supplierConfirmationRef})` : ''}`);
  }
  if (item.operationalInstructions) {
    lines.push(`Instructions: ${item.operationalInstructions}`);
  }
  return lines.join('\n');
}
