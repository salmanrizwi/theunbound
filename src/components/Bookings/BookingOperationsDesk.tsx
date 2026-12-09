import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Booking, User } from '../../types';
import { AppDatabase } from '../../services/db';
import { formatCurrency } from '../../services/pricingEngine';
import {
  canAccessBookingDeskSection,
  isInternalStaff,
  isExternalUser
} from '../../services/permissionEngine';
import {
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions
} from '../../services/bookingStatusEngine';
import {
  restoreArchivedBookingViaApiAsync,
  restoreDeletedBookingViaApiAsync
} from '../../services/bookingLifecycleApiService';
import { resolveUserAccountManager } from '../../services/accountManagerService';
import { resolveAuthoritativeBookingFinancials } from '../../services/bookingManualDiscountEngine';
import {
  Building2,
  ArrowLeft,
  Calendar,
  Users,
  CreditCard,
  AlertTriangle,
  CheckSquare,
  Layers,
  MessageSquare,
  Printer,
  ChevronDown,
  UserCheck,
  Ticket,
  FileCheck,
  Receipt,
  Lock,
  Archive,
  Trash2,
  RotateCcw,
  MapPin,
  SlidersHorizontal,
  PanelLeftOpen,
  PanelLeftClose
} from 'lucide-react';
import { DeskOverviewSection } from './desk/DeskOverviewSection';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { GlobalErrorBoundary } from '../common/GlobalErrorBoundary';
import { InlineBrandedModuleLoader } from '../common/BrandedLoader';

const DeskAssignmentSection = lazyWithRetry(() =>
  import('./desk/DeskAssignmentSection').then(m => ({ default: m.DeskAssignmentSection }))
);
const DeskServiceItemsSection = lazyWithRetry(() =>
  import('./desk/DeskServiceItemsSection').then(m => ({ default: m.DeskServiceItemsSection }))
);
const DeskFinancialsSection = lazyWithRetry(() =>
  import('./desk/DeskFinancialsSection').then(m => ({ default: m.DeskFinancialsSection }))
);
const DeskActivityVouchersSection = lazyWithRetry(() =>
  import('./desk/DeskActivityVouchersSection').then(m => ({ default: m.DeskActivityVouchersSection }))
);
const DeskCompleteVoucherSection = lazyWithRetry(() =>
  import('./desk/DeskCompleteVoucherSection').then(m => ({ default: m.DeskCompleteVoucherSection }))
);
const DeskProformaInvoiceSection = lazyWithRetry(() =>
  import('./desk/DeskProformaInvoiceSection').then(m => ({ default: m.DeskProformaInvoiceSection }))
);
const DeskPaymentScheduleSection = lazyWithRetry(() =>
  import('./desk/DeskPaymentScheduleSection').then(m => ({ default: m.DeskPaymentScheduleSection }))
);
const DeskTasksSection = lazyWithRetry(() =>
  import('./desk/DeskTasksSection').then(m => ({ default: m.DeskTasksSection }))
);
const DeskPassengersDocsSection = lazyWithRetry(() =>
  import('./desk/DeskPassengersDocsSection').then(m => ({ default: m.DeskPassengersDocsSection }))
);
const DeskNotesSection = lazyWithRetry(() =>
  import('./desk/DeskNotesSection').then(m => ({ default: m.DeskNotesSection }))
);

export type DeskSection =
  | 'OVERVIEW'
  | 'ASSIGNMENT'
  | 'SERVICES'
  | 'FINANCIALS'
  | 'PROFORMA_INVOICE'
  | 'PAYMENTS'
  | 'PASSENGERS'
  | 'ACTIVITY_VOUCHERS'
  | 'COMPLETE_VOUCHER'
  | 'TASKS'
  | 'NOTES'
  | 'TIMELINE';

export interface CanonicalDeskSectionMeta {
  id: Exclude<DeskSection, 'TIMELINE'>;
  order: number;
  label: string;
  subtitle: string;
}

export const BOOKING_DESK_SECTIONS: readonly CanonicalDeskSectionMeta[] = [
  {
    id: 'OVERVIEW',
    order: 1,
    label: 'Booking Overview',
    subtitle: 'Summary of booking status, travel schedule, operational readiness and commercial health'
  },
  {
    id: 'ASSIGNMENT',
    order: 2,
    label: 'Assignment & Ownership',
    subtitle: 'B2B partner agency association, assigned operational team member and account manager'
  },
  {
    id: 'SERVICES',
    order: 3,
    label: 'Service Items & Supplier Allocation',
    subtitle: 'Itinerary services, day sequence, supplier allocation, confirmation status and booking orders'
  },
  {
    id: 'FINANCIALS',
    order: 4,
    label: 'Pricing, Discounts & Financials',
    subtitle: 'Authoritative selling totals, margin analytics, approved discounts and pricing snapshots'
  },
  {
    id: 'PROFORMA_INVOICE',
    order: 5,
    label: 'Proforma Invoices & Commercial Accounts',
    subtitle: 'System-generated proforma invoices, manual uploaded bills and account reconciliation'
  },
  {
    id: 'PAYMENTS',
    order: 6,
    label: 'Payment Schedule & Instalment Tranches',
    subtitle: 'Versioned instalment tranches, recalculation workflow and verified payment receipts'
  },
  {
    id: 'PASSENGERS',
    order: 7,
    label: 'Passenger Manifest & Compliance Documents',
    subtitle: 'Passenger profiles and scoped compliance documents stored per traveller'
  },
  {
    id: 'ACTIVITY_VOUCHERS',
    order: 8,
    label: 'Activity Vouchers',
    subtitle: 'Individual and grouped excursion vouchers issued from confirmed itinerary services'
  },
  {
    id: 'COMPLETE_VOUCHER',
    order: 9,
    label: 'Complete Voucher',
    subtitle: 'Consolidated master ground voucher combining all confirmed itinerary services'
  },
  {
    id: 'TASKS',
    order: 10,
    label: 'Tasks & Follow-Ups',
    subtitle: 'Operational tasks, supplier follow-ups, due dates and team assignments'
  },
  {
    id: 'NOTES',
    order: 11,
    label: 'Notes & Updates',
    subtitle: 'Confidential internal notes, published customer updates and chronological booking activity history'
  }
] as const;

interface BookingOperationsDeskProps {
  bookingId: string;
  currentUser: User | null;
  onBack: () => void;
  initialSection?: DeskSection;
}

function normalizeDeskSection(section?: DeskSection | string): Exclude<DeskSection, 'TIMELINE'> {
  if (!section) return 'OVERVIEW';
  if (section === 'TIMELINE') return 'NOTES';
  const match = BOOKING_DESK_SECTIONS.find(s => s.id === section);
  return match ? match.id : 'OVERVIEW';
}

function computeNightCount(start?: string, end?: string): number | null {
  if (!start || !end) return null;
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24));
  return diff > 0 ? diff : null;
}

function formatCompactDate(dateStr?: string): string {
  if (!dateStr) return 'TBA';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getStatusBadgeClasses(status?: string): string {
  switch (status) {
    case 'CONFIRMED':
    case 'COMPLETED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'CANCELLED':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'ON_HOLD':
    case 'PENDING_PAYMENT':
    case 'PENDING_CONFIRMATION':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'IN_PROGRESS':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export const BookingOperationsDesk: React.FC<BookingOperationsDeskProps> = ({
  bookingId: initialBookingId,
  currentUser,
  onBack,
  initialSection = 'OVERVIEW'
}) => {
  const db = AppDatabase.getInstance();

  const isExternal = isExternalUser(currentUser);
  const isInternal = isInternalStaff(currentUser);
  const lifecyclePerms = useMemo(() => resolveBookingLifecyclePermissions(currentUser), [currentUser]);

  const [activeBookingId, setActiveBookingId] = useState(initialBookingId);
  const [notesSubView, setNotesSubView] = useState<'INTERNAL' | 'CUSTOMER' | 'UPDATES'>(
    initialSection === 'TIMELINE' ? 'UPDATES' : 'INTERNAL'
  );
  const [activeSection, setActiveSection] = useState<Exclude<DeskSection, 'TIMELINE'>>(() => {
    const normalized = normalizeDeskSection(initialSection);
    return canAccessBookingDeskSection(currentUser, normalized) ? normalized : 'OVERVIEW';
  });
  const [tabletNavExpanded, setTabletNavExpanded] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [bannerBusy, setBannerBusy] = useState(false);
  const [bannerFeedback, setBannerFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setActiveBookingId(initialBookingId);
  }, [initialBookingId]);

  useEffect(() => {
    const normalized = normalizeDeskSection(initialSection);
    if (initialSection === 'TIMELINE') {
      setNotesSubView('UPDATES');
    }
    setActiveSection(canAccessBookingDeskSection(currentUser, normalized) ? normalized : 'OVERVIEW');
  }, [initialSection, currentUser]);

  // Read accessible bookings (active for external; active + archived + permitted deleted for internal staff)
  const getAccessibleBookings = () => {
    if (isExternal) {
      return db.getBookingsForUser(currentUser);
    }
    const active = db.getAllBookings();
    const archived = lifecyclePerms.canViewArchivedBookings ? db.getArchivedBookings(currentUser) : [];
    const deleted = lifecyclePerms.canViewDeletedBookings ? db.getDeletedBookings(currentUser) : [];
    return [...active, ...archived, ...deleted];
  };

  const [allBookings, setAllBookings] = useState<Booking[]>(getAccessibleBookings);

  // Subscribe to real-time booking operations updates
  useEffect(() => {
    const unsub = db.subscribeToCollections(
      [
        'bookings',
        'booking_passenger_documents',
        'calendar_tasks',
        'b2b_tasks',
        'invoices',
        'booking_invoices',
        'uploaded_invoices',
        'vouchers',
        'job_sheets',
        'suppliers',
        'supplier_allocations',
        'supplier_requests',
        'booking_manual_discounts',
        'booking_pricing_snapshots',
        'booking_orders'
      ],
      () => {
        setAllBookings(getAccessibleBookings());
        setRefreshKey(prev => prev + 1);
      }
    );
    return () => unsub();
  }, [db, currentUser, lifecyclePerms.canViewArchivedBookings, lifecyclePerms.canViewDeletedBookings]);

  // Non-destructively backfill missing Quotation Narrative & Overview and service details once per opened booking
  const backfilledBookingIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isInternal || !activeBookingId || backfilledBookingIdsRef.current.has(activeBookingId)) {
      return;
    }
    const existing = db.getBookingById(activeBookingId, currentUser, {
      includeArchived: true,
      includeDeleted: false
    });
    if (!existing) return;
    backfilledBookingIdsRef.current.add(activeBookingId);
    if (existing.sourceQuoteId || existing.quoteId || existing.linkedQuoteId) {
      const res = db.backfillBookingFromQuotation(existing.id, currentUser);
      if (res.updated) {
        setAllBookings(getAccessibleBookings());
        setRefreshKey(prev => prev + 1);
      }
    }
  }, [db, currentUser, isInternal, activeBookingId]);

  // Active Booking (respects soft-delete / archive permissions)
  const booking = useMemo(() => {
    return (
      db.getBookingById(activeBookingId, currentUser, {
        includeArchived: isInternal,
        includeDeleted: isInternal && lifecyclePerms.canViewDeletedBookings
      }) ||
      allBookings.find(b => b.id === activeBookingId) ||
      null
    );
  }, [db, currentUser, isInternal, lifecyclePerms.canViewDeletedBookings, allBookings, activeBookingId, refreshKey]);

  const headerFinancials = useMemo(() => {
    return booking ? resolveAuthoritativeBookingFinancials(booking) : null;
  }, [booking, refreshKey]);

  const accountManager = useMemo(() => {
    if (!booking) return null;
    const agentUid = booking.submittingAgentId || booking.assignedAgentId || booking.agentId;
    if (!agentUid) return null;
    return resolveUserAccountManager(agentUid);
  }, [booking]);

  // Exact 11 Navigation Items (strictly governed by permissionEngine)
  const navItems = useMemo(() => {
    if (!booking) return [];

    const totalServices = booking.items?.length || 0;
    const unallocatedCount = booking.items?.filter(it => !it.supplierId && !it.supplierName).length || 0;
    const bookingTasks = db.getTasksForBooking(booking.id);
    const openTasks = bookingTasks.filter(t => t.status !== 'COMPLETED').length;
    const missingDocsCount = booking.missingDocuments?.length || 0;
    const notesAndUpdatesCount =
      (booking.internalNotesList?.length || 0) +
      (booking.customerUpdates?.length || 0);
    const proformaCount = db.getBookingInvoices(booking.id).length || booking.proformaInvoiceIds?.length || 0;
    const activityVoucherCount =
      (booking.vouchersList || []).filter(v => !v.isCompleteBookingVoucher && v.status !== 'CANCELLED').length ||
      booking.activityVoucherIds?.length ||
      0;
    const hasCompleteVoucher = Boolean(
      booking.completeBookingVoucherId ||
        (booking.vouchersList || []).some(v => v.isCompleteBookingVoucher && v.status !== 'CANCELLED')
    );
    const trancheCount = booking.paymentSchedule?.installments?.length || 0;
    const needsScheduleReview = Boolean(
      booking.paymentSchedule?.requiresAdjustment ||
        booking.paymentSchedule?.scheduleStatus === 'RECALCULATION_REQUIRED'
    );
    const assignedOwner =
      booking.assignedTeamMemberNameSnapshot ||
      booking.assignedTeamMemberName ||
      booking.operationalOwnerName;

    const iconMap: Record<Exclude<DeskSection, 'TIMELINE'>, React.ComponentType<{ className?: string }>> = {
      OVERVIEW: Building2,
      ASSIGNMENT: UserCheck,
      SERVICES: Layers,
      FINANCIALS: CreditCard,
      PROFORMA_INVOICE: Receipt,
      PAYMENTS: Calendar,
      PASSENGERS: Users,
      ACTIVITY_VOUCHERS: Ticket,
      COMPLETE_VOUCHER: FileCheck,
      TASKS: CheckSquare,
      NOTES: MessageSquare
    };

    const metaIndicator = (
      id: Exclude<DeskSection, 'TIMELINE'>
    ): { text: string | null; tone: 'neutral' | 'teal' | 'amber' | 'rose' } => {
      switch (id) {
        case 'OVERVIEW':
          return { text: null, tone: 'neutral' };
        case 'ASSIGNMENT':
          return assignedOwner
            ? { text: 'Assigned', tone: 'teal' }
            : { text: 'Pending', tone: 'amber' };
        case 'SERVICES':
          if (isInternal && unallocatedCount > 0) {
            return { text: `${unallocatedCount}/${totalServices}`, tone: 'amber' };
          }
          return { text: `${totalServices}`, tone: 'neutral' };
        case 'FINANCIALS':
          return headerFinancials?.paymentStatus === 'PAID'
            ? { text: 'Settled', tone: 'teal' }
            : { text: headerFinancials?.outstandingBalance ? 'Due' : null, tone: 'amber' };
        case 'PROFORMA_INVOICE':
          return proformaCount > 0 ? { text: `${proformaCount}`, tone: 'neutral' } : { text: null, tone: 'neutral' };
        case 'PAYMENTS':
          if (needsScheduleReview) return { text: 'Review', tone: 'rose' };
          return trancheCount > 0 ? { text: `${trancheCount}`, tone: 'neutral' } : { text: null, tone: 'neutral' };
        case 'PASSENGERS':
          if (missingDocsCount > 0) return { text: `${missingDocsCount} due`, tone: 'rose' };
          return { text: `${booking.passengers?.length || 0} pax`, tone: 'neutral' };
        case 'ACTIVITY_VOUCHERS':
          return activityVoucherCount > 0
            ? { text: `${activityVoucherCount}`, tone: 'teal' }
            : { text: null, tone: 'neutral' };
        case 'COMPLETE_VOUCHER':
          return hasCompleteVoucher ? { text: 'Issued', tone: 'teal' } : { text: null, tone: 'neutral' };
        case 'TASKS':
          return openTasks > 0 ? { text: `${openTasks}`, tone: 'amber' } : { text: null, tone: 'neutral' };
        case 'NOTES':
          return notesAndUpdatesCount > 0
            ? { text: `${notesAndUpdatesCount}`, tone: 'neutral' }
            : { text: null, tone: 'neutral' };
      }
    };

    return BOOKING_DESK_SECTIONS.filter(sec => canAccessBookingDeskSection(currentUser, sec.id)).map(sec => {
      const indicator = metaIndicator(sec.id);
      return {
        ...sec,
        icon: iconMap[sec.id],
        indicatorText: indicator.text,
        indicatorTone: indicator.tone
      };
    });
  }, [booking, db, currentUser, isInternal, headerFinancials]);

  const handleRefresh = () => {
    setRefreshKey(prev => prev + 1);
  };

  const handleNavigateSection = (section: DeskSection) => {
    if (section === 'TIMELINE') {
      setNotesSubView('UPDATES');
      setActiveSection(canAccessBookingDeskSection(currentUser, 'NOTES') ? 'NOTES' : 'OVERVIEW');
      setTabletNavExpanded(false);
      return;
    }
    if (canAccessBookingDeskSection(currentUser, section)) {
      setActiveSection(section);
    } else {
      setActiveSection('OVERVIEW');
    }
    setTabletNavExpanded(false);
  };

  const handleJumpToLifecycleControls = () => {
    setActiveSection('OVERVIEW');
    setTabletNavExpanded(false);
    window.setTimeout(() => {
      const el = document.getElementById('admin-booking-lifecycle-panel');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 60);
  };

  const currentSection: Exclude<DeskSection, 'TIMELINE'> = canAccessBookingDeskSection(currentUser, activeSection)
    ? activeSection
    : 'OVERVIEW';

  const activeSectionMeta =
    navItems.find(n => n.id === currentSection) ||
    BOOKING_DESK_SECTIONS.find(s => s.id === currentSection) ||
    BOOKING_DESK_SECTIONS[0];

  if (!booking) {
    return (
      <div className="bg-white rounded-2xl p-10 text-center border border-slate-200 space-y-4 max-w-lg mx-auto my-12">
        <AlertTriangle className="w-9 h-9 text-amber-500 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900">Booking Record Not Found</h3>
        <p className="text-xs text-slate-500 leading-relaxed">
          The requested booking (ID: <span className="font-mono">{activeBookingId}</span>) could not be retrieved from the authoritative database.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-semibold cursor-pointer hover:bg-slate-800 transition-colors"
        >
          Back to Booking Pipeline
        </button>
      </div>
    );
  }

  const totalAdults = booking.customer?.totalAdults || 0;
  const totalChildren = booking.customer?.totalChildren || 0;
  const totalPax = totalAdults + totalChildren || booking.passengers?.length || 1;
  const nights = computeNightCount(booking.travelStartDate, booking.travelEndDate);
  const agencyDisplay =
    booking.submittingAgentAgencySnapshot ||
    booking.agencyName ||
    booking.agentAgencySnapshot ||
    booking.agentName ||
    'Direct Booking';
  const assignedTeamMemberDisplay =
    booking.assignedTeamMemberNameSnapshot ||
    booking.assignedTeamMemberName ||
    booking.operationalOwnerName ||
    null;

  const indicatorToneClass = (tone: 'neutral' | 'teal' | 'amber' | 'rose', isActive: boolean) => {
    if (tone === 'rose') return 'text-rose-700 font-semibold';
    if (tone === 'amber') return 'text-amber-700 font-semibold';
    if (tone === 'teal') return isActive ? 'text-[#006b59] font-semibold' : 'text-[#008972] font-medium';
    return isActive ? 'text-[#006b59] font-semibold' : 'text-slate-400 font-medium';
  };

  return (
    <div id="booking-operations-supplier-allocation-desk" className="w-full space-y-5">
      {/* ===================================================================== */}
      {/* A. COMPACT BOOKING HEADER                                             */}
      {/* ===================================================================== */}
      <header className="bg-white rounded-2xl border border-slate-200 px-5 py-4 sm:px-6 sm:py-5">
        {/* Top Row: Back + Booking Reference + Traveller/Agency + Actions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              id="btn-desk-back-to-bookings"
              className="mt-0.5 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer shrink-0"
              title="Back to Booking Pipeline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Pipeline</span>
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-semibold font-mono tracking-tight text-slate-900">
                  {booking.bookingReference || booking.id}
                </h1>

                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-semibold border ${getStatusBadgeClasses(
                    booking.status
                  )}`}
                >
                  {booking.status.replace(/_/g, ' ')}
                </span>

                {isInternal && isBookingManualOverrideActive(booking) && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-50 text-indigo-800 border border-indigo-200">
                    <Lock className="w-3 h-3" />
                    Manual Override
                  </span>
                )}

                {isInternal && booking.isArchived && !booking.isDeleted && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                    <Archive className="w-3 h-3" />
                    Archived
                  </span>
                )}

                {isInternal && booking.isDeleted && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-rose-50 text-rose-800 border border-rose-200">
                    <Trash2 className="w-3 h-3" />
                    Soft-Deleted
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-600 mt-1">
                <span className="font-medium text-slate-900 truncate max-w-[260px] sm:max-w-none">
                  {booking.customer?.leadTravelerName || 'Guest Booking'}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="text-slate-600 truncate max-w-[260px] sm:max-w-none">
                  {agencyDisplay}
                </span>
              </div>
            </div>
          </div>

          {/* Right Header Controls: Booking Switcher + Manage Status + Print Sheet */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {allBookings.length > 1 && (
              <div className="relative">
                <select
                  aria-label="Switch active booking"
                  value={activeBookingId}
                  onChange={e => setActiveBookingId(e.target.value)}
                  className="pl-3 pr-8 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 cursor-pointer focus:outline-none focus:border-[#008972] appearance-none max-w-[230px] sm:max-w-[260px] truncate"
                >
                  {allBookings.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.bookingReference} — {b.customer?.leadTravelerName || 'Guest'}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            )}

            {isInternal && lifecyclePerms.canManageStatus && (
              <button
                type="button"
                onClick={handleJumpToLifecycleControls}
                className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Manage booking status, archive or lifecycle settings"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#008972]" />
                <span>Lifecycle</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Print Operations Sheet"
            >
              <Printer className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">Print Sheet</span>
            </button>
          </div>
        </div>

        {/* Compact Operational Metadata Row */}
        <div className="mt-4 pt-3.5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-5 gap-y-3">
          {/* Destination */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Destination</span>
            <span className="text-xs font-semibold text-slate-900 mt-0.5 flex items-center gap-1 truncate">
              <MapPin className="w-3.5 h-3.5 text-[#008972] shrink-0" />
              <span className="truncate">{booking.destinationName || booking.destination || 'Japan'}</span>
            </span>
          </div>

          {/* Travel Dates */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Travel Dates</span>
            <span className="text-xs font-semibold text-slate-900 mt-0.5 block tabular-nums truncate">
              {formatCompactDate(booking.travelStartDate)} – {formatCompactDate(booking.travelEndDate)}
              {nights ? <span className="text-slate-400 font-normal"> ({nights}N)</span> : null}
            </span>
          </div>

          {/* Travellers */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Travellers</span>
            <span className="text-xs font-semibold text-slate-900 mt-0.5 block tabular-nums">
              {totalPax} {totalPax === 1 ? 'Traveller' : 'Travellers'}
              <span className="text-slate-400 font-normal ml-1">
                ({totalAdults || 1}A{totalChildren > 0 ? ` · ${totalChildren}C` : ''})
              </span>
            </span>
          </div>

          {/* Assigned Internal Team Member */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Assigned Team</span>
            {isInternal ? (
              <button
                type="button"
                onClick={() => handleNavigateSection('ASSIGNMENT')}
                className={`text-xs font-semibold mt-0.5 block truncate text-left hover:underline cursor-pointer ${
                  assignedTeamMemberDisplay ? 'text-slate-900' : 'text-amber-700'
                }`}
              >
                {assignedTeamMemberDisplay || 'Unassigned'}
              </button>
            ) : (
              <span className="text-xs font-semibold text-slate-900 mt-0.5 block truncate">
                {assignedTeamMemberDisplay || 'Operations Team'}
              </span>
            )}
          </div>

          {/* Assigned Account Manager */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Account Manager</span>
            <span
              className={`text-xs font-semibold mt-0.5 block truncate ${
                accountManager
                  ? accountManager.isAssigned
                    ? 'text-[#007a66]'
                    : 'text-amber-700'
                  : 'text-slate-500'
              }`}
            >
              {accountManager
                ? accountManager.isAssigned
                  ? accountManager.name
                  : 'Unassigned'
                : 'Direct Channel'}
            </span>
          </div>

          {/* Authoritative Commercial Total & Balance */}
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Booking Total</span>
            {headerFinancials ? (
              <button
                type="button"
                onClick={() => isInternal && handleNavigateSection('FINANCIALS')}
                className={`mt-0.5 block text-left w-full ${isInternal ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
              >
                <span className="text-xs font-semibold font-mono tabular-nums text-slate-900 block">
                  {formatCurrency(headerFinancials.revisedBookingAmount, headerFinancials.currency)}
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums block ${
                    headerFinancials.isOverpaid
                      ? 'text-indigo-700'
                      : headerFinancials.outstandingBalance <= 0
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                  }`}
                >
                  {headerFinancials.isOverpaid
                    ? `Credit ${formatCurrency(headerFinancials.creditBalance, headerFinancials.currency)}`
                    : headerFinancials.outstandingBalance <= 0
                      ? 'Fully Settled'
                      : `Due ${formatCurrency(headerFinancials.outstandingBalance, headerFinancials.currency)}`}
                </span>
              </button>
            ) : (
              <span className="text-xs text-slate-400 mt-0.5 block">—</span>
            )}
          </div>
        </div>

        {/* Inline Restoration Feedback */}
        {bannerFeedback && (
          <div
            className={`mt-4 px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
              bannerFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span className="font-medium">{bannerFeedback.message}</span>
            <button
              type="button"
              onClick={() => setBannerFeedback(null)}
              className="text-xs font-semibold underline cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Internal Soft-Deleted Banner */}
        {isInternal && booking.isDeleted && (
          <div className="mt-4 p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-rose-900 flex items-center gap-1.5">
                <Trash2 className="w-3.5 h-3.5" />
                Soft-Deleted Booking Record (Restricted Admin View)
              </div>
              <p className="text-xs text-rose-800">
                Deleted by <strong>{booking.deletedByName || 'Admin'}</strong>
                {booking.deletedAt ? ` on ${new Date(booking.deletedAt).toLocaleString()}` : ''}.
                {booking.deletionReason ? ` Reason: "${booking.deletionReason}"` : ''} All financial, supplier, and audit records remain preserved.
              </p>
            </div>
            {lifecyclePerms.canRestoreDeletedBooking && (
              <button
                type="button"
                disabled={bannerBusy}
                onClick={async () => {
                  setBannerBusy(true);
                  setBannerFeedback(null);
                  const res = await restoreDeletedBookingViaApiAsync({
                    bookingId: booking.id,
                    reason: 'Restored from Booking Operations Desk',
                    user: currentUser
                  });
                  setBannerBusy(false);
                  if (res.ok === false) {
                    setBannerFeedback({ type: 'error', message: res.error });
                  } else {
                    setBannerFeedback({ type: 'success', message: 'Booking restored from Deleted Bookings.' });
                    setAllBookings(getAccessibleBookings());
                    handleRefresh();
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Booking</span>
              </button>
            )}
          </div>
        )}

        {/* Internal Archived Banner */}
        {isInternal && booking.isArchived && !booking.isDeleted && (
          <div className="mt-4 p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Archive className="w-3.5 h-3.5 text-slate-600" />
                Archived Booking Record
              </div>
              <p className="text-xs text-slate-600">
                Archived by <strong>{booking.archivedByName || 'Admin'}</strong>
                {booking.archivedAt ? ` on ${new Date(booking.archivedAt).toLocaleString()}` : ''}.
                {booking.archiveReason ? ` Reason: "${booking.archiveReason}"` : ''} Excluded from active pipeline lists while financials &amp; allocations remain intact.
              </p>
            </div>
            {lifecyclePerms.canRestoreArchivedBooking && (
              <button
                type="button"
                disabled={bannerBusy}
                onClick={async () => {
                  setBannerBusy(true);
                  setBannerFeedback(null);
                  const res = await restoreArchivedBookingViaApiAsync({
                    bookingId: booking.id,
                    reason: 'Restored from Booking Operations Desk',
                    user: currentUser
                  });
                  setBannerBusy(false);
                  if (res.ok === false) {
                    setBannerFeedback({ type: 'error', message: res.error });
                  } else {
                    setBannerFeedback({ type: 'success', message: 'Booking restored to active bookings list.' });
                    setAllBookings(getAccessibleBookings());
                    handleRefresh();
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Archived Booking</span>
              </button>
            )}
          </div>
        )}
      </header>

      {/* ===================================================================== */}
      {/* B. RESPONSIVE NAVIGATION FOR TABLET & MOBILE (< lg)                   */}
      {/* ===================================================================== */}
      <div className="lg:hidden bg-white rounded-2xl border border-slate-200 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          {/* Mobile & Tablet Accessible Dropdown */}
          <div className="relative flex-1 min-w-0">
            <select
              aria-label="Select booking workspace section"
              value={currentSection}
              onChange={e => handleNavigateSection(e.target.value as DeskSection)}
              className="w-full pl-3 pr-9 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-900 appearance-none cursor-pointer focus:outline-none focus:border-[#008972]"
            >
              {navItems.map(item => (
                <option key={item.id} value={item.id}>
                  {item.order}. {item.label}
                  {item.indicatorText ? ` (${item.indicatorText})` : ''}
                </option>
              ))}
            </select>
            <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          {/* Tablet Expandable Menu Toggle */}
          <button
            type="button"
            onClick={() => setTabletNavExpanded(prev => !prev)}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer shrink-0"
          >
            {tabletNavExpanded ? (
              <PanelLeftClose className="w-3.5 h-3.5 text-[#008972]" />
            ) : (
              <PanelLeftOpen className="w-3.5 h-3.5 text-[#008972]" />
            )}
            <span>{tabletNavExpanded ? 'Hide Sections' : 'All Sections'}</span>
          </button>
        </div>

        {/* Tablet Collapsible Two-Column Section Grid */}
        {tabletNavExpanded && (
          <div className="hidden sm:grid sm:grid-cols-2 gap-1.5 pt-2 border-t border-slate-100">
            {navItems.map(item => {
              const Icon = item.icon;
              const isActive = currentSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigateSection(item.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                    isActive
                      ? 'bg-[#00C6A6]/12 text-[#006b59] font-semibold'
                      : 'text-slate-700 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#008972]' : 'text-slate-400'}`} />
                    <span className="text-xs leading-snug">{item.label}</span>
                  </span>
                  {item.indicatorText && (
                    <span className={`text-[11px] tabular-nums shrink-0 ${indicatorToneClass(item.indicatorTone, isActive)}`}>
                      {item.indicatorText}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Horizontal Scrollable Quick Strip */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {navItems.map(item => {
            const isActive = currentSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigateSection(item.id)}
                className={`px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer shrink-0 border ${
                  isActive
                    ? 'bg-[#00C6A6]/12 border-[#00C6A6]/40 text-[#006b59] font-semibold'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 font-medium'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ===================================================================== */}
      {/* B + C. DESKTOP TWO-COLUMN WORKSPACE (SIDEBAR + MAIN CONTENT AREA)     */}
      {/* ===================================================================== */}
      <div className="flex flex-col lg:flex-row items-start gap-6">
        {/* Desktop Persistent Left Vertical Navigation (Fixed Width, Zero Label Clipping) */}
        <aside
          aria-label="Booking sections navigation"
          className="hidden lg:block w-[268px] xl:w-[280px] shrink-0 sticky top-4"
        >
          <nav className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">Booking Sections</span>
              <span className="text-[11px] text-slate-400 tabular-nums">{navItems.length} sections</span>
            </div>

            <div className="p-2 space-y-0.5">
              {navItems.map(item => {
                const Icon = item.icon;
                const isActive = currentSection === item.id;
                return (
                  <button
                    key={item.id}
                    id={`desk-nav-btn-${item.id.toLowerCase()}`}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => handleNavigateSection(item.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl transition-colors flex items-start justify-between gap-2.5 cursor-pointer ${
                      isActive
                        ? 'bg-[#00C6A6]/12 text-[#006b59] font-semibold'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900 font-medium'
                    }`}
                  >
                    <span className="flex items-start gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          isActive ? 'text-[#008972]' : 'text-slate-400'
                        }`}
                      />
                      <span className="text-[13px] leading-snug break-words">
                        {item.label}
                      </span>
                    </span>
                    {item.indicatorText && (
                      <span
                        className={`text-[11px] tabular-nums shrink-0 mt-0.5 ${indicatorToneClass(
                          item.indicatorTone,
                          isActive
                        )}`}
                      >
                        {item.indicatorText}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>
        </aside>

        {/* Main Content Viewport */}
        <main id="desk-active-section-viewport" className="flex-1 min-w-0 w-full space-y-5">
          {/* Consistent Active Section Header Strip */}
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 px-1">
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-slate-900 tracking-tight">
                {activeSectionMeta.label}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {activeSectionMeta.subtitle}
              </p>
            </div>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
              Section {activeSectionMeta.order} of {navItems.length}
            </span>
          </div>

          <GlobalErrorBoundary scoped fallbackTitle="Booking Desk Section Unavailable">
            <React.Suspense fallback={<InlineBrandedModuleLoader label="Loading Desk Section..." />}>
              {currentSection === 'OVERVIEW' && (
                <DeskOverviewSection
                  booking={booking}
                  currentUser={currentUser}
                  onNavigateToSection={handleNavigateSection}
                  onRefresh={() => {
                    setAllBookings(getAccessibleBookings());
                    handleRefresh();
                  }}
                  onBookingDeleted={onBack}
                />
              )}

              {isInternal && currentSection === 'ASSIGNMENT' && (
                <DeskAssignmentSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'SERVICES' && (
                <DeskServiceItemsSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'FINANCIALS' && (
                <DeskFinancialsSection
                  booking={booking}
                  currentUser={currentUser}
                  onNavigateToSection={handleNavigateSection}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'PROFORMA_INVOICE' && (
                <DeskProformaInvoiceSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'PAYMENTS' && (
                <DeskPaymentScheduleSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {currentSection === 'PASSENGERS' && (
                <DeskPassengersDocsSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'ACTIVITY_VOUCHERS' && (
                <DeskActivityVouchersSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'COMPLETE_VOUCHER' && (
                <DeskCompleteVoucherSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'TASKS' && (
                <DeskTasksSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                />
              )}

              {isInternal && currentSection === 'NOTES' && (
                <DeskNotesSection
                  booking={booking}
                  currentUser={currentUser}
                  onRefresh={handleRefresh}
                  initialView={notesSubView}
                />
              )}
            </React.Suspense>
          </GlobalErrorBoundary>
        </main>
      </div>
    </div>
  );
};
