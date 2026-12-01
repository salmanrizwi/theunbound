import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Booking, User, BookingStatus } from '../../types';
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
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  FileText, 
  CheckSquare, 
  Layers, 
  MessageSquare, 
  History, 
  Printer, 
  ChevronRight,
  ShieldCheck,
  ChevronDown,
  UserCheck,
  Ticket,
  FileCheck,
  Receipt,
  Lock,
  Archive,
  Trash2,
  RotateCcw
} from 'lucide-react';
import { DeskOverviewSection } from './desk/DeskOverviewSection';
import { AdminWorkspaceLayout } from '../common/AdminWorkspaceLayout';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { GlobalErrorBoundary } from '../common/GlobalErrorBoundary';
import { InlineBrandedModuleLoader } from '../common/BrandedLoader';

const DeskAssignmentSection = lazyWithRetry(() => import('./desk/DeskAssignmentSection').then(m => ({ default: m.DeskAssignmentSection })));
const DeskServiceItemsSection = lazyWithRetry(() => import('./desk/DeskServiceItemsSection').then(m => ({ default: m.DeskServiceItemsSection })));
const DeskFinancialsSection = lazyWithRetry(() => import('./desk/DeskFinancialsSection').then(m => ({ default: m.DeskFinancialsSection })));
const DeskActivityVouchersSection = lazyWithRetry(() => import('./desk/DeskActivityVouchersSection').then(m => ({ default: m.DeskActivityVouchersSection })));
const DeskCompleteVoucherSection = lazyWithRetry(() => import('./desk/DeskCompleteVoucherSection').then(m => ({ default: m.DeskCompleteVoucherSection })));
const DeskProformaInvoiceSection = lazyWithRetry(() => import('./desk/DeskProformaInvoiceSection').then(m => ({ default: m.DeskProformaInvoiceSection })));
const DeskPaymentScheduleSection = lazyWithRetry(() => import('./desk/DeskPaymentScheduleSection').then(m => ({ default: m.DeskPaymentScheduleSection })));
const DeskTasksSection = lazyWithRetry(() => import('./desk/DeskTasksSection').then(m => ({ default: m.DeskTasksSection })));
const DeskPassengersDocsSection = lazyWithRetry(() => import('./desk/DeskPassengersDocsSection').then(m => ({ default: m.DeskPassengersDocsSection })));
const DeskNotesSection = lazyWithRetry(() => import('./desk/DeskNotesSection').then(m => ({ default: m.DeskNotesSection })));
const DeskTimelineSection = lazyWithRetry(() => import('./desk/DeskTimelineSection').then(m => ({ default: m.DeskTimelineSection })));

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

interface BookingOperationsDeskProps {
  bookingId: string;
  currentUser: User | null;
  onBack: () => void;
  initialSection?: DeskSection;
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
  const [activeSection, setActiveSection] = useState<DeskSection>(
    canAccessBookingDeskSection(currentUser, initialSection) ? initialSection : 'OVERVIEW'
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [bannerBusy, setBannerBusy] = useState(false);
  const [bannerFeedback, setBannerFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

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
    const unsub = db.subscribeToCollections([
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
    ], () => {
      setAllBookings(getAccessibleBookings());
      setRefreshKey(prev => prev + 1);
    });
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

  // Navigation Items (Strictly governed by permissionEngine)
  const navItems = useMemo(() => {
    if (!booking) return [];

    const totalServices = booking.items?.length || 0;
    const unallocatedCount = booking.items?.filter(it => !it.supplierId && !it.supplierName).length || 0;
    const bookingTasks = db.getTasksForBooking(booking.id);
    const openTasks = bookingTasks.filter(t => t.status !== 'COMPLETED').length;
    const missingDocsCount = booking.missingDocuments?.length || 0;
    const notesCount = (booking.internalNotesList?.length || 0) + (booking.customerUpdates?.length || 0);

    const candidates = [
      {
        id: 'OVERVIEW' as DeskSection,
        label: 'Booking Overview',
        icon: Building2,
        badge: null
      },
      {
        id: 'ASSIGNMENT' as DeskSection,
        label: 'Assignment & Ownership',
        icon: UserCheck,
        badge: booking.operationalOwnerName ? 'Assigned' : 'Pending',
        badgeColor: booking.operationalOwnerName ? 'bg-teal-100 text-teal-800' : 'bg-amber-100 text-amber-800'
      },
      {
        id: 'SERVICES' as DeskSection,
        label: 'Service Items & Supplier Allocation',
        icon: Layers,
        badge: isInternal && unallocatedCount > 0 
          ? `${unallocatedCount} unallocated` 
          : `${totalServices} items`,
        badgeColor: unallocatedCount > 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'
      },
      {
        id: 'FINANCIALS' as DeskSection,
        label: 'Pricing, Discounts & Financials',
        icon: CreditCard,
        badge: booking.paymentStatus === 'PAID' ? 'Settled' : 'Pending',
        badgeColor: booking.paymentStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
      },
      {
        id: 'PROFORMA_INVOICE' as DeskSection,
        label: 'Proforma Invoices & Commercial Accounts',
        icon: Receipt,
        badge: (booking.proformaInvoiceIds?.length || 0) > 0 ? `${booking.proformaInvoiceIds?.length}` : null,
        badgeColor: 'bg-indigo-100 text-indigo-800'
      },
      {
        id: 'PAYMENTS' as DeskSection,
        label: 'Payment Schedule & Instalment Tranches',
        icon: Calendar,
        badge: booking.paymentSchedule?.requiresAdjustment
          ? 'Review Flagged'
          : `${booking.paymentSchedule?.installments?.length || 0} tranches`,
        badgeColor: booking.paymentSchedule?.requiresAdjustment
          ? 'bg-rose-100 text-rose-800'
          : 'bg-teal-100 text-teal-800'
      },
      {
        id: 'PASSENGERS' as DeskSection,
        label: 'Passenger Manifest & Compliance Documents',
        icon: Users,
        badge: missingDocsCount > 0 ? `${missingDocsCount} docs missing` : `${booking.passengers?.length || 0} pax`,
        badgeColor: missingDocsCount > 0 ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-700'
      },
      {
        id: 'ACTIVITY_VOUCHERS' as DeskSection,
        label: 'Activity Vouchers',
        icon: Ticket,
        badge: (booking.activityVoucherIds?.length || 0) > 0 ? `${booking.activityVoucherIds?.length}` : null,
        badgeColor: 'bg-emerald-100 text-emerald-800'
      },
      {
        id: 'COMPLETE_VOUCHER' as DeskSection,
        label: 'Complete Voucher',
        icon: FileCheck,
        badge: booking.completeBookingVoucherId ? 'Issued' : null,
        badgeColor: 'bg-teal-100 text-teal-800'
      },
      {
        id: 'TASKS' as DeskSection,
        label: 'Tasks & Follow-Ups',
        icon: CheckSquare,
        badge: openTasks > 0 ? `${openTasks} open` : null,
        badgeColor: 'bg-purple-100 text-purple-800'
      },
      {
        id: 'NOTES' as DeskSection,
        label: 'Notes & Updates',
        icon: MessageSquare,
        badge: notesCount > 0 ? `${notesCount}` : null,
        badgeColor: 'bg-slate-100 text-slate-700'
      },
      {
        id: 'TIMELINE' as DeskSection,
        label: 'Timeline & Audit',
        icon: History,
        badge: null,
        badgeColor: 'bg-slate-100 text-slate-700'
      }
    ];

    return candidates.filter(item => canAccessBookingDeskSection(currentUser, item.id));
  }, [booking, db, currentUser, isInternal]);

  const handleRefresh = () => {
    setRefreshKey(prev => prev + 1);
  };

  const handleNavigateSection = (section: DeskSection) => {
    if (canAccessBookingDeskSection(currentUser, section)) {
      setActiveSection(section);
    } else {
      setActiveSection('OVERVIEW');
    }
  };

  const currentSection = canAccessBookingDeskSection(currentUser, activeSection) ? activeSection : 'OVERVIEW';

  if (!booking) {
    return (
      <div className="bg-white rounded-3xl p-12 text-center border border-slate-200 shadow-xs space-y-4 max-w-xl mx-auto my-12">
        <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
        <h3 className="text-lg font-black text-slate-900">Booking Record Not Found</h3>
        <p className="text-xs text-slate-500">
          The requested booking (ID: {activeBookingId}) could not be retrieved from the authoritative database.
        </p>
        <button
          onClick={onBack}
          className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer hover:bg-slate-800"
        >
          Return to Bookings List
        </button>
      </div>
    );
  }

  return (
    <div id="booking-operations-supplier-allocation-desk" className="space-y-6">
      {/* ========================================================================= */}
      {/* 1. TOP HEADER & SINGLE PAGE TITLE */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onBack}
              id="btn-desk-back-to-bookings"
              className="p-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
              title="Back to Bookings List"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-[#008f77] flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5" />
                  {isExternal ? 'Booking Overview & Documentation Desk' : 'Booking Operations & Supplier Allocation Desk'}
                </span>
                <span className="text-slate-300">•</span>
                <span className="font-mono text-xs font-bold text-slate-900">
                  {booking.bookingReference}
                </span>
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight flex flex-wrap items-center gap-2 mt-0.5">
                <span>{booking.customer?.leadTravelerName || 'Guest Booking'}</span>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  booking.status === 'CONFIRMED' 
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300' 
                    : booking.status === 'CANCELLED'
                    ? 'bg-rose-50 text-rose-800 border-rose-300'
                    : 'bg-amber-50 text-amber-800 border-amber-300'
                }`}>
                  {booking.status}
                </span>
                {isInternal && isBookingManualOverrideActive(booking) && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
                    <Lock className="w-3 h-3" />
                    Manual Override Active
                  </span>
                )}
                {isInternal && booking.isArchived && !booking.isDeleted && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-300">
                    <Archive className="w-3 h-3" />
                    Archived
                  </span>
                )}
                {isInternal && booking.isDeleted && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                    <Trash2 className="w-3 h-3" />
                    Soft-Deleted
                  </span>
                )}
              </h1>
            </div>
          </div>

          {/* Quick Booking Switcher + Action Bar */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Booking Switcher Dropdown */}
            <div className="relative">
              <select
                value={activeBookingId}
                onChange={e => setActiveBookingId(e.target.value)}
                className="pl-3 pr-8 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#008f77] appearance-none"
              >
                {allBookings.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.bookingReference} — {b.customer?.leadTravelerName || 'Guest'}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            {/* Print Voucher / Ops Sheet */}
            <button
              onClick={() => window.print()}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer text-xs font-bold flex items-center gap-1.5 transition-colors"
              title="Print Operations Sheet"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Print Sheet</span>
            </button>
          </div>
        </div>

        {bannerFeedback && (
          <div
            className={`p-3 rounded-2xl border text-xs flex items-center justify-between gap-2 ${
              bannerFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span className="font-semibold">{bannerFeedback.message}</span>
            <button
              type="button"
              onClick={() => setBannerFeedback(null)}
              className="text-xs font-bold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Internal Archived / Deleted Banner */}
        {isInternal && booking.isDeleted && (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-black text-rose-900 uppercase tracking-wider flex items-center gap-1.5">
                <Trash2 className="w-4 h-4" />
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
                className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Booking</span>
              </button>
            )}
          </div>
        )}

        {isInternal && booking.isArchived && !booking.isDeleted && (
          <div className="p-4 rounded-2xl bg-slate-100 border border-slate-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                <Archive className="w-4 h-4" />
                Archived Booking Record
              </div>
              <p className="text-xs text-slate-700">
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
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Archived Booking</span>
              </button>
            )}
          </div>
        )}
      </div>

      <AdminWorkspaceLayout
        sidebar={
          <div className="space-y-6">
            {/* 1. Authoritative Booking Context Preview Card */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3.5 shadow-xs text-xs text-slate-700">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Booking Summary</span>
                <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${
                  booking.status === 'CONFIRMED'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}>
                  {booking.status}
                </span>
              </div>

              <div className="space-y-2.5">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Travel Dates</span>
                  <span className="font-bold text-slate-900 leading-snug">
                    {booking.travelStartDate || 'TBA'} ➔ {booking.travelEndDate || 'TBA'}
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Destination</span>
                  <span className="font-semibold text-slate-800">{booking.destinationName || booking.destination || 'Japan'}</span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Group Size</span>
                  <span className="font-semibold text-slate-800">
                    {(booking.customer?.totalAdults || 0) + (booking.customer?.totalChildren || 0) || 1} Passengers
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Channel & Agent</span>
                  <span className="font-semibold text-slate-800 block truncate">{booking.agencyName || booking.agentName || 'Direct VIP'}</span>
                  {(() => {
                    const agentUid = booking.submittingAgentId || booking.assignedAgentId || booking.agentId;
                    const am = agentUid ? resolveUserAccountManager(agentUid) : null;
                    if (!am || !agentUid) return null;
                    return (
                      <span className={`text-[11px] font-semibold block truncate mt-0.5 ${am.isAssigned ? 'text-[#008972]' : 'text-amber-700'}`}>
                        Account Mgr: {am.isAssigned ? am.name : 'Unassigned'}
                      </span>
                    );
                  })()}
                </div>

                {(() => {
                  const fin = resolveAuthoritativeBookingFinancials(booking);
                  return (
                    <div className="pt-2.5 border-t border-slate-200 space-y-1">
                      <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                        Payment &amp; Selling Total
                      </span>
                      <div className="flex items-center justify-between mt-1">
                        <div>
                          <span className="text-base font-black text-[#008f77] font-mono block">
                            {formatCurrency(fin.revisedBookingAmount, fin.currency)}
                          </span>
                          {fin.hasManualDiscount && (
                            <span className="text-[10px] font-mono text-indigo-700 font-bold block">
                              Orig {formatCurrency(fin.originalBookingAmount, fin.currency)} (-{formatCurrency(fin.adminManualDiscountTotal, fin.currency)})
                            </span>
                          )}
                        </div>
                        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full uppercase ${
                          fin.paymentStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
                        }`}>
                          {fin.paymentStatus || 'PENDING'}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 flex items-center justify-between pt-0.5 font-mono">
                        <span>Paid: {formatCurrency(fin.verifiedPaidAmount, fin.currency)}</span>
                        <span className={fin.isOverpaid ? 'text-indigo-700 font-bold' : 'text-amber-700 font-bold'}>
                          {fin.isOverpaid
                            ? `Credit: ${formatCurrency(fin.creditBalance, fin.currency)}`
                            : `Due: ${formatCurrency(fin.outstandingBalance, fin.currency)}`}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* 2. Vertical Desk Navigation Section Tabs */}
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs divide-y divide-slate-100">
              {navItems.map(item => {
                const Icon = item.icon;
                const isActive = currentSection === item.id;
                return (
                  <button
                    key={item.id}
                    id={`desk-nav-btn-${item.id.toLowerCase()}`}
                    type="button"
                    onClick={() => handleNavigateSection(item.id)}
                    className={`w-full text-left p-3.5 transition-all text-xs font-bold flex items-center justify-between cursor-pointer ${
                      isActive
                        ? 'bg-[#00C6A6]/10 text-slate-950 font-black border-l-4 border-[#00C6A6]'
                        : 'hover:bg-slate-50 text-slate-600'
                    }`}
                  >
                    <div className="flex items-center space-x-2.5 min-w-0">
                      <Icon className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.badge && (
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        isActive ? 'bg-slate-900 text-white' : item.badgeColor
                      }`}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        }
        content={
          <div id="desk-active-section-viewport" className="space-y-6">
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

                {isInternal && currentSection === 'PAYMENTS' && (
                  <DeskPaymentScheduleSection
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

                {isInternal && currentSection === 'PROFORMA_INVOICE' && (
                  <DeskProformaInvoiceSection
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
                  />
                )}

                {isInternal && currentSection === 'TIMELINE' && (
                  <DeskTimelineSection
                    booking={booking}
                    currentUser={currentUser}
                  />
                )}
              </React.Suspense>
            </GlobalErrorBoundary>
          </div>
        }
      />
    </div>
  );
};
