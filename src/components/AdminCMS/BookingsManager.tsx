import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { AppDatabase } from '../../services/db';
import { Booking, User } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useDisplayCurrency } from '../../context/DisplayCurrencyContext';
import {
  Search,
  Plus,
  Filter,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Layers,
  Clock,
  MoreHorizontal,
  ArrowUpDown,
  Archive,
  Trash2,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  SlidersHorizontal,
  ShieldCheck,
  X,
  FileText,
  ExternalLink,
  Calendar,
  Building2,
  Users
} from 'lucide-react';
import { BookingOperationsDesk, DeskSection } from '../Bookings/BookingOperationsDesk';
import { ManualOperationalBookingModal } from '../Bookings/ManualOperationalBookingModal';
import { OperationalHorizonDesk } from '../Bookings/OperationalHorizonDesk';
import {
  BookingStatusControlModal,
  BookingArchiveModal,
  BookingDeleteModal
} from '../Bookings/BookingLifecycleModals';
import {
  isBookingManualOverrideActive,
  resolveBookingLifecyclePermissions
} from '../../services/bookingStatusEngine';
import {
  restoreArchivedBookingViaApiAsync,
  restoreDeletedBookingViaApiAsync
} from '../../services/bookingLifecycleApiService';
import {
  BookingPipelineQueryError,
  loadBookingPipelineSessionState,
  queryBookingPipelineAsync,
  runBookingCategoryAuditAsync,
  saveBookingPipelineSessionState
} from '../../services/bookingManagementService';
import type {
  BookingPipelineBucket,
  BookingPipelineQueryResult,
  BookingPipelineSortField,
  BookingPipelineSummary,
  SupplierAllocationFilter
} from '../../services/bookingManagementEngine';
import type { CategoryAuditFinding } from '../../services/productCategorySyncService';
import type { DashboardNavigationFilter } from '../../services/dashboardMetricsService';

interface BookingsManagerProps {
  initialBookingId?: string;
  initialSubTab?: string;
  initialFilterPreset?: DashboardNavigationFilter | null;
  onConsumeFilterPreset?: () => void;
  onSubTabChange?: (subTab: string) => void;
  onOpenActionCenter?: (bookingId?: string) => void;
  onClearInitialBookingId?: () => void;
}

const BOOKING_STATUS_OPTIONS = [
  'PENDING_CONFIRMATION',
  'CONFIRMED',
  'PROCESSING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED'
];

function formatCompactDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatUpdatedAt(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatBookingStatusLabel(status?: string): string {
  if (!status) return 'Pending';
  return status
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase());
}

function getBookingStatusStyle(status?: string): string {
  const s = String(status || '').toUpperCase();
  if (s === 'CONFIRMED' || s === 'COMPLETED') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  if (s === 'IN_PROGRESS' || s === 'PROCESSING') {
    return 'bg-teal-50 text-teal-700 border-teal-200';
  }
  if (s === 'CANCELLED') {
    return 'bg-rose-50 text-rose-700 border-rose-200';
  }
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function getAllocationStyle(status: BookingPipelineSummary['supplierAllocationStatus']): string {
  switch (status) {
    case 'ALLOCATED':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'PARTIAL':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'RECONFIRMATION_REQUIRED':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'UNALLOCATED':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    default:
      return 'bg-slate-50 text-slate-500 border-slate-200';
  }
}

export const BookingsManager: React.FC<BookingsManagerProps> = ({
  initialBookingId,
  initialSubTab,
  initialFilterPreset,
  onConsumeFilterPreset,
  onSubTabChange,
  onClearInitialBookingId
}) => {
  const db = AppDatabase.getInstance();
  const { user } = useAuth();
  const { convertForDisplay } = useDisplayCurrency();

  const lifecyclePerms = useMemo(() => resolveBookingLifecyclePermissions(user), [user]);
  const isAdminUser = useMemo(() => {
    const role = String(user?.role || '').toUpperCase();
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
  }, [user]);

  // --------------------------------------------------------------------------
  // 1. TWO PROMINENT OPERATIONAL SECTIONS (PIPELINE vs HORIZON)
  // --------------------------------------------------------------------------
  const [activeSubView, setActiveSubView] = useState<'OPERATIONS' | 'HORIZON'>(() =>
    initialSubTab === 'HORIZON' ? 'HORIZON' : 'OPERATIONS'
  );

  useEffect(() => {
    if (initialSubTab === 'HORIZON' || initialSubTab === 'OPERATIONS') {
      setActiveSubView(initialSubTab);
    }
  }, [initialSubTab]);

  const handleSwitchSection = (target: 'OPERATIONS' | 'HORIZON') => {
    setActiveSubView(target);
    if (onSubTabChange) onSubTabChange(target);
  };

  // --------------------------------------------------------------------------
  // 2. EXPLICIT BOOKING OPENING ONLY (ZERO AUTO-OPEN ON ROW CLICK / REFRESH)
  // --------------------------------------------------------------------------
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [initialDeskSection, setInitialDeskSection] = useState<DeskSection>('OVERVIEW');
  const handledInitialBookingIdRef = useRef<string | null>(null);
  const savedScrollYRef = useRef<number>(0);

  // Only honour an explicit external deep link ONCE (never re-open on background snapshots)
  useEffect(() => {
    if (!initialBookingId) {
      handledInitialBookingIdRef.current = null;
      return;
    }
    if (handledInitialBookingIdRef.current === initialBookingId) return;

    const match = db.getBookingById(initialBookingId, user, {
      includeArchived: lifecyclePerms.canViewArchivedBookings,
      includeDeleted: lifecyclePerms.canViewDeletedBookings
    });
    if (match) {
      handledInitialBookingIdRef.current = initialBookingId;
      setActiveSubView('OPERATIONS');
      const requestedDeskSection = initialFilterPreset?.bookingDeskSection as DeskSection | undefined;
      setInitialDeskSection(requestedDeskSection || 'OVERVIEW');
      setSelectedBookingId(match.id);
    }
  }, [initialBookingId, initialFilterPreset?.bookingDeskSection, db, user, lifecyclePerms.canViewArchivedBookings, lifecyclePerms.canViewDeletedBookings]);

  const handleExplicitOpenBooking = useCallback(
    (bookingId: string, section: DeskSection = 'OVERVIEW') => {
      if (typeof window !== 'undefined') {
        savedScrollYRef.current = window.scrollY;
      }
      setInitialDeskSection(section);
      setSelectedBookingId(bookingId);
      setOpenActionMenuId(null);
    },
    []
  );

  const handleReturnToPipeline = useCallback(() => {
    setSelectedBookingId(null);
    if (onClearInitialBookingId) onClearInitialBookingId();
    if (typeof window !== 'undefined' && savedScrollYRef.current > 0) {
      const y = savedScrollYRef.current;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
    }
  }, [onClearInitialBookingId]);

  // --------------------------------------------------------------------------
  // 3. FILTER, SORT & CURSOR PAGINATION STATE (PERSISTED IN SESSION)
  // --------------------------------------------------------------------------
  const initialSession = useMemo(() => loadBookingPipelineSessionState(), []);

  const [bucket, setBucket] = useState<BookingPipelineBucket>(
    (initialSession?.bucket as BookingPipelineBucket) || 'ACTIVE'
  );
  const [searchQuery, setSearchQuery] = useState(initialSession?.search || '');
  const [debouncedSearch, setDebouncedSearch] = useState(initialSession?.search || '');
  const [statusFilter, setStatusFilter] = useState(initialSession?.status || 'ALL');
  const [destinationFilter, setDestinationFilter] = useState(initialSession?.destination || 'ALL');
  const [agencyFilter, setAgencyFilter] = useState(initialSession?.agency || 'ALL');
  const [accountManagerFilter, setAccountManagerFilter] = useState(initialSession?.accountManager || 'ALL');

  // Apply additive dashboard drilldown filter preset (e.g., Team Workload member bookings, Horizon view, or Payments tab)
  useEffect(() => {
    if (!initialFilterPreset) return;
    if (initialFilterPreset.bookingViewMode === 'HORIZON') {
      setActiveSubView('HORIZON');
    } else if (initialFilterPreset.bookingViewMode === 'PIPELINE') {
      setActiveSubView('OPERATIONS');
    }
    if (initialFilterPreset.bookingStatus) {
      setStatusFilter(initialFilterPreset.bookingStatus);
    }
    if (initialFilterPreset.bookingAccountManager) {
      setAccountManagerFilter(initialFilterPreset.bookingAccountManager);
    }
    if (initialFilterPreset.bookingSearch !== undefined) {
      setSearchQuery(initialFilterPreset.bookingSearch);
      setDebouncedSearch(initialFilterPreset.bookingSearch);
    }
    if (initialFilterPreset.bookingDeskSection && initialBookingId) {
      setInitialDeskSection(initialFilterPreset.bookingDeskSection as DeskSection);
    }
    onConsumeFilterPreset?.();
  }, [initialFilterPreset, initialBookingId, onConsumeFilterPreset]);

  const [supplierAllocationFilter, setSupplierAllocationFilter] = useState<SupplierAllocationFilter>(
    (initialSession?.supplierAllocation as SupplierAllocationFilter) || 'ALL'
  );
  const [travelDateFrom, setTravelDateFrom] = useState(initialSession?.travelDateFrom || '');
  const [travelDateTo, setTravelDateTo] = useState(initialSession?.travelDateTo || '');
  const [sortBy, setSortBy] = useState<BookingPipelineSortField>(
    (initialSession?.sortBy as BookingPipelineSortField) || 'updatedAt'
  );
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialSession?.sortDir || 'desc');
  const [pageSize, setPageSize] = useState<number>(initialSession?.pageSize || 20);
  const [pageIndex, setPageIndex] = useState<number>(initialSession?.pageIndex || 0);
  const [showFilters, setShowFilters] = useState(false);

  // Debounce search input cleanly
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPageIndex(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Persist session state for seamless restoration when returning from an opened booking
  useEffect(() => {
    saveBookingPipelineSessionState({
      bucket,
      search: searchQuery,
      status: statusFilter,
      destination: destinationFilter,
      agency: agencyFilter,
      accountManager: accountManagerFilter,
      supplierAllocation: supplierAllocationFilter,
      travelDateFrom,
      travelDateTo,
      sortBy,
      sortDir,
      pageSize,
      pageIndex,
      scrollY: savedScrollYRef.current
    });
  }, [
    bucket,
    searchQuery,
    statusFilter,
    destinationFilter,
    agencyFilter,
    accountManagerFilter,
    supplierAllocationFilter,
    travelDateFrom,
    travelDateTo,
    sortBy,
    sortDir,
    pageSize,
    pageIndex
  ]);

  // --------------------------------------------------------------------------
  // 4. DATA QUERY (SERVER-SIDE FILTERING & PAGINATION WITH LOCAL FALLBACK)
  // --------------------------------------------------------------------------
  const [queryResult, setQueryResult] = useState<BookingPipelineQueryResult | null>(null);
  const [loadError, setLoadError] = useState<{
    message: string;
    code?: string;
    status?: number;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Subscribe to real-time DB updates without ever opening any booking
  useEffect(() => {
    const unsub = db.subscribeToCollections(
      ['bookings', 'products', 'hotels', 'supplier_allocations'],
      () => setRefreshTick(t => t + 1)
    );
    return () => unsub();
  }, [db]);

  const loadPipeline = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const cursor = pageIndex > 0 ? `off_${pageIndex * pageSize}` : null;
      const res = await queryBookingPipelineAsync(
        {
          bucket,
          search: debouncedSearch || undefined,
          status: statusFilter,
          destination: destinationFilter,
          agency: agencyFilter,
          accountManager: accountManagerFilter,
          supplierAllocation: supplierAllocationFilter,
          travelDateFrom: travelDateFrom || undefined,
          travelDateTo: travelDateTo || undefined,
          sortBy,
          sortDir,
          pageSize,
          cursor
        },
        user
      );
      if (res.totalCount > 0 && res.items.length === 0 && pageIndex > 0) {
        setPageIndex(0);
        return;
      }
      setQueryResult(res);
    } catch (err: any) {
      const errCode =
        err instanceof BookingPipelineQueryError
          ? err.code
          : err?.code || 'RETRIEVAL_ERROR';
      const errStatus =
        err instanceof BookingPipelineQueryError ? err.status : undefined;
      const errMessage =
        err?.message || 'Unable to retrieve bookings from Firestore. Please retry.';
      console.error('[BookingsManager] Failed to load booking pipeline:', {
        code: errCode,
        status: errStatus,
        message: errMessage
      });
      setLoadError({
        message: errMessage,
        code: errCode,
        status: errStatus
      });
    } finally {
      setIsLoading(false);
    }
  }, [
    bucket,
    debouncedSearch,
    statusFilter,
    destinationFilter,
    agencyFilter,
    accountManagerFilter,
    supplierAllocationFilter,
    travelDateFrom,
    travelDateTo,
    sortBy,
    sortDir,
    pageSize,
    pageIndex,
    user
  ]);

  useEffect(() => {
    if (activeSubView === 'OPERATIONS' && !selectedBookingId) {
      loadPipeline();
    }
  }, [activeSubView, selectedBookingId, loadPipeline, refreshTick]);

  // --------------------------------------------------------------------------
  // 5. ROW SELECTION, ACTION MENU, LIFECYCLE MODALS & CATEGORY AUDIT PANEL
  // --------------------------------------------------------------------------
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [statusModalBooking, setStatusModalBooking] = useState<Booking | null>(null);
  const [archiveModalBooking, setArchiveModalBooking] = useState<Booking | null>(null);
  const [deleteModalBooking, setDeleteModalBooking] = useState<Booking | null>(null);
  const [inlineFeedback, setInlineFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);

  // Category Reconciliation Panel (Admin-only)
  const [isCategoryAuditOpen, setIsCategoryAuditOpen] = useState(false);
  const [isCategoryAuditBusy, setIsCategoryAuditBusy] = useState(false);
  const [categoryAuditResult, setCategoryAuditResult] = useState<{
    auditedAt: string;
    dryRun: boolean;
    totalBookingsAudited: number;
    totalServiceItemsAudited: number;
    alignedCount: number;
    fixedCount: number;
    flaggedForAdminReviewCount: number;
    historicalDriftCount: number;
    findings: CategoryAuditFinding[];
  } | null>(null);

  const handleRunCategoryAudit = async (dryRun: boolean) => {
    setIsCategoryAuditBusy(true);
    setInlineFeedback(null);
    try {
      const report = await runBookingCategoryAuditAsync({ dryRun }, user);
      setCategoryAuditResult(report);
      if (!dryRun) {
        setRefreshTick(t => t + 1);
        setInlineFeedback({
          type: 'success',
          message: `Category reconciliation complete: ${report.fixedCount} unambiguous mismatch(es) updated, ${report.flaggedForAdminReviewCount} flagged for Admin review.`
        });
      }
    } catch (err: any) {
      setInlineFeedback({
        type: 'error',
        message: err?.message || 'Failed to run Product Category audit.'
      });
    } finally {
      setIsCategoryAuditBusy(false);
    }
  };

  // Close row dropdown menu when clicking outside
  useEffect(() => {
    if (!openActionMenuId) return;
    const close = () => setOpenActionMenuId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openActionMenuId]);

  const handleToggleSort = (field: BookingPipelineSortField) => {
    if (sortBy === field) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir(field === 'updatedAt' || field === 'totalAmount' ? 'desc' : 'asc');
    }
    setPageIndex(0);
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setDebouncedSearch('');
    setStatusFilter('ALL');
    setDestinationFilter('ALL');
    setAgencyFilter('ALL');
    setAccountManagerFilter('ALL');
    setSupplierAllocationFilter('ALL');
    setTravelDateFrom('');
    setTravelDateTo('');
    setPageIndex(0);
  };

  const activeFiltersCount = useMemo(() => {
    let c = 0;
    if (statusFilter !== 'ALL') c++;
    if (destinationFilter !== 'ALL') c++;
    if (agencyFilter !== 'ALL') c++;
    if (accountManagerFilter !== 'ALL') c++;
    if (supplierAllocationFilter !== 'ALL') c++;
    if (travelDateFrom) c++;
    if (travelDateTo) c++;
    return c;
  }, [
    statusFilter,
    destinationFilter,
    agencyFilter,
    accountManagerFilter,
    supplierAllocationFilter,
    travelDateFrom,
    travelDateTo
  ]);

  const lookupFullBooking = (bookingId: string): Booking | null => {
    return (
      db.getBookingById(bookingId, user, {
        includeArchived: lifecyclePerms.canViewArchivedBookings,
        includeDeleted: lifecyclePerms.canViewDeletedBookings
      }) || null
    );
  };

  const handleRestoreArchived = async (bookingId: string, ref: string) => {
    setBusyBookingId(bookingId);
    setInlineFeedback(null);
    const res = await restoreArchivedBookingViaApiAsync({
      bookingId,
      reason: 'Restored to active booking pipeline',
      user
    });
    setBusyBookingId(null);
    if (res.ok === false) {
      setInlineFeedback({ type: 'error', message: res.error });
    } else {
      setInlineFeedback({ type: 'success', message: `Booking ${ref} restored to Active Bookings.` });
      setRefreshTick(t => t + 1);
    }
  };

  const handleRestoreDeleted = async (bookingId: string, ref: string) => {
    setBusyBookingId(bookingId);
    setInlineFeedback(null);
    const res = await restoreDeletedBookingViaApiAsync({
      bookingId,
      reason: 'Restored from deleted bookings',
      user
    });
    setBusyBookingId(null);
    if (res.ok === false) {
      setInlineFeedback({ type: 'error', message: res.error });
    } else {
      setInlineFeedback({ type: 'success', message: `Booking ${ref} restored from Deleted Bookings.` });
      setRefreshTick(t => t + 1);
    }
  };

  const rows = queryResult?.items || [];
  const totalCount = queryResult?.totalCount || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const metrics = queryResult?.metrics;
  const facets = queryResult?.facets;
  const statusOptions = useMemo(() => {
    const merged = new Set<string>(BOOKING_STATUS_OPTIONS);
    (facets?.statuses || []).forEach(st => {
      if (st) merged.add(st);
    });
    return Array.from(merged);
  }, [facets?.statuses]);
  const hasAnyActiveFilterOrSearch = activeFiltersCount > 0 || Boolean(debouncedSearch.trim());

  const allVisibleSelected =
    rows.length > 0 && rows.every(r => selectedRowIds.has(r.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedRowIds(prev => {
        const next = new Set(prev);
        rows.forEach(r => next.delete(r.id));
        return next;
      });
    } else {
      setSelectedRowIds(prev => {
        const next = new Set(prev);
        rows.forEach(r => next.add(r.id));
        return next;
      });
    }
  };

  const toggleRowSelection = (id: string) => {
    setSelectedRowIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // --------------------------------------------------------------------------
  // 6. INDIVIDUAL BOOKING OPERATIONAL WORKSPACE (OPENED EXPLICITLY ONLY)
  // --------------------------------------------------------------------------
  if (selectedBookingId) {
    return (
      <BookingOperationsDesk
        bookingId={selectedBookingId}
        currentUser={user}
        initialSection={initialDeskSection}
        onBack={handleReturnToPipeline}
      />
    );
  }

  // --------------------------------------------------------------------------
  // 7. MAIN BOOKING MANAGEMENT WORKSPACE (PART 1 + PART 2 / PART 3)
  // --------------------------------------------------------------------------
  return (
    <div id="booking-management-workspace" className="w-full space-y-5">
      {/* PART 1: BOOKING MANAGEMENT HEADER & PROMINENT TWO-SECTION SWITCHER */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-slate-900 tracking-tight">
              Booking Management
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Manage confirmed bookings, supplier allocations, scheduled services and ground dispatch operations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isAdminUser && (
              <button
                type="button"
                onClick={() => {
                  setIsCategoryAuditOpen(true);
                  handleRunCategoryAudit(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#00A88C]" />
                <span>Category Sync Audit</span>
                {metrics && metrics.categoryReviewCount > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 text-[11px] font-semibold tabular-nums">
                    {metrics.categoryReviewCount}
                  </span>
                )}
              </button>
            )}

            {activeSubView === 'OPERATIONS' && (
              <button
                type="button"
                id="btn-new-manual-booking"
                onClick={() => setIsManualModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#00C6A6] hover:bg-[#00b093] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New Manual Booking</span>
              </button>
            )}
          </div>
        </div>

        {/* Two Prominent, Clearly Differentiated Operational Sections */}
        <div
          role="tablist"
          aria-label="Booking Management Operational Sections"
          className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubView === 'OPERATIONS'}
            id="tab-booking-pipeline"
            onClick={() => handleSwitchSection('OPERATIONS')}
            className={`text-left p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3.5 ${
              activeSubView === 'OPERATIONS'
                ? 'border-[#00C6A6] bg-[#00C6A6]/[0.04] ring-1 ring-[#00C6A6]/30'
                : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
            }`}
          >
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                activeSubView === 'OPERATIONS'
                  ? 'bg-[#00C6A6] text-white'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <Layers className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Booking Pipeline &amp; Supplier Allocation
                </span>
                {activeSubView === 'OPERATIONS' && (
                  <span className="text-[11px] font-semibold text-[#008f77] shrink-0">Active</span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Manage confirmed bookings, service items, supplier allocations, operational confirmations and booking-level execution.
              </p>
            </div>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeSubView === 'HORIZON'}
            id="tab-operational-horizon"
            onClick={() => handleSwitchSection('HORIZON')}
            className={`text-left p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3.5 ${
              activeSubView === 'HORIZON'
                ? 'border-[#00C6A6] bg-[#00C6A6]/[0.04] ring-1 ring-[#00C6A6]/30'
                : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
            }`}
          >
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                activeSubView === 'HORIZON'
                  ? 'bg-[#00C6A6] text-white'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <Clock className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Operational Horizon &amp; Ground Dispatch Desk
                </span>
                {activeSubView === 'HORIZON' && (
                  <span className="text-[11px] font-semibold text-[#008f77] shrink-0">Active</span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Monitor scheduled services, upcoming operational commitments, dispatch requirements and ground operations.
              </p>
            </div>
          </button>
        </div>
      </div>

      {/* Inline feedback notice (no window.alert) */}
      {inlineFeedback && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            inlineFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span className="font-medium">{inlineFeedback.message}</span>
          <button
            type="button"
            onClick={() => setInlineFeedback(null)}
            className="text-xs font-semibold underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ADMIN PRODUCT CATEGORY AUDIT & RECONCILIATION PANEL */}
      {isAdminUser && isCategoryAuditOpen && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#00A88C]" />
                <span>Product Category Synchronisation Audit</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Compares Booking Service Items against authoritative Product Management categories. Reconciles only unambiguous product-backed mismatches; flags missing or drifted items for Admin review.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isCategoryAuditBusy}
                onClick={() => handleRunCategoryAudit(true)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Re-Scan (Dry Run)
              </button>
              {categoryAuditResult &&
                categoryAuditResult.findings.some(f => f.autoFixable && !f.appliedFix) && (
                  <button
                    type="button"
                    disabled={isCategoryAuditBusy}
                    onClick={() => handleRunCategoryAudit(false)}
                    className="px-3.5 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00b093] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Apply Unambiguous Fixes
                  </button>
                )}
              <button
                type="button"
                onClick={() => setIsCategoryAuditOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
                aria-label="Close category audit panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {isCategoryAuditBusy && !categoryAuditResult ? (
            <div className="py-6 text-center text-xs text-slate-500">Auditing bookings against Product Management...</div>
          ) : categoryAuditResult ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <div className="text-[11px] font-medium text-slate-500">Service Items Audited</div>
                  <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                    {categoryAuditResult.totalServiceItemsAudited}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200/80">
                  <div className="text-[11px] font-medium text-emerald-700">Aligned</div>
                  <div className="text-lg font-semibold text-emerald-900 tabular-nums mt-0.5">
                    {categoryAuditResult.alignedCount}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-teal-50/50 border border-teal-200/80">
                  <div className="text-[11px] font-medium text-teal-700">
                    {categoryAuditResult.dryRun ? 'Auto-Fixable Mismatches' : 'Fixed Mismatches'}
                  </div>
                  <div className="text-lg font-semibold text-teal-900 tabular-nums mt-0.5">
                    {categoryAuditResult.dryRun
                      ? categoryAuditResult.findings.filter(f => f.autoFixable).length
                      : categoryAuditResult.fixedCount}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200/80">
                  <div className="text-[11px] font-medium text-amber-800">Flagged for Review</div>
                  <div className="text-lg font-semibold text-amber-900 tabular-nums mt-0.5">
                    {categoryAuditResult.flaggedForAdminReviewCount}
                  </div>
                </div>
              </div>

              {categoryAuditResult.findings.length === 0 ? (
                <div className="p-4 rounded-xl bg-emerald-50/40 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>All Booking Service Items match authoritative Product Management categories cleanly.</span>
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {categoryAuditResult.findings.map(f => (
                    <div key={`${f.bookingId}-${f.serviceItemId}`} className="p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="font-medium text-slate-900">
                          <span className="font-mono text-slate-600 mr-2">{f.bookingReference}</span>
                          {f.productName}
                        </div>
                        <div className="text-slate-500">{f.reason}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-medium ${
                            f.appliedFix
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : f.autoFixable
                              ? 'bg-teal-50 text-teal-700 border-teal-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {f.appliedFix
                            ? `Fixed → ${f.authoritativeProductCategory}`
                            : f.autoFixable
                            ? `Fixable → ${f.authoritativeProductCategory}`
                            : 'Admin Review'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleExplicitOpenBooking(f.bookingId, 'SERVICES')}
                          className="text-xs font-medium text-[#008f77] hover:underline cursor-pointer"
                        >
                          Open Booking
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* ==================================================================== */}
      {/* SECTION B: OPERATIONAL HORIZON & GROUND DISPATCH DESK                */}
      {/* ==================================================================== */}
      {activeSubView === 'HORIZON' ? (
        <OperationalHorizonDesk
          currentUser={user}
          onOpenBooking={(bId, section) => {
            handleExplicitOpenBooking(bId, section || 'OVERVIEW');
          }}
          onBackToAllocationDesk={() => handleSwitchSection('OPERATIONS')}
        />
      ) : (
        /* ================================================================== */
        /* SECTION A: BOOKING PIPELINE & SUPPLIER ALLOCATION                  */
        /* ================================================================== */
        <div className="space-y-4">
          {/* Compact 4-Metric Operational Summary Strip */}
          {metrics && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs font-medium text-slate-500">Total Bookings</div>
                <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
                  {metrics.totalBookings}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {bucket === 'ACTIVE' ? 'Active pipeline' : bucket === 'ARCHIVED' ? 'Archived records' : 'Deleted records'}
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs font-medium text-slate-500">Confirmed Bookings</div>
                <div className="text-2xl font-semibold text-emerald-700 tabular-nums mt-1">
                  {metrics.confirmedBookings}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {metrics.pendingBookings} awaiting confirmation
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs font-medium text-slate-500">Pending Supplier Allocation</div>
                <div className="text-2xl font-semibold text-amber-700 tabular-nums mt-1">
                  {metrics.pendingAllocationCount}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {metrics.reconfirmationRequiredCount > 0
                    ? `${metrics.reconfirmationRequiredCount} need reconfirmation`
                    : 'Zero pending reconfirmations'}
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs font-medium text-slate-500">Unassigned Manager</div>
                <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
                  {metrics.unassignedManagerCount}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {metrics.categoryReviewCount > 0
                    ? `${metrics.categoryReviewCount} category review flag(s)`
                    : 'All product categories aligned'}
                </div>
              </div>
            </div>
          )}

          {/* Main Booking Pipeline Table Card */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            {/* Clean Toolbar: Lifecycle Bucket, Search, Filter Toggle, Refresh */}
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                {/* Search + Filter Toggle */}
                <div className="flex flex-1 items-center gap-2.5 flex-wrap">
                  <div className="relative flex-1 min-w-[240px] max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      aria-label="Search bookings"
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      placeholder="Search booking ID, client, agency, destination, manager..."
                      className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#00C6A6] focus:ring-1 focus:ring-[#00C6A6]/30"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        aria-label="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowFilters(v => !v)}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      showFilters || activeFiltersCount > 0
                        ? 'border-[#00C6A6] bg-[#00C6A6]/[0.06] text-[#008f77]'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>Filters</span>
                    {activeFiltersCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-[#00C6A6] text-white text-[10px] font-semibold tabular-nums">
                        {activeFiltersCount}
                      </span>
                    )}
                    {showFilters ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>

                  {(activeFiltersCount > 0 || Boolean(searchQuery.trim())) && (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Clear all
                    </button>
                  )}
                </div>

                {/* Right Controls: Lifecycle Bucket + Refresh */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setBucket('ACTIVE');
                        setPageIndex(0);
                      }}
                      className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                        bucket === 'ACTIVE'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Active
                    </button>
                    {lifecyclePerms.canViewArchivedBookings && (
                      <button
                        type="button"
                        onClick={() => {
                          setBucket('ARCHIVED');
                          setPageIndex(0);
                        }}
                        className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                          bucket === 'ARCHIVED'
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Archived
                      </button>
                    )}
                    {lifecyclePerms.canViewDeletedBookings && (
                      <button
                        type="button"
                        onClick={() => {
                          setBucket('DELETED');
                          setPageIndex(0);
                        }}
                        className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                          bucket === 'DELETED'
                            ? 'bg-white text-rose-700 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Deleted
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => loadPipeline()}
                    disabled={isLoading}
                    className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer disabled:opacity-50"
                    title="Refresh bookings"
                    aria-label="Refresh bookings"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Collapsible Filter Bar */}
              {showFilters && (
                <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Booking Status</label>
                    <select
                      value={statusFilter}
                      onChange={e => {
                        setStatusFilter(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    >
                      <option value="ALL">All Statuses</option>
                      {statusOptions.map(st => (
                        <option key={st} value={st}>
                          {formatBookingStatusLabel(st)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Supplier Allocation</label>
                    <select
                      value={supplierAllocationFilter}
                      onChange={e => {
                        setSupplierAllocationFilter(e.target.value as SupplierAllocationFilter);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    >
                      <option value="ALL">All Allocations</option>
                      <option value="FULLY_ALLOCATED">Fully Allocated</option>
                      <option value="PARTIAL">Partially Allocated</option>
                      <option value="UNALLOCATED">Unallocated</option>
                      <option value="RECONFIRMATION_REQUIRED">Reconfirmation Required</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Destination</label>
                    <select
                      value={destinationFilter}
                      onChange={e => {
                        setDestinationFilter(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    >
                      <option value="ALL">All Destinations</option>
                      {(facets?.destinations || []).map(d => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Agency</label>
                    <select
                      value={agencyFilter}
                      onChange={e => {
                        setAgencyFilter(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    >
                      <option value="ALL">All Agencies</option>
                      {(facets?.agencies || []).map(a => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Account Manager</label>
                    <select
                      value={accountManagerFilter}
                      onChange={e => {
                        setAccountManagerFilter(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    >
                      <option value="ALL">All Managers</option>
                      <option value="UNASSIGNED">Unassigned</option>
                      {(facets?.accountManagers || []).map(m => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Travel From</label>
                    <input
                      type="date"
                      value={travelDateFrom}
                      onChange={e => {
                        setTravelDateFrom(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Travel To</label>
                    <input
                      type="date"
                      value={travelDateTo}
                      onChange={e => {
                        setTravelDateTo(e.target.value);
                        setPageIndex(0);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                    />
                  </div>
                </div>
              )}

              {/* Selection Context Strip (selecting rows NEVER opens a booking) */}
              {selectedRowIds.size > 0 && (
                <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    <strong className="text-slate-900 tabular-nums">{selectedRowIds.size}</strong> booking
                    {selectedRowIds.size === 1 ? '' : 's'} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedRowIds(new Set())}
                    className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    Clear selection
                  </button>
                </div>
              )}
            </div>

            {/* Clean 12-Column Booking Table (ZERO row-level onClick auto-open!) */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 pl-4 pr-2 w-9">
                      <input
                        type="checkbox"
                        aria-label="Select all visible bookings"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        className="rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                      />
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('bookingReference')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Booking ID</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('clientName')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Client / Lead Traveller</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Agency</th>
                    <th className="py-3 px-3 whitespace-nowrap">Destination</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('travelStartDate')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Travel Dates</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap text-right">Passengers</th>
                    <th className="py-3 px-3 whitespace-nowrap text-right">Service Items</th>
                    <th className="py-3 px-3 whitespace-nowrap">Supplier Allocation</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('status')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Booking Status</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Account Manager</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('updatedAt')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Last Updated</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadError ? (
                    <tr>
                      <td colSpan={13} className="py-12 px-6 text-center">
                        <div
                          role="alert"
                          data-testid="booking-pipeline-error"
                          className="max-w-lg mx-auto rounded-xl border border-rose-200 bg-rose-50/70 p-5 text-left space-y-3"
                        >
                          <div className="flex items-start gap-3">
                            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="text-sm font-semibold text-rose-900">
                                Failed to retrieve bookings
                              </div>
                              <p className="text-xs text-rose-800 leading-relaxed">
                                {loadError.message}
                              </p>
                              {loadError.code && (
                                <div className="text-[11px] font-mono text-rose-700/90 pt-0.5">
                                  Error code: {loadError.code}
                                  {loadError.status ? ` (HTTP ${loadError.status})` : ''}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => loadPipeline()}
                              disabled={isLoading}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                              <span>Retry</span>
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : isLoading && !queryResult ? (
                    <tr>
                      <td colSpan={13} className="py-14 px-6 text-center">
                        <div className="inline-flex items-center gap-2 text-xs font-medium text-slate-500">
                          <RefreshCw className="w-4 h-4 animate-spin text-[#00C6A6]" />
                          <span>Loading bookings...</span>
                        </div>
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={13} className="py-14 px-6 text-center">
                        {hasAnyActiveFilterOrSearch || (metrics?.totalBookings || 0) > 0 ? (
                          <div className="space-y-2.5">
                            <div className="text-sm font-medium text-slate-900">
                              No bookings match your current filters
                            </div>
                            <p className="text-xs text-slate-500">
                              {(metrics?.totalBookings || 0) > 0
                                ? `${metrics?.totalBookings} accessible booking${metrics?.totalBookings === 1 ? '' : 's'} exist in this view, but your active search or filters are hiding them.`
                                : 'Adjust or clear your active search and filters to view all accessible bookings.'}
                            </p>
                            <button
                              type="button"
                              onClick={handleResetFilters}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Clear Filters</span>
                            </button>
                          </div>
                        ) : (
                          <div>
                            <div className="text-sm font-medium text-slate-900">
                              {bucket === 'ACTIVE'
                                ? 'No active bookings found'
                                : bucket === 'ARCHIVED'
                                  ? 'No archived bookings found'
                                  : 'No deleted bookings found'}
                            </div>
                            <p className="text-xs text-slate-500 mt-1">
                              {bucket === 'ACTIVE'
                                ? 'Confirmed quotation conversions and manual bookings will appear here.'
                                : 'Switch back to Active bookings to view your current operational pipeline.'}
                            </p>
                          </div>
                        )}
                      </td>
                    </tr>
                  ) : (
                    rows.map(row => {
                      const isSelected = selectedRowIds.has(row.id);
                      const isMenuOpen = openActionMenuId === row.id;
                      const displayVal = convertForDisplay(row.totalAmount, row.currency);

                      return (
                        <tr
                          key={row.id}
                          data-booking-row={row.id}
                          className={`transition-colors ${
                            isSelected ? 'bg-[#00C6A6]/[0.04]' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-3.5 pl-4 pr-2 align-middle">
                            <input
                              type="checkbox"
                              aria-label={`Select booking ${row.bookingReference}`}
                              checked={isSelected}
                              onChange={() => toggleRowSelection(row.id)}
                              className="rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                            />
                          </td>

                          {/* 1. Booking ID */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-900">
                              {row.bookingReference}
                            </div>
                            <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                              {row.quoteNumber ? `Quote ${row.quoteNumber}` : displayVal.formatted}
                            </div>
                          </td>

                          {/* 2. Client / Lead Traveller */}
                          <td className="py-3.5 px-3 align-middle max-w-[180px]">
                            <div className="font-medium text-slate-900 truncate" title={row.clientName}>
                              {row.clientName}
                            </div>
                            {row.clientEmail && (
                              <div className="text-[11px] text-slate-400 truncate" title={row.clientEmail}>
                                {row.clientEmail}
                              </div>
                            )}
                          </td>

                          {/* 3. Agency */}
                          <td className="py-3.5 px-3 align-middle max-w-[160px]">
                            <span className="text-slate-700 truncate block" title={row.agencyName}>
                              {row.agencyName}
                            </span>
                          </td>

                          {/* 4. Destination */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <div className="text-slate-900 font-medium">{row.destination}</div>
                            {row.hub && (
                              <div className="text-[11px] text-slate-400">{row.hub}</div>
                            )}
                          </td>

                          {/* 5. Travel Dates */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap tabular-nums text-slate-700">
                            <div>{formatCompactDate(row.travelStartDate)}</div>
                            {row.travelEndDate && row.travelEndDate !== row.travelStartDate && (
                              <div className="text-[11px] text-slate-400">
                                to {formatCompactDate(row.travelEndDate)}
                              </div>
                            )}
                          </td>

                          {/* 6. Passengers */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap text-right tabular-nums">
                            <div className="font-medium text-slate-900">{row.totalPax} Pax</div>
                            <div className="text-[11px] text-slate-400">
                              {row.adults}A{row.children > 0 ? ` · ${row.children}C` : ''}
                              {row.infants > 0 ? ` · ${row.infants}I` : ''}
                            </div>
                          </td>

                          {/* 7. Service Items */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap text-right tabular-nums">
                            <div className="font-medium text-slate-900">
                              {row.serviceItemsCount} {row.serviceItemsCount === 1 ? 'item' : 'items'}
                            </div>
                            {row.categoryReviewCount > 0 && (
                              <div
                                className="text-[11px] text-rose-600 font-medium"
                                title="One or more service items need Product Category review"
                              >
                                {row.categoryReviewCount} review
                              </div>
                            )}
                          </td>

                          {/* 8. Supplier Allocation */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium tabular-nums ${getAllocationStyle(
                                row.supplierAllocationStatus
                              )}`}
                            >
                              {row.supplierAllocationLabel}
                            </span>
                          </td>

                          {/* 9. Booking Status */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${getBookingStatusStyle(
                                row.bookingStatus
                              )}`}
                            >
                              {formatBookingStatusLabel(row.bookingStatus)}
                            </span>
                            {row.statusMode === 'MANUAL_OVERRIDE' && (
                              <div className="text-[10px] text-slate-500 mt-0.5">Manual override</div>
                            )}
                          </td>

                          {/* 10. Account Manager */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <span
                              className={
                                row.accountManagerName === 'Unassigned'
                                  ? 'text-slate-400'
                                  : 'text-slate-700 font-medium'
                              }
                            >
                              {row.accountManagerName}
                            </span>
                          </td>

                          {/* 11. Last Updated */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap tabular-nums text-slate-500">
                            {formatUpdatedAt(row.updatedAt)}
                          </td>

                          {/* 12. Explicit Actions (ONLY way to open a booking!) */}
                          <td className="py-3.5 pl-3 pr-4 align-middle whitespace-nowrap text-right">
                            <div className="inline-flex items-center justify-end gap-1.5 relative">
                              <button
                                type="button"
                                data-action="open-booking"
                                onClick={() => handleExplicitOpenBooking(row.id, 'OVERVIEW')}
                                className="px-3 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00b093] text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Open Booking
                              </button>

                              <button
                                type="button"
                                aria-label={`More actions for ${row.bookingReference}`}
                                onClick={e => {
                                  e.stopPropagation();
                                  setOpenActionMenuId(isMenuOpen ? null : row.id);
                                }}
                                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
                              >
                                <MoreHorizontal className="w-4 h-4" />
                              </button>

                              {isMenuOpen && (
                                <div
                                  onClick={e => e.stopPropagation()}
                                  className="absolute right-0 top-9 z-30 w-52 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 text-left"
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleExplicitOpenBooking(row.id, 'SERVICES')}
                                    className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Layers className="w-3.5 h-3.5 text-slate-400" />
                                    <span>Manage Service Items</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleExplicitOpenBooking(row.id, 'SERVICES')}
                                    className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                    <span>Supplier Allocation</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleExplicitOpenBooking(row.id, 'COMPLETE_VOUCHER')}
                                    className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileText className="w-3.5 h-3.5 text-slate-400" />
                                    <span>View Vouchers</span>
                                  </button>

                                  <div className="my-1 border-t border-slate-100" />

                                  {!row.isDeleted && lifecyclePerms.canOverrideStatus && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const full = lookupFullBooking(row.id);
                                        if (full) setStatusModalBooking(full);
                                        setOpenActionMenuId(null);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5 text-slate-400" />
                                      <span>Update Booking Status</span>
                                    </button>
                                  )}

                                  {!row.isArchived && !row.isDeleted && lifecyclePerms.canArchiveBooking && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const full = lookupFullBooking(row.id);
                                        if (full) setArchiveModalBooking(full);
                                        setOpenActionMenuId(null);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <Archive className="w-3.5 h-3.5 text-slate-400" />
                                      <span>Archive Booking</span>
                                    </button>
                                  )}

                                  {row.isArchived && !row.isDeleted && lifecyclePerms.canRestoreArchivedBooking && (
                                    <button
                                      type="button"
                                      disabled={busyBookingId === row.id}
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        handleRestoreArchived(row.id, row.bookingReference);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-emerald-700 hover:bg-emerald-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                      <span>Restore to Active</span>
                                    </button>
                                  )}

                                  {row.isDeleted && lifecyclePerms.canRestoreDeletedBooking && (
                                    <button
                                      type="button"
                                      disabled={busyBookingId === row.id}
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        handleRestoreDeleted(row.id, row.bookingReference);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-emerald-700 hover:bg-emerald-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                      <span>Restore Deleted Booking</span>
                                    </button>
                                  )}

                                  {!row.isDeleted && lifecyclePerms.canSoftDeleteBooking && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const full = lookupFullBooking(row.id);
                                        if (full) setDeleteModalBooking(full);
                                        setOpenActionMenuId(null);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-rose-700 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Delete Booking</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Clean Footer Pagination Bar */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Showing{' '}
                  <strong className="text-slate-900">
                    {totalCount === 0 ? 0 : pageIndex * pageSize + 1}–
                    {Math.min((pageIndex + 1) * pageSize, totalCount)}
                  </strong>{' '}
                  of <strong className="text-slate-900">{totalCount}</strong> bookings
                </span>
                <select
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={e => {
                    setPageSize(Number(e.target.value));
                    setPageIndex(0);
                  }}
                  className="px-2 py-1 rounded-md border border-slate-200 bg-white text-xs text-slate-700"
                >
                  <option value={10}>10 / page</option>
                  <option value={20}>20 / page</option>
                  <option value={50}>50 / page</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={pageIndex === 0}
                  onClick={() => setPageIndex(p => Math.max(0, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>
                <span className="px-2.5 py-1 text-slate-600 tabular-nums">
                  Page {pageIndex + 1} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={pageIndex + 1 >= totalPages}
                  onClick={() => setPageIndex(p => Math.min(totalPages - 1, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Existing Modals Preserved */}
      {isManualModalOpen && (
        <ManualOperationalBookingModal
          isOpen={isManualModalOpen}
          onClose={() => setIsManualModalOpen(false)}
          currentUser={user}
          onBookingCreated={newBooking => {
            setIsManualModalOpen(false);
            setRefreshTick(t => t + 1);
            setInlineFeedback({
              type: 'success',
              message: `Booking ${newBooking.bookingReference} created successfully.`
            });
          }}
        />
      )}

      {statusModalBooking && (
        <BookingStatusControlModal
          isOpen={Boolean(statusModalBooking)}
          booking={statusModalBooking}
          currentUser={user}
          onClose={() => setStatusModalBooking(null)}
          onUpdated={updated => {
            setStatusModalBooking(null);
            setRefreshTick(t => t + 1);
            setInlineFeedback({
              type: 'success',
              message: `Status updated for ${updated.bookingReference}.`
            });
          }}
        />
      )}

      {archiveModalBooking && (
        <BookingArchiveModal
          isOpen={Boolean(archiveModalBooking)}
          booking={archiveModalBooking}
          currentUser={user}
          onClose={() => setArchiveModalBooking(null)}
          onArchived={updated => {
            setArchiveModalBooking(null);
            setRefreshTick(t => t + 1);
            setInlineFeedback({
              type: 'success',
              message: `Booking ${updated.bookingReference} archived.`
            });
          }}
        />
      )}

      {deleteModalBooking && (
        <BookingDeleteModal
          isOpen={Boolean(deleteModalBooking)}
          booking={deleteModalBooking}
          currentUser={user}
          onClose={() => setDeleteModalBooking(null)}
          onDeleted={result => {
            setDeleteModalBooking(null);
            setRefreshTick(t => t + 1);
            setInlineFeedback({
              type: 'success',
              message:
                result.deletionType === 'PERMANENT'
                  ? 'Booking permanently deleted.'
                  : 'Booking moved to Deleted Bookings.'
            });
          }}
        />
      )}
    </div>
  );
};
