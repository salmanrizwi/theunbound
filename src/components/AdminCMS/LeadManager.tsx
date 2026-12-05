import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AppDatabase } from '../../services/db';
import {
  TravelLead,
  ApprovedLeadStatusId,
  LeadStatus,
  LeadStatusChangeSource,
  LeadStageConfig,
  CalendarTask,
  LeadWorkspaceViewMode,
  LeadSavedView,
  LeadSavedViewFilters,
  LeadSortField,
  LeadSortDirection,
  LeadListColumnKey,
  LeadManagementMetrics
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import {
  getLeadStatusBadgeClasses,
  getLeadStatusConfig,
  getLeadStatusLabel,
  LEAD_STATUS_CONFIG_MAP,
  LEAD_STATUS_OPTIONS,
  normalizeLeadStatus,
  resolveAuthoritativeLeadStatus
} from '../../services/crmOperationsEngine';
import {
  canUserCreateQuoteFromLead,
  canUserManageSharedLeadViews,
  canUserTransitionLeadStatus
} from '../../services/permissionEngine';
import {
  applyClientSideLeadFilters,
  computeClientSideLeadMetrics,
  computeLeadNextFollowUp,
  countLeadActiveFilters,
  createLeadSavedView,
  DEFAULT_VISIBLE_LEAD_COLUMNS,
  deleteLeadSavedView,
  fetchLeadSavedViews,
  fetchLeadsWorkspacePage,
  formatLeadPaxSummary,
  getLeadAgencyName,
  getLeadContactPerson,
  getLeadDestinationLabel,
  getLeadDisplayName,
  getLeadLinkedQuotationCount,
  LEAD_LIST_COLUMNS,
  LEAD_PRESET_VIEWS,
  LeadPresetView,
  loadLeadWorkspacePreferences,
  resolveLeadAccountManagerDisplay,
  saveLeadWorkspacePreferences,
  transitionLeadViaBackend,
  updateLeadSavedView
} from '../../services/leadManagementService';
import {
  Users,
  Plus,
  Search,
  Edit,
  Trash2,
  Calendar,
  FileText,
  Layers,
  ChevronRight,
  ChevronLeft,
  Eye,
  RefreshCw,
  Building2,
  UserCheck,
  Kanban,
  LayoutGrid,
  LayoutList,
  Bookmark,
  X,
  FilePlus2,
  ArrowUpDown,
  MapPin,
  CalendarClock,
  SlidersHorizontal,
  Columns3,
  Check,
  AlertCircle
} from 'lucide-react';
import { LeadDetailDrawer } from './LeadDetailDrawer';
import { LeadEditModal } from './LeadEditModal';
import { LeadKanbanBoard } from './LeadKanbanBoard';
import { LeadSavedViewsPanel } from './leads/LeadSavedViewsPanel';
import { CreateQuoteForLeadModal } from './leads/CreateQuoteForLeadModal';
import { RecordReminderIndicator } from '../ActionCenter/RecordReminderIndicator';
import type { DashboardNavigationFilter } from '../../services/dashboardMetricsService';

export interface LeadManagerProps {
  initialLeadId?: string | null;
  initialFilterPreset?: DashboardNavigationFilter | null;
  onConsumeFilterPreset?: () => void;
  onOpenActionCenter?: (task: CalendarTask) => void;
  onOpenBooking?: (bookingId: string) => void;
  onOpenQuote?: (
    quoteId: string,
    options?: { version?: number; mode?: 'inspect' | 'edit' | 'readonly' | 'restore'; leadId?: string }
  ) => void;
  onCreateQuoteForLead?: (lead: TravelLead) => void;
  onViewQuoteInLedger?: (quoteId: string) => void;
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

export const LeadManager: React.FC<LeadManagerProps> = ({
  initialLeadId,
  initialFilterPreset,
  onConsumeFilterPreset,
  onOpenActionCenter,
  onOpenBooking,
  onOpenQuote,
  onCreateQuoteForLead,
  onViewQuoteInLedger
}) => {
  const { user } = useAuth();
  const db = AppDatabase.getInstance();

  const initialPrefs = useMemo(() => loadLeadWorkspacePreferences(user?.id), [user?.id]);

  // Core data state (live synced with AppDatabase + enriched via backend API)
  const [localLeads, setLocalLeads] = useState<TravelLead[]>(() => db.getLeadsAuthorized(user));
  const [backendPageLeads, setBackendPageLeads] = useState<TravelLead[] | null>(null);
  const [backendTotalCount, setBackendTotalCount] = useState<number | null>(null);
  const [backendTotalPages, setBackendTotalPages] = useState<number | null>(null);
  const [backendMetrics, setBackendMetrics] = useState<LeadManagementMetrics | null>(null);
  const [isLoadingPage, setIsLoadingPage] = useState(false);

  // View & Saved View state
  const [viewMode, setViewMode] = useState<LeadWorkspaceViewMode>(initialPrefs.activeViewMode);
  const [lastDataViewMode, setLastDataViewMode] = useState<Exclude<LeadWorkspaceViewMode, 'views'>>(
    initialPrefs.activeViewMode === 'views' ? 'list' : initialPrefs.activeViewMode
  );
  const [savedViews, setSavedViews] = useState<LeadSavedView[]>([]);
  const [activeSavedViewId, setActiveSavedViewId] = useState<string | null>(initialPrefs.activeSavedViewId);
  const [visibleColumns, setVisibleColumns] = useState<LeadListColumnKey[]>(initialPrefs.visibleColumns);
  const [isColumnsPopoverOpen, setIsColumnsPopoverOpen] = useState(false);

  // Shared filters across List, Kanban, and Cards
  const [filters, setFilters] = useState<LeadSavedViewFilters>({});
  const [searchInput, setSearchInput] = useState('');
  const [sortBy, setSortBy] = useState<LeadSortField>(initialPrefs.sortBy);
  const [sortDir, setSortDir] = useState<LeadSortDirection>(initialPrefs.sortDir);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPrefs.pageSize);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  // Operational UI state
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [bulkStaffId, setBulkStaffId] = useState('');
  const [bulkStageId, setBulkStageId] = useState('');
  const [selectedLead, setSelectedLead] = useState<TravelLead | null>(null);
  const [selectedLeadInitialTab, setSelectedLeadInitialTab] = useState<'overview' | 'quotes'>('overview');
  const [editingLead, setEditingLead] = useState<Partial<TravelLead> | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isCreateQuoteModalOpen, setIsCreateQuoteModalOpen] = useState(false);
  const [transitioningLeadId, setTransitioningLeadId] = useState<string | null>(null);
  const [optimisticStatusByLeadId, setOptimisticStatusByLeadId] = useState<Record<string, ApprovedLeadStatusId>>({});
  const inFlightTransitionsRef = useRef<Set<string>>(new Set());
  const consumedDeepLinkRef = useRef<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; message: string } | null>(null);

  const stages: LeadStageConfig[] = useMemo(() => db.getLeadStages(), [db]);
  const allUsers = useMemo(() => db.getUsers(), [db, localLeads]);
  const allQuotes = useMemo(() => db.getAllSavedQuotes(), [db, localLeads]);
  const allTasks = useMemo(() => db.getCalendarTasks(), [db, localLeads]);
  const internalTeamMembers = useMemo(() => db.getEligibleInternalTeamMembers(), [db, localLeads]);
  const assignedAgentIds = useMemo(
    () => (user ? db.getAssignedAgentIdsForAccountManager(user) : new Set<string>()),
    [db, user, allUsers]
  );

  const canCreateQuote = canUserCreateQuoteFromLead(user) && Boolean(onCreateQuoteForLead);
  const canManageSharedViews = canUserManageSharedLeadViews(user);

  // Persist workspace preferences per user
  useEffect(() => {
    saveLeadWorkspacePreferences(user?.id, {
      activeViewMode: viewMode,
      activeSavedViewId,
      visibleColumns,
      sortBy,
      sortDir,
      pageSize
    });
  }, [user?.id, viewMode, activeSavedViewId, visibleColumns, sortBy, sortDir, pageSize]);

  // Subscribe to real-time local AppDatabase updates
  useEffect(() => {
    setLocalLeads(db.getLeadsAuthorized(user));
    return db.subscribeToCollections(['leads', 'saved_quotes', 'bookings', 'calendar_tasks'], () => {
      setLocalLeads(db.getLeadsAuthorized(user));
    });
  }, [user, db]);

  // Apply additive dashboard drilldown filter preset (e.g., Team Workload member or Unassigned queue)
  useEffect(() => {
    if (!initialFilterPreset) return;
    const { accountManagerId, leadStatusMode } = initialFilterPreset;
    if (!accountManagerId && !leadStatusMode) return;

    const nextFilters: LeadSavedViewFilters = {};
    if (leadStatusMode === 'UNASSIGNED') {
      nextFilters.unassignedOnly = true;
      nextFilters.ownership = 'unassigned';
    } else if (accountManagerId) {
      nextFilters.accountManagerId = accountManagerId;
    }

    if (leadStatusMode === 'PENDING') {
      nextFilters.statuses = [
        'NEW',
        'CONTACTED',
        'QUOTED',
        'CUSTOMISATION_REQUIRED',
        'FOLLOW_UP',
        'QUALIFIED',
        'QUOTE_CREATED',
        'PROPOSAL_SAVED'
      ];
    }

    setFilters(nextFilters);
    setActiveSavedViewId(null);
    setCurrentPage(1);
    onConsumeFilterPreset?.();
  }, [initialFilterPreset, onConsumeFilterPreset]);

  // Load saved views from backend/Firestore
  const reloadSavedViews = useCallback(async () => {
    if (!user) return;
    const res = await fetchLeadSavedViews(user);
    setSavedViews(res.views);
  }, [user]);

  useEffect(() => {
    reloadSavedViews();
  }, [reloadSavedViews]);

  // Debounce search input into filters.search
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => {
        const nextVal = searchInput.trim() || undefined;
        if (prev.search === nextVal) return prev;
        return { ...prev, search: nextVal };
      });
      setCurrentPage(1);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Fetch server-paginated leads when query parameters change
  const refreshBackendPage = useCallback(async () => {
    if (!user) return;
    setIsLoadingPage(true);
    try {
      const effectivePageSize = viewMode === 'kanban' ? 100 : pageSize;
      const effectivePage = viewMode === 'kanban' ? 1 : currentPage;
      const res = await fetchLeadsWorkspacePage(
        {
          filters,
          sortBy,
          sortDir,
          page: effectivePage,
          pageSize: effectivePageSize
        },
        user
      );
      if (res.source === 'backend') {
        setBackendPageLeads(res.leads);
        setBackendTotalCount(res.totalCount);
        setBackendTotalPages(res.totalPages);
        setBackendMetrics(res.metrics);
      } else {
        setBackendPageLeads(null);
        setBackendTotalCount(null);
        setBackendTotalPages(null);
        setBackendMetrics(null);
      }
    } finally {
      setIsLoadingPage(false);
    }
  }, [user, filters, sortBy, sortDir, currentPage, pageSize, viewMode]);

  useEffect(() => {
    refreshBackendPage();
  }, [refreshBackendPage, localLeads.length]);

  // Handle deep-linked initialLeadId or URL ?id= ONCE per distinct deep-link token.
  // Never auto-reopen a lead after closing or when localLeads updates during Kanban stage movement.
  useEffect(() => {
    if (localLeads.length === 0) return;

    const findLeadByToken = (token: string) => {
      const clean = token.replace(/^#/, '').trim().toLowerCase();
      return localLeads.find(
        (l) =>
          l.id === token ||
          l.leadNumber === token ||
          (l.id || '').toLowerCase() === clean ||
          (l.leadNumber || '').toLowerCase() === clean ||
          (l.leadNumber || '').replace(/^#/, '').trim().toLowerCase() === clean
      );
    };

    const urlToken =
      !initialLeadId && typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('id') ||
          window.location.pathname.split('/admin/leads/')[1] ||
          null
        : null;
    const token = initialLeadId || urlToken;
    if (!token) return;
    if (consumedDeepLinkRef.current === token) return;

    const target = findLeadByToken(token);
    if (target) {
      consumedDeepLinkRef.current = token;
      setSelectedLead(target);
    }
  }, [initialLeadId, localLeads]);

  // Keep an ALREADY-OPEN selectedLead fresh if updated in localLeads (never opens a closed lead)
  useEffect(() => {
    if (!selectedLead) return;
    const latest = localLeads.find((l) => l.id === selectedLead.id);
    if (latest && latest.updatedAt !== selectedLead.updatedAt) {
      setSelectedLead(latest);
    }
  }, [localLeads, selectedLead]);

  // Derived filtered leads (used seamlessly for local fallback & facets)
  const localFilteredLeads = useMemo(
    () =>
      applyClientSideLeadFilters(
        localLeads,
        filters,
        sortBy,
        sortDir,
        user,
        allUsers,
        allQuotes,
        allTasks
      ),
    [localLeads, filters, sortBy, sortDir, user, allUsers, allQuotes, allTasks]
  );

  // Authoritative visible records for current page/view with optimistic status overlay
  const displayedLeads = useMemo(() => {
    const base =
      backendPageLeads !== null
        ? backendPageLeads
        : viewMode === 'kanban'
          ? localFilteredLeads.slice(0, 100)
          : (() => {
              const totalPagesCalc = Math.max(1, Math.ceil(localFilteredLeads.length / pageSize));
              const safePage = Math.min(currentPage, totalPagesCalc);
              const start = (safePage - 1) * pageSize;
              return localFilteredLeads.slice(start, start + pageSize);
            })();

    const optimisticKeys = Object.keys(optimisticStatusByLeadId);
    if (optimisticKeys.length === 0) return base;

    return base.map((lead) => {
      const optStatus = optimisticStatusByLeadId[lead.id];
      if (!optStatus) return lead;
      const cfg = LEAD_STATUS_CONFIG_MAP[optStatus];
      return {
        ...lead,
        status: cfg.id,
        stageId: cfg.id,
        stageName: cfg.label,
        statusReviewRequired: false
      };
    });
  }, [backendPageLeads, localFilteredLeads, viewMode, currentPage, pageSize, optimisticStatusByLeadId]);

  const totalCount = backendTotalCount ?? localFilteredLeads.length;
  const totalPages = backendTotalPages ?? Math.max(1, Math.ceil(totalCount / pageSize));

  // Real KPI metrics (no mock or fabricated figures)
  const metrics: LeadManagementMetrics = useMemo(() => {
    if (backendMetrics) return backendMetrics;
    return computeClientSideLeadMetrics(localLeads, allQuotes, allTasks);
  }, [backendMetrics, localLeads, allQuotes, allTasks]);

  // Precomputed maps for O(1) cell & card rendering
  const quoteCountByLeadId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const lead of localLeads) {
      map[lead.id] = getLeadLinkedQuotationCount(lead, allQuotes);
    }
    for (const lead of displayedLeads) {
      if (!(lead.id in map)) {
        map[lead.id] = getLeadLinkedQuotationCount(lead, allQuotes);
      }
    }
    return map;
  }, [localLeads, displayedLeads, allQuotes]);

  const nextFollowUpByLeadId = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const lead of displayedLeads) {
      map[lead.id] = computeLeadNextFollowUp(lead, allTasks);
    }
    return map;
  }, [displayedLeads, allTasks]);

  const accountManagerByLeadId = useMemo(() => {
    const map: Record<string, { uid: string | null; name: string; isUnassigned: boolean }> = {};
    for (const lead of displayedLeads) {
      map[lead.id] = resolveLeadAccountManagerDisplay(lead, allUsers);
    }
    return map;
  }, [displayedLeads, allUsers]);

  // Dynamic filter options from accessible leads
  const filterOptions = useMemo(() => {
    const destinations = Array.from(
      new Set(localLeads.map((l) => getLeadDestinationLabel(l)).filter((d) => d && d !== 'Not specified'))
    ).sort();
    const agencies = Array.from(
      new Set(localLeads.map((l) => getLeadAgencyName(l)).filter(Boolean))
    ).sort();
    const sources = Array.from(
      new Set(localLeads.map((l) => l.source).filter(Boolean) as string[])
    ).sort();
    return { destinations, agencies, sources };
  }, [localLeads]);

  const showToast = (type: 'info' | 'error', message: string) => {
    setNotice({ type, message });
    setTimeout(() => {
      setNotice((prev) => (prev?.message === message ? null : prev));
    }, 5000);
  };

  // View switching preserves active filters cleanly
  const handleSelectViewMode = (mode: LeadWorkspaceViewMode) => {
    setViewMode(mode);
    if (mode !== 'views') {
      setLastDataViewMode(mode);
    }
  };

  const handleApplyPreset = (preset: LeadPresetView) => {
    setActiveSavedViewId(preset.id);
    setFilters({ ...preset.filters });
    setSearchInput(preset.filters.search || '');
    setSortBy(preset.sortBy);
    setSortDir(preset.sortDir);
    setCurrentPage(1);
    setViewMode(preset.viewMode);
    setLastDataViewMode(preset.viewMode);
  };

  const handleApplySavedView = (view: LeadSavedView) => {
    setActiveSavedViewId(view.id);
    setFilters({ ...(view.filters || {}) });
    setSearchInput(view.filters?.search || '');
    if (view.sortBy) setSortBy(view.sortBy);
    if (view.sortDir) setSortDir(view.sortDir);
    if (Array.isArray(view.visibleColumns) && view.visibleColumns.length > 0) {
      setVisibleColumns(view.visibleColumns);
    }
    setCurrentPage(1);
    const targetMode = view.viewMode === 'views' ? 'list' : view.viewMode;
    setViewMode(targetMode);
    setLastDataViewMode(targetMode);
  };

  const handleResetFilters = () => {
    setFilters({});
    setSearchInput('');
    setActiveSavedViewId('preset_all_leads');
    setCurrentPage(1);
  };

  const handleSortHeader = (field?: LeadSortField) => {
    if (!field) return;
    if (sortBy === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir('desc');
    }
    setCurrentPage(1);
  };

  const handleToggleColumn = (colKey: LeadListColumnKey, required?: boolean) => {
    if (required) return;
    setVisibleColumns((prev) => {
      if (prev.includes(colKey)) {
        return prev.filter((k) => k !== colKey);
      }
      return LEAD_LIST_COLUMNS.map((c) => c.key).filter((k) => k === colKey || prev.includes(k));
    });
  };

  // Unified backend-validated status transition (used by Kanban, List View, and Cards View)
  // Includes duplicate-write guard, optimistic UI update, and automatic rollback on failure/conflict.
  const executeLeadStatusTransition = async (
    leadId: string,
    targetStatus: ApprovedLeadStatusId,
    source: LeadStatusChangeSource
  ) => {
    if (inFlightTransitionsRef.current.has(leadId)) {
      return;
    }

    const targetLead = displayedLeads.find((l) => l.id === leadId) || db.getLeadById(leadId);
    if (!targetLead) return;

    const currentResolved = resolveAuthoritativeLeadStatus(targetLead);
    if (!currentResolved.isAmbiguous && currentResolved.status === targetStatus) {
      return;
    }

    const transitionDecision = canUserTransitionLeadStatus(user, targetLead, targetStatus, { assignedAgentIds });
    if (!transitionDecision.allowed) {
      showToast('error', transitionDecision.reason || 'You do not have permission to update this lead status.');
      return;
    }

    inFlightTransitionsRef.current.add(leadId);
    setTransitioningLeadId(leadId);
    // Apply optimistic placement immediately so Kanban/List responds smoothly
    setOptimisticStatusByLeadId((prev) => ({ ...prev, [leadId]: targetStatus }));

    try {
      const res = await transitionLeadViaBackend(
        leadId,
        {
          status: targetStatus,
          stageId: targetStatus,
          source,
          expectedUpdatedAt: targetLead.updatedAt
        },
        user
      );

      if (!res.ok) {
        // Roll back optimistic status on failure or 409 conflict
        setOptimisticStatusByLeadId((prev) => {
          const next = { ...prev };
          delete next[leadId];
          return next;
        });
        showToast('error', res.error || 'Unable to update lead status. Changes were reverted.');
        refreshBackendPage();
        return;
      }

      if (res.lead) {
        setBackendPageLeads((prev) =>
          prev ? prev.map((l) => (l.id === leadId ? res.lead! : l)) : prev
        );
      }
      setOptimisticStatusByLeadId((prev) => {
        const next = { ...prev };
        delete next[leadId];
        return next;
      });
      setLocalLeads(db.getLeadsAuthorized(user));
      // Only refresh selectedLead if it is ALREADY open (never auto-open Lead Details on Kanban move!)
      if (res.lead && selectedLead?.id === leadId) {
        setSelectedLead(res.lead);
      }
      refreshBackendPage();
    } catch (err: any) {
      setOptimisticStatusByLeadId((prev) => {
        const next = { ...prev };
        delete next[leadId];
        return next;
      });
      showToast('error', err?.message || 'Unable to update lead status. Changes were reverted.');
      refreshBackendPage();
    } finally {
      inFlightTransitionsRef.current.delete(leadId);
      setTransitioningLeadId((curr) => (curr === leadId ? null : curr));
    }
  };

  const handleStageChange = async (leadId: string, stageId: ApprovedLeadStatusId) => {
    await executeLeadStatusTransition(leadId, stageId, 'KANBAN');
  };

  const handleInlineStatusChange = async (
    lead: TravelLead,
    newStatus: ApprovedLeadStatusId,
    e: React.ChangeEvent<HTMLSelectElement>
  ) => {
    e.stopPropagation();
    await executeLeadStatusTransition(lead.id, newStatus, 'LIST_VIEW');
  };

  const handleOpenDetail = (lead: TravelLead, tab: 'overview' | 'quotes' = 'overview') => {
    const freshLead = db.getLeadById(lead.id) || lead;
    consumedDeepLinkRef.current = freshLead.id;
    setSelectedLeadInitialTab(tab);
    setSelectedLead(freshLead);
    if (typeof window !== 'undefined') {
      window.history.pushState({ leadId: freshLead.id }, '', `/admin/leads?id=${freshLead.id}`);
    }
  };

  const handleCloseDetail = () => {
    setSelectedLead(null);
    setSelectedLeadInitialTab('overview');
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/admin/leads');
    }
    refreshBackendPage();
  };

  const handleCreateQuoteForSpecificLead = (lead: TravelLead, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!onCreateQuoteForLead) return;
    const authoritativeLead = db.getLeadById(lead.id) || lead;
    setIsCreateQuoteModalOpen(false);
    onCreateQuoteForLead(authoritativeLead);
  };

  const handleOpenAddLead = () => {
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const eligibleCurrentUser = db.isEligibleInternalTeamMember(user) ? user : null;
    setEditingLead({
      id: `lead-${Date.now()}`,
      leadNumber: `LED-${new Date().getFullYear()}-${randomNum}`,
      contactName: '',
      email: '',
      phone: '',
      agencyName: '',
      source: 'WEBSITE',
      status: 'NEW_LEAD',
      stageId: 'NEW_LEAD',
      stageName: getLeadStatusLabel('NEW_LEAD'),
      priority: 'NORMAL',
      assignedStaffId: eligibleCurrentUser?.id,
      assignedStaffName: eligibleCurrentUser?.name,
      assignedTeamMemberId: eligibleCurrentUser?.id,
      assignedTeamMemberNameSnapshot: eligibleCurrentUser?.name,
      assignedTeamMemberEmailSnapshot: eligibleCurrentUser?.email,
      assignedTeamMemberDepartment: ((eligibleCurrentUser as any)?.department || 'SALES') as any,
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '',
      paxAdults: 2,
      paxChildren: 0,
      estimatedBudget: 0,
      currency: 'USD',
      travelRequirements: '',
      notes: [],
      timeline: [],
      followUps: [],
      requestedProducts: []
    });
    setIsEditModalOpen(true);
  };

  const handleOpenEditLead = (lead: TravelLead, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingLead(db.getLeadById(lead.id) || lead);
    setIsEditModalOpen(true);
  };

  const handleDeleteLead = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm('Are you sure you want to delete this lead record? This action is recorded in audit logs.')) {
      db.deleteLead(id, user);
      setLocalLeads(db.getLeadsAuthorized(user));
      if (selectedLead?.id === id) setSelectedLead(null);
      refreshBackendPage();
    }
  };

  const handleToggleSelectLead = (leadId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedLeadIds((prev) =>
      prev.includes(leadId) ? prev.filter((id) => id !== leadId) : [...prev, leadId]
    );
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = displayedLeads.map((l) => l.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedLeadIds.includes(id));
    if (allSelected) {
      setSelectedLeadIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedLeadIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleBulkAssign = (staffId: string) => {
    if (!staffId || selectedLeadIds.length === 0) return;
    if (staffId === 'UNASSIGN') {
      selectedLeadIds.forEach((id) => db.unassignLeadTeamMember(id, user, 'Bulk unassignment from Lead Management'));
    } else {
      const targetStaff = internalTeamMembers.find((s) => s.id === staffId);
      if (targetStaff) {
        db.bulkAssignLeads(
          selectedLeadIds,
          {
            id: targetStaff.id,
            name: targetStaff.name,
            email: targetStaff.email,
            department: ((targetStaff as any).department || 'OPERATIONS') as 'SALES' | 'OPERATIONS' | 'MANAGEMENT'
          },
          user
        );
      }
    }
    setLocalLeads(db.getLeadsAuthorized(user));
    setSelectedLeadIds([]);
    setBulkStaffId('');
    refreshBackendPage();
  };

  const handleBulkStage = (targetStageId: string) => {
    if (!targetStageId || selectedLeadIds.length === 0) return;
    db.bulkUpdateLeadStage(selectedLeadIds, targetStageId, user);
    setLocalLeads(db.getLeadsAuthorized(user));
    setSelectedLeadIds([]);
    setBulkStageId('');
    refreshBackendPage();
  };

  const activeFilterCount = countLeadActiveFilters(filters);
  const visibleColumnDefs = useMemo(
    () => LEAD_LIST_COLUMNS.filter((c) => visibleColumns.includes(c.key)),
    [visibleColumns]
  );

  // Full-Page Lead Details view when a lead is opened
  if (selectedLead) {
    return (
      <div className="w-full min-w-0 space-y-4">
        <LeadDetailDrawer
          lead={selectedLead}
          initialTab={selectedLeadInitialTab}
          onClose={handleCloseDetail}
          onUpdateLead={(updatedLead) => {
            setSelectedLead(updatedLead);
            setBackendPageLeads((prev) =>
              prev ? prev.map((l) => (l.id === updatedLead.id ? updatedLead : l)) : prev
            );
            setLocalLeads(db.getLeadsAuthorized(user));
            refreshBackendPage();
          }}
          onOpenBooking={onOpenBooking}
          onOpenQuote={onOpenQuote}
          onCreateQuoteForLead={canCreateQuote ? (l) => handleCreateQuoteForSpecificLead(l) : undefined}
          onViewQuoteInLedger={onViewQuoteInLedger}
          onOpenEdit={(leadToEdit) => handleOpenEditLead(leadToEdit)}
        />

        {isEditModalOpen && (
          <LeadEditModal
            lead={editingLead}
            isOpen={isEditModalOpen}
            onClose={() => {
              setIsEditModalOpen(false);
              setEditingLead(null);
            }}
            onSaved={(savedLead) => {
              setLocalLeads(db.getLeadsAuthorized(user));
              if (selectedLead && (savedLead.id === selectedLead.id || savedLead.leadNumber === selectedLead.leadNumber)) {
                setSelectedLead(savedLead);
              }
              refreshBackendPage();
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 space-y-5 pb-10">
      {/* Inline Notice Banner */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-medium ${
            notice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-teal-50 border-[#00C6A6]/40 text-[#007a66]'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{notice.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Full-Page Header */}
      <div className="bg-white border border-slate-200 rounded-2xl px-6 py-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-slate-950 tracking-tight">Lead Management</h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage enquiries, track opportunities, create quotations and monitor booking conversions.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          <button
            id="create-new-lead-btn"
            type="button"
            onClick={handleOpenAddLead}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4 text-slate-500" />
            <span>New Lead</span>
          </button>

          {canCreateQuote && (
            <button
              id="lead-workspace-create-quote-btn"
              type="button"
              onClick={() => setIsCreateQuoteModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Create Quote</span>
            </button>
          )}
        </div>
      </div>

      {/* Top Lead Statistics Strip (Click-to-Filter, Tabular Numerals, Unified 8-Status Model) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3">
        {[
          {
            id: 'metric-total',
            label: 'Total Leads',
            value: metrics.totalLeads,
            active: activeFilterCount === 0,
            onClick: handleResetFilters
          },
          {
            id: 'metric-new',
            label: getLeadStatusLabel('NEW_LEAD'),
            value: metrics.byStatus?.NEW_LEAD ?? metrics.newLeads,
            active: filters.statuses?.length === 1 && filters.statuses[0] === 'NEW_LEAD',
            onClick: () => {
              setFilters({ statuses: ['NEW_LEAD'] });
              setActiveSavedViewId('preset_new_leads');
              setCurrentPage(1);
            }
          },
          {
            id: 'metric-quote-shared',
            label: getLeadStatusLabel('QUOTE_SHARED'),
            value: metrics.byStatus?.QUOTE_SHARED ?? metrics.quoteShared ?? 0,
            active: filters.statuses?.length === 1 && filters.statuses[0] === 'QUOTE_SHARED',
            onClick: () => {
              setFilters({ statuses: ['QUOTE_SHARED'] });
              setActiveSavedViewId('preset_quote_shared');
              setCurrentPage(1);
            }
          },
          {
            id: 'metric-customisation',
            label: getLeadStatusLabel('CUSTOMISATION_REQUIRED'),
            value: metrics.byStatus?.CUSTOMISATION_REQUIRED ?? metrics.customisationRequired,
            active: filters.statuses?.length === 1 && filters.statuses[0] === 'CUSTOMISATION_REQUIRED',
            onClick: () => {
              setFilters({ statuses: ['CUSTOMISATION_REQUIRED'] });
              setActiveSavedViewId('preset_customisation_required');
              setCurrentPage(1);
            }
          },
          {
            id: 'metric-followup',
            label: getLeadStatusLabel('FOLLOWING_UP'),
            value: metrics.byStatus?.FOLLOWING_UP ?? metrics.followingUp ?? 0,
            active: filters.statuses?.length === 1 && filters.statuses[0] === 'FOLLOWING_UP',
            onClick: () => {
              setFilters({ statuses: ['FOLLOWING_UP'] });
              setActiveSavedViewId('preset_follow_up_due');
              setCurrentPage(1);
            }
          },
          {
            id: 'metric-quotations',
            label: 'Quotations Created',
            value: metrics.quotationsCreated,
            active: Boolean(filters.hasQuotationsOnly),
            onClick: () => {
              setFilters({ hasQuotationsOnly: true });
              setActiveSavedViewId('preset_quotations_created');
              setCurrentPage(1);
            }
          },
          {
            id: 'metric-converted',
            label: getLeadStatusLabel('CONVERTED'),
            value: metrics.byStatus?.CONVERTED ?? metrics.convertedLeads,
            active: filters.statuses?.length === 1 && filters.statuses[0] === 'CONVERTED',
            onClick: () => {
              setFilters({ statuses: ['CONVERTED'] });
              setActiveSavedViewId('preset_converted_leads');
              setCurrentPage(1);
            }
          }
        ].map((stat) => (
          <button
            key={stat.id}
            id={stat.id}
            type="button"
            onClick={() => {
              stat.onClick();
              if (viewMode === 'views') setViewMode(lastDataViewMode);
            }}
            className={`text-left bg-white rounded-xl border px-4 py-3.5 transition-colors cursor-pointer ${
              stat.active
                ? 'border-[#00C6A6] bg-teal-50/25'
                : 'border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="text-[11px] font-semibold text-slate-500 truncate">{stat.label}</div>
            <div className="text-2xl font-bold text-slate-950 tabular-nums mt-1">{stat.value}</div>
          </button>
        ))}
      </div>

      {/* Prominent Four-View Switcher + Quick Saved View Selector + Search & Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          {/* 4 Prominent View Switching Controls */}
          <div
            className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/80 overflow-x-auto max-w-full"
            role="tablist"
            aria-label="Lead Management Views"
          >
            <button
              id="lead-view-list-btn"
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              onClick={() => handleSelectViewMode('list')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <LayoutList className={`w-3.5 h-3.5 ${viewMode === 'list' ? 'text-[#008f77]' : 'text-slate-400'}`} />
              <span>List View</span>
            </button>

            <button
              id="lead-view-kanban-btn"
              type="button"
              role="tab"
              aria-selected={viewMode === 'kanban'}
              onClick={() => handleSelectViewMode('kanban')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'kanban'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <Kanban className={`w-3.5 h-3.5 ${viewMode === 'kanban' ? 'text-[#008f77]' : 'text-slate-400'}`} />
              <span>Kanban View</span>
            </button>

            <button
              id="lead-view-cards-btn"
              type="button"
              role="tab"
              aria-selected={viewMode === 'cards'}
              onClick={() => handleSelectViewMode('cards')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'cards'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <LayoutGrid className={`w-3.5 h-3.5 ${viewMode === 'cards' ? 'text-[#008f77]' : 'text-slate-400'}`} />
              <span>Cards View</span>
            </button>

            <button
              id="lead-view-saved-views-btn"
              type="button"
              role="tab"
              aria-selected={viewMode === 'views'}
              onClick={() => handleSelectViewMode('views')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'views'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <Bookmark className={`w-3.5 h-3.5 ${viewMode === 'views' ? 'text-[#008f77]' : 'text-slate-400'}`} />
              <span>Views</span>
              {savedViews.length > 0 && (
                <span className="text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                  {savedViews.length}
                </span>
              )}
            </button>
          </div>

          {/* Search + Quick Saved View Switcher + Column Customizer */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 flex-1 xl:max-w-3xl justify-end">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="lead-search-input"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search lead ID, client, agency, email, mobile, destination..."
                className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:outline-none focus:border-[#00C6A6] text-xs text-slate-900 placeholder:text-slate-400"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Quick Saved View Selector */}
            <select
              id="lead-quick-saved-view-select"
              aria-label="Active Saved View"
              value={activeSavedViewId || ''}
              onChange={(e) => {
                const id = e.target.value;
                const preset = LEAD_PRESET_VIEWS.find((p) => p.id === id);
                if (preset) {
                  handleApplyPreset(preset);
                  return;
                }
                const custom = savedViews.find((v) => v.id === id);
                if (custom) handleApplySavedView(custom);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#00C6A6] cursor-pointer max-w-[210px]"
            >
              <optgroup label="Built-in Presets">
                {LEAD_PRESET_VIEWS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {savedViews.length > 0 && (
                <optgroup label="Saved Custom Views">
                  {savedViews.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.visibility === 'SHARED' ? 'Shared: ' : ''}{v.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {/* Filters Toggle */}
            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                showAdvancedFilters || activeFilterCount > 0
                  ? 'border-[#00C6A6] bg-teal-50/50 text-[#007a66]'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-[#00C6A6] text-slate-950 text-[10px] font-bold tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {/* List View Column Picker */}
            {viewMode === 'list' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsColumnsPopoverOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Columns3 className="w-3.5 h-3.5 text-slate-500" />
                  <span>Columns</span>
                </button>
                {isColumnsPopoverOpen && (
                  <div className="absolute right-0 mt-2 w-64 bg-white border border-slate-200 rounded-2xl shadow-xl z-40 p-3 space-y-2">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <span className="text-xs font-bold text-slate-900">Visible Columns</span>
                      <button
                        type="button"
                        onClick={() => setVisibleColumns([...DEFAULT_VISIBLE_LEAD_COLUMNS])}
                        className="text-[11px] font-semibold text-[#008f77] hover:underline cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                    <div className="max-h-72 overflow-y-auto space-y-1">
                      {LEAD_LIST_COLUMNS.map((col) => {
                        const checked = visibleColumns.includes(col.key);
                        return (
                          <button
                            key={col.key}
                            type="button"
                            disabled={col.required}
                            onClick={() => handleToggleColumn(col.key, col.required)}
                            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-slate-50 text-xs text-slate-700 disabled:opacity-55 cursor-pointer"
                          >
                            <span>{col.label}</span>
                            {checked && <Check className="w-3.5 h-3.5 text-[#008f77]" />}
                          </button>
                        );
                      })}
                    </div>
                    <div className="pt-2 border-t border-slate-100 text-right">
                      <button
                        type="button"
                        onClick={() => setIsColumnsPopoverOpen(false)}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-950 cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Shared Filter Bar (retained across List, Kanban, and Cards) */}
        {(showAdvancedFilters || activeFilterCount > 0) && viewMode !== 'views' && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
            {/* Status */}
            <select
              id="lead-status-filter"
              value={filters.statuses?.[0] || 'ALL'}
              onChange={(e) => {
                const v = e.target.value;
                setFilters((prev) => ({
                  ...prev,
                  statuses: v === 'ALL' ? undefined : [normalizeLeadStatus(v)]
                }));
                setActiveSavedViewId(null);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6] cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              {LEAD_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {/* Agency */}
            <select
              id="lead-agency-filter"
              value={filters.agency || 'ALL'}
              onChange={(e) => {
                const v = e.target.value;
                setFilters((prev) => ({ ...prev, agency: v === 'ALL' ? undefined : v }));
                setActiveSavedViewId(null);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6] cursor-pointer max-w-[180px]"
            >
              <option value="ALL">All Agencies</option>
              {filterOptions.agencies.map((ag) => (
                <option key={ag} value={ag}>
                  {ag}
                </option>
              ))}
            </select>

            {/* Account Manager */}
            <select
              id="lead-account-manager-filter"
              value={filters.accountManagerId || 'ALL'}
              onChange={(e) => {
                const v = e.target.value;
                setFilters((prev) => ({ ...prev, accountManagerId: v === 'ALL' ? undefined : v }));
                setActiveSavedViewId(null);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6] cursor-pointer max-w-[200px]"
            >
              <option value="ALL">All Account Managers</option>
              <option value="UNASSIGNED">Unassigned</option>
              {internalTeamMembers.map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {tm.name}
                </option>
              ))}
            </select>

            {/* Destination */}
            <select
              id="lead-destination-filter"
              value={filters.destination || 'ALL'}
              onChange={(e) => {
                const v = e.target.value;
                setFilters((prev) => ({ ...prev, destination: v === 'ALL' ? undefined : v }));
                setActiveSavedViewId(null);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6] cursor-pointer max-w-[170px]"
            >
              <option value="ALL">All Destinations</option>
              {filterOptions.destinations.map((dest) => (
                <option key={dest} value={dest}>
                  {dest}
                </option>
              ))}
            </select>

            {/* Lead Source */}
            <select
              id="lead-source-filter"
              value={filters.source || 'ALL'}
              onChange={(e) => {
                const v = e.target.value;
                setFilters((prev) => ({ ...prev, source: v === 'ALL' ? undefined : v }));
                setActiveSavedViewId(null);
                setCurrentPage(1);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6] cursor-pointer"
            >
              <option value="ALL">All Sources</option>
              {filterOptions.sources.map((src) => (
                <option key={src} value={src}>
                  {src.replace(/_/g, ' ')}
                </option>
              ))}
            </select>

            {/* Date Range */}
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <input
                type="date"
                aria-label="Created From"
                value={filters.dateFrom || ''}
                onChange={(e) => {
                  setFilters((prev) => ({ ...prev, dateFrom: e.target.value || undefined }));
                  setActiveSavedViewId(null);
                  setCurrentPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6]"
              />
              <span>to</span>
              <input
                type="date"
                aria-label="Created To"
                value={filters.dateTo || ''}
                onChange={(e) => {
                  setFilters((prev) => ({ ...prev, dateTo: e.target.value || undefined }));
                  setActiveSavedViewId(null);
                  setCurrentPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700 focus:bg-white focus:outline-none focus:border-[#00C6A6]"
              />
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => handleSelectViewMode('views')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#008f77] hover:bg-teal-50 cursor-pointer"
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>Save View</span>
              </button>
              {activeFilterCount > 0 && (
                <button
                  id="reset-lead-filters-btn"
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bulk Action Bar (List View) */}
      {selectedLeadIds.length > 0 && viewMode === 'list' && (
        <div className="bg-slate-900 text-white px-5 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs">
            <span className="bg-[#00C6A6] text-slate-950 font-bold px-2.5 py-0.5 rounded-md tabular-nums">
              {selectedLeadIds.length} Selected
            </span>
            <span className="text-slate-300">Bulk actions for selected leads</span>
          </div>
          <div className="flex items-center flex-wrap gap-2 text-xs">
            <select
              value={bulkStaffId}
              onChange={(e) => {
                setBulkStaffId(e.target.value);
                if (e.target.value) handleBulkAssign(e.target.value);
              }}
              className="bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none cursor-pointer"
            >
              <option value="">Assign Account Manager...</option>
              <option value="UNASSIGN">-- Set Unassigned --</option>
              {internalTeamMembers.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </select>
            <select
              value={bulkStageId}
              onChange={(e) => {
                setBulkStageId(e.target.value);
                if (e.target.value) handleBulkStage(e.target.value);
              }}
              className="bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none cursor-pointer"
            >
              <option value="">Update Lead Status...</option>
              {LEAD_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setSelectedLeadIds([])}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              title="Clear selection"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* VIEW 1: LIST VIEW */}
      {viewMode === 'list' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-3 px-3 w-10 text-center">
                    <input
                      type="checkbox"
                      aria-label="Select all visible leads"
                      checked={
                        displayedLeads.length > 0 &&
                        displayedLeads.every((l) => selectedLeadIds.includes(l.id))
                      }
                      onChange={handleToggleSelectAllVisible}
                      className="rounded border-slate-300 text-[#008f77] focus:ring-[#008f77] cursor-pointer"
                    />
                  </th>
                  {visibleColumnDefs.map((col) => (
                    <th
                      key={col.key}
                      className={`py-3 px-3.5 whitespace-nowrap ${
                        col.key === 'actions' ? 'text-right' : ''
                      }`}
                    >
                      {col.sortable && col.sortField ? (
                        <button
                          type="button"
                          onClick={() => handleSortHeader(col.sortField)}
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                        >
                          <span>{col.shortLabel || col.label}</span>
                          <ArrowUpDown
                            className={`w-3 h-3 ${
                              sortBy === col.sortField ? 'text-[#008f77]' : 'text-slate-300'
                            }`}
                          />
                        </button>
                      ) : (
                        <span>{col.shortLabel || col.label}</span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedLeads.length === 0 ? (
                  <tr>
                    <td colSpan={visibleColumnDefs.length + 1} className="py-16 text-center">
                      <div className="max-w-sm mx-auto space-y-2.5">
                        <Search className="w-6 h-6 text-slate-300 mx-auto" />
                        <p className="text-sm font-semibold text-slate-800">
                          {isLoadingPage ? 'Loading leads...' : 'No matching leads found'}
                        </p>
                        <p className="text-xs text-slate-500">
                          Adjust your search criteria, switch saved views, or create a new lead.
                        </p>
                        {activeFilterCount > 0 && (
                          <button
                            type="button"
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Reset filters</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  displayedLeads.map((lead) => {
                    const isSelected = selectedLeadIds.includes(lead.id);
                    const agency = getLeadAgencyName(lead);
                    const mgr = accountManagerByLeadId[lead.id] || resolveLeadAccountManagerDisplay(lead, allUsers);
                    const quoteCount = quoteCountByLeadId[lead.id] ?? 0;
                    const nextFollowUp = nextFollowUpByLeadId[lead.id];
                    const canTransition = canUserTransitionLeadStatus(user, lead, lead.status, { assignedAgentIds }).allowed;

                    return (
                      <tr
                        key={lead.id}
                        onClick={() => handleOpenDetail(lead, 'overview')}
                        className={`hover:bg-slate-50/90 transition-colors cursor-pointer ${
                          isSelected ? 'bg-teal-50/35' : ''
                        }`}
                      >
                        <td className="py-3.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleSelectLead(lead.id)}
                            className="rounded border-slate-300 text-[#008f77] focus:ring-[#008f77] cursor-pointer"
                          />
                        </td>

                        {visibleColumnDefs.map((col) => {
                          switch (col.key) {
                            case 'leadNumber':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-mono font-bold text-slate-900">
                                      {lead.leadNumber || lead.id}
                                    </span>
                                    <RecordReminderIndicator
                                      entityType="LEAD"
                                      entityId={lead.id}
                                      entityReference={lead.leadNumber}
                                      currentUser={user}
                                      variant="badge"
                                      onOpenActionCenter={onOpenActionCenter}
                                    />
                                  </div>
                                </td>
                              );

                            case 'clientName':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 max-w-[210px]">
                                  <div className="font-semibold text-slate-950 truncate">
                                    {getLeadDisplayName(lead)}
                                  </div>
                                  {lead.email && (
                                    <div className="text-[11px] text-slate-400 truncate">{lead.email}</div>
                                  )}
                                </td>
                              );

                            case 'agencyName':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 max-w-[170px]">
                                  <span className="text-slate-700 font-medium truncate block">
                                    {agency || 'Direct'}
                                  </span>
                                </td>
                              );

                            case 'contactPerson':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 max-w-[160px] truncate text-slate-700">
                                  {getLeadContactPerson(lead) || '—'}
                                </td>
                              );

                            case 'clientEmail':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 max-w-[180px] truncate text-slate-600">
                                  {lead.email || '—'}
                                </td>
                              );

                            case 'clientPhone':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-600 tabular-nums">
                                  {lead.phone || '—'}
                                </td>
                              );

                            case 'destination':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap font-medium text-slate-800">
                                  {getLeadDestinationLabel(lead)}
                                </td>
                              );

                            case 'travelDates':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-600">
                                  {lead.travelDates || (lead.travelStartDate ? formatShortDate(lead.travelStartDate) : '—')}
                                </td>
                              );

                            case 'paxDetails':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-600 tabular-nums">
                                  {formatLeadPaxSummary(lead)}
                                </td>
                              );

                            case 'accountManager':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center gap-1.5 font-medium ${
                                      mgr.isUnassigned ? 'text-amber-700' : 'text-slate-800'
                                    }`}
                                  >
                                    <UserCheck
                                      className={`w-3.5 h-3.5 ${
                                        mgr.isUnassigned ? 'text-amber-500' : 'text-[#008f77]'
                                      }`}
                                    />
                                    <span>{mgr.name}</span>
                                  </span>
                                </td>
                              );

                            case 'source':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-600">
                                  {(lead.source || 'DIRECT').replace(/_/g, ' ')}
                                </td>
                              );

                            case 'status': {
                              const resolved = resolveAuthoritativeLeadStatus(lead);
                              return (
                                <td
                                  key={col.key}
                                  className="py-3.5 px-3.5 whitespace-nowrap"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      aria-label={`Status for ${lead.leadNumber}`}
                                      disabled={!canTransition || transitioningLeadId === lead.id}
                                      value={resolved.status || ''}
                                      onChange={(e) => {
                                        if (!e.target.value) return;
                                        handleInlineStatusChange(lead, e.target.value as ApprovedLeadStatusId, e);
                                      }}
                                      className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer focus:outline-none disabled:opacity-60 ${
                                        resolved.isAmbiguous
                                          ? 'bg-amber-50 text-amber-800 border-amber-300'
                                          : getLeadStatusBadgeClasses(resolved.status)
                                      }`}
                                    >
                                      {resolved.isAmbiguous && (
                                        <option value="" disabled>
                                          Review: {resolved.rawValue}
                                        </option>
                                      )}
                                      {LEAD_STATUS_OPTIONS.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </td>
                              );
                            }

                            case 'linkedQuotations':
                              return (
                                <td
                                  key={col.key}
                                  className="py-3.5 px-3.5 whitespace-nowrap"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenDetail(lead, 'quotes');
                                  }}
                                >
                                  <button
                                    type="button"
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold tabular-nums cursor-pointer transition-colors ${
                                      quoteCount > 0
                                        ? 'bg-teal-50 text-[#007a66] hover:bg-teal-100'
                                        : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                                    }`}
                                  >
                                    <FileText className="w-3 h-3" />
                                    <span>
                                      {quoteCount} {quoteCount === 1 ? 'Quote' : 'Quotes'}
                                    </span>
                                  </button>
                                </td>
                              );

                            case 'lastActivityAt':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-500 tabular-nums">
                                  {formatShortDate(lead.lastActivityAt || lead.updatedAt)}
                                </td>
                              );

                            case 'createdAt':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap text-slate-500 tabular-nums">
                                  {formatShortDate(lead.createdAt)}
                                </td>
                              );

                            case 'nextFollowUpAt':
                              return (
                                <td key={col.key} className="py-3.5 px-3.5 whitespace-nowrap tabular-nums">
                                  {nextFollowUp ? (
                                    <span className="text-amber-700 font-semibold">
                                      {formatShortDate(nextFollowUp)}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>
                              );

                            case 'actions':
                              return (
                                <td
                                  key={col.key}
                                  className="py-3.5 px-3.5 whitespace-nowrap text-right"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="inline-flex items-center justify-end gap-1">
                                    {canCreateQuote && (
                                      <button
                                        id={`list-create-quote-${lead.id}`}
                                        type="button"
                                        onClick={(e) => handleCreateQuoteForSpecificLead(lead, e)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 font-bold text-[11px] transition-colors whitespace-nowrap cursor-pointer"
                                      >
                                        <FilePlus2 className="w-3 h-3" />
                                        <span>Create Quote</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleOpenDetail(lead, 'overview')}
                                      title="Open Lead"
                                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => handleOpenEditLead(lead, e)}
                                      title="Edit Lead"
                                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                                    >
                                      <Edit className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => handleDeleteLead(lead.id, e)}
                                      title="Delete Lead"
                                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </td>
                              );

                            default:
                              return <td key={col.key} className="py-3.5 px-3.5">—</td>;
                          }
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500">
            <div className="flex items-center gap-3 tabular-nums">
              <span>
                Showing{' '}
                <strong className="text-slate-900">
                  {totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1}–
                  {Math.min(currentPage * pageSize, totalCount)}
                </strong>{' '}
                of <strong className="text-slate-900">{totalCount}</strong> leads
              </span>
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs text-slate-700 cursor-pointer"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 tabular-nums">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span className="px-2 font-semibold text-slate-700">
                Page {Math.min(currentPage, totalPages)} of {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: KANBAN VIEW */}
      {viewMode === 'kanban' && (
        <LeadKanbanBoard
          leads={displayedLeads}
          stages={stages}
          onOpenDetail={(l) => handleOpenDetail(l, 'overview')}
          onOpenEdit={handleOpenEditLead}
          onStageChange={handleStageChange}
          onOpenActionCenter={onOpenActionCenter}
          onCreateQuoteForLead={canCreateQuote ? (l) => handleCreateQuoteForSpecificLead(l) : undefined}
          quoteCountByLeadId={quoteCountByLeadId}
          nextFollowUpByLeadId={nextFollowUpByLeadId}
          accountManagerByLeadId={accountManagerByLeadId}
          canTransitionLead={(lead, targetStageId) =>
            canUserTransitionLeadStatus(user, lead, targetStageId, { assignedAgentIds }).allowed
          }
          transitioningLeadId={transitioningLeadId}
        />
      )}

      {/* VIEW 3: CARDS VIEW */}
      {viewMode === 'cards' && (
        <div className="space-y-4">
          {displayedLeads.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl py-16 text-center">
              <Search className="w-6 h-6 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-800">No matching leads found</p>
              <p className="text-xs text-slate-500 mt-1">
                Adjust filters or switch views to see other leads.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {displayedLeads.map((lead) => {
                const agency = getLeadAgencyName(lead);
                const mgr = accountManagerByLeadId[lead.id] || resolveLeadAccountManagerDisplay(lead, allUsers);
                const quoteCount = quoteCountByLeadId[lead.id] ?? 0;
                const nextFollowUp = nextFollowUpByLeadId[lead.id];

                return (
                  <div
                    key={lead.id}
                    id={`lead-card-${lead.id}`}
                    onClick={() => handleOpenDetail(lead, 'overview')}
                    className="bg-white border border-slate-200 hover:border-[#00C6A6] rounded-2xl p-5 flex flex-col justify-between gap-4 transition-colors cursor-pointer"
                  >
                    <div className="space-y-3">
                      {/* Card Top Row */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {lead.leadNumber || lead.id}
                            </span>
                            <RecordReminderIndicator
                              entityType="LEAD"
                              entityId={lead.id}
                              entityReference={lead.leadNumber}
                              currentUser={user}
                              variant="badge"
                              onOpenActionCenter={onOpenActionCenter}
                            />
                          </div>
                          <h3 className="text-sm font-bold text-slate-950 truncate mt-1">
                            {getLeadDisplayName(lead)}
                          </h3>
                        </div>

                        {(() => {
                          const resolved = resolveAuthoritativeLeadStatus(lead);
                          const cfg = resolved.status ? getLeadStatusConfig(resolved.status) : null;
                          return (
                            <span
                              className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-lg border shrink-0 ${
                                resolved.isAmbiguous
                                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                                  : getLeadStatusBadgeClasses(resolved.status)
                              }`}
                            >
                              {cfg && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: cfg.color }}
                                />
                              )}
                              <span>
                                {resolved.isAmbiguous
                                  ? `Review: ${resolved.rawValue}`
                                  : resolved.label}
                              </span>
                            </span>
                          );
                        })()}
                      </div>

                      {/* Structured Concise Metadata */}
                      <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-xs text-slate-600 pt-2 border-t border-slate-100">
                        <div className="flex items-center gap-1.5 truncate">
                          <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate font-medium text-slate-800">{agency || 'Direct'}</span>
                        </div>
                        <div className="flex items-center gap-1.5 truncate">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate font-medium text-slate-800">
                            {getLeadDestinationLabel(lead)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 truncate">
                          <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {lead.travelDates || (lead.travelStartDate ? formatShortDate(lead.travelStartDate) : 'Dates TBC')}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 tabular-nums">
                          <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{formatLeadPaxSummary(lead)}</span>
                        </div>
                      </div>

                      {/* Account Manager, Quotations, Activity & Follow-up */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                          <UserCheck
                            className={`w-3.5 h-3.5 ${
                              mgr.isUnassigned ? 'text-amber-500' : 'text-[#008f77]'
                            }`}
                          />
                          <span>{mgr.name}</span>
                        </span>
                        <span className="font-semibold text-[#008f77] tabular-nums">
                          {quoteCount} {quoteCount === 1 ? 'Quotation' : 'Quotations'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                        <span>Last activity: {formatShortDate(lead.lastActivityAt || lead.updatedAt)}</span>
                        <span className={nextFollowUp ? 'text-amber-700 font-semibold inline-flex items-center gap-1' : ''}>
                          <CalendarClock className="w-3 h-3 inline mr-0.5" />
                          {nextFollowUp ? formatShortDate(nextFollowUp) : 'No follow-up'}
                        </span>
                      </div>
                    </div>

                    {/* Card Quick Actions */}
                    <div
                      className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(lead, 'overview')}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
                        >
                          Open Lead
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(lead, 'quotes')}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
                        >
                          View Quotations
                        </button>
                      </div>

                      {canCreateQuote && (
                        <button
                          id={`card-create-quote-${lead.id}`}
                          type="button"
                          onClick={(e) => handleCreateQuoteForSpecificLead(lead, e)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          <FilePlus2 className="w-3.5 h-3.5" />
                          <span>Create Quote</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination for Cards View */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-slate-500 pt-2 tabular-nums">
              <span>
                Page {Math.min(currentPage, totalPages)} of {totalPages} ({totalCount} leads)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* VIEW 4: SAVED VIEWS & COLUMN CONFIGURATION */}
      {viewMode === 'views' && (
        <LeadSavedViewsPanel
          savedViews={savedViews}
          activeSavedViewId={activeSavedViewId}
          currentUser={user}
          canManageSharedViews={canManageSharedViews}
          currentFilters={filters}
          currentSortBy={sortBy}
          currentSortDir={sortDir}
          currentVisibleColumns={visibleColumns}
          preferredViewMode={lastDataViewMode}
          onApplyPreset={handleApplyPreset}
          onApplySavedView={handleApplySavedView}
          onCreateView={async (payload) => {
            const res = await createLeadSavedView(payload, user);
            if (res.ok) {
              await reloadSavedViews();
              setActiveSavedViewId(res.view.id);
              showToast('info', `Saved view "${res.view.name}" created.`);
              return { ok: true };
            }
            return { ok: false, error: res.ok === false ? res.error : 'Unable to save view.' };
          }}
          onUpdateView={async (viewId, patch) => {
            const res = await updateLeadSavedView(viewId, patch, user);
            if (res.ok) {
              await reloadSavedViews();
              showToast('info', `Saved view "${patch.name}" updated.`);
              return { ok: true };
            }
            return { ok: false, error: res.ok === false ? res.error : 'Unable to update view.' };
          }}
          onDeleteView={async (viewId) => {
            const res = await deleteLeadSavedView(viewId);
            if (res.ok) {
              if (activeSavedViewId === viewId) setActiveSavedViewId('preset_all_leads');
              await reloadSavedViews();
              showToast('info', 'Saved view deleted.');
              return { ok: true };
            }
            return { ok: false, error: res.error };
          }}
          onChangeVisibleColumns={(cols) => setVisibleColumns(cols)}
          onResetColumns={() => setVisibleColumns([...DEFAULT_VISIBLE_LEAD_COLUMNS])}
        />
      )}

      {/* Create Quote for Existing Lead Modal */}
      <CreateQuoteForLeadModal
        isOpen={isCreateQuoteModalOpen}
        leads={localLeads}
        quoteCountByLeadId={quoteCountByLeadId}
        onClose={() => setIsCreateQuoteModalOpen(false)}
        onSelectLead={(lead) => handleCreateQuoteForSpecificLead(lead)}
      />

      {/* Create / Edit Lead Modal */}
      {isEditModalOpen && (
        <LeadEditModal
          lead={editingLead}
          isOpen={isEditModalOpen}
          onClose={() => {
            setIsEditModalOpen(false);
            setEditingLead(null);
          }}
          onSaved={(savedLead) => {
            setLocalLeads(db.getLeadsAuthorized(user));
            if (selectedLead && (savedLead.id === selectedLead.id || savedLead.leadNumber === selectedLead.leadNumber)) {
              setSelectedLead(savedLead);
            }
            refreshBackendPage();
          }}
        />
      )}
    </div>
  );
};
