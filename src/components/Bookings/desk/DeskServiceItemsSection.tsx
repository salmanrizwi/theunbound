import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Booking,
  BookingItem,
  BookingOrder,
  BookingVoucher,
  CurrencyCode,
  Hotel,
  ItineraryDayMetadata,
  Product,
  ServiceItemTicketDocument,
  Supplier,
  SupplierAllocationRecord,
  User
} from '../../../types';
import { AppDatabase } from '../../../services/db';
import { formatCurrency } from '../../../services/pricingEngine';
import { useDisplayCurrency } from '../../../context/DisplayCurrencyContext';
import {
  hasBookingOperationsPermission,
  isInternalStaff,
  resolveBookingOrderPermissions,
  resolveServiceItemTicketPermissions
} from '../../../services/permissionEngine';
import {
  Search,
  Building2,
  Calendar,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  Trash2,
  FileText,
  Layers,
  DollarSign,
  Sliders,
  X,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Eye,
  Link2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  History,
  Mail,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  ArrowRightLeft,
  Save,
  Loader2,
  Info,
  Paperclip,
  BookOpen
} from 'lucide-react';
import {
  EditServiceItemModal,
  AddServiceItemModal
} from '../ServiceItemActionModals';
import { ConsolidatedSupplierAllocationModal } from '../ConsolidatedSupplierAllocationModal';
import { BookingOrderModal } from '../BookingOrderModal';
import { VoucherPreviewModal } from '../VoucherDocumentView';
import { ServiceItemTicketsPanel } from '../ServiceItemTicketsPanel';
import { EditDayNarrativeModal } from '../EditDayNarrativeModal';
import { RichTextRenderer } from '../../common/RichTextRenderer';
import { GlobalConfiguratorRouter } from '../../Configurators/GlobalConfiguratorRouter';
import {
  CANONICAL_ALLOCATION_STATUSES,
  CanonicalAllocationStatus,
  canEditBookingDayNarrative,
  computeServiceItemArrangementDiffs,
  evaluateServiceItemDayMoveWarnings,
  formatItineraryDayOptionLabel,
  HydratedBookingServiceItem,
  hydrateBookingServiceItem,
  moveServiceItemToDay,
  normalizeDaySequencesForItems,
  reorderServiceItemWithinDay,
  resolveBookingItineraryDays,
  resolveCanonicalAllocationStatus,
  ServiceItemDayMoveWarning,
  sortBookingItemsByItineraryOrder
} from '../../../services/bookingOperationsSyncService';
import {
  calculateMarginMetrics,
  convertServiceAmountWithCentralFx,
  groupItemsByItineraryDay,
  isItemEligibleForNewConsolidatedAllocation,
  roundCurrency,
  roundCurrencyForCode
} from '../../../services/supplierAllocationEngine';
import {
  buildAuthoritativeProductCategoryFilterOptions,
  matchesAuthoritativeCategoryFilter,
  resolveStrictProductCategory
} from '../../../services/productCategorySyncService';
import { formatOrderMoney } from '../../../services/bookingOrderEngine';
import { fetchBookingOrdersViaApiAsync } from '../../../services/bookingOrderApiService';
import { triggerBrowserFileDownload } from '../../../services/bookingOrderStorageService';
import {
  evaluateServiceItemTicketEligibility,
  listBookingServiceItemTicketsAsync
} from '../../../services/serviceItemTicketService';
import {
  buildConfiguratorPayloadForBookingItem,
  extractBookingItemUpdatesFromConfiguratorResult
} from '../../../services/bookingItemConfiguratorHelper';

const SERVICE_DISPLAY_CURRENCIES: CurrencyCode[] = [
  'USD', 'INR', 'JPY', 'EUR', 'GBP', 'THB', 'SGD', 'AED', 'AUD'
];

interface DeskServiceItemsSectionProps {
  booking: Booking;
  currentUser: User | null;
  onRefresh: () => void;
}

export const DeskServiceItemsSection: React.FC<DeskServiceItemsSectionProps> = ({
  booking,
  currentUser,
  onRefresh
}) => {
  const db = AppDatabase.getInstance();
  const { displayCurrency: globalDisplayCurrency, fxVersion } = useDisplayCurrency();

  // Currency selector state: respects local override OR Global Display Currency changes via central FX engine
  const [currencyMode, setCurrencyMode] = useState<'ORIGINAL' | 'GLOBAL' | CurrencyCode>('ORIGINAL');
  const [fxRetryTick, setFxRetryTick] = useState(0);
  const lastGlobalCurrencyRef = React.useRef<CurrencyCode>(globalDisplayCurrency);

  useEffect(() => {
    if (globalDisplayCurrency !== lastGlobalCurrencyRef.current) {
      lastGlobalCurrencyRef.current = globalDisplayCurrency;
      setCurrencyMode('GLOBAL');
    }
  }, [globalDisplayCurrency]);

  const activeTargetCurrency: CurrencyCode | null =
    currencyMode === 'ORIGINAL'
      ? null
      : currencyMode === 'GLOBAL'
      ? globalDisplayCurrency
      : currencyMode;

  const summaryCurrency: CurrencyCode = (activeTargetCurrency || booking.currency || 'USD') as CurrencyCode;

  const productMap = useMemo(() => {
    const m = new Map<string, Product>();
    db.getProducts().forEach(p => { if (p?.id) m.set(p.id, p); });
    return m;
  }, [db]);

  const hotelMap = useMemo(() => {
    const m = new Map<string, Hotel>();
    db.getHotels().forEach(h => { if (h?.id) m.set(h.id, h); });
    return m;
  }, [db]);

  // Role permissions (Net Price, Margin, Supplier Allocation & Booking Orders strictly internal)
  const isInternal = isInternalStaff(currentUser);
  const canAllocate = hasBookingOperationsPermission(currentUser, 'allocate_supplier');
  const canManagePrices = hasBookingOperationsPermission(currentUser, 'manage_supplier_prices');
  const canReorderItems = isInternal && hasBookingOperationsPermission(currentUser, 'manage_service_items');
  const canEditDayNarrative = canEditBookingDayNarrative(currentUser);
  const bookingOrderPerms = useMemo(() => resolveBookingOrderPermissions(currentUser), [currentUser]);
  const ticketPerms = useMemo(() => resolveServiceItemTicketPermissions(currentUser, booking), [currentUser, booking]);
  const canAddItems = isInternal;
  const canSelectRows = isInternal && (canAllocate || bookingOrderPerms.canCreate);

  // Day-Wise Narrative & Overview Edit Modal State
  const [editingNarrativeDay, setEditingNarrativeDay] = useState<ItineraryDayMetadata | null>(null);

  // Batch working state for Service Items reordering & moving between itinerary days
  const [draftItems, setDraftItems] = useState<BookingItem[]>(() =>
    normalizeDaySequencesForItems(booking.items || [], booking)
  );
  const loadedBookingIdRef = React.useRef<string>(booking.id);
  const loadedBookingUpdatedAtRef = React.useRef<string | undefined>(booking.updatedAt);
  const [isSavingArrangement, setIsSavingArrangement] = useState(false);
  const [arrangementReason, setArrangementReason] = useState('');
  const [arrangementConflictBanner, setArrangementConflictBanner] = useState<string | null>(null);

  // Move to Itinerary Day Modal State
  const [moveDayItem, setMoveDayItem] = useState<HydratedBookingServiceItem | null>(null);
  const [moveTargetDayId, setMoveTargetDayId] = useState<string>('');
  const [moveTargetPosition, setMoveTargetPosition] = useState<string>('END');
  const [moveWarningAcknowledged, setMoveWarningAcknowledged] = useState<boolean>(false);

  const availableItineraryDays = useMemo(() => resolveBookingItineraryDays(booking), [booking]);

  const pendingArrangementDiffs = useMemo(
    () => computeServiceItemArrangementDiffs(booking.items || [], draftItems, booking),
    [booking, draftItems]
  );
  const hasPendingArrangementChanges = pendingArrangementDiffs.length > 0;
  const pendingDiffItemIdSet = useMemo(
    () => new Set(pendingArrangementDiffs.map(d => d.serviceItemId)),
    [pendingArrangementDiffs]
  );
  const hasPendingArrangementRef = React.useRef<boolean>(false);
  hasPendingArrangementRef.current = hasPendingArrangementChanges;

  // Keep draftItems in sync when switching bookings or when server refreshes with no unsaved edits
  useEffect(() => {
    if (loadedBookingIdRef.current !== booking.id) {
      loadedBookingIdRef.current = booking.id;
      loadedBookingUpdatedAtRef.current = booking.updatedAt;
      setDraftItems(normalizeDaySequencesForItems(booking.items || [], booking));
      setArrangementReason('');
      setArrangementConflictBanner(null);
      setMoveDayItem(null);
      return;
    }

    if (!hasPendingArrangementRef.current) {
      loadedBookingUpdatedAtRef.current = booking.updatedAt;
      setDraftItems(normalizeDaySequencesForItems(booking.items || [], booking));
    } else if (
      loadedBookingUpdatedAtRef.current &&
      booking.updatedAt &&
      booking.updatedAt !== loadedBookingUpdatedAtRef.current
    ) {
      setArrangementConflictBanner(
        'This booking was updated in another session while you have unsaved item arrangement changes. Reload to review the latest booking data before saving.'
      );
    }
  }, [booking]);

  // Strictly preserve authoritative day-wise itinerary order & Admin itemSequence
  const items: HydratedBookingServiceItem[] = useMemo(() => {
    const orderedRaw = sortBookingItemsByItineraryOrder(draftItems, booking);
    return orderedRaw.map(it =>
      hydrateBookingServiceItem(
        it,
        booking,
        it.productId ? productMap.get(it.productId) || null : null,
        (it.hotelId || it.productId) ? hotelMap.get(it.hotelId || it.productId) || null : null
      )
    );
  }, [draftItems, booking, productMap, hotelMap]);

  const consolidatedAllocations: SupplierAllocationRecord[] = useMemo(() => {
    return db.getBookingConsolidatedAllocations(booking.id);
  }, [booking, db]);

  // Filters & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [allocationFilter, setAllocationFilter] = useState('ALL');
  const [supplierFilter, setSupplierFilter] = useState('ALL');
  const [destinationFilter, setDestinationFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);

  // Inline feedback banner (no window.alert)
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  // Content Preview Expansion per Service Item & Collapsible Itinerary Day Sections (UI-only; never alters order)
  const [expandedContentIds, setExpandedContentIds] = useState<Record<string, boolean>>({});
  const [expandedTicketIds, setExpandedTicketIds] = useState<Record<string, boolean>>({});
  const [collapsedDayKeys, setCollapsedDayKeys] = useState<Record<string, boolean>>({});

  // Internal Service Item Tickets & Attachments (authoritatively loaded from Firestore, keyed by serviceItemId)
  const [bookingTickets, setBookingTickets] = useState<ServiceItemTicketDocument[]>([]);
  const [isLoadingTickets, setIsLoadingTickets] = useState(false);
  const [ticketsReloadTick, setTicketsReloadTick] = useState(0);

  // Multi-Select State for Consolidated Supplier Allocation & Booking Orders
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [isConsolidatedCreateOpen, setIsConsolidatedCreateOpen] = useState(false);
  const [viewingConsolidatedAllocation, setViewingConsolidatedAllocation] = useState<SupplierAllocationRecord | null>(null);

  // Supplier Booking Orders State
  const [bookingOrders, setBookingOrders] = useState<BookingOrder[]>(() =>
    bookingOrderPerms.canView ? db.getBookingOrdersForBooking(booking.id, currentUser) : []
  );
  const [isCreateBookingOrderOpen, setIsCreateBookingOrderOpen] = useState(false);
  const [editingBookingOrder, setEditingBookingOrder] = useState<BookingOrder | null>(null);
  const [bookingOrderInitialTab, setBookingOrderInitialTab] = useState<'EDIT' | 'PREVIEW' | 'HISTORY' | 'EMAIL'>('EDIT');
  const [bookingOrderPrefillIds, setBookingOrderPrefillIds] = useState<string[] | null>(null);
  const [orderQuickBusyId, setOrderQuickBusyId] = useState<string | null>(null);

  // Existing Modals State
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<BookingItem | null>(null);
  const [configuringItem, setConfiguringItem] = useState<HydratedBookingServiceItem | null>(null);
  const [selectedVoucherForPreview, setSelectedVoucherForPreview] = useState<BookingVoucher | null>(null);
  const [deletingItem, setDeletingItem] = useState<BookingItem | null>(null);

  const configuringTarget = useMemo(() => {
    if (!configuringItem) return null;
    return buildConfiguratorPayloadForBookingItem(configuringItem, productMap, hotelMap);
  }, [configuringItem, productMap, hotelMap]);

  // Individual Synchronised Supplier Allocation Modal State
  const [isQuickAllocOpen, setIsQuickAllocOpen] = useState(false);
  const [quickAllocItem, setQuickAllocItem] = useState<HydratedBookingServiceItem | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [allocStatus, setAllocStatus] = useState<CanonicalAllocationStatus>('Pending Allocation');
  const [allocConfirmationRef, setAllocConfirmationRef] = useState('');
  const [allocNotes, setAllocNotes] = useState('');

  // Quick Price Modal State
  const [isQuickPriceOpen, setIsQuickPriceOpen] = useState(false);
  const [quickPriceItem, setQuickPriceItem] = useState<HydratedBookingServiceItem | null>(null);
  const [newQuickPrice, setNewQuickPrice] = useState('');
  const [quickPriceReason, setQuickPriceReason] = useState('');
  const [quickForceReconfirm, setQuickForceReconfirm] = useState(false);

  // Master Suppliers
  const masterSuppliers = useMemo(() => {
    return db.getSuppliers().filter((s: Supplier) => s.status !== 'ARCHIVED');
  }, [db]);

  // Authoritative Category Filter Options (strictly from Product Management & Hotel Management)
  const categoryOptions = useMemo(() => {
    return buildAuthoritativeProductCategoryFilterOptions(
      (booking.items || []).map(it => ({ ...it, bookingStatus: booking.status })),
      productMap,
      hotelMap,
      Array.from(productMap.values())
    );
  }, [booking.items, booking.status, productMap, hotelMap]);

  // Unique Suppliers & Destinations for Combined Filters
  const supplierFilterOptions = useMemo(() => {
    const names = new Set<string>();
    items.forEach(it => { if (it.supplierName) names.add(it.supplierName); });
    return Array.from(names).sort();
  }, [items]);

  const destinationFilterOptions = useMemo(() => {
    const dests = new Set<string>();
    items.forEach(it => {
      const d = it.destination || it.destinationName || it.city || it.hub;
      if (d) dests.add(d);
    });
    return Array.from(dests).sort();
  }, [items]);

  // Reset pagination when any filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, categoryFilter, allocationFilter, supplierFilter, destinationFilter, dateFilter, pageSize]);

  // Sync Booking Orders from local DB and backend API for authorised internal roles
  useEffect(() => {
    if (!isInternal || !bookingOrderPerms.canView) {
      setBookingOrders([]);
      return;
    }
    setBookingOrders(db.getBookingOrdersForBooking(booking.id, currentUser));
    let cancelled = false;
    fetchBookingOrdersViaApiAsync(booking.id, currentUser).then(orders => {
      if (!cancelled && orders.length > 0) {
        setBookingOrders(db.getBookingOrdersForBooking(booking.id, currentUser));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [db, booking.id, booking.updatedAt, currentUser, isInternal, bookingOrderPerms.canView]);

  // Load Service Item Tickets & Attachments from Firestore for authorised internal staff ONLY
  useEffect(() => {
    if (!isInternal || !ticketPerms.canView) {
      setBookingTickets([]);
      return;
    }
    let cancelled = false;
    setIsLoadingTickets(true);
    listBookingServiceItemTicketsAsync(booking.id, currentUser, {}, { includeReplaced: true })
      .then(docs => {
        if (!cancelled) {
          setBookingTickets(docs);
        }
      })
      .catch(() => {
        // Fallback to session cache mirror if transient network issue occurs
        if (!cancelled) {
          setBookingTickets(
            db.getServiceItemTicketDocumentsLocal(booking.id, undefined, { includeReplaced: true })
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTickets(false);
      });
    return () => {
      cancelled = true;
    };
  }, [db, booking.id, currentUser, isInternal, ticketPerms.canView, ticketsReloadTick]);

  // Group tickets strictly by immutable serviceItemId (never array index, title, or day number)
  const ticketsByServiceItemId = useMemo(() => {
    const map = new Map<string, ServiceItemTicketDocument[]>();
    bookingTickets.forEach(ticket => {
      if (!ticket.serviceItemId || ticket.status === 'DELETED') return;
      const list = map.get(ticket.serviceItemId) || [];
      list.push(ticket);
      map.set(ticket.serviceItemId, list);
    });
    return map;
  }, [bookingTickets]);

  const handleTicketUpserted = useCallback((docRecord: ServiceItemTicketDocument) => {
    setBookingTickets(prev => {
      const idx = prev.findIndex(d => d.id === docRecord.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = docRecord;
        return next;
      }
      return [docRecord, ...prev];
    });
  }, []);

  const handleTicketsRefreshRequested = useCallback(() => {
    setTicketsReloadTick(t => t + 1);
  }, []);

  // Prune selected IDs that no longer exist or were cancelled
  useEffect(() => {
    setSelectedItemIds(prev =>
      prev.filter(id => {
        const it = items.find(i => i.id === id);
        if (!it) return false;
        return !it.isCancelled && it.operationalStatus !== 'Cancelled';
      })
    );
  }, [items]);

  // Combined Filter Pipeline
  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return items.filter(item => {
      const matchesSearch =
        !q ||
        item.productName.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.city && item.city.toLowerCase().includes(q)) ||
        (item.hub && item.hub.toLowerCase().includes(q)) ||
        (item.destination && item.destination.toLowerCase().includes(q)) ||
        (item.destinationName && item.destinationName.toLowerCase().includes(q)) ||
        (item.supplierName && item.supplierName.toLowerCase().includes(q)) ||
        item.resolvedCategoryLabel.toLowerCase().includes(q);
      if (!matchesSearch) return false;

      // Authoritative Category Filter (strictly matching Product Management & Hotel Management)
      const prod = item.productId ? productMap.get(item.productId) || null : null;
      const hotel = (item.hotelId || item.productId)
        ? hotelMap.get(item.hotelId || item.productId) || null
        : null;
      const strictCat = resolveStrictProductCategory(item, prod, hotel, {
        bookingStatus: booking.status,
        respectConfirmedSnapshot: true
      });
      if (!matchesAuthoritativeCategoryFilter(strictCat, categoryFilter)) return false;

      // Allocation Status Filter
      if (allocationFilter === 'ALLOCATED' && !item.supplierId && !item.supplierName) return false;
      if (allocationFilter === 'UNALLOCATED' && (item.supplierId || item.supplierName)) return false;
      if (allocationFilter === 'CONSOLIDATED' && !item.consolidatedAllocationId) return false;
      if (
        allocationFilter === 'RECONFIRMATION_REQUIRED' &&
        item.supplierConfirmationStatus !== 'Supplier Reconfirmation Required' &&
        item.resolvedCanonicalAllocationStatus !== 'Amendment Required'
      ) {
        return false;
      }

      // Supplier Filter
      if (supplierFilter !== 'ALL' && item.supplierName !== supplierFilter) return false;

      // Destination Filter
      if (destinationFilter !== 'ALL') {
        const itemDest = item.destination || item.destinationName || item.city || item.hub || '';
        if (itemDest !== destinationFilter) return false;
      }

      // Service Date Filter
      if (dateFilter) {
        const itemDate = (item.resolvedServiceDate || item.serviceDate || item.travelDate || '').slice(0, 10);
        if (itemDate !== dateFilter) return false;
      }

      return true;
    });
  }, [
    items,
    searchQuery,
    categoryFilter,
    allocationFilter,
    supplierFilter,
    destinationFilter,
    dateFilter,
    productMap,
    hotelMap
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  // Authoritative day-wise itinerary grouping (DAY 1, DAY 2, DAY 3..., Unassigned at bottom)
  // Preserves exact original quotation within-day sequence; repeated hubs on different days stay separate.
  const dayGroups = useMemo(() => {
    return groupItemsByItineraryDay(paginatedItems, availableItineraryDays);
  }, [paginatedItems, availableItineraryDays]);

  const handleOpenEditDayNarrative = (group: {
    itineraryDayId?: string;
    dayNumber?: number;
    daySequence?: number;
    date?: string;
    hubName?: string;
    destinationName?: string;
    theme?: string;
    narrativeOverview?: string;
    narrativeOverviewHtml?: string;
    originalQuotationNarrativeOverview?: string;
    narrativeRevisionVersion?: number;
    narrativeUpdatedAt?: string;
    narrativeUpdatedByName?: string;
    isAdminNarrativeOverride?: boolean;
  }) => {
    if (!canEditDayNarrative) return;
    const matched = availableItineraryDays.find(
      d =>
        (group.itineraryDayId &&
          (d.itineraryDayId === group.itineraryDayId ||
            d.dayId === group.itineraryDayId ||
            d.id === group.itineraryDayId)) ||
        (group.dayNumber !== undefined && d.dayNumber === group.dayNumber)
    );
    if (matched) {
      setEditingNarrativeDay(matched);
      return;
    }
    const dayNum = group.dayNumber ?? group.daySequence ?? 1;
    const fallbackId = group.itineraryDayId || `day-${dayNum}`;
    setEditingNarrativeDay({
      itineraryDayId: fallbackId,
      dayId: fallbackId,
      id: fallbackId,
      dayNumber: dayNum,
      daySequence: group.daySequence ?? dayNum,
      date: group.date,
      hubName: group.hubName,
      destinationName: group.destinationName,
      theme: group.theme,
      narrativeOverview: group.narrativeOverview,
      overview: group.narrativeOverview,
      narrativeOverviewHtml: group.narrativeOverviewHtml,
      originalQuotationNarrativeOverview: group.originalQuotationNarrativeOverview,
      narrativeRevisionVersion: group.narrativeRevisionVersion,
      narrativeUpdatedAt: group.narrativeUpdatedAt,
      narrativeUpdatedByName: group.narrativeUpdatedByName,
      isAdminNarrativeOverride: group.isAdminNarrativeOverride
    });
  };

  const toggleDayCollapsed = (groupKey: string) => {
    setCollapsedDayKeys(prev => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const expandAllDays = () => setCollapsedDayKeys({});

  const collapseAllDays = () => {
    const next: Record<string, boolean> = {};
    dayGroups.forEach(g => {
      next[g.groupKey] = true;
    });
    setCollapsedDayKeys(next);
  };

  const toggleSelectDayItems = (dayItems: HydratedBookingServiceItem[]) => {
    const eligibleIds = dayItems
      .filter(it => !it.isCancelled && it.operationalStatus !== 'Cancelled')
      .map(it => it.id);
    if (eligibleIds.length === 0) return;
    const allSelected = eligibleIds.every(id => selectedItemIds.includes(id));
    if (allSelected) {
      setSelectedItemIds(prev => prev.filter(id => !eligibleIds.includes(id)));
    } else {
      setSelectedItemIds(prev => Array.from(new Set([...prev, ...eligibleIds])));
    }
  };

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
    categoryFilter !== 'ALL' ||
    allocationFilter !== 'ALL' ||
    supplierFilter !== 'ALL' ||
    destinationFilter !== 'ALL' ||
    dateFilter
  );

  const handleClearAllFilters = () => {
    setSearchQuery('');
    setCategoryFilter('ALL');
    setAllocationFilter('ALL');
    setSupplierFilter('ALL');
    setDestinationFilter('ALL');
    setDateFilter('');
    setCurrentPage(1);
  };

  // Authoritative per-item FX conversion view (always converts from immutable original currency -> target currency)
  const itemFxViewMap = useMemo(() => {
    const map = new Map<
      string,
      {
        netDisplayAmount: number;
        netDisplayCurrency: CurrencyCode;
        netOriginalAmount: number;
        netOriginalCurrency: CurrencyCode;
        netAppliedFxRate: number;
        netFxError?: string;
        allocDisplayAmount?: number;
        allocOriginalCurrency?: CurrencyCode;
        allocFxError?: string;
        sellingDisplayAmount: number;
        sellingDisplayCurrency: CurrencyCode;
        sellingOriginalAmount: number;
        sellingOriginalCurrency: CurrencyCode;
        sellingAppliedFxRate: number;
        sellingFxError?: string;
        marginDisplayAmount: number;
        marginPercent: number | null;
        marginCurrency: CurrencyCode;
        hasFxError: boolean;
      }
    >();

    const errors: string[] = [];

    items.forEach(item => {
      const linkedConsolidated = item.consolidatedAllocationId
        ? consolidatedAllocations.find(a => a.id === item.consolidatedAllocationId)
        : undefined;

      const netSourceCur = (
        item.resolvedOriginalNetCurrency ||
        item.resolvedNetCurrency ||
        item.supplierCurrency ||
        item.currency ||
        booking.currency ||
        'USD'
      ) as CurrencyCode;
      const netSourceAmt = item.resolvedOriginalNetPrice ?? item.resolvedNetPrice ?? 0;
      const netTargetCur = (activeTargetCurrency || netSourceCur) as CurrencyCode;

      const netConv = convertServiceAmountWithCentralFx(netSourceAmt, netSourceCur, netTargetCur, {
        pricingSnapshotId: item.pricingSnapshotId,
        contextLabel: `DeskServiceItem:NET:${item.id}`
      });
      if (!netConv.valid && item.resolvedHasNetPrice && netSourceAmt > 0) {
        errors.push(`${item.productName} (Net ${netSourceCur} -> ${netTargetCur}): ${netConv.error || 'FX rate unavailable'}`);
      }

      const sellingSourceCur = (item.currency || booking.currency || 'USD') as CurrencyCode;
      const sellingSourceAmt = item.resolvedSellingPrice ?? 0;
      const sellingTargetCur = (activeTargetCurrency || sellingSourceCur) as CurrencyCode;

      const sellingConv = convertServiceAmountWithCentralFx(sellingSourceAmt, sellingSourceCur, sellingTargetCur, {
        pricingSnapshotId: item.pricingSnapshotId,
        contextLabel: `DeskServiceItem:SELL:${item.id}`
      });
      if (!sellingConv.valid && sellingSourceAmt > 0) {
        errors.push(`${item.productName} (Selling ${sellingSourceCur} -> ${sellingTargetCur}): ${sellingConv.error || 'FX rate unavailable'}`);
      }

      let allocDisplayAmount: number | undefined;
      let allocOriginalCurrency: CurrencyCode | undefined;
      let allocFxError: string | undefined;
      if (typeof item.allocatedCommercialPrice === 'number') {
        allocOriginalCurrency = (linkedConsolidated?.currency || item.supplierCurrency || booking.currency || 'USD') as CurrencyCode;
        const allocTargetCur = (activeTargetCurrency || allocOriginalCurrency) as CurrencyCode;
        const allocConv = convertServiceAmountWithCentralFx(item.allocatedCommercialPrice, allocOriginalCurrency, allocTargetCur, {
          contextLabel: `DeskServiceItem:ALLOC:${item.id}`
        });
        if (allocConv.valid) {
          allocDisplayAmount = allocConv.convertedAmount;
        } else {
          allocFxError = allocConv.error || `FX unavailable for ${allocOriginalCurrency} -> ${allocTargetCur}`;
        }
      }

      // Compute margin in common currency (sellingTargetCur)
      const marginCurrency = sellingTargetCur;
      let netInMarginCur = netConv.valid ? netConv.convertedAmount : NaN;
      let marginFxError = false;
      if (netTargetCur !== marginCurrency) {
        const netForMargin = convertServiceAmountWithCentralFx(netSourceAmt, netSourceCur, marginCurrency, {
          contextLabel: `DeskServiceItem:MARGIN:${item.id}`
        });
        if (netForMargin.valid) {
          netInMarginCur = netForMargin.convertedAmount;
        } else if (item.resolvedHasNetPrice && netSourceAmt > 0) {
          marginFxError = true;
        }
      }

      const hasFxError =
        (!netConv.valid && item.resolvedHasNetPrice && netSourceAmt > 0) ||
        (!sellingConv.valid && sellingSourceAmt > 0) ||
        marginFxError;

      const metrics =
        !hasFxError && Number.isFinite(netInMarginCur) && sellingConv.valid
          ? calculateMarginMetrics(netInMarginCur, sellingConv.convertedAmount)
          : { marginAmount: 0, marginPercent: null };

      map.set(item.id, {
        netDisplayAmount: netConv.valid ? netConv.convertedAmount : NaN,
        netDisplayCurrency: netTargetCur,
        netOriginalAmount: netSourceAmt,
        netOriginalCurrency: netSourceCur,
        netAppliedFxRate: netConv.valid ? netConv.appliedFxRate : NaN,
        netFxError: !netConv.valid && item.resolvedHasNetPrice && netSourceAmt > 0 ? netConv.error : undefined,
        allocDisplayAmount,
        allocOriginalCurrency,
        allocFxError,
        sellingDisplayAmount: sellingConv.valid ? sellingConv.convertedAmount : NaN,
        sellingDisplayCurrency: sellingTargetCur,
        sellingOriginalAmount: sellingSourceAmt,
        sellingOriginalCurrency: sellingSourceCur,
        sellingAppliedFxRate: sellingConv.valid ? sellingConv.appliedFxRate : NaN,
        sellingFxError: !sellingConv.valid && sellingSourceAmt > 0 ? sellingConv.error : undefined,
        marginDisplayAmount: roundCurrencyForCode(metrics.marginAmount, marginCurrency),
        marginPercent: metrics.marginPercent,
        marginCurrency,
        hasFxError
      });
    });

    return { map, errors: Array.from(new Set(errors)) };
  }, [items, consolidatedAllocations, activeTargetCurrency, booking.currency, fxVersion, fxRetryTick]);

  // Reconciled Financial Summary for currently filtered items (strictly converted via central FX engine)
  const financialTotals = useMemo(() => {
    let totalNet = 0;
    let totalSelling = 0;
    let fxBlocked = false;
    const fxBlockErrors: string[] = [];

    filteredItems.forEach(it => {
      const netSrcCur = (
        it.resolvedOriginalNetCurrency ||
        it.resolvedNetCurrency ||
        it.supplierCurrency ||
        it.currency ||
        booking.currency ||
        'USD'
      ) as CurrencyCode;
      const netSrcAmt = it.resolvedOriginalNetPrice ?? it.resolvedNetPrice ?? 0;
      if (netSrcAmt > 0) {
        const convNet = convertServiceAmountWithCentralFx(netSrcAmt, netSrcCur, summaryCurrency, {
          contextLabel: `DeskSummary:NET:${it.id}`
        });
        if (!convNet.valid) {
          fxBlocked = true;
          if (convNet.error) fxBlockErrors.push(convNet.error);
        } else {
          totalNet += convNet.convertedAmount;
        }
      }

      const sellSrcCur = (it.currency || booking.currency || 'USD') as CurrencyCode;
      const sellSrcAmt = it.resolvedSellingPrice ?? 0;
      if (sellSrcAmt > 0) {
        const convSell = convertServiceAmountWithCentralFx(sellSrcAmt, sellSrcCur, summaryCurrency, {
          contextLabel: `DeskSummary:SELL:${it.id}`
        });
        if (!convSell.valid) {
          fxBlocked = true;
          if (convSell.error) fxBlockErrors.push(convSell.error);
        } else {
          totalSelling += convSell.convertedAmount;
        }
      }
    });

    const roundedNet = roundCurrencyForCode(totalNet, summaryCurrency);
    const roundedSelling = roundCurrencyForCode(totalSelling, summaryCurrency);
    const metrics = calculateMarginMetrics(roundedNet, roundedSelling);
    const missingNetCount = filteredItems.filter(it => it.resolvedIsLegacyMissingNet).length;
    return {
      totalNet: roundedNet,
      totalSelling: roundedSelling,
      totalMargin: roundCurrencyForCode(metrics.marginAmount, summaryCurrency),
      marginPercent: metrics.marginPercent,
      missingNetCount,
      fxBlocked,
      fxBlockErrors: Array.from(new Set(fxBlockErrors))
    };
  }, [filteredItems, summaryCurrency, booking.currency, fxVersion, fxRetryTick]);

  // Multi-select helpers (active items selectable for Consolidated Allocations OR Booking Orders)
  const eligibleOnCurrentPage = useMemo(() => {
    return paginatedItems.filter(it => !it.isCancelled && it.operationalStatus !== 'Cancelled');
  }, [paginatedItems]);

  const allEligibleOnPageSelected =
    eligibleOnCurrentPage.length > 0 &&
    eligibleOnCurrentPage.every(it => selectedItemIds.includes(it.id));

  const toggleSelectItem = (itemId: string) => {
    setSelectedItemIds(prev =>
      prev.includes(itemId) ? prev.filter(id => id !== itemId) : [...prev, itemId]
    );
  };

  const toggleSelectAllOnPage = () => {
    const pageEligibleIds = eligibleOnCurrentPage.map(it => it.id);
    if (allEligibleOnPageSelected) {
      setSelectedItemIds(prev => prev.filter(id => !pageEligibleIds.includes(id)));
    } else {
      setSelectedItemIds(prev => Array.from(new Set([...prev, ...pageEligibleIds])));
    }
  };

  // Selected items ALWAYS sorted in exact quotation sequence regardless of checkbox click order
  const selectedItemsList = useMemo(() => {
    const idSet = new Set(selectedItemIds);
    return items.filter(it => idSet.has(it.id));
  }, [items, selectedItemIds]);

  const orderedSelectedItemIds = useMemo(
    () => selectedItemsList.map(it => it.id),
    [selectedItemsList]
  );

  const selectedSummary = useMemo(() => {
    let net = 0;
    let selling = 0;
    let fxBlocked = false;
    selectedItemsList.forEach(i => {
      const netSrcCur = (
        i.resolvedOriginalNetCurrency ||
        i.resolvedNetCurrency ||
        i.supplierCurrency ||
        i.currency ||
        booking.currency ||
        'USD'
      ) as CurrencyCode;
      const netSrcAmt = i.resolvedOriginalNetPrice ?? i.resolvedNetPrice ?? 0;
      if (netSrcAmt > 0) {
        const cn = convertServiceAmountWithCentralFx(netSrcAmt, netSrcCur, summaryCurrency);
        if (!cn.valid) fxBlocked = true;
        else net += cn.convertedAmount;
      }
      const sellSrcCur = (i.currency || booking.currency || 'USD') as CurrencyCode;
      const sellSrcAmt = i.resolvedSellingPrice ?? 0;
      if (sellSrcAmt > 0) {
        const cs = convertServiceAmountWithCentralFx(sellSrcAmt, sellSrcCur, summaryCurrency);
        if (!cs.valid) fxBlocked = true;
        else selling += cs.convertedAmount;
      }
    });
    return {
      net: roundCurrencyForCode(net, summaryCurrency),
      selling: roundCurrencyForCode(selling, summaryCurrency),
      fxBlocked
    };
  }, [selectedItemsList, summaryCurrency, booking.currency, fxVersion, fxRetryTick]);

  const bookingOrdersByItemId = useMemo(() => {
    const map = new Map<string, BookingOrder[]>();
    bookingOrders
      .filter(o => o.status !== 'CANCELLED' && o.status !== 'SUPERSEDED')
      .forEach(order => {
        (order.serviceItemIds || []).forEach(itemId => {
          const existing = map.get(itemId) || [];
          existing.push(order);
          map.set(itemId, existing);
        });
      });
    return map;
  }, [bookingOrders]);

  const handleOpenConsolidatedCreateChecked = () => {
    const blocked = selectedItemsList
      .map(it => ({
        item: it,
        res: isItemEligibleForNewConsolidatedAllocation(it, consolidatedAllocations)
      }))
      .filter(entry => !entry.res.eligible);

    if (blocked.length > 0) {
      setFeedbackBanner({
        type: 'error',
        message: `${blocked[0].item.productName}: ${blocked[0].res.reason || 'Not eligible for a new Consolidated Supplier Allocation.'}`
      });
      return;
    }
    setIsConsolidatedCreateOpen(true);
  };

  const handleQuickDownloadOrderPdf = async (order: BookingOrder) => {
    try {
      setOrderQuickBusyId(order.id);
      const [{ generateBookingOrderPDF }, companyProfile] = await Promise.all([
        import('../../../services/bookingDocumentPdfService'),
        Promise.resolve(db.getCentralCompanyProfile())
      ]);
      const res = await generateBookingOrderPDF(order, booking, companyProfile);
      triggerBrowserFileDownload(res.toUint8Array(), res.filename, 'application/pdf');
    } catch (err: any) {
      setFeedbackBanner({
        type: 'error',
        message: err?.message || 'Failed to generate Booking Order PDF.'
      });
    } finally {
      setOrderQuickBusyId(null);
    }
  };

  const handleQuickDownloadOrderExcel = async (order: BookingOrder) => {
    try {
      setOrderQuickBusyId(order.id);
      const { generateBookingOrderExcel } = await import('../../../services/bookingOrderExcelService');
      const res = generateBookingOrderExcel(order, booking);
      triggerBrowserFileDownload(res.uint8Array, res.filename, res.mimeType);
    } catch (err: any) {
      setFeedbackBanner({
        type: 'error',
        message: err?.message || 'Failed to generate Booking Order Excel file.'
      });
    } finally {
      setOrderQuickBusyId(null);
    }
  };

  // Handle Delete Service Item
  const handleConfirmDelete = () => {
    if (!deletingItem) return;
    const all = db.getAllBookings();
    const b = all.find(item => item.id === booking.id);
    if (!b || !b.items) return;

    const removedItemName = deletingItem.productName;
    b.items = b.items.filter(it => it.id !== deletingItem.id);
    b.updatedAt = new Date().toISOString();

    db.recordBookingActivity({
      eventId: `act-${Date.now()}`,
      bookingId: b.id,
      eventType: 'SERVICE_ITEM_REMOVED',
      previousValue: removedItemName,
      newValue: 'DELETED',
      actorId: currentUser?.id || 'staff',
      actorRole: currentUser?.role || 'TEAM_MEMBER',
      actorName: currentUser?.displayName || currentUser?.name || 'Operations Lead',
      timestamp: new Date().toISOString(),
      description: `Service item removed: "${removedItemName}"`
    }, currentUser);

    db.saveBooking(b, currentUser);
    setDeletingItem(null);
    setFeedbackBanner({ type: 'success', message: `Removed "${removedItemName}" from booking.` });
    onRefresh();
  };

  // Individual Synchronised Supplier Allocation Submit
  const handleQuickAllocateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickAllocItem) return;

    if (!selectedSupplierId) {
      const res = db.allocateServiceItemSupplier(booking.id, quickAllocItem.id, null, currentUser);
      if (!res.success) {
        setFeedbackBanner({ type: 'error', message: res.error || 'Failed to unallocate supplier.' });
        return;
      }
    } else {
      const sup = masterSuppliers.find(s => s.id === selectedSupplierId);
      if (!sup) return;

      const res = db.allocateServiceItemSupplier(booking.id, quickAllocItem.id, {
        supplierId: sup.id,
        supplierName: sup.name,
        supplierType: quickAllocItem.supplierType || 'GROUND_RESOURCE',
        supplierContact: `${sup.phone || ''} ${sup.email || ''}`.trim(),
        supplierPhone: sup.phone,
        supplierEmail: sup.email,
        supplierConfirmationRef: allocConfirmationRef.trim() || undefined,
        allocationStatus: allocStatus,
        supplierNotes: allocNotes.trim() || undefined
      }, currentUser);

      if (!res.success) {
        setFeedbackBanner({ type: 'error', message: res.error || 'Failed to allocate supplier.' });
        return;
      }
    }

    setIsQuickAllocOpen(false);
    setQuickAllocItem(null);
    setFeedbackBanner({ type: 'success', message: 'Individual supplier allocation saved and synchronised.' });
    onRefresh();
  };

  // Quick Price Submit (updates internal net/supplier buy price without overwriting customer selling price)
  const handleQuickPriceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickPriceItem) return;

    const priceNum = parseFloat(newQuickPrice);
    if (isNaN(priceNum) || priceNum < 0) {
      setFeedbackBanner({ type: 'error', message: 'Please enter a valid non-negative Net / Supplier Price.' });
      return;
    }

    const res = db.updateServiceItemSupplierPrice(
      booking.id,
      quickPriceItem.id,
      {
        supplierPrice: priceNum,
        supplierCurrency: quickPriceItem.supplierCurrency || booking.currency || 'USD',
        supplierPriceType: 'Total Service Price',
        changeReason: quickPriceReason.trim() || undefined,
        forceAfterConfirmation: quickForceReconfirm
      },
      currentUser
    );

    if (!res.success) {
      setFeedbackBanner({ type: 'error', message: res.error || 'Failed to update internal net / supplier price.' });
      return;
    }

    // Keep explicit netPrice synchronized with updated supplier cost
    db.updateServiceItem(
      booking.id,
      quickPriceItem.id,
      {
        netPrice: priceNum,
        forceAfterConfirmation: true
      },
      currentUser
    );

    setIsQuickPriceOpen(false);
    setQuickPriceItem(null);
    setFeedbackBanner({ type: 'success', message: 'Internal Net / Supplier Price updated.' });
    onRefresh();
  };

  const activeConsolidatedList = useMemo(
    () => consolidatedAllocations.filter(a => a.status !== 'REMOVED'),
    [consolidatedAllocations]
  );

  // =========================================================================
  // SERVICE ITEMS REORDERING & MOVE BETWEEN ITINERARY DAYS HANDLERS
  // =========================================================================
  const handleMoveItemUp = (serviceItemId: string) => {
    if (!canReorderItems || isSavingArrangement || hasActiveFilters) return;
    const res = reorderServiceItemWithinDay(draftItems, serviceItemId, 'UP', booking);
    if (res.changed) {
      setDraftItems(res.items);
      setArrangementConflictBanner(null);
    }
  };

  const handleMoveItemDown = (serviceItemId: string) => {
    if (!canReorderItems || isSavingArrangement || hasActiveFilters) return;
    const res = reorderServiceItemWithinDay(draftItems, serviceItemId, 'DOWN', booking);
    if (res.changed) {
      setDraftItems(res.items);
      setArrangementConflictBanner(null);
    }
  };

  const handleOpenMoveDayModal = (item: HydratedBookingServiceItem) => {
    if (!canReorderItems || isSavingArrangement || availableItineraryDays.length === 0) return;
    const currentDayId = item.resolvedItineraryDayId || item.itineraryDayId || item.dayId || '';
    const defaultTarget =
      availableItineraryDays.find(d => d.itineraryDayId !== currentDayId) || availableItineraryDays[0];
    setMoveDayItem(item);
    setMoveTargetDayId(defaultTarget?.itineraryDayId || '');
    setMoveTargetPosition('END');
    setMoveWarningAcknowledged(false);
  };

  const selectedMoveTargetDay = useMemo(
    () => availableItineraryDays.find(d => d.itineraryDayId === moveTargetDayId) || null,
    [availableItineraryDays, moveTargetDayId]
  );

  const moveDayWarnings: ServiceItemDayMoveWarning[] = useMemo(() => {
    if (!moveDayItem || !selectedMoveTargetDay) return [];
    const currentDayId = moveDayItem.resolvedItineraryDayId || moveDayItem.itineraryDayId || moveDayItem.dayId;
    if (currentDayId && currentDayId === selectedMoveTargetDay.itineraryDayId) return [];
    return evaluateServiceItemDayMoveWarnings(moveDayItem, selectedMoveTargetDay, booking);
  }, [moveDayItem, selectedMoveTargetDay, booking]);

  const moveHasOperationalWarning = useMemo(
    () => moveDayWarnings.some(w => w.severity === 'warning'),
    [moveDayWarnings]
  );

  const targetDayItemCount = useMemo(() => {
    if (!selectedMoveTargetDay || !moveDayItem) return 0;
    return draftItems.filter(it => {
      if (it.id === moveDayItem.id) return false;
      const itDayId = it.itineraryDayId || it.dayId;
      if (itDayId && itDayId === selectedMoveTargetDay.itineraryDayId) return true;
      const itDayNum = it.daySequence ?? it.dayNumber;
      return !itDayId && itDayNum === selectedMoveTargetDay.dayNumber;
    }).length;
  }, [draftItems, selectedMoveTargetDay, moveDayItem]);

  const handleConfirmMoveToDay = () => {
    if (!moveDayItem || !moveTargetDayId || !selectedMoveTargetDay) return;
    if (moveHasOperationalWarning && !moveWarningAcknowledged) return;
    const currentDayId = moveDayItem.resolvedItineraryDayId || moveDayItem.itineraryDayId || moveDayItem.dayId;
    if (currentDayId === moveTargetDayId) {
      setMoveDayItem(null);
      return;
    }

    const targetPos = moveTargetPosition === 'END' ? undefined : Number(moveTargetPosition);
    const res = moveServiceItemToDay(draftItems, moveDayItem.id, moveTargetDayId, booking, {
      insertAtSequence: targetPos
    });
    if (res.changed) {
      setDraftItems(res.items);
      setArrangementConflictBanner(null);
      // Ensure destination day section is expanded so Admin sees the moved item immediately
      setCollapsedDayKeys(prev => {
        const next = { ...prev };
        delete next[`day-${selectedMoveTargetDay.dayNumber}`];
        return next;
      });
    }
    setMoveDayItem(null);
  };

  const handleCancelArrangementChanges = () => {
    if (isSavingArrangement) return;
    setDraftItems(normalizeDaySequencesForItems(booking.items || [], booking));
    loadedBookingUpdatedAtRef.current = booking.updatedAt;
    setArrangementReason('');
    setArrangementConflictBanner(null);
  };

  const handleSaveArrangementChanges = async () => {
    if (!canReorderItems || isSavingArrangement || !hasPendingArrangementChanges) return;
    setIsSavingArrangement(true);
    setFeedbackBanner(null);
    setArrangementConflictBanner(null);
    try {
      const diffSig = pendingArrangementDiffs
        .map(d => `${d.serviceItemId}:${d.newItineraryDayId || d.newDayNumber}:${d.newSequence}`)
        .join('|');
      const idempotencyKey = `arr-${booking.id}-${loadedBookingUpdatedAtRef.current || 'init'}-${diffSig}`;

      const res = await db.commitBookingServiceItemArrangementAsync(
        booking.id,
        draftItems,
        currentUser,
        {
          expectedUpdatedAt: loadedBookingUpdatedAtRef.current,
          reason: arrangementReason.trim() || undefined,
          idempotencyKey
        }
      );

      if (!res.success) {
        if (res.code === 'CONCURRENT_MODIFICATION') {
          setArrangementConflictBanner(
            res.error || 'Booking was modified by another user. Reload the latest booking before saving.'
          );
        } else {
          setFeedbackBanner({
            type: 'error',
            message: res.error || 'Failed to save service item order to Firestore. Previous saved order preserved.'
          });
        }
        return;
      }

      const savedBooking = res.booking || booking;
      loadedBookingUpdatedAtRef.current = savedBooking.updatedAt;
      setDraftItems(normalizeDaySequencesForItems(savedBooking.items || draftItems, savedBooking));
      setArrangementReason('');
      const movedCount = (res.auditRecords || []).filter(c => c.changeType === 'MOVE_DAY').length;
      const reorderedCount = (res.auditRecords || []).filter(c => c.changeType === 'REORDER').length;
      const parts: string[] = [];
      if (movedCount > 0) parts.push(`${movedCount} item(s) moved across days`);
      if (reorderedCount > 0) parts.push(`${reorderedCount} item(s) reordered`);
      const voucherSuffix =
        res.affectedVoucherIds.length > 0
          ? ` ${res.affectedVoucherIds.length} existing voucher(s) marked outdated for reissue.`
          : '';
      setFeedbackBanner({
        type: 'success',
        message: `Saved ${parts.join(' and ') || 'itinerary arrangement'} to Firestore.${voucherSuffix}`
      });
      onRefresh();
    } catch (err: any) {
      setFeedbackBanner({
        type: 'error',
        message: err?.message || 'Unexpected error while saving service item arrangement.'
      });
    } finally {
      setIsSavingArrangement(false);
    }
  };

  return (
    <div id="desk-service-items-section" className="space-y-5">
      {/* Inline Feedback Banner */}
      {feedbackBanner && (
        <div
          className={`px-4 py-3 rounded-2xl border text-xs font-bold flex items-center justify-between gap-3 ${
            feedbackBanner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackBanner.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{feedbackBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* FX Rate Error Banner (never displays raw source amounts under a different currency symbol) */}
      {(itemFxViewMap.errors.length > 0 || financialTotals.fxBlocked) && (
        <div className="px-4 py-3 rounded-2xl border border-amber-300 bg-amber-50 text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-black block">
                FX Conversion Blocked — Approved Exchange Rate Unavailable ({summaryCurrency})
              </span>
              <span className="text-[11px] font-medium text-amber-800">
                {itemFxViewMap.errors[0] || financialTotals.fxBlockErrors[0] || 'One or more currency pairs are paused or missing in Exchange Rate Settings.'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFxRetryTick(t => t + 1)}
              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry FX</span>
            </button>
            <button
              type="button"
              onClick={() => setCurrencyMode('ORIGINAL')}
              className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 text-[11px] font-bold cursor-pointer"
            >
              Show Original Currency
            </button>
          </div>
        </div>
      )}

      {/* Internal Commercial Reconciliation Summary Strip (Internal Admin/Ops/Finance ONLY) */}
      {isInternal && (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <span className="text-[11px] font-medium text-slate-500 block">
              Supplier Net Cost ({summaryCurrency})
            </span>
            <div className="text-base sm:text-lg font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {financialTotals.fxBlocked ? (
                <span className="text-amber-700 text-xs font-sans">FX Rate Unavailable</span>
              ) : (
                formatCurrency(financialTotals.totalNet, summaryCurrency)
              )}
            </div>
            {financialTotals.missingNetCount > 0 ? (
              <span className="text-[11px] font-medium text-amber-700 mt-1 block">
                {financialTotals.missingNetCount} item(s) missing net cost
              </span>
            ) : (
              <span className="text-[11px] text-slate-400 mt-1 block">Internal supplier buy</span>
            )}
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <span className="text-[11px] font-medium text-slate-500 block">
              Customer Selling Total ({summaryCurrency})
            </span>
            <div className="text-base sm:text-lg font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {financialTotals.fxBlocked ? (
                <span className="text-amber-700 text-xs font-sans">FX Rate Unavailable</span>
              ) : (
                formatCurrency(financialTotals.totalSelling, summaryCurrency)
              )}
            </div>
            <span className="text-[11px] text-slate-400 mt-1 block tabular-nums">
              {filteredItems.length} of {items.length} service item(s)
            </span>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <span className="text-[11px] font-medium text-slate-500 block">
              Estimated Margin ({summaryCurrency})
            </span>
            <div
              className={`text-base sm:text-lg font-semibold font-mono tabular-nums mt-1 ${
                financialTotals.totalMargin >= 0 ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {financialTotals.fxBlocked ? (
                <span className="text-amber-700 text-xs font-sans">FX Rate Unavailable</span>
              ) : (
                formatCurrency(financialTotals.totalMargin, summaryCurrency)
              )}
            </div>
            <span className="text-[11px] text-slate-400 mt-1 block">
              Selling minus supplier cost
            </span>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <span className="text-[11px] font-medium text-slate-500 block">
              Margin Percentage
            </span>
            <div
              className={`text-base sm:text-lg font-semibold font-mono tabular-nums mt-1 ${
                (financialTotals.marginPercent ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {financialTotals.fxBlocked
                ? '—'
                : financialTotals.marginPercent !== null
                ? `${financialTotals.marginPercent.toFixed(2)}%`
                : '—'}
            </div>
            <span className="text-[11px] text-slate-400 mt-1 block">
              (Margin ÷ Net Cost) × 100
            </span>
          </div>
        </div>
      )}

      {/* Top Controls: Search, Authoritative Category Filter, Combined Filters & Add Item */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            {/* Search Box */}
            <div className="relative min-w-[210px] flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search services, IDs, hotels, hubs, suppliers..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008972] focus:ring-1 focus:ring-[#008972]"
              />
            </div>

            {/* Authoritative Category Filter (Resolved from Product Management & Hotel Management) */}
            <select
              aria-label="Filter by Product Category"
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#008f77]"
            >
              <option value="ALL">All Categories ({items.length})</option>
              {categoryOptions.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} ({opt.count})
                </option>
              ))}
            </select>

            {/* Allocation Status Filter (Internal Only) */}
            {isInternal && (
              <select
                aria-label="Filter by Allocation Status"
                value={allocationFilter}
                onChange={e => setAllocationFilter(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#008f77]"
              >
                <option value="ALL">All Allocations</option>
                <option value="ALLOCATED">Allocated</option>
                <option value="UNALLOCATED">Unallocated Pending</option>
                <option value="CONSOLIDATED">Consolidated Allocations</option>
                <option value="RECONFIRMATION_REQUIRED">Amendment / Reconfirmation</option>
              </select>
            )}

            {/* Supplier Filter (Internal Only) */}
            {isInternal && supplierFilterOptions.length > 0 && (
              <select
                aria-label="Filter by Supplier"
                value={supplierFilter}
                onChange={e => setSupplierFilter(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#008f77]"
              >
                <option value="ALL">All Suppliers</option>
                {supplierFilterOptions.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            )}

            {/* Destination Filter */}
            {destinationFilterOptions.length > 1 && (
              <select
                aria-label="Filter by Destination"
                value={destinationFilter}
                onChange={e => setDestinationFilter(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#008f77]"
              >
                <option value="ALL">All Destinations</option>
                {destinationFilterOptions.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            )}

            {/* Service Date Filter */}
            <input
              type="date"
              aria-label="Filter by Service Date"
              value={dateFilter}
              onChange={e => setDateFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 focus:outline-none focus:border-[#008f77]"
            />

            {/* Central FX Currency Display Selector */}
            <select
              aria-label="Display Currency (Central FX Engine)"
              value={currencyMode}
              onChange={e => setCurrencyMode(e.target.value as 'ORIGINAL' | 'GLOBAL' | CurrencyCode)}
              className="px-3 py-2 rounded-xl bg-teal-50/70 border border-teal-200 text-xs font-black text-teal-900 cursor-pointer focus:outline-none focus:border-[#008f77]"
            >
              <option value="ORIGINAL">Currency: Original Source</option>
              <option value="GLOBAL">Global Currency ({globalDisplayCurrency})</option>
              {SERVICE_DISPLAY_CURRENCIES.map(c => (
                <option key={c} value={c}>Convert to {c}</option>
              ))}
            </select>

            {/* Clear Filters */}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearAllFilters}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {/* Add Service Item */}
          {canAddItems && (
            <button
              id="btn-add-service-item"
              type="button"
              onClick={() => setIsAddModalOpen(true)}
              className="px-4 py-2.5 bg-[#008f77] hover:bg-[#00705d] text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <span>Add Service Item</span>
            </button>
          )}
        </div>

        {/* Multi-Select Consolidated Supplier Allocation & Booking Order Bar (Internal ONLY) */}
        {canSelectRows && selectedItemIds.length > 0 && (
          <div className="p-3.5 rounded-2xl bg-teal-50/80 border border-teal-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-[#008f77] text-white text-[11px] font-black">
                  {selectedItemIds.length} Selected
                </span>
                <span className="text-xs font-bold text-slate-800">
                  Booking #{booking.bookingReference} • Total Net:{' '}
                  <span className="font-mono">
                    {selectedSummary.fxBlocked ? 'FX Unavailable' : formatCurrency(selectedSummary.net, summaryCurrency)}
                  </span>{' '}
                  • Selling:{' '}
                  <span className="font-mono">
                    {selectedSummary.fxBlocked ? 'FX Unavailable' : formatCurrency(selectedSummary.selling, summaryCurrency)}
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedItemsList.map(it => (
                  <span
                    key={it.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-teal-200 text-[11px] font-semibold text-slate-700"
                  >
                    <span className="truncate max-w-[180px]">{it.productName}</span>
                    <button
                      type="button"
                      onClick={() => toggleSelectItem(it.id)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Remove from selection"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setSelectedItemIds([])}
                className="px-3 py-2 rounded-xl border border-teal-300 bg-white hover:bg-teal-50 text-teal-900 text-xs font-bold cursor-pointer"
              >
                Clear Selection
              </button>
              {bookingOrderPerms.canCreate && (
                <button
                  id="btn-create-booking-order"
                  type="button"
                  onClick={() => {
                    setEditingBookingOrder(null);
                    setBookingOrderInitialTab('EDIT');
                    setBookingOrderPrefillIds(orderedSelectedItemIds);
                    setIsCreateBookingOrderOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <ClipboardList className="w-4 h-4" />
                  <span>Create Booking Order</span>
                </button>
              )}
              {canAllocate && (
                <button
                  id="btn-create-consolidated-allocation"
                  type="button"
                  onClick={handleOpenConsolidatedCreateChecked}
                  className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-black shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Layers className="w-4 h-4" />
                  <span>Create Consolidated Supplier Allocation</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Consolidated Supplier Allocations Overview Panel (Internal Only) */}
      {isInternal && activeConsolidatedList.length > 0 && (
        <div className="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#008f77]" />
              <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                Consolidated Supplier Allocations ({activeConsolidatedList.length})
              </h4>
            </div>
            <span className="text-[11px] text-slate-400">
              Multi-service supplier groups with independent per-item tracking
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeConsolidatedList.map(alloc => {
              const itemCount = alloc.serviceItemIds?.length || alloc.itemAllocations?.length || 1;
              const confirmedCount = (alloc.itemAllocations || []).filter(
                ia => ia.confirmationStatus === 'Supplier Confirmed' || ia.confirmationStatus === 'Confirmed'
              ).length;

              return (
                <div
                  key={alloc.id}
                  className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                          {alloc.id}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            alloc.status === 'CONFIRMED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : alloc.status === 'CANCELLED'
                              ? 'bg-slate-100 text-slate-500 border-slate-200'
                              : alloc.status === 'AMENDMENT_REQUIRED'
                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                              : 'bg-teal-50 text-teal-800 border-teal-200'
                          }`}
                        >
                          {alloc.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="font-black text-slate-900 text-xs mt-1 flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-[#008f77]" />
                        <span>{alloc.supplierNameSnapshot}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {itemCount} Service Item{itemCount === 1 ? '' : 's'} • {confirmedCount}/{itemCount} Confirmed •{' '}
                        {alloc.allocationMethod === 'MANUAL' ? 'Manual Split' : 'Proportional Split'}
                        {alloc.confirmationRef ? ` • Ref: ${alloc.confirmationRef}` : ''}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setViewingConsolidatedAllocation(alloc)}
                      className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-[#008f77] text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>View / Manage</span>
                    </button>
                  </div>

                  {(() => {
                    const allocCur = (alloc.currency || booking.currency || 'USD') as CurrencyCode;
                    const targetCur = (activeTargetCurrency || allocCur) as CurrencyCode;
                    const cNet = convertServiceAmountWithCentralFx(alloc.totalNetCost || 0, allocCur, targetCur);
                    const cComm = convertServiceAmountWithCentralFx(alloc.consolidatedCommercialPrice || 0, allocCur, targetCur);
                    const cMargin = convertServiceAmountWithCentralFx(alloc.totalMarginAmount || 0, allocCur, targetCur);
                    const fxOk = cNet.valid && cComm.valid && cMargin.valid;
                    const isConverted = targetCur !== allocCur && fxOk;
                    return (
                      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200/80 text-[11px] font-mono">
                        <div>
                          <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">Net Cost</span>
                          <strong className="text-slate-800">
                            {fxOk ? formatCurrency(cNet.convertedAmount, targetCur) : 'FX Unavailable'}
                          </strong>
                          {isConverted && (
                            <span className="text-[9px] text-slate-400 block">
                              Orig: {formatCurrency(alloc.totalNetCost || 0, allocCur)}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">Commercial</span>
                          <strong className="text-teal-900">
                            {fxOk ? formatCurrency(cComm.convertedAmount, targetCur) : 'FX Unavailable'}
                          </strong>
                          {isConverted && (
                            <span className="text-[9px] text-slate-400 block">
                              Orig: {formatCurrency(alloc.consolidatedCommercialPrice || 0, allocCur)}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">Margin</span>
                          <strong className={(alloc.totalMarginAmount ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                            {fxOk ? formatCurrency(cMargin.convertedAmount, targetCur) : 'FX Unavailable'}
                            {fxOk && alloc.totalMarginPercent !== null && alloc.totalMarginPercent !== undefined
                              ? ` (${alloc.totalMarginPercent.toFixed(1)}%)`
                              : ''}
                          </strong>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Supplier Booking Orders Panel (Internal Operations / Admin / Finance ONLY — strictly hidden from external agents) */}
      {isInternal && bookingOrderPerms.canView && (
        <div id="supplier-booking-orders-panel" className="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-[#008f77]" />
              <div>
                <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                  Supplier Booking Orders ({bookingOrders.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Versioned supplier dispatch orders showing Nett Supplier Costs &amp; operational specifications only.
                </p>
              </div>
            </div>
            {bookingOrderPerms.canCreate && (
              <button
                type="button"
                id="btn-new-booking-order-panel"
                onClick={() => {
                  const defaultIds =
                    selectedItemIds.length > 0
                      ? selectedItemIds
                      : items.filter(it => !it.isCancelled && it.operationalStatus !== 'Cancelled').map(it => it.id);
                  setEditingBookingOrder(null);
                  setBookingOrderInitialTab('EDIT');
                  setBookingOrderPrefillIds(defaultIds);
                  setIsCreateBookingOrderOpen(true);
                }}
                disabled={items.length === 0}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-black flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                <span>New Booking Order</span>
              </button>
            )}
          </div>

          {bookingOrders.length === 0 ? (
            <div className="p-4 rounded-2xl bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                No Supplier Booking Orders created yet. Select Service Items below or click &ldquo;New Booking Order&rdquo; to generate one.
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {bookingOrders.map(order => {
                const statusBadgeStyle =
                  order.status === 'CONFIRMED'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : order.status === 'SENT_TO_SUPPLIER' || order.status === 'AWAITING_CONFIRMATION'
                    ? 'bg-teal-50 text-teal-800 border-teal-200'
                    : order.status === 'AMENDMENT_REQUIRED'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : order.status === 'CANCELLED' || order.status === 'SUPERSEDED'
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : 'bg-slate-100 text-slate-700 border-slate-200';
                const totalNetLabel = order.isPendingSupplierCost
                  ? 'Pending Supplier Cost'
                  : order.useConsolidatedPrice && order.consolidatedNettPrice !== undefined
                  ? formatOrderMoney(order.consolidatedNettPrice, order.currency)
                  : formatOrderMoney(order.totalNettPrice, order.currency);
                const lastSent =
                  [...(order.emailHistory || [])]
                    .reverse()
                    .find(e => e.status === 'SENT' || e.status === 'ACCEPTED_RELAY') || null;

                return (
                  <div
                    key={order.id}
                    className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] font-black px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-900">
                            {order.orderNumber}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-black">
                            v{order.version}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusBadgeStyle}`}>
                            {order.status.replace(/_/g, ' ')}
                          </span>
                          {order.allocationType === 'CONSOLIDATED' && (
                            <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 text-[10px] font-bold border border-teal-200">
                              Consolidated
                            </span>
                          )}
                        </div>
                        <div className="font-black text-slate-900 text-xs flex items-center gap-1.5 truncate">
                          <Building2 className="w-3.5 h-3.5 text-[#008f77] shrink-0" />
                          <span className="truncate">{order.supplierName || 'Supplier Pending Selection'}</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {order.items.length} Service Item{order.items.length === 1 ? '' : 's'} • Nett Cost:{' '}
                          <strong className="font-mono text-slate-800">{totalNetLabel}</strong>
                          {lastSent && (
                            <span className="text-emerald-700 font-bold">
                              {' '}
                              • Emailed ({lastSent.recipientEmail})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200/80">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBookingOrder(order);
                          setBookingOrderInitialTab('EDIT');
                          setBookingOrderPrefillIds(null);
                          setIsCreateBookingOrderOpen(true);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3 text-[#008f77]" />
                        <span>Edit / Preview</span>
                      </button>

                      {bookingOrderPerms.canDownloadDocuments && (
                        <>
                          <button
                            type="button"
                            disabled={orderQuickBusyId === order.id}
                            onClick={() => handleQuickDownloadOrderPdf(order)}
                            className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <Download className="w-3 h-3 text-[#008f77]" />
                            <span>PDF</span>
                          </button>
                          <button
                            type="button"
                            disabled={orderQuickBusyId === order.id}
                            onClick={() => handleQuickDownloadOrderExcel(order)}
                            className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <FileSpreadsheet className="w-3 h-3 text-[#008f77]" />
                            <span>Excel</span>
                          </button>
                        </>
                      )}

                      {bookingOrderPerms.canSendEmail && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBookingOrder(order);
                            setBookingOrderInitialTab('EMAIL');
                            setBookingOrderPrefillIds(null);
                            setIsCreateBookingOrderOpen(true);
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Mail className="w-3 h-3 text-[#008f77]" />
                          <span>Email</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setEditingBookingOrder(order);
                          setBookingOrderInitialTab('HISTORY');
                          setBookingOrderPrefillIds(null);
                          setIsCreateBookingOrderOpen(true);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-slate-400 text-slate-600 text-[11px] font-bold flex items-center gap-1 cursor-pointer ml-auto"
                      >
                        <History className="w-3 h-3" />
                        <span>v{order.version} History</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Main Authoritative Service Items Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <Layers className="w-10 h-10 text-slate-300 mx-auto" />
            <h4 className="text-sm font-bold text-slate-700">No Service Items Match Filter</h4>
            <p className="text-xs text-slate-400 max-w-sm mx-auto">
              Try adjusting your search keywords, category, supplier, destination, or date filters.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearAllFilters}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Reset All Filters
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Day-Wise Itinerary Sequence Bar */}
            <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white font-black text-[10px] uppercase tracking-wider">
                  Day-Wise Itinerary Order
                </span>
                <span className="text-slate-600 font-semibold">
                  {dayGroups.filter(g => !g.isUnassigned).length} Itinerary Day
                  {dayGroups.filter(g => !g.isUnassigned).length === 1 ? '' : 's'}
                  {dayGroups.some(g => g.isUnassigned) ? ' • Review section at bottom' : ''}
                </span>
                {canReorderItems && hasActiveFilters && (
                  <span className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                    Clear filters to use Move Up / Move Down
                  </span>
                )}
              </div>
              {dayGroups.length > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={expandAllDays}
                    className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold text-[10px] cursor-pointer"
                  >
                    Expand All Days
                  </button>
                  <button
                    type="button"
                    onClick={collapseAllDays}
                    className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-slate-600 font-bold text-[10px] cursor-pointer"
                  >
                    Collapse All Days
                  </button>
                </div>
              )}
            </div>

            {/* Unsaved Service Item Reorder / Day-Move Confirmation Bar */}
            {canReorderItems && (hasPendingArrangementChanges || arrangementConflictBanner) && (
              <div
                data-unsaved-arrangement-bar="true"
                className="px-4 py-3 bg-amber-50/95 border-b border-amber-300 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white text-[10px] font-black uppercase tracking-wider">
                      Unsaved Changes
                    </span>
                    <span className="text-xs font-black text-amber-950">
                      {pendingArrangementDiffs.length} service item arrangement change
                      {pendingArrangementDiffs.length === 1 ? '' : 's'} pending Firestore save
                    </span>
                  </div>
                  {arrangementConflictBanner ? (
                    <p className="text-[11px] font-bold text-rose-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{arrangementConflictBanner}</span>
                    </p>
                  ) : (
                    <p className="text-[11px] text-amber-900">
                      Supplier allocations, pricing, and confirmed service dates remain untouched. Save to persist and synchronise vouchers.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <input
                    type="text"
                    value={arrangementReason}
                    onChange={e => setArrangementReason(e.target.value)}
                    disabled={isSavingArrangement}
                    placeholder="Optional audit reason (e.g., Guest itinerary adjustment)"
                    className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-xs text-slate-800 w-56 sm:w-64 focus:outline-none focus:border-[#008f77]"
                  />
                  {arrangementConflictBanner && (
                    <button
                      type="button"
                      disabled={isSavingArrangement}
                      onClick={() => {
                        handleCancelArrangementChanges();
                        onRefresh();
                      }}
                      className="px-3 py-1.5 rounded-xl bg-white border border-rose-300 hover:bg-rose-50 text-rose-800 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Reload Latest</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isSavingArrangement}
                    onClick={handleCancelArrangementChanges}
                    className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Cancel Changes
                  </button>
                  <button
                    id="btn-save-service-item-arrangement"
                    type="button"
                    disabled={isSavingArrangement || !hasPendingArrangementChanges}
                    onClick={handleSaveArrangementChanges}
                    className="px-4 py-1.5 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-black shadow-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {isSavingArrangement ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>{isSavingArrangement ? 'Saving...' : 'Save Changes'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px] tracking-wider">
                    {canSelectRows && (
                      <th className="py-3.5 px-3 w-10 text-center">
                        <input
                          type="checkbox"
                          aria-label="Select all active items on current page"
                          checked={allEligibleOnPageSelected}
                          disabled={eligibleOnCurrentPage.length === 0}
                          onChange={toggleSelectAllOnPage}
                          className="rounded text-[#008f77] focus:ring-[#008f77] cursor-pointer disabled:opacity-40"
                        />
                      </th>
                    )}
                    <th className="py-3.5 px-4">Service &amp; Product</th>
                    <th className="py-3.5 px-4">Schedule &amp; Hub</th>
                    <th className="py-3.5 px-3 text-center">PAX</th>
                    {isInternal && <th className="py-3.5 px-4 text-right">Net Price (Internal)</th>}
                    <th className="py-3.5 px-4 text-right">Selling Price</th>
                    {isInternal && <th className="py-3.5 px-4 text-right">Margin</th>}
                    {isInternal && <th className="py-3.5 px-4">Allocated Supplier</th>}
                    <th className="py-3.5 px-3 text-center">Status</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dayGroups.map(group => {
                    const isDayCollapsed = Boolean(collapsedDayKeys[group.groupKey]);
                    const dayEligibleItems = group.items.filter(
                      it => !it.isCancelled && it.operationalStatus !== 'Cancelled'
                    );
                    const allDaySelected =
                      dayEligibleItems.length > 0 &&
                      dayEligibleItems.every(it => selectedItemIds.includes(it.id));
                    const totalColSpan = (canSelectRows ? 1 : 0) + (isInternal ? 9 : 5);

                    return (
                      <React.Fragment key={group.groupKey}>
                        {/* Collapsible Day Header Row (DAY 1, DAY 2, DAY 3... or Unassigned Review Section) */}
                        <tr
                          className={
                            group.isUnassigned
                              ? 'bg-amber-50/90 border-y border-amber-200'
                              : 'bg-teal-50/60 border-y border-teal-200/80'
                          }
                        >
                          {canSelectRows && (
                            <td className="py-2.5 px-3 text-center align-middle">
                              <input
                                type="checkbox"
                                aria-label={`Select all active items in ${group.label}`}
                                checked={allDaySelected}
                                disabled={dayEligibleItems.length === 0}
                                onChange={() => toggleSelectDayItems(group.items)}
                                className="rounded text-[#008f77] focus:ring-[#008f77] cursor-pointer disabled:opacity-40"
                              />
                            </td>
                          )}
                          <td colSpan={canSelectRows ? totalColSpan - 1 : totalColSpan} className="py-2.5 px-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => toggleDayCollapsed(group.groupKey)}
                                className="flex items-center gap-2.5 text-left cursor-pointer group"
                              >
                                <span
                                  className={`p-1 rounded-lg border transition-colors ${
                                    group.isUnassigned
                                      ? 'bg-amber-100 border-amber-300 text-amber-800'
                                      : 'bg-white border-teal-200 text-teal-800 group-hover:bg-teal-100'
                                  }`}
                                >
                                  {isDayCollapsed ? (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </span>
                                <span
                                  className={`px-2.5 py-0.5 rounded-md font-black text-[11px] uppercase tracking-wider ${
                                    group.isUnassigned
                                      ? 'bg-amber-700 text-white'
                                      : 'bg-slate-900 text-white'
                                  }`}
                                >
                                  {group.label}
                                </span>
                                {group.date && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700">
                                    <Calendar className="w-3 h-3 text-[#008f77]" />
                                    {group.date}
                                  </span>
                                )}
                                {(group.hubName || group.destinationName) && (
                                  <span className="text-[11px] font-semibold text-slate-600">
                                    • {[group.destinationName, group.hubName].filter(Boolean).join(' / ')}
                                  </span>
                                )}
                                {group.theme && (
                                  <span className="text-[11px] font-bold text-teal-800 bg-white/80 px-2 py-0.5 rounded border border-teal-200/80">
                                    {group.theme}
                                  </span>
                                )}
                              </button>
                              <div className="flex items-center gap-2 flex-wrap">
                                {!group.isUnassigned && canEditDayNarrative && (
                                  <button
                                    id={`btn-edit-day-narrative-${group.itineraryDayId || group.groupKey}`}
                                    type="button"
                                    onClick={() => handleOpenEditDayNarrative(group)}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white border border-teal-300 text-[#008972] hover:bg-[#00C6A6] hover:text-slate-950 hover:border-[#00C6A6] shadow-2xs transition-all cursor-pointer"
                                    title={`Edit Day-Wise Narrative & Overview for ${group.label}`}
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>Edit Narrative &amp; Overview</span>
                                  </button>
                                )}
                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-600 bg-white px-2 py-0.5 rounded-full border border-slate-200">
                                  {group.items.length} Service{group.items.length === 1 ? '' : 's'}
                                </span>
                                {group.isUnassigned && (
                                  <span className="text-[10px] font-bold text-amber-800">
                                    Assign itinerary day manually — never auto-guessed
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>

                        {/* Dedicated Day-Wise Narrative & Overview Row — rendered STRICTLY ONCE per itinerary day (never duplicated per service item) */}
                        {!isDayCollapsed && !group.isUnassigned && (group.narrativeOverviewHtml || group.narrativeOverview || canEditDayNarrative) && (
                          <tr
                            data-day-narrative-row={group.itineraryDayId || group.groupKey}
                            className="bg-gradient-to-r from-teal-50/40 via-white to-slate-50/40 border-b border-teal-100/90"
                          >
                            <td colSpan={totalColSpan} className="px-4 sm:px-5 py-3">
                              <div className="rounded-xl border border-teal-200/80 bg-white/95 px-4 py-3 shadow-2xs space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center flex-wrap gap-2">
                                    <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-[#008972]">
                                      <BookOpen className="w-3.5 h-3.5" />
                                      <span>
                                        {group.label} — Day-Wise Narrative &amp; Overview
                                      </span>
                                    </span>
                                    {group.isAdminNarrativeOverride && (
                                      <span className="px-2 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-[#008972] text-[10px] font-bold">
                                        Revised v{group.narrativeRevisionVersion || 2}
                                        {group.narrativeUpdatedByName ? ` • ${group.narrativeUpdatedByName}` : ''}
                                      </span>
                                    )}
                                  </div>
                                  {canEditDayNarrative && !group.narrativeOverviewHtml && !group.narrativeOverview && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditDayNarrative(group)}
                                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#008972] hover:text-teal-800 hover:underline cursor-pointer"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>Add Narrative &amp; Overview</span>
                                    </button>
                                  )}
                                </div>

                                {group.narrativeOverviewHtml || group.narrativeOverview ? (
                                  <RichTextRenderer
                                    content={group.narrativeOverviewHtml || group.narrativeOverview}
                                    className="text-xs text-slate-700 leading-relaxed"
                                  />
                                ) : (
                                  <p className="text-xs text-slate-400 italic">
                                    No Day-Wise Narrative &amp; Overview has been added for {group.label} yet.
                                  </p>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}

                        {!isDayCollapsed &&
                          group.items.map((item, withinDayIdx) => {
                            const isAllocated = Boolean(item.supplierId || item.supplierName);
                            const isItemCancelled = Boolean(item.isCancelled || item.operationalStatus === 'Cancelled');
                            const eligibility = isItemEligibleForNewConsolidatedAllocation(item, consolidatedAllocations);
                            const isSelected = selectedItemIds.includes(item.id);
                            const linkedOrders = bookingOrdersByItemId.get(item.id) || [];
                            const hasContent = Boolean(
                              item.resolvedDescription ||
                                item.resolvedNarrative ||
                                item.resolvedOverview
                            );
                            const isContentOpen = Boolean(expandedContentIds[item.id]);
                            const isTicketsOpen = Boolean(expandedTicketIds[item.id]);
                            const itemAllTickets = ticketsByServiceItemId.get(item.id) || [];
                            const itemActiveTicketsCount = itemAllTickets.filter(t => t.status === 'ACTIVE').length;
                            const itemTicketEligibility = evaluateServiceItemTicketEligibility(item);
                            const linkedConsolidated = item.consolidatedAllocationId
                              ? consolidatedAllocations.find(a => a.id === item.consolidatedAllocationId)
                              : undefined;
                            const fxView = itemFxViewMap.map.get(item.id);
                            const withinDayBadgeNum = withinDayIdx + 1;
                            const globalSeqNum = item.resolvedQuotationSequence;
                            const isFirstInDay = withinDayIdx === 0;
                            const isLastInDay = withinDayIdx === group.items.length - 1;
                            const hasPendingItemChange = pendingDiffItemIdSet.has(item.id);

                            return (
                              <React.Fragment key={item.id}>
                                <tr
                                  data-service-item-id={item.id}
                                  className={`hover:bg-slate-50/70 transition-colors ${
                                    hasPendingItemChange
                                      ? 'bg-amber-50/40'
                                      : isSelected
                                      ? 'bg-teal-50/40'
                                      : ''
                                  }`}
                                >
                                  {/* Multi-Select Checkbox */}
                                  {canSelectRows && (
                                    <td className="py-4 px-3 align-top text-center">
                                      <input
                                        type="checkbox"
                                        aria-label={`Select ${item.productName}`}
                                        checked={isSelected}
                                        disabled={isItemCancelled}
                                        title={
                                          isItemCancelled
                                            ? 'Cancelled service item cannot be selected'
                                            : eligibility.eligible
                                            ? 'Select for Supplier Booking Order or Consolidated Allocation'
                                            : 'Select for Supplier Booking Order (already in Consolidated Allocation)'
                                        }
                                        onChange={() => toggleSelectItem(item.id)}
                                        className="rounded text-[#008f77] focus:ring-[#008f77] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed mt-1"
                                      />
                                    </td>
                                  )}

                                  {/* Service, Day-Wise Sequence, Reordering/Move-to-Day Controls & Content Indicators */}
                                  <td className="py-4 px-4 align-top">
                                    <div className="space-y-1.5">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span
                                          className="px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono font-bold text-[9px]"
                                          title={
                                            globalSeqNum
                                              ? `Position #${withinDayBadgeNum} in ${group.label} (Original quotation #${globalSeqNum})`
                                              : `Position #${withinDayBadgeNum} in ${group.label}`
                                          }
                                        >
                                          #{withinDayBadgeNum}
                                        </span>
                                        {item.resolvedDayNumber !== undefined && (
                                          <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 font-black text-[9px] uppercase tracking-wide border border-teal-200">
                                            Day {item.resolvedDayNumber}
                                          </span>
                                        )}
                                        {canReorderItems && (
                                          <div
                                            className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5"
                                            role="group"
                                            aria-label={`Reorder controls for ${item.productName}`}
                                          >
                                            <button
                                              id={`btn-move-up-${item.id}`}
                                              type="button"
                                              disabled={isFirstInDay || isSavingArrangement || hasActiveFilters}
                                              onClick={() => handleMoveItemUp(item.id)}
                                              className="p-0.5 rounded text-slate-600 hover:bg-white hover:text-[#008f77] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                              title={
                                                hasActiveFilters
                                                  ? 'Clear filters to reorder items within day'
                                                  : isFirstInDay
                                                  ? 'Already first item in this day'
                                                  : 'Move Up within day'
                                              }
                                              aria-label={`Move ${item.productName} up`}
                                            >
                                              <ArrowUp className="w-3 h-3" />
                                            </button>
                                            <button
                                              id={`btn-move-down-${item.id}`}
                                              type="button"
                                              disabled={isLastInDay || isSavingArrangement || hasActiveFilters}
                                              onClick={() => handleMoveItemDown(item.id)}
                                              className="p-0.5 rounded text-slate-600 hover:bg-white hover:text-[#008f77] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                              title={
                                                hasActiveFilters
                                                  ? 'Clear filters to reorder items within day'
                                                  : isLastInDay
                                                  ? 'Already last item in this day'
                                                  : 'Move Down within day'
                                              }
                                              aria-label={`Move ${item.productName} down`}
                                            >
                                              <ArrowDown className="w-3 h-3" />
                                            </button>
                                          </div>
                                        )}
                                        {canReorderItems && availableItineraryDays.length > 0 && (
                                          <button
                                            id={`btn-move-day-${item.id}`}
                                            type="button"
                                            disabled={isSavingArrangement}
                                            onClick={() => handleOpenMoveDayModal(item)}
                                            className="px-1.5 py-0.5 rounded-md bg-white border border-slate-200 hover:border-[#008f77] hover:text-[#008f77] text-slate-700 font-bold text-[9px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 transition-colors"
                                            title="Move service item to another itinerary day"
                                          >
                                            <ArrowRightLeft className="w-2.5 h-2.5" />
                                            <span>Move to Day</span>
                                          </button>
                                        )}
                                        {hasPendingItemChange && (
                                          <span className="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 font-black text-[9px] border border-amber-300">
                                            Unsaved
                                          </span>
                                        )}
                                        <span
                                          className={`px-2 py-0.5 rounded-md font-semibold text-[10px] border ${
                                            item.categoryReviewRequired
                                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                                              : 'bg-slate-50 text-slate-700 border-slate-200'
                                          }`}
                                          title={item.categoryReviewRequired ? item.categoryReviewReason : `Product Management Category: ${item.resolvedCategoryLabel}`}
                                        >
                                          {item.resolvedCategoryLabel}
                                        </span>
                                        {item.dayDateConflictFlag && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-900 font-bold text-[9px] border border-amber-300 inline-flex items-center gap-0.5"
                                            title={item.dayDateConflictReason || 'Service date does not match assigned itinerary day date. Review manually.'}
                                          >
                                            <AlertTriangle className="w-2.5 h-2.5 text-amber-600" />
                                            Date Review
                                          </span>
                                        )}
                                        {item.operationalReviewRequired && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-800 font-bold text-[9px] border border-rose-300 inline-flex items-center gap-0.5"
                                            title={item.operationalReviewReason || 'Moved after supplier confirmation or dispatch. Operational review required.'}
                                          >
                                            <AlertTriangle className="w-2.5 h-2.5 text-rose-600" />
                                            Ops Review
                                          </span>
                                        )}
                                        {item.supplierEligibilityReviewRequired && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-800 font-bold text-[9px] border border-rose-300"
                                            title={item.supplierEligibilityReviewReason || 'Product category changed; review supplier eligibility'}
                                          >
                                            Supplier Eligibility Review
                                          </span>
                                        )}
                                        {item.categoryDriftDetected && item.liveProductCategory && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-800 font-bold text-[9px] border border-indigo-200"
                                            title={`Booking snapshot locked as "${item.resolvedCategoryLabel}". Product Management now uses "${item.liveProductCategory}".`}
                                          >
                                            CMS Now: {item.liveProductCategory}
                                          </span>
                                        )}
                                        {item.sequenceReviewRequired && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 font-bold text-[9px] border border-amber-300"
                                            title={item.sequenceReviewReason || 'Quotation sequence requires Admin review'}
                                          >
                                            Sequence Review
                                          </span>
                                        )}
                                        {item.narrativeReviewRequired && (
                                          <span
                                            className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 font-bold text-[9px] border border-amber-300"
                                            title={item.narrativeReviewReason || 'Itinerary day mapping requires Admin review'}
                                          >
                                            Day Mapping Review
                                          </span>
                                        )}
                                        {item.isManualServiceItem && (
                                          <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 font-bold text-[9px] border border-amber-200">
                                            Bespoke
                                          </span>
                                        )}
                                {linkedConsolidated && (
                                  <button
                                    type="button"
                                    onClick={() => setViewingConsolidatedAllocation(linkedConsolidated)}
                                    className="px-1.5 py-0.5 rounded-md bg-teal-50 text-teal-800 font-bold text-[9px] border border-teal-200 inline-flex items-center gap-0.5 hover:bg-teal-100 cursor-pointer"
                                    title={`Linked to Consolidated Allocation ${linkedConsolidated.id}`}
                                  >
                                    <Link2 className="w-2.5 h-2.5" />
                                    Consolidated
                                  </button>
                                )}
                                {isInternal &&
                                  bookingOrderPerms.canView &&
                                  linkedOrders.map(ord => (
                                    <button
                                      key={ord.id}
                                      type="button"
                                      onClick={() => {
                                        setEditingBookingOrder(ord);
                                        setBookingOrderInitialTab('EDIT');
                                        setBookingOrderPrefillIds(null);
                                        setIsCreateBookingOrderOpen(true);
                                      }}
                                      className="px-1.5 py-0.5 rounded-md bg-slate-900 text-white font-mono font-bold text-[9px] inline-flex items-center gap-1 hover:bg-slate-800 cursor-pointer"
                                      title={`Open Supplier Booking Order ${ord.orderNumber} v${ord.version}`}
                                    >
                                      <ClipboardList className="w-2.5 h-2.5" />
                                      <span>{ord.orderNumber} v{ord.version}</span>
                                    </button>
                                  ))}
                              </div>
                              <p className="font-bold text-slate-900 leading-snug">{item.productName}</p>
                              <p className="text-[11px] text-slate-400">
                                {[item.destination || item.destinationName, item.hub || item.city].filter(Boolean).join(' • ') || 'Destination Hub'}
                              </p>
                              <div className="flex items-center gap-3 flex-wrap pt-0.5">
                                {hasContent && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedContentIds(prev => ({ ...prev, [item.id]: !prev[item.id] }))
                                    }
                                    className="inline-flex items-center gap-1 text-[10px] font-bold text-[#008f77] hover:underline cursor-pointer"
                                  >
                                    {isContentOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                    <span>
                                      {[
                                        item.resolvedDescription ? 'Description' : null,
                                        item.resolvedNarrative ? 'Narrative' : null,
                                        item.resolvedOverview ? 'Overview' : null
                                      ]
                                        .filter(Boolean)
                                        .join(' • ')}
                                    </span>
                                  </button>
                                )}

                                {isInternal && ticketPerms.canView && (
                                  <button
                                    id={`btn-toggle-tickets-${item.id}`}
                                    type="button"
                                    onClick={() =>
                                      setExpandedTicketIds(prev => ({ ...prev, [item.id]: !prev[item.id] }))
                                    }
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer transition-colors ${
                                      isTicketsOpen
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : itemActiveTicketsCount > 0
                                        ? 'bg-teal-50 text-teal-800 border-teal-200 hover:bg-teal-100'
                                        : itemTicketEligibility.canUploadNew
                                        ? 'bg-white text-slate-700 border-slate-200 hover:border-[#008f77] hover:text-[#008f77]'
                                        : 'bg-slate-50 text-slate-500 border-slate-200 hover:text-slate-700'
                                    }`}
                                    title={
                                      itemTicketEligibility.canUploadNew
                                        ? 'Open Tickets & Attachments for this confirmed service item'
                                        : itemTicketEligibility.reason || 'View Tickets & Attachments'
                                    }
                                  >
                                    <Paperclip className="w-2.5 h-2.5" />
                                    <span>
                                      Tickets &amp; Attachments ({itemActiveTicketsCount})
                                    </span>
                                    {isTicketsOpen ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>

                          {/* Schedule */}
                          <td className="py-4 px-4 align-top whitespace-nowrap">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1 text-slate-800 font-bold">
                                <Calendar className="w-3.5 h-3.5 text-[#008f77]" />
                                <span>{item.resolvedServiceDate || item.serviceDate || item.travelDate || 'Date Pending'}</span>
                              </div>
                              {(item.resolvedTicketEntryTime || item.resolvedPickupTime || item.resolvedStartTime || item.serviceTime) && (
                                <div className="flex items-center gap-1 text-[11px] text-slate-500 font-mono">
                                  <Clock className="w-3 h-3" />
                                  <span>
                                    {item.resolvedTicketEntryTime || item.resolvedPickupTime || item.resolvedStartTime || item.serviceTime}
                                  </span>
                                </div>
                              )}
                              {item.duration && (
                                <span className="text-[10px] text-slate-400 block">{item.duration}</span>
                              )}
                            </div>
                          </td>

                          {/* PAX */}
                          <td className="py-4 px-3 align-top text-center font-mono font-bold text-slate-700">
                            {item.totalPax || (item.adults || 0) + (item.children || 0) || 1}
                          </td>

                          {/* Net Price (Internal Admin/Finance ONLY — Central FX Engine) */}
                          {isInternal && (
                            <td className="py-4 px-4 align-top text-right whitespace-nowrap font-mono">
                              <div className="space-y-0.5">
                                {item.resolvedHasNetPrice ? (
                                  fxView?.netFxError ? (
                                    <span className="text-[10px] font-sans font-bold text-amber-700" title={fxView.netFxError}>
                                      FX Rate Unavailable
                                    </span>
                                  ) : (
                                    <>
                                      <span className="font-bold text-slate-800">
                                        {formatCurrency(
                                          fxView?.netDisplayAmount ?? item.resolvedNetPrice,
                                          fxView?.netDisplayCurrency || item.supplierCurrency || item.currency || booking.currency
                                        )}
                                      </span>
                                      {fxView && fxView.netDisplayCurrency !== fxView.netOriginalCurrency && (
                                        <span className="text-[9px] text-slate-400 block">
                                          Orig: {formatCurrency(fxView.netOriginalAmount, fxView.netOriginalCurrency)}
                                          {Number.isFinite(fxView.netAppliedFxRate) ? ` @ ${fxView.netAppliedFxRate}` : ''}
                                        </span>
                                      )}
                                      {typeof item.allocatedCommercialPrice === 'number' && (
                                        <span className="text-[10px] font-bold text-teal-700 block">
                                          {fxView?.allocFxError
                                            ? 'Alloc: FX Unavailable'
                                            : `Alloc: ${formatCurrency(
                                                fxView?.allocDisplayAmount ?? item.allocatedCommercialPrice,
                                                activeTargetCurrency || fxView?.allocOriginalCurrency || item.supplierCurrency || booking.currency
                                              )}`}
                                        </span>
                                      )}
                                    </>
                                  )
                                ) : (
                                  <span className="text-[10px] text-amber-700 font-sans font-bold">
                                    Net Missing
                                  </span>
                                )}
                                {canManagePrices && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setQuickPriceItem(item);
                                      setNewQuickPrice(item.resolvedHasNetPrice ? String(item.resolvedNetPrice) : '');
                                      setQuickPriceReason('');
                                      setQuickForceReconfirm(false);
                                      setIsQuickPriceOpen(true);
                                    }}
                                    className="text-[10px] font-sans text-[#008f77] hover:underline font-bold cursor-pointer block ml-auto"
                                  >
                                    {item.resolvedHasNetPrice ? 'Update Net' : 'Set Net Price'}
                                  </button>
                                )}
                              </div>
                            </td>
                          )}

                          {/* Authoritative Selling Price (Central FX Engine) */}
                          <td className="py-4 px-4 align-top text-right whitespace-nowrap font-mono">
                            {fxView?.sellingFxError ? (
                              <span className="text-[10px] font-sans font-bold text-amber-700" title={fxView.sellingFxError}>
                                FX Rate Unavailable
                              </span>
                            ) : (
                              <>
                                <span className="font-bold text-slate-900">
                                  {formatCurrency(
                                    fxView?.sellingDisplayAmount ?? item.resolvedSellingPrice,
                                    fxView?.sellingDisplayCurrency || item.currency || booking.currency
                                  )}
                                </span>
                                {fxView && fxView.sellingDisplayCurrency !== fxView.sellingOriginalCurrency && (
                                  <span className="text-[9px] text-slate-400 block">
                                    Orig: {formatCurrency(fxView.sellingOriginalAmount, fxView.sellingOriginalCurrency)}
                                  </span>
                                )}
                              </>
                            )}
                            <span className="text-[10px] font-sans text-slate-400 block">Customer Selling</span>
                          </td>

                          {/* Margin Amount & Margin % (Internal Admin/Finance ONLY) */}
                          {isInternal && (
                            <td className="py-4 px-4 align-top text-right whitespace-nowrap font-mono">
                              {fxView?.hasFxError ? (
                                <span className="text-[10px] font-sans font-bold text-amber-700">FX Unavailable</span>
                              ) : (
                                <>
                                  <div
                                    className={`font-bold ${
                                      (fxView?.marginDisplayAmount ?? item.resolvedMarginAmount) >= 0
                                        ? 'text-emerald-700'
                                        : 'text-rose-600'
                                    }`}
                                  >
                                    {formatCurrency(
                                      fxView?.marginDisplayAmount ?? item.resolvedMarginAmount,
                                      fxView?.marginCurrency || item.currency || booking.currency
                                    )}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    {(fxView ? fxView.marginPercent : item.resolvedMarginPercent) !== null
                                      ? `${(fxView ? fxView.marginPercent! : item.resolvedMarginPercent!).toFixed(2)}%`
                                      : '—'}
                                  </div>
                                </>
                              )}
                            </td>
                          )}

                          {/* Allocated Supplier (Internal Only) */}
                          {isInternal && (
                            <td className="py-4 px-4 align-top">
                              <div className="space-y-1">
                                {isAllocated ? (
                                  <div>
                                    <span className="font-bold text-slate-900 flex items-center gap-1">
                                      <Building2 className="w-3.5 h-3.5 text-[#008f77] shrink-0" />
                                      <span className="truncate max-w-[140px]">{item.supplierName}</span>
                                    </span>
                                    {item.supplierConfirmationRef && (
                                      <span className="text-[10px] font-mono text-slate-500 block">
                                        Ref: {item.supplierConfirmationRef}
                                      </span>
                                    )}
                                    {linkedConsolidated ? (
                                      <button
                                        type="button"
                                        onClick={() => setViewingConsolidatedAllocation(linkedConsolidated)}
                                        className="text-[10px] text-[#008f77] hover:underline font-bold cursor-pointer mt-0.5 block"
                                      >
                                        Manage Consolidated
                                      </button>
                                    ) : (
                                      canAllocate && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setQuickAllocItem(item);
                                            setSelectedSupplierId(item.supplierId || '');
                                            setAllocStatus(resolveCanonicalAllocationStatus(item));
                                            setAllocConfirmationRef(item.supplierConfirmationRef || '');
                                            setAllocNotes(item.supplierNotes || '');
                                            setIsQuickAllocOpen(true);
                                          }}
                                          className="text-[10px] text-[#008f77] hover:underline font-bold cursor-pointer mt-0.5 block"
                                        >
                                          Manage Allocation
                                        </button>
                                      )
                                    )}
                                  </div>
                                ) : (
                                  <div>
                                    <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 text-[10px] font-bold border border-amber-200">
                                      Pending Allocation
                                    </span>
                                    {canAllocate && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setQuickAllocItem(item);
                                          setSelectedSupplierId('');
                                          setAllocStatus('Pending Allocation');
                                          setAllocConfirmationRef('');
                                          setAllocNotes('');
                                          setIsQuickAllocOpen(true);
                                        }}
                                        className="text-[10px] text-[#008f77] hover:underline font-bold cursor-pointer mt-0.5 block"
                                      >
                                        + Assign Individual
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </td>
                          )}

                          {/* Confirmation Status */}
                          <td className="py-4 px-3 align-top text-center whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-block ${
                                item.supplierConfirmationStatus === 'Confirmed'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                  : item.supplierConfirmationStatus === 'Supplier Reconfirmation Required' ||
                                    item.resolvedCanonicalAllocationStatus === 'Amendment Required'
                                  ? 'bg-rose-50 text-rose-800 border-rose-300'
                                  : 'bg-amber-50 text-amber-800 border-amber-300'
                              }`}
                            >
                              {item.supplierConfirmationStatus || 'Pending'}
                            </span>
                          </td>

                          {/* Row Action Buttons */}
                          <td className="py-4 px-4 align-top text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                id={`btn-config-item-${item.id}`}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfiguringItem(item);
                                }}
                                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-teal-700 hover:text-teal-900 cursor-pointer"
                                title="Launch Dedicated Category Configurator"
                              >
                                <Sliders className="w-3.5 h-3.5" />
                              </button>

                              <button
                                id={`btn-edit-item-${item.id}`}
                                type="button"
                                onClick={() => setEditingItem(item)}
                                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer"
                                title="Edit Service Item, Content, Supplier & Pricing"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  const res = db.generateActivityVoucher(booking.id, item.id, currentUser);
                                  if (res.success && res.voucher) {
                                    setSelectedVoucherForPreview(res.voucher);
                                    onRefresh();
                                  } else {
                                    setFeedbackBanner({
                                      type: 'error',
                                      message: res.error || 'Failed to generate activity voucher. Ensure item is confirmed.'
                                    });
                                  }
                                }}
                                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-[#008972] cursor-pointer"
                                title="Generate / View Activity-Level Voucher"
                              >
                                <FileText className="w-3.5 h-3.5" />
                              </button>

                              {isInternal && (
                                <button
                                  type="button"
                                  onClick={() => setDeletingItem(item)}
                                  className="p-1.5 rounded-lg border border-rose-200 hover:bg-rose-50 text-rose-600 cursor-pointer"
                                  title="Delete Service Item"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Expandable Product Content Row (Item-Specific Description, Narrative, Overview — Day-Wise Narrative is displayed once at the Day Header level above) */}
                        {isContentOpen && hasContent && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={isInternal ? 10 : 6} className="px-5 py-3.5 space-y-3">
                              {(item.resolvedDescription || item.resolvedNarrative || item.resolvedOverview) && (
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
                                  {item.resolvedDescription && (
                                    <div className="p-3 rounded-xl bg-white border border-slate-200">
                                      <div className="text-[9px] font-black uppercase tracking-wider text-[#008f77] mb-1">
                                        Service Description
                                      </div>
                                      <div className="text-slate-700 leading-relaxed whitespace-pre-line">
                                        {item.resolvedDescription}
                                      </div>
                                    </div>
                                  )}
                                  {item.resolvedNarrative && (
                                    <div className="p-3 rounded-xl bg-white border border-slate-200">
                                      <div className="text-[9px] font-black uppercase tracking-wider text-[#008f77] mb-1">
                                        Itinerary Narrative
                                      </div>
                                      <div className="text-slate-700 leading-relaxed whitespace-pre-line">
                                        {item.resolvedNarrative}
                                      </div>
                                    </div>
                                  )}
                                  {item.resolvedOverview && (
                                    <div className="p-3 rounded-xl bg-white border border-slate-200">
                                      <div className="text-[9px] font-black uppercase tracking-wider text-[#008f77] mb-1">
                                        Operational Overview
                                      </div>
                                      <div className="text-slate-700 leading-relaxed whitespace-pre-line">
                                        {item.resolvedOverview}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}

                        {/* Expandable Per-Service-Item Tickets & Attachments Row (Strictly Internal Only) */}
                        {isInternal && ticketPerms.canView && isTicketsOpen && (
                          <tr className="bg-slate-50/50">
                            <td colSpan={totalColSpan} className="px-4 py-3">
                              <ServiceItemTicketsPanel
                                booking={booking}
                                serviceItem={item}
                                currentUser={currentUser}
                                tickets={itemAllTickets}
                                isLoadingTickets={isLoadingTickets}
                                onTicketUpserted={handleTicketUpserted}
                                onTicketsRefreshRequested={handleTicketsRefreshRequested}
                              />
                            </td>
                          </tr>
                        )}
                              </React.Fragment>
                            );
                          })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="text-slate-500">
                Showing{' '}
                <strong className="text-slate-800">
                  {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filteredItems.length)}
                </strong>{' '}
                of <strong className="text-slate-800">{filteredItems.length}</strong> Service Item(s) across{' '}
                <strong className="text-slate-800">{dayGroups.length}</strong> Day Section(s)
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label="Items per page"
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-700"
                >
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page (All Days)</option>
                  <option value={250}>250 / page</option>
                </select>

                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-bold text-slate-700 px-1">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ========================================================================= */}
      {/* MODALS */}
      {/* ========================================================================= */}

      {/* CONSOLIDATED SUPPLIER ALLOCATION: CREATE MODE */}
      {isConsolidatedCreateOpen && (
        <ConsolidatedSupplierAllocationModal
          isOpen={isConsolidatedCreateOpen}
          mode="CREATE"
          booking={booking}
          selectedItemIds={orderedSelectedItemIds}
          initialCurrency={activeTargetCurrency || undefined}
          currentUser={currentUser}
          onRemoveSelectedItem={(itemId) => {
            setSelectedItemIds(prev => {
              const next = prev.filter(id => id !== itemId);
              if (next.length === 0) setIsConsolidatedCreateOpen(false);
              return next;
            });
          }}
          onClose={() => setIsConsolidatedCreateOpen(false)}
          onSuccess={() => {
            setSelectedItemIds([]);
            setFeedbackBanner({
              type: 'success',
              message: 'Consolidated Supplier Allocation created and linked across selected Service Items.'
            });
            onRefresh();
          }}
        />
      )}

      {/* CONSOLIDATED SUPPLIER ALLOCATION: DETAIL / MANAGE MODE */}
      {viewingConsolidatedAllocation && (
        <ConsolidatedSupplierAllocationModal
          isOpen={Boolean(viewingConsolidatedAllocation)}
          mode="DETAIL"
          booking={booking}
          existingAllocation={viewingConsolidatedAllocation}
          currentUser={currentUser}
          onClose={() => setViewingConsolidatedAllocation(null)}
          onGenerateBookingOrder={
            bookingOrderPerms.canCreate
              ? (alloc) => {
                  const itemIds =
                    alloc.serviceItemIds || (alloc.serviceItemId ? [alloc.serviceItemId] : []);
                  setEditingBookingOrder(null);
                  setBookingOrderInitialTab('EDIT');
                  setBookingOrderPrefillIds(itemIds);
                  setIsCreateBookingOrderOpen(true);
                }
              : undefined
          }
          onSuccess={() => {
            setFeedbackBanner({
              type: 'success',
              message: 'Consolidated Supplier Allocation updated and synchronised.'
            });
            onRefresh();
          }}
        />
      )}

      {/* SUPPLIER BOOKING ORDER MODAL (CREATE / EDIT / PREVIEW / VERSION HISTORY / EMAIL) */}
      {isInternal && (isCreateBookingOrderOpen || Boolean(editingBookingOrder)) && (
        <BookingOrderModal
          isOpen={isCreateBookingOrderOpen || Boolean(editingBookingOrder)}
          booking={booking}
          existingOrder={editingBookingOrder}
          selectedItemIds={bookingOrderPrefillIds ?? orderedSelectedItemIds}
          initialCurrency={!editingBookingOrder ? (activeTargetCurrency || undefined) : undefined}
          currentUser={currentUser}
          initialTab={bookingOrderInitialTab}
          onClose={() => {
            setIsCreateBookingOrderOpen(false);
            setEditingBookingOrder(null);
            setBookingOrderPrefillIds(null);
          }}
          onSaved={(savedOrder) => {
            setEditingBookingOrder(savedOrder);
            setBookingOrders(db.getBookingOrdersForBooking(booking.id, currentUser));
            setSelectedItemIds([]);
            setFeedbackBanner({
              type: 'success',
              message: `Supplier Booking Order ${savedOrder.orderNumber} (v${savedOrder.version}) saved.`
            });
            onRefresh();
          }}
        />
      )}

      {/* 0. DEDICATED CATEGORY CONFIGURATOR ROUTER */}
      {configuringItem && configuringTarget && (
        <GlobalConfiguratorRouter
          isOpen={true}
          itemOrProduct={configuringTarget.itemOrProduct}
          portalOrigin="ADMIN_CMS"
          initialTravelDate={configuringTarget.initialTravelDate}
          initialDayNumber={configuringItem.resolvedDayNumber ?? configuringItem.dayNumber}
          initialServiceTime={configuringTarget.initialServiceTime}
          initialAdults={configuringTarget.initialAdults}
          initialChildren={configuringTarget.initialChildren}
          initialInfants={configuringTarget.initialInfants}
          initialNotes={configuringTarget.initialNotes}
          onClose={() => setConfiguringItem(null)}
          onFallbackEdit={() => {
            const target = configuringItem;
            setConfiguringItem(null);
            if (target) setEditingItem(target);
          }}
          fallbackActionLabel="Edit Service Item & Assign Category"
          onSuccess={(configuredResult, details) => {
            const targetItem = configuringItem;
            setConfiguringItem(null);
            if (targetItem) {
              const updates = extractBookingItemUpdatesFromConfiguratorResult(
                targetItem,
                configuredResult,
                details
              );
              const res = db.updateServiceItem(booking.id, targetItem.id, updates, currentUser);
              if (res.success) {
                setFeedbackBanner({
                  type: 'success',
                  message: `Updated "${targetItem.productName}" configuration.`
                });
              } else if (res.error) {
                setFeedbackBanner({
                  type: 'error',
                  message: res.error
                });
              }
            }
            onRefresh();
          }}
        />
      )}

      {/* 1. COMPREHENSIVE EDIT SERVICE ITEM MODAL */}
      {editingItem && (
        <EditServiceItemModal
          booking={booking}
          item={editingItem}
          currentUser={currentUser}
          isOpen={Boolean(editingItem)}
          onClose={() => setEditingItem(null)}
          onSuccess={onRefresh}
        />
      )}

      {/* 2. ADD SERVICE ITEM MODAL */}
      {isAddModalOpen && (
        <AddServiceItemModal
          booking={booking}
          currentUser={currentUser}
          isOpen={isAddModalOpen}
          onClose={() => setIsAddModalOpen(false)}
          onSuccess={onRefresh}
        />
      )}

      {/* 3. VOUCHER DOCUMENT PREVIEW MODAL */}
      {selectedVoucherForPreview && (
        <VoucherPreviewModal
          voucher={selectedVoucherForPreview}
          booking={booking}
          isOutdated={selectedVoucherForPreview.isOutdated}
          onClose={() => setSelectedVoucherForPreview(null)}
        />
      )}

      {/* 4. INDIVIDUAL SYNCHRONISED SUPPLIER ALLOCATION MODAL */}
      {isQuickAllocOpen && quickAllocItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl space-y-4 my-8 max-h-[92vh] overflow-y-auto border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[#008f77]" />
                  Synchronised Supplier Allocation
                </h3>
                <p className="text-[11px] text-slate-500">
                  Bound directly to authoritative Service Item <span className="font-mono font-bold">{quickAllocItem.id}</span> • Booking #{booking.bookingReference}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsQuickAllocOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] text-[#008972] font-black uppercase tracking-wider block">
                    Authoritative Service Specification (Live Synced)
                  </span>
                  <div className="font-black text-slate-900 text-sm mt-0.5">{quickAllocItem.productName}</div>
                  <div className="text-[11px] text-slate-500">
                    {quickAllocItem.resolvedCategoryLabel} • {[quickAllocItem.destination, quickAllocItem.hub].filter(Boolean).join(' • ')}
                  </div>
                </div>
              </div>

              {(quickAllocItem.resolvedDescription || quickAllocItem.resolvedNarrative || quickAllocItem.resolvedOverview) && (
                <div className="p-2.5 rounded-xl bg-white border border-slate-200/80 text-[11px] text-slate-700 leading-relaxed whitespace-pre-line">
                  {quickAllocItem.resolvedDescription || quickAllocItem.resolvedNarrative || quickAllocItem.resolvedOverview}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                <div className="p-2 rounded-xl bg-white border border-slate-200/80">
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Service Date</span>
                  <strong className="text-slate-900">{quickAllocItem.resolvedServiceDate || 'Pending Date'}</strong>
                </div>
                <div className="p-2 rounded-xl bg-white border border-slate-200/80">
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">
                    {quickAllocItem.isTicketedActivity ? 'Ticket Entry Time' : quickAllocItem.isTransportService ? 'Pickup Time' : 'Service Time'}
                  </span>
                  <strong className="text-slate-900">
                    {quickAllocItem.resolvedTicketEntryTime || quickAllocItem.resolvedPickupTime || quickAllocItem.resolvedStartTime || 'Not Set'}
                  </strong>
                </div>
                <div className="p-2 rounded-xl bg-white border border-slate-200/80">
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Passengers</span>
                  <strong className="text-slate-900">{quickAllocItem.resolvedPassengerBreakdown}</strong>
                </div>
              </div>
            </div>

            <form onSubmit={handleQuickAllocateSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Master Supplier Partner</label>
                  <select
                    value={selectedSupplierId}
                    onChange={e => {
                      setSelectedSupplierId(e.target.value);
                      if (e.target.value && allocStatus === 'Pending Allocation') {
                        setAllocStatus('Supplier Selected');
                      } else if (!e.target.value) {
                        setAllocStatus('Pending Allocation');
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 focus:outline-none focus:border-[#008f77] mt-1"
                  >
                    <option value="">-- Unallocated / Remove Supplier --</option>
                    {masterSuppliers.map(sup => (
                      <option key={sup.id} value={sup.id}>
                        {sup.name} ({sup.categories?.[0] || 'Partner'} • {sup.city || sup.destination || 'Global'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Allocation Status</label>
                  <select
                    value={allocStatus}
                    onChange={e => setAllocStatus(e.target.value as CanonicalAllocationStatus)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 focus:outline-none focus:border-[#008f77] mt-1"
                  >
                    {CANONICAL_ALLOCATION_STATUSES.map(st => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Supplier Confirmation Reference</label>
                <input
                  type="text"
                  value={allocConfirmationRef}
                  onChange={e => setAllocConfirmationRef(e.target.value)}
                  placeholder="e.g., SUP-CONF-2026-8841"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono font-bold text-[#008972] focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Dispatch / Supplier Notes</label>
                <textarea
                  rows={2}
                  value={allocNotes}
                  onChange={e => setAllocNotes(e.target.value)}
                  placeholder="Special instructions for driver, guide, or supplier reservations desk..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsQuickAllocOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold cursor-pointer"
                >
                  Save Synchronised Allocation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5. QUICK INTERNAL NET / SUPPLIER PRICE MODAL */}
      {isQuickPriceOpen && quickPriceItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-[#008f77]" />
                Update Internal Net / Supplier Cost
              </h3>
              <button
                type="button"
                onClick={() => setIsQuickPriceOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-100 text-xs space-y-1">
              <span className="text-[10px] text-slate-400 font-bold uppercase block">Service</span>
              <span className="font-bold text-slate-900 block">{quickPriceItem.productName}</span>
              <div className="flex items-center justify-between text-slate-600 pt-1">
                <span>Selling Price: <strong>{formatCurrency(quickPriceItem.resolvedSellingPrice, booking.currency)}</strong></span>
                <span>Current Net: <strong>{formatCurrency(quickPriceItem.resolvedNetPrice, booking.currency)}</strong></span>
              </div>
            </div>

            <form onSubmit={handleQuickPriceSubmit} className="space-y-4">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Internal Net / Supplier Cost *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={newQuickPrice}
                  onChange={e => setNewQuickPrice(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono font-bold focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500">Reason for Net Cost Adjustment *</label>
                <input
                  type="text"
                  required
                  value={quickPriceReason}
                  onChange={e => setQuickPriceReason(e.target.value)}
                  placeholder="e.g. Contract tariff update, negotiated supplier rate..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-[#008f77] mt-1"
                />
              </div>

              {quickPriceItem.supplierConfirmationStatus === 'Confirmed' && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs space-y-2">
                  <div className="flex items-center gap-1.5 text-rose-800 font-bold">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>Cost change on confirmed service</span>
                  </div>
                  <p className="text-rose-700 text-[11px]">
                    Updating supplier cost on a confirmed service will trigger reconfirmation tracking.
                  </p>
                  <label className="flex items-center gap-2 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={quickForceReconfirm}
                      onChange={e => setQuickForceReconfirm(e.target.checked)}
                      className="rounded text-[#008f77] focus:ring-[#008f77]"
                    />
                    <span className="text-[11px] font-bold text-rose-900">
                      I authorize reconfirmation workflow
                    </span>
                  </label>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsQuickPriceOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={quickPriceItem.supplierConfirmationStatus === 'Confirmed' && !quickForceReconfirm}
                  className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  Save Net Price
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. DELETE CONFIRMATION MODAL */}
      {deletingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl space-y-4">
            <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-5 h-5" />
            </div>
            <div className="text-center space-y-1">
              <h4 className="text-sm font-black text-slate-900">Remove Service Item?</h4>
              <p className="text-xs text-slate-500">
                Are you sure you want to remove <strong>"{deletingItem.productName}"</strong> from this booking?
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingItem(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Keep Item
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Yes, Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. MOVE SERVICE ITEM TO ANOTHER ITINERARY DAY MODAL */}
      {moveDayItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="move-day-modal-title"
        >
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-4 my-8 border border-slate-200">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3
                  id="move-day-modal-title"
                  className="text-sm font-black text-slate-900 flex items-center gap-2"
                >
                  <ArrowRightLeft className="w-4 h-4 text-[#008f77]" />
                  <span>Move Service Item to Another Itinerary Day</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Reassign <strong className="text-slate-800">{moveDayItem.productName}</strong> while preserving its Service Item ID, supplier allocation, and commercial pricing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoveDayItem(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Close Move to Day dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase text-slate-400">Current Assignment</span>
                <span className="font-mono text-[10px] text-slate-500">{moveDayItem.id}</span>
              </div>
              <div className="font-bold text-slate-900">
                {moveDayItem.resolvedDayNumber
                  ? `Day ${moveDayItem.resolvedDayNumber}${moveDayItem.resolvedDayTheme ? ` – ${moveDayItem.resolvedDayTheme}` : ''}`
                  : 'Unassigned Day'}
                {moveDayItem.resolvedServiceDate ? ` • Service Date: ${moveDayItem.resolvedServiceDate}` : ''}
              </div>
              {moveDayItem.supplierName && (
                <div className="text-[11px] text-slate-600">
                  Supplier: <strong>{moveDayItem.supplierName}</strong> ({moveDayItem.supplierConfirmationStatus || 'Pending'})
                </div>
              )}
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label
                  htmlFor="select-move-target-day"
                  className="text-[10px] font-bold uppercase text-slate-500 block mb-1"
                >
                  Target Itinerary Day *
                </label>
                <select
                  id="select-move-target-day"
                  value={moveTargetDayId}
                  onChange={e => {
                    setMoveTargetDayId(e.target.value);
                    setMoveTargetPosition('END');
                    setMoveWarningAcknowledged(false);
                  }}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#008f77]"
                >
                  {availableItineraryDays.map(day => {
                    const isCurrent =
                      day.itineraryDayId === (moveDayItem.resolvedItineraryDayId || moveDayItem.itineraryDayId || moveDayItem.dayId);
                    return (
                      <option key={day.itineraryDayId} value={day.itineraryDayId}>
                        {formatItineraryDayOptionLabel(day, { includeDate: true })}
                        {isCurrent ? ' (Current Day)' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-move-target-position"
                  className="text-[10px] font-bold uppercase text-slate-500 block mb-1"
                >
                  Position in Target Day
                </label>
                <select
                  id="select-move-target-position"
                  value={moveTargetPosition}
                  onChange={e => setMoveTargetPosition(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 focus:outline-none focus:border-[#008f77]"
                >
                  <option value="END">End of Day (Position #{targetDayItemCount + 1})</option>
                  {Array.from({ length: targetDayItemCount }, (_, i) => i + 1).map(pos => (
                    <option key={pos} value={String(pos)}>
                      Insert at Position #{pos}
                    </option>
                  ))}
                </select>
              </div>

              {/* Operational Warnings (Non-Destructive) */}
              {moveDayWarnings.length > 0 && (
                <div className="space-y-2">
                  {moveDayWarnings.map((warn, idx) => (
                    <div
                      key={`${warn.code}-${idx}`}
                      className={`p-3 rounded-2xl border text-[11px] flex items-start gap-2 ${
                        warn.severity === 'warning'
                          ? 'bg-amber-50 border-amber-300 text-amber-950'
                          : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      {warn.severity === 'warning' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                      )}
                      <div>
                        <strong className="block">{warn.title}</strong>
                        <p className="mt-0.5 leading-relaxed">{warn.message}</p>
                      </div>
                    </div>
                  ))}

                  {moveHasOperationalWarning && (
                    <label className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={moveWarningAcknowledged}
                        onChange={e => setMoveWarningAcknowledged(e.target.checked)}
                        className="rounded text-[#008f77] focus:ring-[#008f77] mt-0.5"
                      />
                      <span className="text-[11px] font-bold text-amber-950">
                        I understand that saved service dates, timings, supplier confirmation status, and pricing will NOT be modified automatically, and this item will be flagged for operational review.
                      </span>
                    </label>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setMoveDayItem(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                id="btn-confirm-move-day"
                type="button"
                disabled={
                  !selectedMoveTargetDay ||
                  selectedMoveTargetDay.itineraryDayId ===
                    (moveDayItem.resolvedItineraryDayId || moveDayItem.itineraryDayId || moveDayItem.dayId) ||
                  (moveHasOperationalWarning && !moveWarningAcknowledged)
                }
                onClick={handleConfirmMoveToDay}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-40 text-white text-xs font-black cursor-pointer flex items-center gap-1.5"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>Confirm Move</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Day-Wise Narrative & Overview Rich-Text Editor Modal (Admin / Authorized Internal Staff Only) */}
      {editingNarrativeDay && canEditDayNarrative && (
        <EditDayNarrativeModal
          booking={booking}
          day={editingNarrativeDay}
          currentUser={currentUser}
          onClose={() => setEditingNarrativeDay(null)}
          onSaved={res => {
            setEditingNarrativeDay(null);
            const docsNoticeParts: string[] = [];
            if (res.affectedVoucherIds.length > 0) {
              docsNoticeParts.push(`${res.affectedVoucherIds.length} issued voucher(s) flagged for revision`);
            }
            if (res.affectedBookingOrderIds.length > 0) {
              docsNoticeParts.push(`${res.affectedBookingOrderIds.length} active Booking Order(s) flagged for revision`);
            }
            setFeedbackBanner({
              type: 'success',
              message: `Day ${String(res.dayNumber).padStart(2, '0')} Narrative & Overview saved (v${res.revisionVersion}).${
                docsNoticeParts.length > 0
                  ? ` Historical snapshots preserved; ${docsNoticeParts.join(' and ')}.`
                  : ''
              }`
            });
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
