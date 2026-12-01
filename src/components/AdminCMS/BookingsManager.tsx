import React, { useState, useEffect, useMemo } from 'react';
import { Booking, BookingStatus } from '../../types';
import { AppDatabase } from '../../services/db';
import { useAuth } from '../../context/AuthContext';
import { useDisplayCurrency } from '../../context/DisplayCurrencyContext';
import { resolveUserAccountManager } from '../../services/accountManagerService';
import { resolveAuthoritativeBookingFinancials } from '../../services/bookingManualDiscountEngine';
import {
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions,
  VALID_BOOKING_STATUSES
} from '../../services/bookingStatusEngine';
import {
  restoreArchivedBookingViaApiAsync,
  restoreDeletedBookingViaApiAsync
} from '../../services/bookingLifecycleApiService';
import { BookingDashboardCards } from '../Bookings/BookingDashboardCards';
import type { DeskSection } from '../Bookings/BookingOperationsDesk';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { GlobalErrorBoundary } from '../common/GlobalErrorBoundary';
import { InlineBrandedModuleLoader } from '../common/BrandedLoader';

const BookingOperationsDesk = lazyWithRetry(() => import('../Bookings/BookingOperationsDesk').then(m => ({ default: m.BookingOperationsDesk })));
const ManualOperationalBookingModal = lazyWithRetry(() => import('../Bookings/ManualOperationalBookingModal').then(m => ({ default: m.ManualOperationalBookingModal })));
const OperationalHorizonDesk = lazyWithRetry(() => import('../Bookings/OperationalHorizonDesk').then(m => ({ default: m.OperationalHorizonDesk })));
import { 
  Search, 
  Filter, 
  Plus, 
  Calendar, 
  Users, 
  CreditCard, 
  Building2, 
  FileText, 
  ChevronRight, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  RotateCcw, 
  ShieldCheck, 
  Layers,
  ArrowRight,
  TrendingUp,
  UserCheck,
  UserPlus,
  RefreshCw,
  Archive,
  Trash2,
  Lock
} from 'lucide-react';
import { CalendarTask } from '../../types';

export interface BookingsManagerProps {
  initialBookingId?: string | null;
  initialSubTab?: string;
  onSubTabChange?: (subTab: string) => void;
  onOpenActionCenter?: (task: CalendarTask) => void;
}

export const BookingsManager: React.FC<BookingsManagerProps> = ({
  initialBookingId,
  initialSubTab,
  onSubTabChange,
  onOpenActionCenter
}) => {
  const { user } = useAuth();
  const { convertForDisplay } = useDisplayCurrency();
  const db = AppDatabase.getInstance();
  const lifecyclePerms = useMemo(() => resolveBookingLifecyclePermissions(user), [user]);
  
  const [bookings, setBookings] = useState<Booking[]>(() => db.getAllBookings());
  const [archivedBookings, setArchivedBookings] = useState<Booking[]>(() => db.getArchivedBookings(user));
  const [deletedBookings, setDeletedBookings] = useState<Booking[]>(() => db.getDeletedBookings(user));
  const [lifecycleTab, setLifecycleTab] = useState<'ACTIVE' | 'ARCHIVED' | 'DELETED'>('ACTIVE');
  const [internalTeamMembers, setInternalTeamMembers] = useState(() => db.getEligibleInternalTeamMembers());
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(initialBookingId || null);
  const isHorizonSubTab = initialSubTab === 'HORIZON';
  const [initialDeskSection, setInitialDeskSection] = useState<DeskSection>('OVERVIEW');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const bookingsPageSize = 25;
  const [activeFilter, setActiveFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [statusModeFilter, setStatusModeFilter] = useState<'ALL' | 'MANUAL' | 'AUTO'>('ALL');
  const [channelFilter, setChannelFilter] = useState('ALL');
  const [ownershipFilter, setOwnershipFilter] = useState<string>('ALL');
  const [agencyFilter, setAgencyFilter] = useState<string>('ALL');
  const [bookingDateFrom, setBookingDateFrom] = useState('');
  const [bookingDateTo, setBookingDateTo] = useState('');
  const [travelDateFrom, setTravelDateFrom] = useState('');
  const [travelDateTo, setTravelDateTo] = useState('');
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isMigrating, setIsMigrating] = useState(false);
  const [restoringBookingId, setRestoringBookingId] = useState<string | null>(null);
  const [migrationNotice, setMigrationNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const reloadBookingsState = () => {
    setBookings(db.getAllBookings());
    setArchivedBookings(db.getArchivedBookings(user));
    setDeletedBookings(db.getDeletedBookings(user));
    setInternalTeamMembers(db.getEligibleInternalTeamMembers());
  };

  // Ensure restricted tabs fall back cleanly if user permissions change
  useEffect(() => {
    if (lifecycleTab === 'DELETED' && !lifecyclePerms.canViewDeletedBookings) {
      setLifecycleTab('ACTIVE');
    } else if (lifecycleTab === 'ARCHIVED' && !lifecyclePerms.canViewArchivedBookings) {
      setLifecycleTab('ACTIVE');
    }
  }, [lifecycleTab, lifecyclePerms.canViewArchivedBookings, lifecyclePerms.canViewDeletedBookings]);

  // When user switches to Booking Management -> Operational Horizon & Ground Dispatch Desk, clear any open booking detail view
  useEffect(() => {
    if (isHorizonSubTab) {
      setSelectedBookingId(null);
    }
  }, [isHorizonSubTab]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
      setCurrentPage(1);
    }, 150);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    lifecycleTab,
    activeFilter,
    statusFilter,
    statusModeFilter,
    channelFilter,
    ownershipFilter,
    agencyFilter,
    bookingDateFrom,
    bookingDateTo,
    travelDateFrom,
    travelDateTo
  ]);

  const handleRunMigration = () => {
    setIsMigrating(true);
    setMigrationNotice(null);
    try {
      const res = db.migrateBookingAssignments();
      setMigrationNotice({
        type: 'success',
        message: `Assignment reconciliation completed — Migrated/Updated: ${res.migratedCount}, Already Complete: ${res.alreadyAssignedCount}, Pending Owner: ${res.pendingInternalCount}, Pending Agent: ${res.pendingAgentCount}.`
      });
      reloadBookingsState();
    } catch (e: any) {
      setMigrationNotice({
        type: 'error',
        message: `Migration error: ${e?.message || e}`
      });
    } finally {
      setIsMigrating(false);
    }
  };

  useEffect(() => {
    reloadBookingsState();
    const unsub = db.subscribeToCollections(
      ['bookings', 'system_users', 'booking_pricing_snapshots', 'booking_manual_discounts'],
      () => {
        reloadBookingsState();
      }
    );
    return unsub;
  }, [db, user?.id, user?.role]);

  useEffect(() => {
    if (initialBookingId) {
      const clean = initialBookingId.replace(/^#/, '').trim().toLowerCase();
      const pool = [...bookings, ...archivedBookings, ...deletedBookings];
      const match = pool.find(b => 
        b.id === initialBookingId || 
        b.bookingReference === initialBookingId ||
        (b.id || '').toLowerCase() === clean ||
        (b.bookingReference || '').toLowerCase() === clean
      );
      if (match) {
        setSelectedBookingId(match.id);
      } else {
        setSelectedBookingId(initialBookingId);
      }
    }
  }, [initialBookingId, bookings, archivedBookings, deletedBookings]);

  const handleSelectFilter = (filterKey: string) => {
    setLifecycleTab('ACTIVE');
    setActiveFilter(filterKey);
  };

  const tabDataset = useMemo(() => {
    if (lifecycleTab === 'ARCHIVED') return archivedBookings;
    if (lifecycleTab === 'DELETED') return deletedBookings;
    return bookings;
  }, [lifecycleTab, bookings, archivedBookings, deletedBookings]);

  const agencyOptions = useMemo(() => {
    const names = new Set<string>();
    [...bookings, ...archivedBookings, ...deletedBookings].forEach(b => {
      const ag = (b.agentAgencySnapshot || b.agencyName || '').trim();
      if (ag) names.add(ag);
    });
    return Array.from(names).sort();
  }, [bookings, archivedBookings, deletedBookings]);

  const hasActiveFilters = Boolean(
    activeFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    statusModeFilter !== 'ALL' ||
    channelFilter !== 'ALL' ||
    ownershipFilter !== 'ALL' ||
    agencyFilter !== 'ALL' ||
    bookingDateFrom ||
    bookingDateTo ||
    travelDateFrom ||
    travelDateTo ||
    searchQuery
  );

  // Filter Bookings
  const filteredBookings = useMemo(() => {
    const q = (debouncedSearchQuery || '').toLowerCase().trim();
    return tabDataset.filter((b) => {
      const matchesSearch = 
        !q ||
        (b.bookingReference || '').toLowerCase().includes(q) ||
        (b.customer?.leadTravelerName || '').toLowerCase().includes(q) ||
        (b.customer?.name || '').toLowerCase().includes(q) ||
        (b.customer?.email || '').toLowerCase().includes(q) ||
        (b.agencyName || '').toLowerCase().includes(q) ||
        (b.assignedTeamMemberNameSnapshot || '').toLowerCase().includes(q) ||
        (b.assignedTeamMemberName || '').toLowerCase().includes(q) ||
        (b.agentNameSnapshot || '').toLowerCase().includes(q) ||
        (b.agentAgencySnapshot || '').toLowerCase().includes(q) ||
        b.items?.some(it => (it.productName || '').toLowerCase().includes(q));

      if (!matchesSearch) return false;

      if (channelFilter !== 'ALL' && b.sourceType !== channelFilter) return false;

      if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;

      const isManual = isBookingManualOverrideActive(b);
      if (statusModeFilter === 'MANUAL' && !isManual) return false;
      if (statusModeFilter === 'AUTO' && isManual) return false;

      if (agencyFilter !== 'ALL') {
        const ag = (b.agentAgencySnapshot || b.agencyName || '').trim();
        if (ag !== agencyFilter) return false;
      }

      if (bookingDateFrom && (b.createdAt || '').slice(0, 10) < bookingDateFrom) return false;
      if (bookingDateTo && (b.createdAt || '').slice(0, 10) > bookingDateTo) return false;
      if (travelDateFrom && (b.travelStartDate || '').slice(0, 10) < travelDateFrom) return false;
      if (travelDateTo && (b.travelStartDate || '').slice(0, 10) > travelDateTo) return false;

      // Ownership / Assigned Team Member Filter
      if (ownershipFilter === 'ASSIGNED_TO_ME') {
        if (b.assignedTeamMemberId !== user?.id) return false;
      } else if (ownershipFilter === 'PENDING_INTERNAL' || ownershipFilter === 'UNASSIGNED') {
        if (b.assignedTeamMemberId && b.assignmentStatus !== 'pending_internal_assignment') return false;
      } else if (ownershipFilter === 'PENDING_AGENT') {
        if (b.agentId || b.submittingAgentId || b.assignedAgentId) return false;
      } else if (ownershipFilter !== 'ALL') {
        if (b.assignedTeamMemberId !== ownershipFilter) return false;
      }

      if (lifecycleTab === 'ACTIVE') {
        if (activeFilter === 'STATUS_NEW') return b.status === 'NEW' || b.status === 'PENDING_CONFIRMATION';
        if (activeFilter === 'STATUS_TO_BE_PROCESSED') return b.status === 'TO_BE_PROCESSED';
        if (activeFilter === 'STATUS_PROCESSING') return b.status === 'PROCESSING' || b.status === 'IN_PROGRESS';
        if (activeFilter === 'STATUS_WAITING_FOR_UPDATE') return b.status === 'WAITING_FOR_UPDATE';
        if (activeFilter === 'PAY_PENDING') return b.paymentStatus === 'PENDING_PAYMENT';
        if (activeFilter === 'PAY_PARTIAL') return b.paymentStatus === 'PARTIALLY_PAID';
        if (activeFilter === 'PAY_PAID') return b.paymentStatus === 'PAID';
        if (activeFilter === 'DOCS_PENDING') return b.documentStatus === 'DOCUMENTS_PENDING' || (b.missingDocuments && b.missingDocuments.length > 0);
        if (activeFilter === 'SUPPLIER_PENDING') return b.supplierAllocationStatus !== 'FULLY_CONFIRMED_BY_SUPPLIERS' && b.status !== 'CANCELLED' && b.status !== 'COMPLETED';
        if (activeFilter === 'STATUS_CONFIRMED' || activeFilter === 'CONFIRMED') return b.status === 'CONFIRMED';
        if (activeFilter === 'STATUS_CANCELLED') return b.status === 'CANCELLED';
        if (activeFilter === 'STATUS_COMPLETED') return b.status === 'COMPLETED';
        if (activeFilter === 'MODE_MANUAL') return isManual;
        if (activeFilter === 'UNALLOCATED') return b.items?.some(it => !it.supplierId && !it.supplierName);
      }

      return true;
    });
  }, [
    tabDataset,
    lifecycleTab,
    debouncedSearchQuery,
    channelFilter,
    statusFilter,
    statusModeFilter,
    agencyFilter,
    bookingDateFrom,
    bookingDateTo,
    travelDateFrom,
    travelDateTo,
    ownershipFilter,
    activeFilter,
    user?.id
  ]);

  // Dedicated Booking Management -> Operational Horizon & Ground Dispatch Desk view
  // Exclusively accessible under Booking Management -> Operational Horizon & Ground Dispatch Desk
  if (isHorizonSubTab && !selectedBookingId) {
    return (
      <div id="operational-horizon-management-view" className="space-y-6">
        <GlobalErrorBoundary scoped fallbackTitle="Operational Horizon Unavailable">
          <React.Suspense fallback={<InlineBrandedModuleLoader label="Loading Operational Horizon Desk..." />}>
            <OperationalHorizonDesk
              currentUser={user}
              onOpenBooking={(id) => {
                onSubTabChange?.('BOOKINGS');
                setInitialDeskSection('OVERVIEW');
                setSelectedBookingId(id);
              }}
              onBackToAllocationDesk={() => {
                onSubTabChange?.('BOOKINGS');
              }}
            />
          </React.Suspense>
        </GlobalErrorBoundary>
      </div>
    );
  }

  // If a booking is selected, render the full unified Booking Operations & Supplier Allocation Desk
  if (selectedBookingId) {
    return (
      <div id="booking-management-view" className="space-y-6">
        <GlobalErrorBoundary scoped fallbackTitle="Booking Operations Desk Unavailable">
          <React.Suspense fallback={<InlineBrandedModuleLoader label="Loading Booking Operations Desk..." />}>
            <BookingOperationsDesk
              bookingId={selectedBookingId}
              currentUser={user}
              onBack={() => setSelectedBookingId(null)}
              initialSection={initialDeskSection}
            />
          </React.Suspense>
        </GlobalErrorBoundary>
      </div>
    );
  }

  return (
    <div id="booking-management-dashboard-view" className="space-y-6">
      {migrationNotice && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
            migrationNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span className="font-semibold">{migrationNotice.message}</span>
          <button
            type="button"
            onClick={() => setMigrationNotice(null)}
            className="text-xs font-bold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Top Header Banner matching CMS Hub Theme */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center space-x-2 text-[#008972] font-bold text-xs uppercase tracking-wider mb-1">
            <Building2 className="w-4 h-4 text-[#008972]" />
            <span>Booking Management • Booking Pipeline &amp; Supplier Allocation</span>
          </div>
          <h2 className="text-2xl font-black text-slate-900 tracking-tight">
            Booking Pipeline &amp; Supplier Allocation
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 max-w-3xl mt-1">
            Unified ground reservation pipeline, service item allocation, commercial supplier pricing, proforma invoices, payment tranches, and compliance tracking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="bg-slate-900 text-slate-200 px-4 py-2 rounded-2xl text-xs border border-slate-800 flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-[#00E5C0]" />
            <div>
              <span className="text-[10px] text-slate-400 block font-mono">PIPELINE</span>
              <span className="font-bold text-[#00E5C0]">{bookings.length} Bookings</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRunMigration}
            disabled={isMigrating}
            title="Reconcile legacy bookings to populate missing agent and internal owner snapshots"
            className="inline-flex items-center space-x-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-3.5 py-2.5 rounded-2xl transition-all cursor-pointer text-xs disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isMigrating ? 'animate-spin' : ''}`} />
            <span>Reconcile Ownership</span>
          </button>

          <button
            id="btn-create-manual-booking"
            onClick={() => setIsManualModalOpen(true)}
            className="inline-flex items-center bg-[#008972] hover:bg-[#00705d] text-white font-bold px-4 py-2.5 rounded-2xl transition-all cursor-pointer shadow-xs text-xs sm:text-sm"
          >
            <span>Create Booking</span>
          </button>
        </div>
      </div>

      {/* Dashboard Status Metric Cards (Active Bookings Only) */}
      <BookingDashboardCards
        bookings={bookings}
        activeFilter={activeFilter}
        onSelectFilter={handleSelectFilter}
      />

      {/* Lifecycle View Tabs (Active / Archived / Restricted Deleted) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center p-1 rounded-2xl bg-slate-100 border border-slate-200 gap-1">
          <button
            type="button"
            id="tab-bookings-active"
            onClick={() => setLifecycleTab('ACTIVE')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              lifecycleTab === 'ACTIVE'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Active Bookings ({bookings.length})
          </button>
          {lifecyclePerms.canViewArchivedBookings && (
            <button
              type="button"
              id="tab-bookings-archived"
              onClick={() => setLifecycleTab('ARCHIVED')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                lifecycleTab === 'ARCHIVED'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Archived ({archivedBookings.length})</span>
            </button>
          )}
          {lifecyclePerms.canViewDeletedBookings && (
            <button
              type="button"
              id="tab-bookings-deleted"
              onClick={() => setLifecycleTab('DELETED')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                lifecycleTab === 'DELETED'
                  ? 'bg-rose-700 text-white shadow-xs'
                  : 'text-rose-700 hover:bg-rose-50'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Deleted ({deletedBookings.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              id="input-search-bookings"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search bookings by Reference, Lead Passenger, Agency, or SKU..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 placeholder-slate-400 focus:bg-white focus:outline-hidden focus:border-[#008972] focus:ring-2 focus:ring-[#008972]/20 transition-all"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              id="select-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2.5 rounded-xl text-xs bg-white border border-slate-200 text-slate-700 font-semibold focus:outline-hidden focus:border-[#008972]"
            >
              <option value="ALL">All Statuses</option>
              {VALID_BOOKING_STATUSES.map(st => (
                <option key={st.value} value={st.value}>
                  {st.label}
                </option>
              ))}
            </select>

            <select
              id="select-status-mode-filter"
              value={statusModeFilter}
              onChange={(e) => setStatusModeFilter(e.target.value as 'ALL' | 'MANUAL' | 'AUTO')}
              className="px-3 py-2.5 rounded-xl text-xs bg-white border border-slate-200 text-slate-700 font-semibold focus:outline-hidden focus:border-[#008972]"
            >
              <option value="ALL">All Status Modes</option>
              <option value="MANUAL">Manual Override Only</option>
              <option value="AUTO">Automatic Mode Only</option>
            </select>

            <select
              id="select-ownership-filter"
              value={ownershipFilter}
              onChange={(e) => setOwnershipFilter(e.target.value)}
              className="px-3 py-2.5 rounded-xl text-xs bg-white border border-slate-200 text-slate-700 font-semibold focus:outline-hidden focus:border-[#008972]"
            >
              <option value="ALL">All Team Assignments</option>
              <option value="UNASSIGNED">Unassigned (Pending Internal Owner)</option>
              <option value="ASSIGNED_TO_ME">Assigned to Me (Owner)</option>
              <option value="PENDING_AGENT">Pending Agent Association</option>
              {internalTeamMembers.length === 0 ? (
                <option value="" disabled>No active team members available</option>
              ) : (
                <optgroup label="Internal Team Members">
                  {internalTeamMembers.map(tm => (
                    <option key={tm.id} value={tm.id}>
                      {tm.name} ({tm.role})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <select
              id="select-channel-filter"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="px-3 py-2.5 rounded-xl text-xs bg-white border border-slate-200 text-slate-700 font-semibold focus:outline-hidden focus:border-[#008972]"
            >
              <option value="ALL">All Sources</option>
              <option value="B2B_PORTAL">B2B Agent Portal</option>
              <option value="DIRECT_WEB">Direct B2C Web</option>
              <option value="MANUAL">Internal Ops / Manual</option>
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setActiveFilter('ALL');
                  setStatusFilter('ALL');
                  setStatusModeFilter('ALL');
                  setChannelFilter('ALL');
                  setOwnershipFilter('ALL');
                  setAgencyFilter('ALL');
                  setBookingDateFrom('');
                  setBookingDateTo('');
                  setTravelDateFrom('');
                  setTravelDateTo('');
                  setSearchQuery('');
                }}
                className="px-3.5 py-2.5 rounded-xl text-xs text-[#008972] hover:bg-[#008972]/10 border border-slate-200 flex items-center gap-1.5 font-bold transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Filters
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-[11px] text-slate-600">
          {agencyOptions.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-slate-500">Agency:</span>
              <select
                value={agencyFilter}
                onChange={(e) => setAgencyFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700"
              >
                <option value="ALL">All Agencies</option>
                {agencyOptions.map(ag => (
                  <option key={ag} value={ag}>{ag}</option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <span className="font-bold text-slate-500">Booked Date:</span>
            <input
              type="date"
              value={bookingDateFrom}
              onChange={(e) => setBookingDateFrom(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs"
            />
            <span>to</span>
            <input
              type="date"
              value={bookingDateTo}
              onChange={(e) => setBookingDateTo(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <span className="font-bold text-slate-500">Travel Date:</span>
            <input
              type="date"
              value={travelDateFrom}
              onChange={(e) => setTravelDateFrom(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs"
            />
            <span>to</span>
            <input
              type="date"
              value={travelDateTo}
              onChange={(e) => setTravelDateTo(e.target.value)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Main Authoritative Bookings Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        {filteredBookings.length === 0 ? (
          <div className="p-12 text-center">
            <AlertCircle className="w-8 h-8 text-slate-400 mx-auto mb-2" />
            <p className="text-sm font-bold text-slate-700">
              No Bookings Found Matching Current Criteria
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
              Try adjusting your search query or reset the dashboard metric card filter.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table id="table-operations-desk" className="w-full text-left text-xs">
              <thead className="bg-teal-900 text-teal-100 text-[11px] font-bold uppercase tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">Booking & Channel</th>
                  <th className="py-3.5 px-4">Lead Passenger & Hub</th>
                  <th className="py-3.5 px-4">Dual Assignment</th>
                  <th className="py-3.5 px-4">Schedule</th>
                  <th className="py-3.5 px-4">Service Items</th>
                  <th className="py-3.5 px-4">Supplier Allocation</th>
                  <th className="py-3.5 px-4 text-right">Selling Total</th>
                  <th className="py-3.5 px-4 text-center">Booking Status</th>
                  <th className="py-3.5 px-4 text-right">Desk Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBookings
                  .slice((currentPage - 1) * bookingsPageSize, currentPage * bookingsPageSize)
                  .map((b) => {
                  const totalItems = b.items?.length || 0;
                  const allocatedItems = b.items?.filter(it => Boolean(it.supplierId || it.supplierName)).length || 0;
                  const unallocatedCount = totalItems - allocatedItems;

                  return (
                    <tr 
                      key={b.id} 
                      className="hover:bg-slate-50/80 transition-colors group cursor-pointer"
                      onClick={() => {
                        setInitialDeskSection('OVERVIEW');
                        setSelectedBookingId(b.id);
                      }}
                    >
                      {/* Booking Ref & Channel */}
                      <td className="py-4 px-4 align-top">
                        <div className="space-y-1">
                          <span className="font-mono font-bold text-slate-900 block text-xs">
                            {b.bookingReference}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono text-[9px] font-bold">
                            {b.sourceType || 'DIRECT'}
                          </span>
                        </div>
                      </td>

                      {/* Lead Traveler */}
                      <td className="py-4 px-4 align-top">
                        <div className="space-y-0.5">
                          <span className="font-bold text-slate-900 block">
                            {b.customer?.leadTravelerName || 'Guest'}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {b.destinationName || b.destination || 'Japan'}
                          </span>
                        </div>
                      </td>

                      {/* Dual Assignment (B2B Agent & Internal Operational Owner) */}
                      <td className="py-4 px-4 align-top">
                        <div className="space-y-1.5 min-w-[170px]">
                          <div>
                            <span className="text-[9px] text-slate-400 font-bold block uppercase">B2B Agent</span>
                            <span className="font-semibold text-slate-900 block text-xs truncate max-w-[180px]">
                              {b.agentNameSnapshot || b.agencyName || (b.submittingAgentId ? 'Partner Agent' : 'Direct')}
                            </span>
                            {b.agentAgencySnapshot && (
                              <span className="text-[10px] text-slate-500 block truncate max-w-[180px]">
                                {b.agentAgencySnapshot}
                              </span>
                            )}
                            {(() => {
                              const agentUid = b.submittingAgentId || b.assignedAgentId || b.agentId;
                              const am = agentUid ? resolveUserAccountManager(agentUid) : null;
                              if (!am || !agentUid) return null;
                              return (
                                <span className={`text-[10px] font-semibold block truncate max-w-[180px] mt-0.5 ${am.isAssigned ? 'text-indigo-700' : 'text-amber-700'}`}>
                                  AM: {am.isAssigned ? am.name : 'Unassigned'}
                                </span>
                              );
                            })()}
                          </div>
                          <div className="pt-1 border-t border-slate-100" onClick={(e) => e.stopPropagation()}>
                            <span className="text-[9px] text-slate-400 font-bold block uppercase mb-0.5">Operational Owner</span>
                            <select
                              value={b.assignedTeamMemberId || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                try {
                                  if (!val) {
                                    db.unassignBookingTeamMember(b.id, user, 'Unassigned from Bookings listing');
                                  } else {
                                    db.assignBookingInternalTeamMember(b.id, val, user, 'Assigned from Bookings listing');
                                  }
                                  setBookings(db.getAllBookings());
                                } catch (err: any) {
                                  setMigrationNotice({
                                    type: 'error',
                                    message: err?.message || 'Failed to update booking assignment'
                                  });
                                }
                              }}
                              className={`w-full px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer focus:outline-none ${
                                b.assignedTeamMemberId
                                  ? 'bg-teal-50 text-[#008f77] border-teal-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              <option value="">-- Unassigned --</option>
                              {internalTeamMembers.length === 0 ? (
                                <option value="" disabled>No active team members available</option>
                              ) : (
                                internalTeamMembers.map(tm => (
                                  <option key={tm.id} value={tm.id}>
                                    {tm.name} ({tm.role})
                                  </option>
                                ))
                              )}
                            </select>
                          </div>
                        </div>
                      </td>

                      {/* Schedule */}
                      <td className="py-4 px-4 align-top whitespace-nowrap">
                        <div className="space-y-0.5 text-[11px] text-slate-600 font-mono">
                          <div>{b.travelStartDate || 'TBA'}</div>
                          <div className="text-slate-400">→ {b.travelEndDate || 'TBA'}</div>
                        </div>
                      </td>

                      {/* Services */}
                      <td className="py-4 px-4 align-top">
                        <span className="font-bold text-slate-800">
                          {totalItems} {totalItems === 1 ? 'Service' : 'Services'}
                        </span>
                      </td>

                      {/* Supplier Allocation Desk Badge */}
                      <td className="py-4 px-4 align-top">
                        {totalItems === 0 ? (
                          <span className="text-[10px] text-slate-400 italic">No services</span>
                        ) : unallocatedCount === 0 ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 text-[10px] font-bold border border-emerald-200">
                            Fully Allocated ({allocatedItems}/{totalItems})
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 text-[10px] font-bold border border-amber-200">
                            {unallocatedCount} Pending Allocation
                          </span>
                        )}
                      </td>

                      {/* Selling Price */}
                      {(() => {
                        const fin = resolveAuthoritativeBookingFinancials(b);
                        const amtConv = convertForDisplay(fin.revisedBookingAmount, fin.currency || b.currency || 'USD');
                        const discConv = fin.hasManualDiscount
                          ? convertForDisplay(fin.adminManualDiscountTotal, fin.currency || b.currency || 'USD')
                          : null;
                        return (
                          <td className="py-4 px-4 align-top text-right whitespace-nowrap font-mono">
                            <span className={`font-bold block ${amtConv.status === 'UNAVAILABLE' ? 'text-amber-700' : 'text-slate-900'}`}>
                              {amtConv.formatted}
                            </span>
                            {fin.hasManualDiscount && discConv && (
                              <span className="text-[10px] font-bold text-emerald-700 block">
                                Disc −{discConv.formatted} (v{fin.latestSnapshotVersion})
                              </span>
                            )}
                            {amtConv.isConverted && (
                              <span className="text-[10px] text-slate-400 block">
                                Booked: {amtConv.nativeFormatted}
                              </span>
                            )}
                            <span className={`text-[10px] font-bold block ${
                              fin.isOverpaid
                                ? 'text-indigo-700'
                                : fin.paymentStatus === 'PAID'
                                ? 'text-emerald-700'
                                : 'text-blue-700'
                            }`}>
                              {fin.isOverpaid ? 'PAID (CREDIT)' : (fin.paymentStatus || 'PENDING')}
                            </span>
                          </td>
                        );
                      })()}

                      {/* Status */}
                      <td className="py-4 px-4 align-top text-center whitespace-nowrap">
                        <div className="inline-flex flex-col items-center gap-1">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border inline-block ${
                            b.status === 'CONFIRMED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : b.status === 'CANCELLED'
                              ? 'bg-rose-50 text-rose-800 border-rose-300'
                              : 'bg-amber-50 text-amber-800 border-amber-300'
                          }`}>
                            {b.status}
                          </span>
                          {isBookingManualOverrideActive(b) && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
                              <Lock className="w-2.5 h-2.5" />
                              MANUAL OVERRIDE
                            </span>
                          )}
                          {b.isArchived && !b.isDeleted && (
                            <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-slate-100 text-slate-700 border border-slate-300">
                              ARCHIVED
                            </span>
                          )}
                          {b.isDeleted && (
                            <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                              SOFT-DELETED
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-4 px-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {lifecycleTab === 'ARCHIVED' && lifecyclePerms.canRestoreArchivedBooking && (
                            <button
                              type="button"
                              disabled={restoringBookingId === b.id}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setRestoringBookingId(b.id);
                                const res = await restoreArchivedBookingViaApiAsync({
                                  bookingId: b.id,
                                  reason: 'Restored from Archived Bookings tab',
                                  user
                                });
                                setRestoringBookingId(null);
                                if (res.ok === false) {
                                  setMigrationNotice({ type: 'error', message: res.error });
                                } else {
                                  setMigrationNotice({ type: 'success', message: `Booking ${b.bookingReference} restored to Active Bookings.` });
                                  reloadBookingsState();
                                }
                              }}
                              className="px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Restore</span>
                            </button>
                          )}
                          {lifecycleTab === 'DELETED' && lifecyclePerms.canRestoreDeletedBooking && (
                            <button
                              type="button"
                              disabled={restoringBookingId === b.id}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setRestoringBookingId(b.id);
                                const res = await restoreDeletedBookingViaApiAsync({
                                  bookingId: b.id,
                                  reason: 'Restored from Deleted Bookings tab',
                                  user
                                });
                                setRestoringBookingId(null);
                                if (res.ok === false) {
                                  setMigrationNotice({ type: 'error', message: res.error });
                                } else {
                                  setMigrationNotice({ type: 'success', message: `Booking ${b.bookingReference} restored from Deleted Bookings.` });
                                  reloadBookingsState();
                                }
                              }}
                              className="px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Restore</span>
                            </button>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setInitialDeskSection('OVERVIEW');
                              setSelectedBookingId(b.id);
                            }}
                            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1 shadow-xs"
                          >
                            <span>Open Desk</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredBookings.length > bookingsPageSize && (() => {
              const totalPages = Math.max(1, Math.ceil(filteredBookings.length / bookingsPageSize));
              const safePage = Math.min(currentPage, totalPages);
              return (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50/70 border-t border-slate-200 text-xs text-slate-600">
                  <span>
                    Showing <strong>{((safePage - 1) * bookingsPageSize) + 1}</strong> to{' '}
                    <strong>{Math.min(safePage * bookingsPageSize, filteredBookings.length)}</strong> of{' '}
                    <strong>{filteredBookings.length}</strong> bookings
                  </span>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      className="px-3 py-1 rounded-xl bg-white border border-slate-200 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      Prev
                    </button>
                    <span className="font-mono font-bold px-2">
                      Page {safePage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      className="px-3 py-1 rounded-xl bg-white border border-slate-200 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Single Authoritative Booking Creation Modal */}
      {isManualModalOpen && (
        <GlobalErrorBoundary scoped fallbackTitle="Create Booking Modal Error">
          <React.Suspense fallback={<InlineBrandedModuleLoader label="Opening Booking Wizard..." />}>
            <ManualOperationalBookingModal
              isOpen={isManualModalOpen}
              onClose={() => setIsManualModalOpen(false)}
              currentUser={user}
              onSuccess={(createdBookingId) => {
                setIsManualModalOpen(false);
                setInitialDeskSection('SERVICES');
                setSelectedBookingId(createdBookingId);
              }}
            />
          </React.Suspense>
        </GlobalErrorBoundary>
      )}
    </div>
  );
};
