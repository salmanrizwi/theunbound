import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { Quotation, QuoteStatus, TravelLead, CalendarTask } from '../../types';
import { AppDatabase } from '../../services/db';
import { useAuth } from '../../context/AuthContext';
import { useDisplayCurrency } from '../../context/DisplayCurrencyContext';
import { formatCurrency } from '../../services/pricingEngine';
import { getLeadStatusLabel } from '../../services/crmOperationsEngine';
import { googleCalendarAutomation } from '../../services/googleCalendarAutomationService';
import { canUserViewInternalCostBreakdown } from '../../services/permissionEngine';
import {
  DEFAULT_QUOTATION_MASTER_FILTER_STATE,
  EDITABLE_QUOTATION_STATUS_OPTIONS,
  QUOTATION_STATUS_FILTER_OPTIONS,
  QuotationMasterFilterState,
  QuotationMasterPageResponse,
  QuotationMasterSortField,
  QuotationMasterSummary,
  bulkUpdateQuotationStatus,
  fetchFullQuotationOnDemand,
  fetchQuotationMasterPage,
  getQuotationStatusDisplay,
  loadPersistedQuotationMasterState,
  savePersistedQuotationMasterState
} from '../../services/quotationMasterService';
import {
  Search,
  SlidersHorizontal,
  RefreshCw,
  Plus,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  History,
  MoreHorizontal,
  Eye,
  Download,
  ExternalLink,
  Link2,
  MessageCircle,
  Briefcase,
  Trash2,
  X,
  CheckCircle2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Lock
} from 'lucide-react';
import { RecordReminderIndicator } from '../ActionCenter/RecordReminderIndicator';

const ShareWhatsAppModal = React.lazy(() =>
  import('../B2BAgentPortal/ShareWhatsAppModal').then((m) => ({ default: m.ShareWhatsAppModal }))
);
const QuotationVersionHistoryModal = React.lazy(() =>
  import('../Quotations/QuotationVersionHistoryModal').then((m) => ({
    default: m.QuotationVersionHistoryModal
  }))
);

export interface QuoteMasterManagerProps {
  initialQuoteId?: string | null;
  onLoadQuote?: (quote: Quotation) => void;
  onNavigateToLeads?: (leadId?: string) => void;
  onNavigateToBuilder?: (
    quoteId?: string,
    options?: {
      version?: number;
      mode?: 'inspect' | 'edit' | 'readonly' | 'restore';
      leadId?: string;
    }
  ) => void;
  onOpenActionCenter?: (task: CalendarTask) => void;
}

// =========================================================================
// COMPACT DATE & PASSENGER FORMATTERS
// =========================================================================

function formatCompactDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatDateTimeCompact(iso?: string): { date: string; time: string } {
  if (!iso) return { date: '—', time: '' };
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return { date: '—', time: '' };
  const d = new Date(ts);
  return {
    date: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
    time: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  };
}

function formatTravelDateRange(start?: string, end?: string): string {
  if (!start && !end) return 'Dates flexible';
  const s = start ? formatCompactDate(start) : '';
  const e = end ? formatCompactDate(end) : '';
  if (s && e) return `${s} – ${e}`;
  return s || e || 'Dates flexible';
}

function formatPassengersSummary(q: QuotationMasterSummary): string {
  const parts: string[] = [];
  if (q.adultsCount > 0) parts.push(`${q.adultsCount}A`);
  if (q.childrenCount > 0) parts.push(`${q.childrenCount}C`);
  if (q.infantsCount > 0) parts.push(`${q.infantsCount}I`);
  if (parts.length > 0) return parts.join(' · ');
  if (q.totalPax > 0) return `${q.totalPax} Pax`;
  return '—';
}

function countActiveFilters(state: QuotationMasterFilterState): number {
  let count = 0;
  if (state.status !== 'ALL') count += 1;
  if (state.agency !== 'ALL') count += 1;
  if (state.destination !== 'ALL') count += 1;
  if (state.accountManagerId !== 'ALL') count += 1;
  if (state.bookingConversion !== 'ALL') count += 1;
  if (state.leadLink !== 'ALL') count += 1;
  if (state.createdFrom || state.createdTo) count += 1;
  if (state.updatedFrom || state.updatedTo) count += 1;
  return count;
}

export const QuoteMasterManager: React.FC<QuoteMasterManagerProps> = ({
  initialQuoteId,
  onLoadQuote,
  onNavigateToLeads,
  onNavigateToBuilder,
  onOpenActionCenter
}) => {
  const db = AppDatabase.getInstance();
  const { user, role } = useAuth();
  const { displayCurrency, fxVersion, convertForDisplay, aggregateForDisplay } = useDisplayCurrency();

  const userStorageKey = user?.firebaseUid || user?.id || 'anon';
  const isB2BAgent = role === 'B2B_AGENT';
  const isAdminOrStaff =
    role === 'ADMIN' || role === 'SUPER_ADMIN' || role === 'TEAM_MEMBER' || role === 'DMC_STAFF';
  const canViewInternalCosts = useMemo(() => canUserViewInternalCostBreakdown(user), [user]);

  // Persistent filter, sort, and pagination state (restored when returning from an opened quote)
  const [filterState, setFilterState] = useState<QuotationMasterFilterState>(() =>
    loadPersistedQuotationMasterState(userStorageKey)
  );
  const [searchInput, setSearchInput] = useState<string>(() => filterState.search);
  const [showFiltersPanel, setShowFiltersPanel] = useState<boolean>(false);

  // Server-paginated response state (summaries only — full quote fetched strictly on demand)
  const [pageData, setPageData] = useState<QuotationMasterPageResponse>({
    items: [],
    total: 0,
    page: filterState.page,
    pageSize: filterState.pageSize,
    totalPages: 1,
    filterOptions: { agencies: [], destinations: [], accountManagers: [], statuses: [] },
    summaryMetrics: { totalCount: 0, linkedToLeadCount: 0, convertedToBookingCount: 0 },
    canViewInternalCosts,
    source: 'LOCAL_FALLBACK'
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Leads lookup (loaded for explicit Lead Linking modal)
  const [allLeads, setAllLeads] = useState<TravelLead[]>(() => db.getLeadsAuthorized(user));

  // Highlighted row only (NEVER triggers automatic quote opening)
  const [highlightedQuoteId, setHighlightedQuoteId] = useState<string | null>(
    initialQuoteId && initialQuoteId !== 'new' ? initialQuoteId : null
  );

  // Explicit row selection & bulk action state (NEVER opens a quote)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkStatusValue, setBulkStatusValue] = useState<QuoteStatus>('SENT_TO_CLIENT');
  const [isApplyingBulk, setIsApplyingBulk] = useState<boolean>(false);

  // Explicit action menu state (one open menu at a time)
  const [openMenuQuoteId, setOpenMenuQuoteId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Explicit secondary modals (opened ONLY by their dedicated action buttons)
  const [previewingQuote, setPreviewingQuote] = useState<Quotation | null>(null);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [versionHistoryTarget, setVersionHistoryTarget] = useState<{
    quoteId: string;
    initialQuote?: Quotation | null;
  } | null>(null);
  const [leadLinkModalQuote, setLeadLinkModalQuote] = useState<Quotation | null>(null);
  const [selectedLeadIdToLink, setSelectedLeadIdToLink] = useState<string>('');
  const [whatsAppSharingQuote, setWhatsAppSharingQuote] = useState<Quotation | null>(null);
  const [pendingConfirmAction, setPendingConfirmAction] = useState<{
    type: 'DELETE' | 'CONVERT_BOOKING';
    summary: QuotationMasterSummary;
  } | null>(null);

  // User feedback banners
  const [actionSuccessMsg, setActionSuccessMsg] = useState('');
  const [actionErrorMsg, setActionErrorMsg] = useState('');

  // Persist filter/sort/pagination state for seamless back navigation
  useEffect(() => {
    savePersistedQuotationMasterState(filterState, userStorageKey);
  }, [filterState, userStorageKey]);

  // Debounce search text into filterState (resets to page 1)
  useEffect(() => {
    const trimmed = searchInput;
    if (trimmed === filterState.search) return;
    const t = setTimeout(() => {
      setFilterState((prev) =>
        prev.search === trimmed ? prev : { ...prev, search: trimmed, page: 1 }
      );
    }, 180);
    return () => clearTimeout(t);
  }, [searchInput, filterState.search]);

  // If initialQuoteId changes, only highlight the row — NEVER open any modal or navigate
  useEffect(() => {
    if (initialQuoteId && initialQuoteId !== 'new') {
      setHighlightedQuoteId(initialQuoteId);
    } else {
      setHighlightedQuoteId(null);
    }
  }, [initialQuoteId]);

  // Close action menu on outside click or Escape key
  useEffect(() => {
    if (!openMenuQuoteId) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuQuoteId(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuQuoteId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [openMenuQuoteId]);

  // Subscribe to background store refreshes — strictly refreshes table data without ever opening a quote
  useEffect(() => {
    return db.subscribeToCollections(['saved_quotes', 'leads', 'bookings'], () => {
      setAllLeads(db.getLeadsAuthorized(user));
      setRefreshTick((t) => t + 1);
    });
  }, [db, user]);

  // Fetch paginated quotation summaries from backend API (with clean local fallback)
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const loadPage = async () => {
      setIsLoading(true);
      try {
        const result = await fetchQuotationMasterPage(filterState, user, controller.signal);
        if (!cancelled) {
          setPageData(result);
        }
      } catch (err: any) {
        if (!cancelled && err?.name !== 'AbortError') {
          setActionErrorMsg('Unable to refresh quotation records right now.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadPage();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [filterState, user, refreshTick]);

  // Helper feedback
  const showSuccess = useCallback((msg: string) => {
    setActionSuccessMsg(msg);
    setActionErrorMsg('');
  }, []);

  const showError = useCallback((msg: string) => {
    setActionErrorMsg(msg);
    setActionSuccessMsg('');
  }, []);

  useEffect(() => {
    if (!actionSuccessMsg) return;
    const t = setTimeout(() => setActionSuccessMsg(''), 4000);
    return () => clearTimeout(t);
  }, [actionSuccessMsg]);

  useEffect(() => {
    if (!actionErrorMsg) return;
    const t = setTimeout(() => setActionErrorMsg(''), 4500);
    return () => clearTimeout(t);
  }, [actionErrorMsg]);

  const updateFilter = useCallback((patch: Partial<QuotationMasterFilterState>) => {
    setFilterState((prev) => ({
      ...prev,
      ...patch,
      page: patch.page !== undefined ? patch.page : 1
    }));
  }, []);

  const handleSortColumn = useCallback((field: QuotationMasterSortField) => {
    setFilterState((prev) => {
      if (prev.sortBy === field) {
        return {
          ...prev,
          sortDir: prev.sortDir === 'desc' ? 'asc' : 'desc',
          page: 1
        };
      }
      return {
        ...prev,
        sortBy: field,
        sortDir: field === 'quoteNumber' || field === 'clientName' || field === 'agencyName' || field === 'destination' ? 'asc' : 'desc',
        page: 1
      };
    });
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchInput('');
    setFilterState({
      ...DEFAULT_QUOTATION_MASTER_FILTER_STATE,
      pageSize: filterState.pageSize
    });
  }, [filterState.pageSize]);

  const handleRefresh = useCallback(() => {
    setAllLeads(db.getLeadsAuthorized(user));
    setRefreshTick((t) => t + 1);
  }, [db, user]);

  // =========================================================================
  // EXPLICIT QUOTATION ACTIONS (NEVER TRIGGERED BY ROW CLICKS OR SELECTION)
  // =========================================================================

  /**
   * The ONLY action that navigates to the Quotation detail/editor page.
   * Must be invoked exclusively from the designated "Open Quote" button.
   */
  const handleExplicitOpenQuote = useCallback(
    async (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      if (onNavigateToBuilder) {
        onNavigateToBuilder(summary.id, {
          version: summary.latestVersion,
          mode: summary.isLocked ? 'inspect' : 'edit',
          leadId: summary.leadId || summary.linkedLeadId
        });
        return;
      }
      if (onLoadQuote) {
        const full = await fetchFullQuotationOnDemand(summary.id, user);
        if (full) {
          onLoadQuote(full);
        } else {
          showError(`Quotation ${summary.quoteNumber} could not be loaded.`);
        }
      }
    },
    [onNavigateToBuilder, onLoadQuote, user, showError]
  );

  /**
   * Explicit Preview Proposal (read-only summary modal; never creates a version or auto-saves)
   */
  const handleExplicitPreviewProposal = useCallback(
    async (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      setLoadingPreviewId(summary.id);
      try {
        const full = await fetchFullQuotationOnDemand(summary.id, user);
        if (!full) {
          showError(`Unable to load proposal preview for ${summary.quoteNumber}.`);
          return;
        }
        setPreviewingQuote(full);
      } finally {
        setLoadingPreviewId(null);
      }
    },
    [user, showError]
  );

  /**
   * Explicit View Versions (separate from Open Quote; historical versions remain immutable)
   */
  const handleExplicitViewVersions = useCallback(
    async (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      const localQuote = db.getQuoteByIdAuthorized(summary.id, user);
      setVersionHistoryTarget({
        quoteId: summary.id,
        initialQuote: localQuote
      });
    },
    [db, user]
  );

  /**
   * Explicit Download Proposal PDF (never creates a new quotation version)
   */
  const handleExplicitDownloadPDF = useCallback(
    async (summaryOrFull: QuotationMasterSummary | Quotation) => {
      setOpenMenuQuoteId(null);
      const full =
        'items' in summaryOrFull && Array.isArray(summaryOrFull.items)
          ? summaryOrFull
          : await fetchFullQuotationOnDemand(summaryOrFull.id, user);
      if (!full) {
        showError(`Unable to prepare proposal PDF for ${summaryOrFull.quoteNumber}.`);
        return;
      }
      try {
        const { downloadQuotationPDF } = await import('../../services/pdfGenerator');
        await downloadQuotationPDF({
          quote: full,
          agentName: full.agentName || full.createdByName || user?.name,
          agentAgency: full.agentAgency || full.agentCompany || user?.agencyName || user?.companyName,
          agentLogoUrl: full.agentLogoUrl || user?.brandLogoUrl || user?.logoUrl,
          leadId: full.leadId
        });
        try {
          googleCalendarAutomation.triggerQuoteFollowUpSLA(full, user);
        } catch {
          // non-blocking
        }
        showSuccess(`Proposal PDF downloaded for ${full.quoteNumber}.`);
      } catch (err: any) {
        showError(`PDF download failed: ${err?.message || 'Please try again.'}`);
      }
    },
    [user, showSuccess, showError]
  );

  /**
   * Explicit Status Update (never opens the quotation)
   */
  const handleStatusChange = useCallback(
    (quoteId: string, quoteNumber: string, status: QuoteStatus) => {
      const updated = db.updateQuotationStatus(quoteId, status, user);
      if (updated) {
        setRefreshTick((t) => t + 1);
        showSuccess(`Status for ${quoteNumber} updated to ${getQuotationStatusDisplay(status).label}.`);
      } else {
        showError(`Unable to update status for ${quoteNumber}.`);
      }
    },
    [db, user, showSuccess, showError]
  );

  /**
   * Explicit Bulk Status Update (never opens any quotation)
   */
  const handleApplyBulkStatus = useCallback(async () => {
    if (selectedIds.size === 0 || isApplyingBulk) return;
    setIsApplyingBulk(true);
    try {
      const ids: string[] = Array.from(selectedIds);
      const res = await bulkUpdateQuotationStatus(ids, bulkStatusValue, user);
      setSelectedIds(new Set());
      setRefreshTick((t) => t + 1);
      showSuccess(
        `Updated ${res.updatedCount} quotation${res.updatedCount === 1 ? '' : 's'} to ${
          getQuotationStatusDisplay(bulkStatusValue).label
        }.`
      );
    } catch {
      showError('Bulk status update failed.');
    } finally {
      setIsApplyingBulk(false);
    }
  }, [selectedIds, isApplyingBulk, bulkStatusValue, user, showSuccess, showError]);

  /**
   * Explicit Share on WhatsApp
   */
  const handleExplicitWhatsApp = useCallback(
    async (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      const full = await fetchFullQuotationOnDemand(summary.id, user);
      if (!full) {
        showError(`Unable to load ${summary.quoteNumber} for WhatsApp sharing.`);
        return;
      }
      setWhatsAppSharingQuote(full);
    },
    [user, showError]
  );

  /**
   * Explicit Manage Lead Link modal
   */
  const handleOpenLeadLinkModal = useCallback(
    async (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      const full = await fetchFullQuotationOnDemand(summary.id, user);
      if (!full) {
        showError(`Unable to load lead linkage options for ${summary.quoteNumber}.`);
        return;
      }
      setLeadLinkModalQuote(full);
      setSelectedLeadIdToLink(full.leadId || full.linkedLeadId || '');
    },
    [user, showError]
  );

  /**
   * Explicit Convert to Ground Booking (opens inline confirmation dialog)
   */
  const handleConvertToBooking = useCallback((summary: QuotationMasterSummary) => {
    setOpenMenuQuoteId(null);
    setPendingConfirmAction({ type: 'CONVERT_BOOKING', summary });
  }, []);

  /**
   * Explicit Delete Quotation (opens inline confirmation dialog)
   */
  const handleDelete = useCallback(
    (summary: QuotationMasterSummary) => {
      setOpenMenuQuoteId(null);
      if (summary.isLocked && isB2BAgent) {
        showError('Locked quotations cannot be deleted.');
        return;
      }
      setPendingConfirmAction({ type: 'DELETE', summary });
    },
    [isB2BAgent, showError]
  );

  const handleConfirmPendingAction = useCallback(() => {
    if (!pendingConfirmAction) return;
    const { type, summary } = pendingConfirmAction;
    setPendingConfirmAction(null);

    if (type === 'CONVERT_BOOKING') {
      try {
        const booking = db.submitBookingFromQuote(summary.id, user);
        setRefreshTick((t) => t + 1);
        showSuccess(`Created booking ${booking.bookingReference} from ${summary.quoteNumber}.`);
      } catch (err: any) {
        showError(`Booking conversion failed: ${err?.message || 'Unknown error'}`);
      }
      return;
    }

    if (type === 'DELETE') {
      db.deleteQuote(summary.id, user);
      setSelectedIds((prev) => {
        if (!prev.has(summary.id)) return prev;
        const next = new Set(prev);
        next.delete(summary.id);
        return next;
      });
      if (previewingQuote?.id === summary.id) setPreviewingQuote(null);
      setRefreshTick((t) => t + 1);
      showSuccess(`Quotation ${summary.quoteNumber} removed.`);
    }
  }, [pendingConfirmAction, db, user, previewingQuote?.id, showSuccess, showError]);

  // Lead Linking actions (preserved workflow)
  const handleLinkToExistingLead = (quoteId: string, leadIdOrNumber: string) => {
    const clean = leadIdOrNumber.trim();
    if (!clean) {
      showError('Please select a lead to link.');
      return;
    }
    const leads = db.getLeads();
    const targetLead = leads.find((l) => l.id === clean || l.leadNumber === clean);
    if (!targetLead) {
      showError(`Lead "${clean}" was not found.`);
      return;
    }
    db.updateQuotationLeadId(quoteId, targetLead.id, user);
    setLeadLinkModalQuote(null);
    setRefreshTick((t) => t + 1);
    showSuccess(`Linked quotation to lead ${targetLead.leadNumber} (${targetLead.contactName}).`);
  };

  const handleUnlinkLead = (quoteId: string) => {
    db.updateQuotationLeadId(quoteId, '', user);
    setLeadLinkModalQuote(null);
    setRefreshTick((t) => t + 1);
    showSuccess('Quotation unlinked from lead.');
  };

  const handleCreateLeadFromQuote = (q: Quotation) => {
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const newLeadNumber = `LED-2026-${randomNum}`;
    const timestamp = new Date().toISOString();
    const isEligibleStaff = db.isEligibleInternalTeamMember(user);

    const createdLead: TravelLead = {
      id: `lead-${Date.now()}-${randomNum}`,
      leadNumber: newLeadNumber,
      contactName: q.clientName || 'Valued Traveler',
      email: q.clientEmail || q.agentEmail || 'lead@example.com',
      phone: q.clientPhone || q.agentPhone || '',
      agencyName:
        q.agentAgency ||
        q.agentCompany ||
        (q.createdByUserType === 'B2B_AGENT' ? q.createdByName : undefined),
      userId: q.createdBy || user?.id,
      userType: (q.createdByUserType === 'B2B_AGENT' ? 'B2B_AGENT' : 'DMC_STAFF') as any,
      source: 'QUOTATION_SAVED',
      status: 'QUOTE_SHARED',
      stageId: 'QUOTE_SHARED',
      stageName: getLeadStatusLabel('QUOTE_SHARED'),
      priority: q.totalSellingPrice > 15000 ? 'URGENT' : 'HIGH',
      conversionStatus: 'IN_PROGRESS',
      assignedTeamMemberId: isEligibleStaff ? user?.id : undefined,
      assignedTeamMemberNameSnapshot: isEligibleStaff ? user?.name : undefined,
      assignedStaffId: isEligibleStaff ? user?.id : undefined,
      assignedStaffName: isEligibleStaff ? user?.name : undefined,
      destinationId: (q.destination || 'japan').toLowerCase().replace(/\s+/g, '-'),
      destinationName: q.destination || 'Japan',
      estimatedBudget: q.totalSellingPrice || 0,
      currency: (q.currency || 'USD') as any,
      travelDates: `${q.travelStartDate || ''} to ${q.travelEndDate || ''}`.trim(),
      travelStartDate: q.travelStartDate,
      travelEndDate: q.travelEndDate,
      paxAdults: q.adultsCount || q.totalPax || 2,
      paxChildren: q.childrenCount || 0,
      paxInfants: q.infantsCount || 0,
      totalPassengers: q.totalPax || (q.adultsCount ? q.adultsCount + (q.childrenCount || 0) : 2),
      travelRequirements: `Tailored itinerary for ${q.destination || 'Destination'} (${q.items?.length || 0} services).`,
      quoteId: q.id,
      quoteIds: [q.id],
      quoteNumber: q.quoteNumber,
      notes: [
        {
          id: `note-${Date.now()}`,
          authorId: user?.id || 'sys-01',
          authorName: user?.name || 'System CRM',
          authorRole: user?.role || 'ADMIN',
          text: `Created lead from quotation ${q.quoteNumber} (${q.title}).`,
          timestamp
        }
      ],
      timeline: [
        {
          id: `tl-${Date.now()}`,
          type: 'CUSTOM_ACTIVITY',
          title: 'Lead Created from Quotation',
          description: `Linked with quotation ${q.quoteNumber}`,
          timestamp,
          performedBy: user?.name || 'CRM',
          performedByUserType: user?.role || 'ADMIN'
        }
      ],
      createdAt: timestamp,
      updatedAt: timestamp,
      lastActivityAt: timestamp,
      lastActivitySummary: `Linked to quotation ${q.quoteNumber}`
    };

    db.saveLead(createdLead, user);
    db.updateQuotationLeadId(q.id, createdLead.id, user);
    setLeadLinkModalQuote(null);
    setAllLeads(db.getLeadsAuthorized(user));
    setRefreshTick((t) => t + 1);
    showSuccess(`Created lead ${newLeadNumber} and linked to ${q.quoteNumber}.`);
  };

  // Row selection helpers (strictly selection only — never opens quote)
  const visibleIds = useMemo(() => pageData.items.map((q) => q.id), [pageData.items]);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  const handleToggleSelectAllVisible = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visibleIds.forEach((id) => next.delete(id));
      } else {
        visibleIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const handleToggleRowSelection = (
    quoteId: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(quoteId)) next.delete(quoteId);
      else next.add(quoteId);
      return next;
    });
  };

  // Page-level pipeline display total (computed cleanly in displayCurrency from current page summaries)
  const pageSellingAggregate = useMemo(() => {
    const activeItems = pageData.items.filter((q) => {
      const st = String(q.status || '').toUpperCase();
      return st !== 'CANCELLED' && st !== 'EXPIRED' && st !== 'ARCHIVED';
    });
    return aggregateForDisplay(activeItems, (q) => ({
      amount: q.finalSellingPrice,
      currency: q.currency || 'USD'
    }));
  }, [pageData.items, aggregateForDisplay, displayCurrency, fxVersion]);

  const activeFilterCount = useMemo(() => countActiveFilters(filterState), [filterState]);
  const hasAnyFilterOrSearch = activeFilterCount > 0 || Boolean(filterState.search.trim());

  const allLeadsById = useMemo(() => {
    const m = new Map<string, TravelLead>();
    allLeads.forEach((l) => {
      if (l.id) m.set(l.id, l);
      if (l.leadNumber) m.set(l.leadNumber, l);
    });
    return m;
  }, [allLeads]);

  const renderSortIcon = (field: QuotationMasterSortField) => {
    if (filterState.sortBy !== field) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-300" />;
    }
    return filterState.sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-[#008972]" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-[#008972]" />
    );
  };

  const effectiveCanViewInternalCosts = canViewInternalCosts && pageData.canViewInternalCosts;

  const startItemIndex = pageData.total === 0 ? 0 : (pageData.page - 1) * pageData.pageSize + 1;
  const endItemIndex = Math.min(pageData.page * pageData.pageSize, pageData.total);

  return (
    <div id="quotation-master-records-workspace" className="w-full space-y-5">
      {/* 1. Clean Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-1">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Quotation Master Records
          </h1>
          <p className="text-sm text-slate-500">
            Review client proposals, monitor status and versions, and open quotations explicitly when needed.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00C6A6] transition-colors cursor-pointer whitespace-nowrap"
            title="Refresh quotation records"
          >
            <RefreshCw className={`w-4 h-4 text-slate-500 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {onNavigateToBuilder && (
            <button
              type="button"
              onClick={() => onNavigateToBuilder('new')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-slate-950 bg-[#00C6A6] hover:bg-[#00b296] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00C6A6] focus-visible:ring-offset-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Create Quotation</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Quiet Summary Strip (Single Elevation, Hairline Dividers, Tabular Figures) */}
      <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="px-5 py-3.5">
          <div className="text-xs font-medium text-slate-500">Total Quotations</div>
          <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
            {pageData.summaryMetrics.totalCount.toLocaleString()}
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-xs font-medium text-slate-500">
            Active Value on Page ({displayCurrency})
          </div>
          <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
            {pageSellingAggregate.formattedTotal}
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-xs font-medium text-slate-500">Linked to Leads</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-xl font-semibold text-slate-900 font-mono tabular-nums">
              {pageData.summaryMetrics.linkedToLeadCount.toLocaleString()}
            </span>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              / {pageData.summaryMetrics.totalCount}
            </span>
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-xs font-medium text-slate-500">Converted to Booking</div>
          <div className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
            {pageData.summaryMetrics.convertedToBookingCount.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Inline Feedback Notifications */}
      {actionSuccessMsg && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 px-4 py-3 bg-emerald-50/70 border border-emerald-200 rounded-lg text-sm text-emerald-900"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccessMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccessMsg('')}
            className="text-emerald-700 hover:text-emerald-900 p-1 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionErrorMsg && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3 bg-rose-50/70 border border-rose-200 rounded-lg text-sm text-rose-900"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{actionErrorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionErrorMsg('')}
            className="text-rose-700 hover:text-rose-900 p-1 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 3. Main Table Card Container (Search + Collapsible Filters + Bulk Bar + Table + Pagination) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-visible">
        {/* Compact Search & Filter Toolbar */}
        <div className="p-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="qmr-search-input"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by Quotation ID, title, client name, Lead ID, agency, or destination..."
                className="w-full pl-10 pr-9 py-2 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20 transition-colors"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Right Controls: Status Quick Select + Filters Toggle + Sort */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                aria-label="Filter by Quotation Status"
                value={filterState.status}
                onChange={(e) => updateFilter({ status: e.target.value })}
                className="py-2 px-3 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 focus:outline-none focus:border-[#00C6A6] cursor-pointer"
              >
                <option value="ALL">All Statuses</option>
                {QUOTATION_STATUS_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <button
                id="qmr-toggle-filters-btn"
                type="button"
                onClick={() => setShowFiltersPanel((v) => !v)}
                className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                  showFiltersPanel || activeFilterCount > 0
                    ? 'bg-teal-50/60 border-[#00C6A6] text-[#007a66]'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    ({activeFilterCount})
                  </span>
                )}
              </button>

              <select
                aria-label="Sort quotations"
                value={`${filterState.sortBy}:${filterState.sortDir}`}
                onChange={(e) => {
                  const [field, dir] = e.target.value.split(':') as [
                    QuotationMasterSortField,
                    'asc' | 'desc'
                  ];
                  updateFilter({ sortBy: field, sortDir: dir });
                }}
                className="py-2 px-3 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 focus:outline-none focus:border-[#00C6A6] cursor-pointer"
              >
                <option value="updatedAt:desc">Updated: Newest</option>
                <option value="updatedAt:asc">Updated: Oldest</option>
                <option value="createdAt:desc">Created: Newest</option>
                <option value="createdAt:asc">Created: Oldest</option>
                <option value="finalSellingPrice:desc">Price: High to Low</option>
                <option value="finalSellingPrice:asc">Price: Low to High</option>
                <option value="quoteNumber:asc">Quotation ID: A–Z</option>
                <option value="clientName:asc">Client: A–Z</option>
              </select>

              {hasAnyFilterOrSearch && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-2 text-sm font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Collapsible Advanced Filters Panel */}
          {showFiltersPanel && (
            <div
              id="qmr-filters-panel"
              className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
            >
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Agency</label>
                <select
                  value={filterState.agency}
                  onChange={(e) => updateFilter({ agency: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Agencies</option>
                  {pageData.filterOptions.agencies.map((ag) => (
                    <option key={ag} value={ag}>
                      {ag}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Destination</label>
                <select
                  value={filterState.destination}
                  onChange={(e) => updateFilter({ destination: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Destinations</option>
                  {pageData.filterOptions.destinations.map((dest) => (
                    <option key={dest} value={dest}>
                      {dest}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Assigned Account Manager
                </label>
                <select
                  value={filterState.accountManagerId}
                  onChange={(e) => updateFilter({ accountManagerId: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Account Managers</option>
                  <option value="UNASSIGNED">Unassigned</option>
                  {pageData.filterOptions.accountManagers.map((am) => (
                    <option key={am.id} value={am.id}>
                      {am.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Booking Conversion
                </label>
                <select
                  value={filterState.bookingConversion}
                  onChange={(e) =>
                    updateFilter({
                      bookingConversion: e.target.value as QuotationMasterFilterState['bookingConversion']
                    })
                  }
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                >
                  <option value="ALL">All Conversion States</option>
                  <option value="CONVERTED">Converted to Booking</option>
                  <option value="NOT_CONVERTED">Not Converted</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Created From</label>
                <input
                  type="date"
                  value={filterState.createdFrom}
                  onChange={(e) => updateFilter({ createdFrom: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Created To</label>
                <input
                  type="date"
                  value={filterState.createdTo}
                  onChange={(e) => updateFilter({ createdTo: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Last Updated From
                </label>
                <input
                  type="date"
                  value={filterState.updatedFrom}
                  onChange={(e) => updateFilter({ updatedFrom: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Last Updated To
                </label>
                <input
                  type="date"
                  value={filterState.updatedTo}
                  onChange={(e) => updateFilter({ updatedTo: e.target.value })}
                  className="w-full py-2 px-2.5 bg-slate-50/70 border border-slate-200 rounded-lg text-sm text-slate-800 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
                />
              </div>
            </div>
          )}
        </div>

        {/* Bulk Selection Action Bar (appears only when rows are checked; never opens any quote) */}
        {selectedIds.size > 0 && (
          <div
            id="qmr-bulk-actions-bar"
            className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="text-sm text-slate-700 font-medium">
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {selectedIds.size}
              </span>{' '}
              quotation{selectedIds.size === 1 ? '' : 's'} selected
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isAdminOrStaff && (
                <>
                  <select
                    aria-label="Bulk status update"
                    value={bulkStatusValue}
                    onChange={(e) => setBulkStatusValue(e.target.value as QuoteStatus)}
                    className="py-1.5 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                  >
                    {EDITABLE_QUOTATION_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        Set status: {opt.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleApplyBulkStatus}
                    disabled={isApplyingBulk}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {isApplyingBulk ? 'Updating...' : 'Apply Status'}
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Clear selection
              </button>
            </div>
          </div>
        )}

        {/* Organised, Scannable Quotations Table */}
        <div className="overflow-x-auto">
          <table id="qmr-records-table" className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
              <tr className="text-xs font-medium text-slate-500">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all quotations on this page"
                    checked={allVisibleSelected}
                    onChange={handleToggleSelectAllVisible}
                    className="w-4 h-4 rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                  />
                </th>

                <th className="py-3 px-3 min-w-[220px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('quoteNumber')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Quotation</span>
                    {renderSortIcon('quoteNumber')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[175px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('clientName')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Client / Lead</span>
                    {renderSortIcon('clientName')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[160px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('agencyName')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Agency</span>
                    {renderSortIcon('agencyName')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[170px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('destination')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Destination</span>
                    {renderSortIcon('destination')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[100px] whitespace-nowrap">Passengers</th>

                <th className="py-3 px-3 min-w-[140px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('status')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Status</span>
                    {renderSortIcon('status')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[135px] text-right">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('finalSellingPrice')}
                    className="inline-flex items-center justify-end gap-1.5 hover:text-slate-900 cursor-pointer ml-auto"
                  >
                    <span>Final Price</span>
                    {renderSortIcon('finalSellingPrice')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[95px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('latestVersion')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Version</span>
                    {renderSortIcon('latestVersion')}
                  </button>
                </th>

                <th className="py-3 px-3 min-w-[130px]">
                  <button
                    type="button"
                    onClick={() => handleSortColumn('updatedAt')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <span>Last Updated</span>
                    {renderSortIcon('updatedAt')}
                  </button>
                </th>

                <th className="py-3 pl-3 pr-4 min-w-[185px] text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 text-sm">
              {isLoading && pageData.items.length === 0 ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={`skeleton-${idx}`} className="animate-pulse">
                    <td className="py-4 pl-4 pr-2">
                      <div className="w-4 h-4 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-28 bg-slate-100 rounded mb-1.5" />
                      <div className="h-3 w-40 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-28 bg-slate-100 rounded mb-1.5" />
                      <div className="h-3 w-20 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-24 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-24 bg-slate-100 rounded mb-1.5" />
                      <div className="h-3 w-28 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-14 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-20 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-20 bg-slate-100 rounded ml-auto" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-14 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 px-3">
                      <div className="h-4 w-20 bg-slate-100 rounded" />
                    </td>
                    <td className="py-4 pl-3 pr-4">
                      <div className="h-8 w-28 bg-slate-100 rounded ml-auto" />
                    </td>
                  </tr>
                ))
              ) : pageData.items.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-16 px-4 text-center">
                    <div className="max-w-sm mx-auto space-y-2">
                      <p className="text-sm font-semibold text-slate-900">
                        No quotation records found
                      </p>
                      <p className="text-xs text-slate-500">
                        {hasAnyFilterOrSearch
                          ? 'Try adjusting or clearing your search query and active filters.'
                          : 'Quotations created in the Quotation Builder will appear here.'}
                      </p>
                      {hasAnyFilterOrSearch && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="mt-2 inline-flex items-center px-3 py-1.5 text-xs font-medium text-[#007a66] bg-teal-50 hover:bg-teal-100 rounded-lg cursor-pointer"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                pageData.items.map((q) => {
                  const isSelected = selectedIds.has(q.id);
                  const isHighlighted =
                    Boolean(highlightedQuoteId) &&
                    (highlightedQuoteId === q.id ||
                      highlightedQuoteId.replace(/^#/, '').toLowerCase() ===
                        q.quoteNumber.replace(/^#/, '').toLowerCase());
                  const statusDisplay = getQuotationStatusDisplay(q.status);
                  const sellingConv = convertForDisplay(q.finalSellingPrice, q.currency || 'USD');
                  const updatedFmt = formatDateTimeCompact(q.updatedAt);
                  const linkedLeadRef = q.leadId || q.linkedLeadId;
                  const linkedLeadLabel = q.leadNumber || linkedLeadRef;
                  const isMenuOpen = openMenuQuoteId === q.id;

                  // IMPORTANT: NO onClick or navigation handler on <tr>.
                  // A quotation opens ONLY when the user explicitly clicks "Open Quote".
                  return (
                    <tr
                      key={q.id}
                      data-quote-id={q.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-teal-50/45'
                          : isHighlighted
                          ? 'bg-slate-50 ring-1 ring-inset ring-[#00C6A6]/50'
                          : 'hover:bg-slate-50/70'
                      }`}
                    >
                      {/* Checkbox */}
                      <td className="py-3.5 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Select quotation ${q.quoteNumber}`}
                          checked={isSelected}
                          onChange={(e) => handleToggleRowSelection(q.id, e)}
                          className="w-4 h-4 rounded border-slate-300 text-[#00C6A6] focus:ring-[#00C6A6] cursor-pointer"
                        />
                      </td>

                      {/* 1. Quotation: Prominent ID + Clear Title */}
                      <td className="py-3.5 px-3 align-middle max-w-[260px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-xs font-semibold text-slate-900 tracking-tight whitespace-nowrap">
                            {q.quoteNumber}
                          </span>
                          {q.isLocked && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[11px] text-slate-400"
                              title="Locked quotation snapshot"
                            >
                              <Lock className="w-3 h-3" />
                            </span>
                          )}
                          <RecordReminderIndicator
                            entityType="QUOTE"
                            entityId={q.id}
                            entityReference={q.quoteNumber}
                            currentUser={user}
                            variant="badge"
                            onOpenActionCenter={onOpenActionCenter}
                          />
                        </div>
                        <div
                          className="text-xs text-slate-600 truncate mt-0.5"
                          title={q.title}
                        >
                          {q.title}
                        </div>
                      </td>

                      {/* 2. Client / Lead: Immediately Visible Client + Quiet Lead ID */}
                      <td className="py-3.5 px-3 align-middle max-w-[210px]">
                        <div
                          className="text-sm font-medium text-slate-900 truncate"
                          title={q.clientName}
                        >
                          {q.clientName}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                          {linkedLeadRef ? (
                            <>
                              <span className="font-mono text-[11px] text-slate-500">
                                {linkedLeadLabel}
                              </span>
                              {onNavigateToLeads && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onNavigateToLeads(linkedLeadRef);
                                  }}
                                  className="text-[11px] font-medium text-[#008972] hover:underline cursor-pointer whitespace-nowrap"
                                >
                                  View Lead
                                </button>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenLeadLinkModal(q);
                              }}
                              className="text-[11px] text-slate-400 hover:text-[#008972] cursor-pointer"
                            >
                              No linked lead
                            </button>
                          )}
                        </div>
                      </td>

                      {/* 3. Agency + Quiet Account Manager / Creator Attribution */}
                      <td className="py-3.5 px-3 align-middle max-w-[190px]">
                        <div
                          className="text-sm text-slate-800 truncate"
                          title={q.agencyName || 'Direct'}
                        >
                          {q.agencyName || 'Direct'}
                        </div>
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          {q.assignedAccountManagerName
                            ? `AM: ${q.assignedAccountManagerName}`
                            : q.createdByName
                            ? `By ${q.createdByName}`
                            : '—'}
                        </div>
                      </td>

                      {/* 4. Destination + Compact Travel Dates */}
                      <td className="py-3.5 px-3 align-middle max-w-[200px]">
                        <div className="text-sm text-slate-800 truncate" title={q.destination}>
                          {q.destination}
                        </div>
                        <div className="text-xs text-slate-500 truncate mt-0.5 tabular-nums">
                          {formatTravelDateRange(q.travelStartDate, q.travelEndDate)}
                        </div>
                      </td>

                      {/* 5. Passengers */}
                      <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                        <span className="text-xs font-medium text-slate-700 font-mono tabular-nums">
                          {formatPassengersSummary(q)}
                        </span>
                      </td>

                      {/* 6. Status (Authoritative, Subtle Indicator + Optional Inline Select) */}
                      <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDisplay.dotClass}`}
                            aria-hidden="true"
                          />
                          {isAdminOrStaff && !(q.isLocked && isB2BAgent) ? (
                            <select
                              aria-label={`Status for ${q.quoteNumber}`}
                              value={q.status}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                e.stopPropagation();
                                handleStatusChange(
                                  q.id,
                                  q.quoteNumber,
                                  e.target.value as QuoteStatus
                                );
                              }}
                              className={`bg-transparent text-xs font-medium pr-1 py-0.5 rounded hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-[#00C6A6] cursor-pointer ${statusDisplay.textClass}`}
                            >
                              {!EDITABLE_QUOTATION_STATUS_OPTIONS.some(
                                (o) => o.value === q.status
                              ) && (
                                <option value={q.status}>{statusDisplay.label}</option>
                              )}
                              {EDITABLE_QUOTATION_STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className={`text-xs font-medium ${statusDisplay.textClass}`}>
                              {statusDisplay.label}
                            </span>
                          )}
                        </div>
                        {q.bookingConversionStatus === 'CONVERTED' && (
                          <div className="text-[11px] text-emerald-700 mt-0.5 pl-3.5">
                            {q.bookingReference ? `Booked · ${q.bookingReference}` : 'Converted'}
                          </div>
                        )}
                      </td>

                      {/* 7. Final Selling Price (Visually Highlighted, Strictly No Internal Cost/Margin Leak) */}
                      <td className="py-3.5 px-3 align-middle text-right whitespace-nowrap">
                        <div className="text-sm font-semibold text-slate-900 font-mono tabular-nums">
                          {sellingConv.formatted}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                          {sellingConv.isConverted
                            ? sellingConv.nativeFormatted
                            : q.currency || 'USD'}
                        </div>
                      </td>

                      {/* 8. Version */}
                      <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                        <div className="text-xs font-mono tabular-nums text-slate-800 font-medium">
                          v{q.latestVersion}
                        </div>
                        <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                          {q.versionCount} saved
                        </div>
                      </td>

                      {/* 9. Last Updated */}
                      <td
                        className="py-3.5 px-3 align-middle whitespace-nowrap"
                        title={`Created: ${formatCompactDate(q.createdAt)}`}
                      >
                        <div className="text-xs text-slate-700 tabular-nums">{updatedFmt.date}</div>
                        <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                          {updatedFmt.time}
                        </div>
                      </td>

                      {/* 10. Explicit Actions */}
                      <td className="py-3.5 pl-3 pr-4 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5 relative">
                          {/* Primary Explicit Open Quote Action */}
                          <button
                            id={`qmr-open-quote-${q.id}`}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleExplicitOpenQuote(q);
                            }}
                            className="inline-flex items-center px-3 py-1.5 text-xs font-semibold text-slate-950 bg-[#00C6A6] hover:bg-[#00b296] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00C6A6] focus-visible:ring-offset-1 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            Open Quote
                          </button>

                          {/* Separate View Versions Action */}
                          <button
                            id={`qmr-view-versions-${q.id}`}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleExplicitViewVersions(q);
                            }}
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00C6A6] transition-colors cursor-pointer"
                            title="View Versions"
                            aria-label={`View versions for ${q.quoteNumber}`}
                          >
                            <History className="w-4 h-4" />
                          </button>

                          {/* Overflow Secondary Actions Menu */}
                          <div
                            className="relative"
                            ref={isMenuOpen ? menuContainerRef : undefined}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenuQuoteId(isMenuOpen ? null : q.id);
                              }}
                              aria-haspopup="menu"
                              aria-expanded={isMenuOpen}
                              aria-label={`More actions for ${q.quoteNumber}`}
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00C6A6] transition-colors cursor-pointer"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>

                            {isMenuOpen && (
                              <div
                                role="menu"
                                className="absolute right-0 mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30 text-left"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleExplicitPreviewProposal(q);
                                  }}
                                  disabled={loadingPreviewId === q.id}
                                  className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5 text-slate-400" />
                                  <span>
                                    {loadingPreviewId === q.id ? 'Loading Preview...' : 'Preview Proposal'}
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleExplicitDownloadPDF(q);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Download className="w-3.5 h-3.5 text-slate-400" />
                                  <span>Download Proposal</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleExplicitViewVersions(q);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5 text-slate-400" />
                                  <span>View Versions ({q.versionCount})</span>
                                </button>

                                {linkedLeadRef && onNavigateToLeads && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOpenMenuQuoteId(null);
                                      onNavigateToLeads(linkedLeadRef);
                                    }}
                                    className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                                    <span>View Linked Lead</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleOpenLeadLinkModal(q);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <Link2 className="w-3.5 h-3.5 text-slate-400" />
                                  <span>{linkedLeadRef ? 'Manage Lead Link' : 'Attach to Lead'}</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleExplicitWhatsApp(q);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                >
                                  <MessageCircle className="w-3.5 h-3.5 text-slate-400" />
                                  <span>Share via WhatsApp</span>
                                </button>

                                {isAdminOrStaff && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleConvertToBooking(q);
                                    }}
                                    className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                                  >
                                    <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                                    <span>Convert to Booking</span>
                                  </button>
                                )}

                                {(!q.isLocked || !isB2BAgent) && (
                                  <>
                                    <div className="my-1 border-t border-slate-100" />
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDelete(q);
                                      }}
                                      className="w-full px-3.5 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Delete Quotation</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Clean Server-Side Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <span className="tabular-nums">
              Showing <strong className="text-slate-900">{startItemIndex}</strong>–
              <strong className="text-slate-900">{endItemIndex}</strong> of{' '}
              <strong className="text-slate-900">{pageData.total}</strong> quotations
            </span>

            <select
              aria-label="Rows per page"
              value={filterState.pageSize}
              onChange={(e) =>
                updateFilter({ pageSize: Number(e.target.value) || 20, page: 1 })
              }
              className="py-1 px-2 bg-white border border-slate-200 rounded-md text-xs text-slate-700 focus:outline-none focus:border-[#00C6A6] cursor-pointer"
            >
              <option value={20}>20 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                updateFilter({ page: Math.max(1, pageData.page - 1) })
              }
              disabled={pageData.page <= 1}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>

            <span className="px-3 font-mono tabular-nums text-slate-700">
              Page {pageData.page} of {pageData.totalPages}
            </span>

            <button
              type="button"
              onClick={() =>
                updateFilter({ page: Math.min(pageData.totalPages, pageData.page + 1) })
              }
              disabled={pageData.page >= pageData.totalPages}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 4. Explicit Proposal Preview Modal (Read-only, never auto-opens, never creates versions) */}
      {previewingQuote && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
          onClick={() => setPreviewingQuote(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-3xl w-full max-h-[88vh] overflow-y-auto shadow-xl border border-slate-200 p-6 space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                  <span className="font-mono font-semibold text-slate-900">
                    {previewingQuote.quoteNumber}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>v{previewingQuote.latestVersion || previewingQuote.version || 1}</span>
                  <span aria-hidden="true">·</span>
                  <span className={getQuotationStatusDisplay(previewingQuote.status).textClass}>
                    {getQuotationStatusDisplay(previewingQuote.status).label}
                  </span>
                </div>
                <h2 className="text-lg font-semibold text-slate-900 truncate">
                  {previewingQuote.title}
                </h2>
                <p className="text-xs text-slate-500">
                  {previewingQuote.destination || 'Destination unspecified'} ·{' '}
                  {formatTravelDateRange(
                    previewingQuote.travelStartDate,
                    previewingQuote.travelEndDate
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setPreviewingQuote(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Key Info Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
              <div className="space-y-1">
                <div className="text-xs text-slate-500">Client</div>
                <div className="font-medium text-slate-900">
                  {previewingQuote.clientName || 'Unnamed Client'}
                </div>
                {previewingQuote.clientEmail && (
                  <div className="text-xs text-slate-500 truncate">
                    {previewingQuote.clientEmail}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="text-xs text-slate-500">Agency & Creator</div>
                <div className="font-medium text-slate-900">
                  {previewingQuote.agentAgency || previewingQuote.agentCompany || 'Direct'}
                </div>
                <div className="text-xs text-slate-500">
                  {previewingQuote.createdByName || previewingQuote.agentName || 'Operations'}
                </div>
              </div>

              <div className="space-y-1 sm:text-right">
                <div className="text-xs text-slate-500">Final Selling Price</div>
                <div className="text-xl font-semibold text-slate-900 font-mono tabular-nums">
                  {formatCurrency(
                    previewingQuote.pricingSnapshot?.finalCustomerSellingPrice ??
                      previewingQuote.finalCustomerSellingPrice ??
                      previewingQuote.totalSellingPrice ??
                      0,
                    previewingQuote.currency
                  )}
                </div>
                <div className="text-xs text-slate-500 tabular-nums">
                  Created {formatCompactDate(previewingQuote.createdAt)}
                </div>
              </div>
            </div>

            {/* Internal Cost Breakdown — Strictly Visible Only to Authorized Internal Cost Viewers */}
            {effectiveCanViewInternalCosts && (
              <div className="pt-4 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <span className="text-slate-500 block">Supplier Net Cost</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(
                      previewingQuote.pricingSnapshot?.netCost ?? previewingQuote.totalNetCost ?? 0,
                      previewingQuote.currency
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Gross Margin</span>
                  <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                    {formatCurrency(
                      previewingQuote.pricingSnapshot?.marginAmount ??
                        previewingQuote.totalMargin ??
                        0,
                      previewingQuote.currency
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Taxes & Levies</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(previewingQuote.totalTaxes || 0, previewingQuote.currency)}
                  </span>
                </div>
              </div>
            )}

            {/* Services List */}
            <div className="space-y-2.5 pt-2 border-t border-slate-200">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900">
                  Itinerary Services ({previewingQuote.items?.length || 0})
                </span>
                <span className="text-slate-400">Read-only proposal preview</span>
              </div>

              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-64 overflow-y-auto">
                {(previewingQuote.items || []).length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 text-center">
                    No line items recorded on this quotation.
                  </div>
                ) : (
                  (previewingQuote.items || []).map((item, idx) => (
                    <div
                      key={item.id || `preview-item-${idx}`}
                      className="px-4 py-3 flex items-center justify-between gap-4 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">
                          {item.product?.name || `Service ${idx + 1}`}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          Day {idx + 1} · {item.travelDate || 'Flexible date'}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="font-semibold text-slate-900">
                          {formatCurrency(
                            item.calculation?.finalTotalSellingPrice ??
                              item.calculation?.totalSellingPrice ??
                              0,
                            previewingQuote.currency
                          )}
                        </div>
                        {effectiveCanViewInternalCosts &&
                          item.calculation?.totalNetCost !== undefined && (
                            <div className="text-[11px] text-slate-400">
                              Net:{' '}
                              {formatCurrency(
                                item.calculation.totalNetCost,
                                previewingQuote.currency
                              )}
                            </div>
                          )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleExplicitDownloadPDF(previewingQuote)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Proposal</span>
                </button>

                {(onNavigateToBuilder || onLoadQuote) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = previewingQuote;
                      setPreviewingQuote(null);
                      if (onNavigateToBuilder) {
                        onNavigateToBuilder(target.id, {
                          version: target.latestVersion || target.version || 1,
                          mode: target.isLocked ? 'inspect' : 'edit',
                          leadId: target.leadId
                        });
                      } else if (onLoadQuote) {
                        onLoadQuote(target);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-[#00C6A6] hover:bg-[#00b296] rounded-lg cursor-pointer"
                  >
                    <span>Open Quote</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setPreviewingQuote(null)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Manage Linked CRM Lead Modal */}
      {leadLinkModalQuote && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
          onClick={() => setLeadLinkModalQuote(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-lg w-full shadow-xl border border-slate-200 p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {leadLinkModalQuote.leadId ? 'Manage Linked Lead' : 'Attach Quotation to Lead'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {leadLinkModalQuote.quoteNumber} · {leadLinkModalQuote.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLeadLinkModalQuote(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close lead modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {leadLinkModalQuote.leadId && (
              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="text-slate-500">Currently Linked Lead</div>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {(() => {
                      const curr = allLeadsById.get(leadLinkModalQuote.leadId);
                      return curr
                        ? `${curr.leadNumber} — ${curr.contactName}`
                        : leadLinkModalQuote.leadId;
                    })()}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleUnlinkLead(leadLinkModalQuote.id)}
                  className="px-3 py-1.5 text-xs font-medium text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 rounded-lg cursor-pointer shrink-0"
                >
                  Unlink
                </button>
              </div>
            )}

            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Select Existing Lead
              </label>
              <select
                value={selectedLeadIdToLink}
                onChange={(e) => setSelectedLeadIdToLink(e.target.value)}
                className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 focus:outline-none focus:bg-white focus:border-[#00C6A6]"
              >
                <option value="">Select a lead...</option>
                {allLeads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.leadNumber} — {l.contactName} ({l.destinationName} ·{' '}
                    {getLeadStatusLabel(l.status)})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() =>
                  handleLinkToExistingLead(leadLinkModalQuote.id, selectedLeadIdToLink)
                }
                disabled={!selectedLeadIdToLink.trim()}
                className="w-full py-2 text-xs font-semibold text-slate-950 bg-[#00C6A6] hover:bg-[#00b296] disabled:bg-slate-100 disabled:text-slate-400 rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                {leadLinkModalQuote.leadId ? 'Update Linked Lead' : 'Link Selected Lead'}
              </button>
            </div>

            <div className="pt-4 border-t border-slate-200 space-y-2.5">
              <div className="text-xs font-medium text-slate-700">
                Or create a new lead from this quotation
              </div>
              <button
                type="button"
                onClick={() => handleCreateLeadFromQuote(leadLinkModalQuote)}
                className="w-full py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
              >
                Create & Link New Lead
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. WhatsApp Share Modal */}
      {whatsAppSharingQuote && (
        <Suspense fallback={null}>
          <ShareWhatsAppModal
            quote={whatsAppSharingQuote}
            user={user}
            onClose={() => setWhatsAppSharingQuote(null)}
            onSuccess={() => {
              setRefreshTick((t) => t + 1);
            }}
          />
        </Suspense>
      )}

      {/* 7. Separate Quotation Version History Modal (Historical versions remain immutable) */}
      {versionHistoryTarget && (
        <Suspense fallback={null}>
          <QuotationVersionHistoryModal
            isOpen={true}
            onClose={() => setVersionHistoryTarget(null)}
            quoteId={versionHistoryTarget.quoteId}
            initialQuote={versionHistoryTarget.initialQuote || null}
            currentUser={user}
            onOpenVersion={(qId, ver, mode) => {
              setVersionHistoryTarget(null);
              if (onNavigateToBuilder) {
                onNavigateToBuilder(qId, { version: ver, mode });
              } else if (onLoadQuote) {
                const target = db.getQuoteByIdAuthorized(qId, user);
                if (target) onLoadQuote(target);
              }
            }}
            onRestoreVersion={(qId, ver) => {
              setVersionHistoryTarget(null);
              if (onNavigateToBuilder) {
                onNavigateToBuilder(qId, { version: ver, mode: 'restore' });
              } else if (onLoadQuote) {
                const target = db.getQuoteByIdAuthorized(qId, user);
                if (target) onLoadQuote(target);
              }
            }}
          />
        </Suspense>
      )}
      {/* 8. Inline Confirmation Dialog (Delete / Convert to Booking) */}
      {pendingConfirmAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
          onClick={() => setPendingConfirmAction(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-slate-900">
              {pendingConfirmAction.type === 'DELETE'
                ? 'Delete Quotation Record'
                : 'Convert Quotation to Booking'}
            </h3>
            <p className="text-sm text-slate-600">
              {pendingConfirmAction.type === 'DELETE'
                ? `Are you sure you want to remove ${pendingConfirmAction.summary.quoteNumber} (${pendingConfirmAction.summary.title})?`
                : `Convert ${pendingConfirmAction.summary.quoteNumber} for ${pendingConfirmAction.summary.clientName} into a live ground booking reservation?`}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirmAction(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmPendingAction}
                className={`px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer ${
                  pendingConfirmAction.type === 'DELETE'
                    ? 'bg-rose-600 hover:bg-rose-700 text-white'
                    : 'bg-[#00C6A6] hover:bg-[#00b296] text-slate-950'
                }`}
              >
                {pendingConfirmAction.type === 'DELETE' ? 'Delete' : 'Confirm Conversion'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
