import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Search,
  RefreshCw,
  SlidersHorizontal,
  Printer,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Layers,
  List,
  MapPin,
  X,
  MoreHorizontal,
  ArrowUpDown,
  FileText,
  Paperclip,
  ExternalLink,
  Send
} from 'lucide-react';
import { Booking, User, Supplier, CalendarTask, Product, Hotel } from '../../types';
import { AppDatabase } from '../../services/db';
import type { DeskSection } from './BookingOperationsDesk';
import {
  OperationalItem,
  HorizonViewMode,
  HorizonDatePreset
} from './horizon/horizonTypes';
import {
  resolveOperationalItems,
  calculateDailyMetrics,
  groupItemsByTimeSlot,
  normalizeDate
} from './horizon/horizonUtils';
import {
  buildAuthoritativeProductCategoryFilterOptions,
  matchesAuthoritativeCategoryFilter
} from '../../services/productCategorySyncService';
import { resolveHorizonDateWindow } from '../../services/bookingManagementEngine';
import {
  loadHorizonSessionState,
  saveHorizonSessionState
} from '../../services/bookingManagementService';
import { OperationalItemCard } from './horizon/OperationalItemCard';
import { OperationalDispatchModal } from './horizon/OperationalDispatchModal';
import { DailyDispatchPrintView } from './horizon/DailyDispatchPrintView';

interface OperationalHorizonDeskProps {
  currentUser: User | null;
  onOpenBooking: (bookingId: string, section?: DeskSection) => void;
  onBackToAllocationDesk?: () => void;
}

const OPERATIONAL_STATUS_OPTIONS = [
  'Confirmed',
  'Pending Supplier',
  'Supplier Allocated',
  'Confirmation Pending',
  'Ready for Dispatch',
  'In Progress',
  'Completed',
  'On Hold',
  'Cancelled'
];

function formatCompactDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getConfirmationBadgeClass(status?: string): string {
  const s = String(status || '').toLowerCase();
  if (s === 'confirmed') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (s.includes('reconfirm') || s.includes('reject')) return 'bg-rose-50 text-rose-700 border-rose-200';
  if (s === 'n/a') return 'bg-slate-50 text-slate-500 border-slate-200';
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function getOperationalStatusBadgeClass(status?: string): string {
  const s = String(status || '').toLowerCase();
  if (s.includes('completed')) return 'bg-slate-100 text-slate-700 border-slate-200';
  if (s.includes('confirmed')) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (s.includes('ready') || s.includes('dispatch')) return 'bg-teal-50 text-teal-700 border-teal-200';
  if (s.includes('progress')) return 'bg-blue-50 text-blue-700 border-blue-200';
  if (s.includes('cancel') || s.includes('fail')) return 'bg-rose-50 text-rose-700 border-rose-200';
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

type HorizonSortField =
  | 'serviceDate'
  | 'time'
  | 'bookingReference'
  | 'productCategory'
  | 'supplier'
  | 'operationalStatus';

export const OperationalHorizonDesk: React.FC<OperationalHorizonDeskProps> = ({
  currentUser,
  onOpenBooking
}) => {
  const db = AppDatabase.getInstance();

  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  const initialSession = useMemo(() => loadHorizonSessionState(), []);

  const [datePreset, setDatePreset] = useState<HorizonDatePreset>(
    (initialSession?.datePreset as HorizonDatePreset) || 'UPCOMING'
  );
  const [customDateFrom, setCustomDateFrom] = useState<string>(initialSession?.customDateFrom || todayStr);
  const [customDateTo, setCustomDateTo] = useState<string>(initialSession?.customDateTo || todayStr);

  const [searchQuery, setSearchQuery] = useState<string>(initialSession?.searchQuery || '');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialSession?.categoryFilter || 'ALL');
  const [destinationFilter, setDestinationFilter] = useState<string>(initialSession?.destinationFilter || 'ALL');
  const [hubFilter, setHubFilter] = useState<string>(initialSession?.hubFilter || 'ALL');
  const [supplierFilter, setSupplierFilter] = useState<string>(initialSession?.supplierFilter || 'ALL');
  const [bookingStatusFilter, setBookingStatusFilter] = useState<string>(initialSession?.bookingStatusFilter || 'ALL');
  const [confirmationStatusFilter, setConfirmationStatusFilter] = useState<string>(
    initialSession?.confirmationStatusFilter || 'ALL'
  );
  const [operationalStatusFilter, setOperationalStatusFilter] = useState<string>(
    initialSession?.operationalStatusFilter || 'ALL'
  );
  const [teamMemberFilter, setTeamMemberFilter] = useState<string>(initialSession?.teamMemberFilter || 'ALL');
  const [quickFilter, setQuickFilter] = useState<string>(initialSession?.quickFilter || 'ALL');
  const [showFilters, setShowFilters] = useState<boolean>(false);

  const [viewMode, setViewMode] = useState<HorizonViewMode>(
    (initialSession?.viewMode as HorizonViewMode) || 'LIST'
  );
  const [sortBy, setSortBy] = useState<HorizonSortField>(
    (initialSession?.sortBy as HorizonSortField) || 'serviceDate'
  );
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialSession?.sortDir || 'asc');
  const [pageSize, setPageSize] = useState<number>(initialSession?.pageSize || 25);
  const [pageIndex, setPageIndex] = useState<number>(0);

  // Explicit modal & selection states (zero auto-open!)
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);
  const [selectedItemForDispatch, setSelectedItemForDispatch] = useState<OperationalItem | null>(null);
  const [isDispatchModalOpen, setIsDispatchModalOpen] = useState(false);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  // Authoritative records from DB (Bookings + Tasks + Suppliers + Products + Hotels)
  const [rawBookings, setRawBookings] = useState<Booking[]>([]);
  const [rawTasks, setRawTasks] = useState<CalendarTask[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [hotels, setHotels] = useState<Hotel[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isInternal =
    currentUser?.role === 'ADMIN' ||
    currentUser?.role === 'TEAM_MEMBER' ||
    currentUser?.role === 'DMC_STAFF' ||
    String(currentUser?.role || '').toUpperCase() === 'SUPER_ADMIN' ||
    String(currentUser?.role || '').toUpperCase() === 'OPS_MANAGER';

  const loadData = useCallback(() => {
    setIsRefreshing(true);
    try {
      const allBookings = db.getAllBookings();
      const filteredBookings = isInternal
        ? allBookings
        : allBookings.filter(
            b => b.agentId === currentUser?.id || b.b2bAgentId === currentUser?.id || b.userId === currentUser?.id
          );
      setRawBookings(filteredBookings);
      setRawTasks(db.getCalendarTasks());
      setSuppliers(db.getSuppliers());
      setProducts(db.getProducts());
      setHotels(db.getHotels());
    } finally {
      setIsRefreshing(false);
    }
  }, [db, currentUser, isInternal]);

  useEffect(() => {
    loadData();
    const unsub = db.subscribeToCollections(
      ['bookings', 'calendar_tasks', 'suppliers', 'products', 'hotels'],
      loadData
    );
    return () => unsub();
  }, [db, loadData]);

  // Persist session filter state cleanly
  useEffect(() => {
    saveHorizonSessionState({
      datePreset,
      customDateFrom,
      customDateTo,
      searchQuery,
      categoryFilter,
      destinationFilter,
      hubFilter,
      supplierFilter,
      bookingStatusFilter,
      confirmationStatusFilter,
      operationalStatusFilter,
      teamMemberFilter,
      quickFilter,
      viewMode,
      sortBy,
      sortDir,
      pageSize
    });
  }, [
    datePreset,
    customDateFrom,
    customDateTo,
    searchQuery,
    categoryFilter,
    destinationFilter,
    hubFilter,
    supplierFilter,
    bookingStatusFilter,
    confirmationStatusFilter,
    operationalStatusFilter,
    teamMemberFilter,
    quickFilter,
    viewMode,
    sortBy,
    sortDir,
    pageSize
  ]);

  // Close row dropdown menu when clicking outside
  useEffect(() => {
    if (!openActionMenuId) return;
    const close = () => setOpenActionMenuId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openActionMenuId]);

  const dateWindow = useMemo(
    () => resolveHorizonDateWindow(datePreset, customDateFrom, customDateTo, todayStr),
    [datePreset, customDateFrom, customDateTo, todayStr]
  );

  // Resolve Scheduled Items strictly backed by authoritative Product Management & Service Item dates
  const allResolvedItems = useMemo(() => {
    return resolveOperationalItems(
      rawBookings,
      rawTasks,
      dateWindow.from,
      dateWindow.from !== dateWindow.to,
      dateWindow.to,
      {
        products,
        hotels,
        includeAllUpcoming: dateWindow.includeAllUpcoming
      }
    );
  }, [rawBookings, rawTasks, products, hotels, dateWindow]);

  const metrics = useMemo(() => calculateDailyMetrics(allResolvedItems), [allResolvedItems]);

  const productMap = useMemo(() => {
    const m = new Map<string, Product>();
    products.forEach(p => { if (p?.id) m.set(p.id, p); });
    return m;
  }, [products]);

  const hotelMap = useMemo(() => {
    const m = new Map<string, Hotel>();
    hotels.forEach(h => { if (h?.id) m.set(h.id, h); });
    return m;
  }, [hotels]);

  // Authoritative Product Management category filter options (zero hardcoded parallel labels!)
  const categoryOptions = useMemo(() => {
    const serviceItemInputs = allResolvedItems
      .filter(op => op.rawItem)
      .map(op => ({ ...(op.rawItem as any), bookingStatus: op.bookingStatus }));
    return buildAuthoritativeProductCategoryFilterOptions(
      serviceItemInputs,
      productMap,
      hotelMap,
      products
    );
  }, [allResolvedItems, productMap, hotelMap, products]);

  // Dynamic facets
  const facets = useMemo(() => {
    const destinations = new Set<string>();
    const hubs = new Set<string>();
    const bookingStatuses = new Set<string>();
    const confirmationStatuses = new Set<string>();
    const teamMembers = new Set<string>();

    allResolvedItems.forEach(it => {
      if (it.destination) destinations.add(it.destination);
      if (it.hub && it.hub !== '—') hubs.add(it.hub);
      if (it.bookingStatus) bookingStatuses.add(it.bookingStatus);
      if (it.supplierConfirmationStatus) confirmationStatuses.add(it.supplierConfirmationStatus);
      if (it.assignedTeamMember) teamMembers.add(it.assignedTeamMember);
    });

    return {
      destinations: Array.from(destinations).sort(),
      hubs: Array.from(hubs).sort(),
      bookingStatuses: Array.from(bookingStatuses).sort(),
      confirmationStatuses: Array.from(confirmationStatuses).sort(),
      teamMembers: Array.from(teamMembers).sort()
    };
  }, [allResolvedItems]);

  // Filtered & sorted Scheduled Items
  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = allResolvedItems.filter(item => {
      if (categoryFilter !== 'ALL') {
        if (
          !matchesAuthoritativeCategoryFilter(
            {
              productCategoryLabel: item.productCategoryLabel,
              productCategoryId: item.productCategoryId as any,
              categoryReviewRequired: Boolean(item.categoryReviewRequired)
            },
            categoryFilter
          )
        ) {
          return false;
        }
      }
      if (destinationFilter !== 'ALL' && item.destination !== destinationFilter) return false;
      if (hubFilter !== 'ALL' && item.hub !== hubFilter) return false;
      if (supplierFilter !== 'ALL') {
        if (supplierFilter === 'UNALLOCATED' && (item.supplierId || item.supplierName)) return false;
        if (supplierFilter !== 'UNALLOCATED' && item.supplierId !== supplierFilter) return false;
      }
      if (bookingStatusFilter !== 'ALL' && item.bookingStatus !== bookingStatusFilter) return false;
      if (
        confirmationStatusFilter !== 'ALL' &&
        (item.supplierConfirmationStatus || 'Pending') !== confirmationStatusFilter
      ) {
        return false;
      }
      if (operationalStatusFilter !== 'ALL' && item.operationalStatus !== operationalStatusFilter) {
        return false;
      }
      if (teamMemberFilter !== 'ALL') {
        if (teamMemberFilter === 'UNASSIGNED' && item.assignedTeamMember) return false;
        if (teamMemberFilter !== 'UNASSIGNED' && item.assignedTeamMember !== teamMemberFilter) return false;
      }

      if (quickFilter === 'NEEDS_ATTENTION' && item.attentionFlags.length === 0 && item.conflicts.length === 0) {
        return false;
      }
      if (quickFilter === 'MISSING_SUPPLIER' && (item.supplierId || item.supplierName)) return false;
      if (quickFilter === 'AWAITING_CONFIRMATION' && item.supplierConfirmationStatus === 'Confirmed') return false;
      if (
        quickFilter === 'READY_DISPATCH' &&
        !item.operationalStatus.toLowerCase().includes('ready') &&
        !item.operationalStatus.toLowerCase().includes('dispatch')
      ) {
        return false;
      }
      if (quickFilter === 'HAS_CONFLICTS' && item.conflicts.length === 0) return false;

      if (q) {
        const hay = [
          item.scheduleId,
          item.bookingReference,
          item.title,
          item.productCategoryLabel,
          item.leadPassengerName,
          item.agencyName,
          item.destination,
          item.hub,
          item.supplierName,
          item.assignedTeamMember,
          item.pickupLocation,
          item.dropoffLocation
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    const dir = sortDir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case 'time':
          cmp = (a.reportingTime || a.startTime || '99:99').localeCompare(b.reportingTime || b.startTime || '99:99');
          break;
        case 'bookingReference':
          cmp = a.bookingReference.localeCompare(b.bookingReference);
          break;
        case 'productCategory':
          cmp = a.productCategoryLabel.localeCompare(b.productCategoryLabel);
          break;
        case 'supplier':
          cmp = (a.supplierName || 'ZZZ').localeCompare(b.supplierName || 'ZZZ');
          break;
        case 'operationalStatus':
          cmp = a.operationalStatus.localeCompare(b.operationalStatus);
          break;
        case 'serviceDate':
        default:
          cmp = a.serviceDate.localeCompare(b.serviceDate);
          if (cmp === 0) {
            cmp = (a.reportingTime || a.startTime || '99:99').localeCompare(
              b.reportingTime || b.startTime || '99:99'
            );
          }
          break;
      }
      if (cmp === 0) return a.scheduleId.localeCompare(b.scheduleId);
      return cmp * dir;
    });
  }, [
    allResolvedItems,
    categoryFilter,
    destinationFilter,
    hubFilter,
    supplierFilter,
    bookingStatusFilter,
    confirmationStatusFilter,
    operationalStatusFilter,
    teamMemberFilter,
    quickFilter,
    searchQuery,
    sortBy,
    sortDir
  ]);

  useEffect(() => {
    setPageIndex(0);
  }, [
    datePreset,
    customDateFrom,
    customDateTo,
    categoryFilter,
    destinationFilter,
    hubFilter,
    supplierFilter,
    bookingStatusFilter,
    confirmationStatusFilter,
    operationalStatusFilter,
    teamMemberFilter,
    quickFilter,
    searchQuery,
    pageSize
  ]);

  const totalCount = filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const paginatedItems = useMemo(
    () => filteredItems.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
    [filteredItems, pageIndex, pageSize]
  );

  // Explicit quick status update — NEVER opens the booking or scheduled item
  const handleQuickStatusUpdate = (item: OperationalItem, newStatus: string) => {
    if (!item.serviceItemId) return;
    db.updateServiceItem(
      item.bookingId,
      item.serviceItemId,
      { operationalStatus: newStatus as any },
      currentUser
    );
    setInlineNotice(`Updated ${item.scheduleId} status to "${newStatus}".`);
    loadData();
  };

  const handleToggleSort = (field: HorizonSortField) => {
    if (sortBy === field) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir('asc');
    }
  };

  const activeFiltersCount = useMemo(() => {
    let c = 0;
    if (categoryFilter !== 'ALL') c++;
    if (destinationFilter !== 'ALL') c++;
    if (hubFilter !== 'ALL') c++;
    if (supplierFilter !== 'ALL') c++;
    if (bookingStatusFilter !== 'ALL') c++;
    if (confirmationStatusFilter !== 'ALL') c++;
    if (operationalStatusFilter !== 'ALL') c++;
    if (teamMemberFilter !== 'ALL') c++;
    if (quickFilter !== 'ALL') c++;
    return c;
  }, [
    categoryFilter,
    destinationFilter,
    hubFilter,
    supplierFilter,
    bookingStatusFilter,
    confirmationStatusFilter,
    operationalStatusFilter,
    teamMemberFilter,
    quickFilter
  ]);

  const resetAllFilters = () => {
    setSearchQuery('');
    setCategoryFilter('ALL');
    setDestinationFilter('ALL');
    setHubFilter('ALL');
    setSupplierFilter('ALL');
    setBookingStatusFilter('ALL');
    setConfirmationStatusFilter('ALL');
    setOperationalStatusFilter('ALL');
    setTeamMemberFilter('ALL');
    setQuickFilter('ALL');
  };

  // Upcoming dates with actual services (from authoritative Service Item dates only)
  const datesWithServices = useMemo(() => {
    const map = new Map<string, number>();
    rawBookings.forEach(b => {
      if (b.isDeleted || b.isArchived) return;
      (b.items || []).forEach(it => {
        if (it.isCancelled) return;
        const d = normalizeDate(it.serviceDate || it.travelDate || it.serviceHotelDetails?.checkInDate);
        if (d) map.set(d, (map.get(d) || 0) + 1);
      });
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(0, 6);
  }, [rawBookings]);

  const allVisibleSelected =
    paginatedItems.length > 0 && paginatedItems.every(it => selectedRowIds.has(it.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedRowIds(prev => {
        const next = new Set(prev);
        paginatedItems.forEach(it => next.delete(it.id));
        return next;
      });
    } else {
      setSelectedRowIds(prev => {
        const next = new Set(prev);
        paginatedItems.forEach(it => next.add(it.id));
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

  // Distinct authoritative Product Category labels for Category View grouping
  const distinctCategoryGroups = useMemo(() => {
    const groups = new Map<string, OperationalItem[]>();
    filteredItems.forEach(item => {
      const label = item.productCategoryLabel;
      const list = groups.get(label) || [];
      list.push(item);
      groups.set(label, list);
    });
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredItems]);

  return (
    <div id="operational-horizon-desk" className="space-y-4">
      {/* Compact 4-Metric Operational Horizon Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">Scheduled Services</div>
          <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
            {metrics.totalScheduled}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {datePreset === 'UPCOMING'
              ? `From ${formatCompactDate(dateWindow.from)} onward`
              : dateWindow.from === dateWindow.to
              ? formatCompactDate(dateWindow.from)
              : `${formatCompactDate(dateWindow.from)} – ${formatCompactDate(dateWindow.to)}`}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">Confirmed Services</div>
          <div className="text-2xl font-semibold text-emerald-700 tabular-nums mt-1">
            {metrics.confirmedServices}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {metrics.pendingConfirmations} awaiting confirmation
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">Missing Supplier</div>
          <div className="text-2xl font-semibold text-amber-700 tabular-nums mt-1">
            {metrics.missingSuppliers}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {metrics.readyForDispatch} ready for dispatch
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">Needs Attention</div>
          <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
            {metrics.itemsRequiringAttention}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {metrics.conflictsCount > 0
              ? `${metrics.conflictsCount} timing conflict(s)`
              : metrics.categoryReviewCount > 0
              ? `${metrics.categoryReviewCount} category review flag(s)`
              : 'No schedule conflicts'}
          </div>
        </div>
      </div>

      {inlineNotice && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span>{inlineNotice}</span>
          <button
            type="button"
            onClick={() => setInlineNotice(null)}
            className="text-xs font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Scheduled Items Card */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {/* Date Presets, Search, View Switcher & Actions Toolbar */}
        <div className="p-4 border-b border-slate-200 space-y-3">
          {/* Row 1: Date Window Presets + Dispatch Roster Print + Refresh */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'TODAY', label: 'Today' },
                  { id: 'TOMORROW', label: 'Tomorrow' },
                  { id: 'NEXT_7_DAYS', label: 'Next 7 Days' },
                  { id: 'UPCOMING', label: 'Upcoming' },
                  { id: 'CUSTOM', label: 'Custom Date Range' }
                ] as Array<{ id: HorizonDatePreset; label: string }>
              ).map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setDatePreset(preset.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer border ${
                    datePreset === preset.id
                      ? 'bg-[#00C6A6] text-white border-[#00C6A6]'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {preset.label}
                </button>
              ))}

              {datePreset === 'CUSTOM' && (
                <div className="flex items-center gap-1.5 ml-1">
                  <input
                    type="date"
                    aria-label="Service date from"
                    value={customDateFrom}
                    onChange={e => e.target.value && setCustomDateFrom(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="date"
                    aria-label="Service date to"
                    value={customDateTo}
                    onChange={e => e.target.value && setCustomDateTo(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* View Switcher (Table Roster primary, plus preserved Timeline / Category / Hub / Supplier / Status views) */}
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                {(
                  [
                    { id: 'LIST', label: 'Table', icon: List },
                    { id: 'TIMELINE', label: 'Timeline', icon: Clock },
                    { id: 'CATEGORY', label: 'Category', icon: Layers },
                    { id: 'DESTINATION', label: 'Hub', icon: MapPin },
                    { id: 'SUPPLIER', label: 'Supplier', icon: Building2 },
                    { id: 'STATUS', label: 'Status', icon: CheckCircle2 }
                  ] as Array<{ id: HorizonViewMode; label: string; icon: any }>
                ).map(tab => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setViewMode(tab.id)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                        viewMode === tab.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setIsPrintModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-slate-500" />
                <span>Print Roster</span>
              </button>

              <button
                type="button"
                onClick={loadData}
                disabled={isRefreshing}
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer disabled:opacity-50"
                title="Refresh scheduled items"
                aria-label="Refresh scheduled items"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Row 2: Search + Authoritative Product Category Quick Select + Collapsible Filters */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
            <div className="flex flex-1 items-center gap-2.5 flex-wrap">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  aria-label="Search scheduled items"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search schedule ID, booking ID, traveller, service, supplier, hub..."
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

              {/* Exact Authoritative Product Management Category Dropdown */}
              <select
                aria-label="Filter by Product Category"
                value={categoryFilter}
                onChange={e => setCategoryFilter(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:border-[#00C6A6]"
              >
                <option value="ALL">All Product Categories ({allResolvedItems.length})</option>
                {categoryOptions.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} ({opt.count})
                  </option>
                ))}
              </select>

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
                <span>More Filters</span>
                {activeFiltersCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded bg-[#00C6A6] text-white text-[10px] font-semibold tabular-nums">
                    {activeFiltersCount}
                  </span>
                )}
                {showFilters ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {activeFiltersCount > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  Clear all
                </button>
              )}
            </div>

            <div className="text-xs text-slate-500 tabular-nums shrink-0">
              {totalCount} scheduled service{totalCount === 1 ? '' : 's'}
            </div>
          </div>

          {/* Collapsible Multi-Dimensional Filters */}
          {showFilters && (
            <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Destination</label>
                <select
                  value={destinationFilter}
                  onChange={e => setDestinationFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Destinations</option>
                  {facets.destinations.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Hub</label>
                <select
                  value={hubFilter}
                  onChange={e => setHubFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Hubs</option>
                  {facets.hubs.map(h => (
                    <option key={h} value={h}>{h}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Supplier</label>
                <select
                  value={supplierFilter}
                  onChange={e => setSupplierFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Suppliers</option>
                  <option value="UNALLOCATED">Unallocated Only</option>
                  {suppliers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Booking Status</label>
                <select
                  value={bookingStatusFilter}
                  onChange={e => setBookingStatusFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Booking Statuses</option>
                  {facets.bookingStatuses.map(st => (
                    <option key={st} value={st}>{st.replace(/_/g, ' ')}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Confirmation Status</label>
                <select
                  value={confirmationStatusFilter}
                  onChange={e => setConfirmationStatusFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Confirmations</option>
                  {facets.confirmationStatuses.map(st => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Operational Status</label>
                <select
                  value={operationalStatusFilter}
                  onChange={e => setOperationalStatusFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Operational Statuses</option>
                  {OPERATIONAL_STATUS_OPTIONS.map(st => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Assigned Team Member</label>
                <select
                  value={teamMemberFilter}
                  onChange={e => setTeamMemberFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Team Members</option>
                  <option value="UNASSIGNED">Unassigned</option>
                  {facets.teamMembers.map(tm => (
                    <option key={tm} value={tm}>{tm}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Dispatch Focus</label>
                <select
                  value={quickFilter}
                  onChange={e => setQuickFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Scheduled Items</option>
                  <option value="NEEDS_ATTENTION">Needs Attention</option>
                  <option value="MISSING_SUPPLIER">Missing Supplier</option>
                  <option value="AWAITING_CONFIRMATION">Awaiting Confirmation</option>
                  <option value="READY_DISPATCH">Ready for Dispatch</option>
                  <option value="HAS_CONFLICTS">Schedule Conflicts</option>
                </select>
              </div>
            </div>
          )}

          {selectedRowIds.size > 0 && (
            <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
              <span>
                <strong className="text-slate-900 tabular-nums">{selectedRowIds.size}</strong> scheduled item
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

        {/* CONTENT AREA */}
        {filteredItems.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <CalendarIcon className="w-8 h-8 text-slate-300 mx-auto mb-3" />
            <div className="text-sm font-medium text-slate-900">
              No scheduled services in this operational window
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Switch to Upcoming, choose a custom date range, or clear active filters.
            </p>
            {datesWithServices.length > 0 && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <span className="text-xs text-slate-500">Active service dates:</span>
                {datesWithServices.map(([d, count]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setDatePreset('CUSTOM');
                      setCustomDateFrom(d);
                      setCustomDateTo(d);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 tabular-nums cursor-pointer"
                  >
                    {formatCompactDate(d)} ({count})
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : viewMode === 'LIST' ? (
          /* PRIMARY VIEW: CLEAN 13-COLUMN SCHEDULED ITEMS TABLE (ZERO ROW AUTO-OPEN!) */
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 pl-4 pr-2 w-9">
                      <input
                        type="checkbox"
                        aria-label="Select all visible scheduled items"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        className="rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                      />
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Schedule ID</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('serviceDate')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Service Date</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('time')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Time</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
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
                    <th className="py-3 px-3 whitespace-nowrap">Client / Traveller</th>
                    <th className="py-3 px-3 whitespace-nowrap">Product / Service</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('productCategory')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Product Category</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Destination / Hub</th>
                    <th className="py-3 px-3 whitespace-nowrap text-right">Passengers</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('supplier')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Supplier</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Confirmation</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('operationalStatus')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer uppercase"
                      >
                        <span>Operational Status</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedItems.map(item => {
                    const isSelected = selectedRowIds.has(item.id);
                    const isMenuOpen = openActionMenuId === item.id;

                    return (
                      <tr
                        key={item.id}
                        data-scheduled-item-row={item.scheduleId}
                        className={`transition-colors ${
                          isSelected ? 'bg-[#00C6A6]/[0.04]' : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <td className="py-3 pl-4 pr-2 align-middle">
                          <input
                            type="checkbox"
                            aria-label={`Select scheduled item ${item.scheduleId}`}
                            checked={isSelected}
                            onChange={() => toggleRowSelection(item.id)}
                            className="rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                          />
                        </td>

                        {/* 1. Schedule ID */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap font-mono text-[11px] font-medium text-slate-700">
                          {item.scheduleId}
                        </td>

                        {/* 2. Service Date */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap tabular-nums font-medium text-slate-900">
                          {formatCompactDate(item.serviceDate)}
                        </td>

                        {/* 3. Time */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap font-mono text-slate-700">
                          {item.reportingTime || item.startTime || 'Flexible'}
                        </td>

                        {/* 4. Booking ID */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap font-mono font-semibold text-slate-900">
                          {item.bookingReference}
                        </td>

                        {/* 5. Client / Traveller */}
                        <td className="py-3 px-3 align-middle max-w-[160px]">
                          <div className="font-medium text-slate-900 truncate" title={item.leadPassengerName}>
                            {item.leadPassengerName}
                          </div>
                          {item.agencyName && (
                            <div className="text-[11px] text-slate-400 truncate" title={item.agencyName}>
                              {item.agencyName}
                            </div>
                          )}
                        </td>

                        {/* 6. Product / Service */}
                        <td className="py-3 px-3 align-middle max-w-[220px]">
                          <div className="font-medium text-slate-900 truncate" title={item.title}>
                            {item.title}
                          </div>
                          {(item.pickupLocation || item.dropoffLocation) && (
                            <div className="text-[11px] text-slate-400 truncate">
                              {item.pickupLocation || ''}
                              {item.pickupLocation && item.dropoffLocation ? ' → ' : ''}
                              {item.dropoffLocation || ''}
                            </div>
                          )}
                        </td>

                        {/* 7. Product Category (EXACT authoritative Product Management category!) */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          <span
                            data-product-category={item.productCategoryLabel}
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${
                              item.categoryReviewRequired
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                            title={
                              item.categoryReviewRequired
                                ? item.categoryReviewReason
                                : item.categoryDriftDetected && item.liveProductCategory
                                ? `Confirmed booking snapshot: ${item.productCategoryLabel}. Live Product Management: ${item.liveProductCategory}`
                                : `Product Management Category: ${item.productCategoryLabel}`
                            }
                          >
                            {item.productCategoryLabel}
                          </span>
                          {item.categoryDriftDetected && item.liveProductCategory && (
                            <div className="text-[10px] text-indigo-700 mt-0.5">
                              CMS now: {item.liveProductCategory}
                            </div>
                          )}
                        </td>

                        {/* 8. Destination / Hub */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          <div className="text-slate-900">{item.destination}</div>
                          {item.hub && item.hub !== '—' && (
                            <div className="text-[11px] text-slate-400">{item.hub}</div>
                          )}
                        </td>

                        {/* 9. Passengers */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap text-right tabular-nums">
                          <div className="font-medium text-slate-900">{item.totalPax} Pax</div>
                          <div className="text-[11px] text-slate-400">
                            {item.adults}A{item.children > 0 ? ` · ${item.children}C` : ''}
                          </div>
                        </td>

                        {/* 10. Supplier */}
                        <td className="py-3 px-3 align-middle max-w-[160px]">
                          <div
                            className={`truncate ${
                              item.supplierName ? 'text-slate-800 font-medium' : 'text-amber-700 font-medium'
                            }`}
                            title={item.supplierName || 'Unallocated'}
                          >
                            {item.supplierName || 'Unallocated'}
                          </div>
                          {item.supplierConfirmationRef && (
                            <div className="text-[11px] font-mono text-slate-400 truncate">
                              Ref: {item.supplierConfirmationRef}
                            </div>
                          )}
                        </td>

                        {/* 11. Confirmation Status */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${getConfirmationBadgeClass(
                              item.supplierConfirmationStatus
                            )}`}
                          >
                            {item.supplierConfirmationStatus || 'Pending'}
                          </span>
                        </td>

                        {/* 12. Operational Status */}
                        <td className="py-3 px-3 align-middle whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${getOperationalStatusBadgeClass(
                              item.operationalStatus
                            )}`}
                          >
                            {item.operationalStatus}
                          </span>
                          {item.conflicts.length > 0 && (
                            <div className="text-[10px] text-rose-600 font-medium mt-0.5 flex items-center gap-0.5">
                              <AlertTriangle className="w-3 h-3" />
                              <span>Conflict</span>
                            </div>
                          )}
                        </td>

                        {/* 13. Explicit Actions (ONLY way to open Scheduled Item or Booking!) */}
                        <td className="py-3 pl-3 pr-4 align-middle whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1.5 relative">
                            <button
                              type="button"
                              data-action="open-scheduled-item"
                              onClick={() => {
                                setSelectedItemForDispatch(item);
                                setIsDispatchModalOpen(true);
                                setOpenActionMenuId(null);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00b093] text-white text-xs font-semibold transition-colors cursor-pointer"
                            >
                              Open Item
                            </button>

                            <button
                              type="button"
                              aria-label={`More actions for ${item.scheduleId}`}
                              onClick={e => {
                                e.stopPropagation();
                                setOpenActionMenuId(isMenuOpen ? null : item.id);
                              }}
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>

                            {isMenuOpen && (
                              <div
                                onClick={e => e.stopPropagation()}
                                className="absolute right-0 top-9 z-30 w-56 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 text-left"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedItemForDispatch(item);
                                    setIsDispatchModalOpen(true);
                                    setOpenActionMenuId(null);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                >
                                  <Send className="w-3.5 h-3.5 text-slate-400" />
                                  <span>Open Scheduled Item</span>
                                </button>

                                {item.bookingId && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        onOpenBooking(item.bookingId, 'OVERVIEW');
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                                      <span>Open Booking</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        onOpenBooking(item.bookingId, 'SERVICES');
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <Layers className="w-3.5 h-3.5 text-slate-400" />
                                      <span>View Service &amp; Supplier Allocation</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        onOpenBooking(item.bookingId, 'SERVICES');
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                                      <span>View Tickets / Attachments</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        onOpenBooking(item.bookingId, 'ACTIVITY_VOUCHERS');
                                      }}
                                      className="w-full px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <FileText className="w-3.5 h-3.5 text-slate-400" />
                                      <span>View Voucher</span>
                                    </button>
                                  </>
                                )}

                                {item.serviceItemId && (
                                  <>
                                    <div className="my-1 border-t border-slate-100" />
                                    <div className="px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                      Update Operational Status
                                    </div>
                                    {['Ready for Dispatch', 'In Progress', 'Completed'].map(st => (
                                      <button
                                        key={st}
                                        type="button"
                                        onClick={() => {
                                          setOpenActionMenuId(null);
                                          handleQuickStatusUpdate(item, st);
                                        }}
                                        className="w-full px-3.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                                      >
                                        <span>Mark {st}</span>
                                        {item.operationalStatus === st && (
                                          <CheckCircle2 className="w-3.5 h-3.5 text-[#00A88C]" />
                                        )}
                                      </button>
                                    ))}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Showing{' '}
                  <strong className="text-slate-900">
                    {totalCount === 0 ? 0 : pageIndex * pageSize + 1}–
                    {Math.min((pageIndex + 1) * pageSize, totalCount)}
                  </strong>{' '}
                  of <strong className="text-slate-900">{totalCount}</strong> scheduled services
                </span>
                <select
                  aria-label="Scheduled items per page"
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="px-2 py-1 rounded-md border border-slate-200 bg-white text-xs text-slate-700"
                >
                  <option value={10}>10 / page</option>
                  <option value={25}>25 / page</option>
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
          </>
        ) : (
          /* PRESERVED SECONDARY VIEWS: TIMELINE, AUTHORITATIVE CATEGORY, HUB, SUPPLIER, STATUS */
          <div className="p-4 sm:p-5 space-y-6">
            {viewMode === 'TIMELINE' &&
              groupItemsByTimeSlot(filteredItems).map(slot => {
                if (slot.items.length === 0) return null;
                return (
                  <div key={slot.id} className="space-y-3">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{slot.label}</h3>
                        <p className="text-xs text-slate-500">
                          {slot.subLabel} · <span className="font-mono">{slot.timeRange}</span>
                        </p>
                      </div>
                      <span className="text-xs font-medium text-slate-600 tabular-nums">
                        {slot.items.length} item{slot.items.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {slot.items.map(item => (
                        <OperationalItemCard
                          key={item.id}
                          item={item}
                          isInternal={isInternal}
                          onOpenBooking={bId => onOpenBooking(bId, 'OVERVIEW')}
                          onQuickDispatch={it => {
                            setSelectedItemForDispatch(it);
                            setIsDispatchModalOpen(true);
                          }}
                          onQuickStatusUpdate={handleQuickStatusUpdate}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}

            {viewMode === 'CATEGORY' &&
              distinctCategoryGroups.map(([catLabel, groupItems]) => (
                <div key={catLabel} className="space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">{catLabel}</h3>
                    <span className="text-xs font-medium text-slate-600 tabular-nums">
                      {groupItems.length} item{groupItems.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {groupItems.map(item => (
                      <OperationalItemCard
                        key={item.id}
                        item={item}
                        isInternal={isInternal}
                        onOpenBooking={bId => onOpenBooking(bId, 'OVERVIEW')}
                        onQuickDispatch={it => {
                          setSelectedItemForDispatch(it);
                          setIsDispatchModalOpen(true);
                        }}
                        onQuickStatusUpdate={handleQuickStatusUpdate}
                      />
                    ))}
                  </div>
                </div>
              ))}

            {viewMode === 'DESTINATION' &&
              Array.from(new Set(filteredItems.map(it => it.hub && it.hub !== '—' ? `${it.destination} — ${it.hub}` : it.destination))).map(
                hubKey => {
                  const groupItems = filteredItems.filter(
                    it => (it.hub && it.hub !== '—' ? `${it.destination} — ${it.hub}` : it.destination) === hubKey
                  );
                  return (
                    <div key={hubKey} className="space-y-3">
                      <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                        <h3 className="text-sm font-semibold text-slate-900">{hubKey}</h3>
                        <span className="text-xs font-medium text-slate-600 tabular-nums">{groupItems.length}</span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {groupItems.map(item => (
                          <OperationalItemCard
                            key={item.id}
                            item={item}
                            isInternal={isInternal}
                            onOpenBooking={bId => onOpenBooking(bId, 'OVERVIEW')}
                            onQuickDispatch={it => {
                              setSelectedItemForDispatch(it);
                              setIsDispatchModalOpen(true);
                            }}
                            onQuickStatusUpdate={handleQuickStatusUpdate}
                          />
                        ))}
                      </div>
                    </div>
                  );
                }
              )}

            {viewMode === 'SUPPLIER' &&
              Array.from(new Set(filteredItems.map(it => it.supplierName || 'Unallocated'))).map(supName => {
                const groupItems = filteredItems.filter(it => (it.supplierName || 'Unallocated') === supName);
                return (
                  <div key={supName} className="space-y-3">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                      <h3 className="text-sm font-semibold text-slate-900">{supName}</h3>
                      <span className="text-xs font-medium text-slate-600 tabular-nums">{groupItems.length}</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {groupItems.map(item => (
                        <OperationalItemCard
                          key={item.id}
                          item={item}
                          isInternal={isInternal}
                          onOpenBooking={bId => onOpenBooking(bId, 'OVERVIEW')}
                          onQuickDispatch={it => {
                            setSelectedItemForDispatch(it);
                            setIsDispatchModalOpen(true);
                          }}
                          onQuickStatusUpdate={handleQuickStatusUpdate}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}

            {viewMode === 'STATUS' &&
              Array.from(new Set(filteredItems.map(it => it.operationalStatus || 'Confirmed'))).map(stName => {
                const groupItems = filteredItems.filter(it => (it.operationalStatus || 'Confirmed') === stName);
                return (
                  <div key={stName} className="space-y-3">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                      <h3 className="text-sm font-semibold text-slate-900">{stName}</h3>
                      <span className="text-xs font-medium text-slate-600 tabular-nums">{groupItems.length}</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {groupItems.map(item => (
                        <OperationalItemCard
                          key={item.id}
                          item={item}
                          isInternal={isInternal}
                          onOpenBooking={bId => onOpenBooking(bId, 'OVERVIEW')}
                          onQuickDispatch={it => {
                            setSelectedItemForDispatch(it);
                            setIsDispatchModalOpen(true);
                          }}
                          onQuickStatusUpdate={handleQuickStatusUpdate}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {/* Preserved Ground Dispatch & Details Modal (opened explicitly ONLY) */}
      <OperationalDispatchModal
        item={selectedItemForDispatch}
        isOpen={isDispatchModalOpen}
        onClose={() => {
          setIsDispatchModalOpen(false);
          setSelectedItemForDispatch(null);
        }}
        currentUser={currentUser}
        suppliers={suppliers}
        onSaved={loadData}
      />

      {/* Preserved Daily Dispatch Print Roster Modal */}
      <DailyDispatchPrintView
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        date={dateWindow.from}
        items={filteredItems}
      />
    </div>
  );
};
