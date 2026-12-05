import { Booking, BookingItem, CalendarTask, CurrencyCode, BookingStatus } from '../../../types';

export type OperationalCategory =
  | 'HOTEL'
  | 'TRANSFER'
  | 'ACTIVITY'
  | 'TOUR'
  | 'GUIDE'
  | 'VISA'
  | 'YACHT'
  | 'FERRY'
  | 'RAIL'
  | 'RESTAURANT'
  | 'TASK'
  | 'OTHER';

export type OperationalSpecificType =
  | 'HOTEL_CHECK_IN'
  | 'HOTEL_CHECK_OUT'
  | 'HOTEL_STAY'
  | 'AIRPORT_TRANSFER'
  | 'INTERCITY_TRANSFER'
  | 'LOCAL_TRANSFER'
  | 'SIGHTSEEING_TOUR'
  | 'PRIVATE_TOUR'
  | 'GROUP_TOUR'
  | 'DAILY_TOUR'
  | 'ACTIVITY'
  | 'TICKET_EXPERIENCE'
  | 'PRIVATE_YACHT'
  | 'FERRY_SERVICE'
  | 'RAIL_SERVICE'
  | 'RESTAURANT_DINING'
  | 'GUIDE_SERVICE'
  | 'VISA_TASK'
  | 'OPERATIONAL_TASK'
  | 'OTHER';

export type HorizonDatePreset =
  | 'TODAY'
  | 'TOMORROW'
  | 'NEXT_7_DAYS'
  | 'UPCOMING'
  | 'CUSTOM';

export interface HorizonConflict {
  id: string;
  type: 'OVERLAPPING_TIME' | 'CAPACITY_EXCEEDED' | 'SEQUENCING_ANOMALY' | 'TIMING_IMPOSSIBILITY';
  title: string;
  message: string;
  severity: 'warning' | 'critical';
  conflictingItemRef?: string;
  conflictingItemTitle?: string;
}

export interface HorizonAttentionFlag {
  id: string;
  type:
    | 'MISSING_SUPPLIER'
    | 'AWAITING_CONFIRMATION'
    | 'MISSING_VOUCHER'
    | 'OUTDATED_VOUCHER'
    | 'MISSING_REPORTING_TIME'
    | 'MISSING_PICKUP_LOCATION'
    | 'MISSING_DROPOFF_LOCATION'
    | 'MISSING_DRIVER'
    | 'MISSING_GUIDE'
    | 'UNASSIGNED_OWNER'
    | 'PRICE_PENDING'
    | 'RECONFIRMATION_REQUIRED'
    | 'CATEGORY_REVIEW_REQUIRED';
  label: string;
  description: string;
  severity: 'warning' | 'critical' | 'info';
}

export interface OperationalItem {
  id: string;
  /** Stable human-readable Schedule ID linked 1:1 to Booking Service Item */
  scheduleId: string;
  serviceItemId?: string;
  productId?: string;
  bookingId: string;
  bookingReference: string;
  bookingStatus: BookingStatus;
  customerName: string;
  leadPassengerName: string;
  b2bAgentName?: string;
  agencyName?: string;
  /** Internal canonical operational bucket derived strictly from authoritative Product Management category */
  category: OperationalCategory;
  /** Exact authoritative Product Management category label (never substituted or inferred) */
  productCategoryLabel: string;
  /** Authoritative ProductCategoryEnum ID from Product Management */
  productCategoryId?: string;
  /** True when category data is missing/orphaned and requires Admin review */
  categoryReviewRequired?: boolean;
  categoryReviewReason?: string;
  /** True when locked confirmed booking snapshot differs from live Product Management category */
  categoryDriftDetected?: boolean;
  liveProductCategory?: string;
  operationalType: OperationalSpecificType;
  operationalTypeLabel: string;
  title: string;
  serviceDate: string; // YYYY-MM-DD (authoritative service date only; never inferred from booking creation date)
  endDate?: string;
  dayNumber?: number;
  reportingTime?: string; // HH:mm
  startTime?: string; // HH:mm
  endTime?: string; // HH:mm
  destination: string;
  hub: string;
  adults: number;
  children: number;
  infants: number;
  totalPax: number;
  supplierId?: string;
  supplierName?: string;
  supplierContact?: string;
  supplierPhone?: string;
  supplierEmail?: string;
  supplierConfirmationRef?: string;
  supplierConfirmationStatus?: string;
  operationalStatus: string;
  voucherStatus?: string;
  voucherCode?: string;
  pickupLocation?: string;
  dropoffLocation?: string;
  driverName?: string;
  driverPhone?: string;
  vehicleType?: string;
  vehicleCapacity?: number;
  licensePlate?: string;
  guideName?: string;
  guidePhone?: string;
  tourLanguage?: string;
  hotelRoomType?: string;
  hotelMealPlan?: string;
  hotelConfirmationNumber?: string;
  hotelCheckInDate?: string;
  hotelCheckOutDate?: string;
  visaAppointmentDate?: string;
  visaTrackingNumber?: string;
  visaApprovalStatus?: string;
  assignedTeamMember?: string;
  assignedTeamMemberId?: string;
  operationalInstructions?: string;
  customerFacingNotes?: string;
  internalOpsNotes?: string;
  supplierPrice?: number;
  supplierCurrency?: CurrencyCode;
  ticketCount?: number;
  rawItem?: BookingItem;
  rawBooking: Booking;
  rawTask?: CalendarTask;
  conflicts: HorizonConflict[];
  attentionFlags: HorizonAttentionFlag[];
}

export type HorizonViewMode =
  | 'LIST'
  | 'TIMELINE'
  | 'CATEGORY'
  | 'DESTINATION'
  | 'SUPPLIER'
  | 'STATUS';

export interface OperationalHorizonFilters {
  date: string; // YYYY-MM-DD
  isRangeMode: boolean;
  endDate?: string; // YYYY-MM-DD
  datePreset?: HorizonDatePreset;
  /** Exact authoritative Product Management category label or 'ALL' or '__REVIEW_REQUIRED__' */
  category: string;
  destination: string;
  hub: string;
  supplierId: string;
  bookingStatus?: string;
  confirmationStatus?: string;
  operationalStatus: string;
  assignedTeamMember?: string;
  voucherStatus: string;
  quickFilter:
    | 'ALL'
    | 'NEEDS_ATTENTION'
    | 'MISSING_SUPPLIER'
    | 'AWAITING_CONFIRMATION'
    | 'MISSING_VOUCHER'
    | 'MISSING_REPORTING_TIME'
    | 'READY_DISPATCH'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'HAS_CONFLICTS';
  searchQuery: string;
}

export interface HorizonDailyMetrics {
  totalScheduled: number;
  hotelCheckIns: number;
  hotelCheckOuts: number;
  hotelStays: number;
  transfers: number;
  activitiesAndTours: number;
  visasAndTasks: number;
  confirmedServices: number;
  pendingConfirmations: number;
  missingSuppliers: number;
  missingVouchers: number;
  readyForDispatch: number;
  inProgress: number;
  completed: number;
  cancelled: number;
  itemsRequiringAttention: number;
  conflictsCount: number;
  categoryReviewCount: number;
}
