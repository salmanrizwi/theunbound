import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AppDatabase } from '../../../services/db';
import {
  Booking,
  TravelLead,
  Quotation,
  Product,
  Hotel,
  User,
  Supplier,
  AuditLog,
  CalendarTask,
  CurrencyCode
} from '../../../types';
import {
  DashboardMetricsService,
  DateRangeOption,
  PerformanceGranularity,
  KeyBusinessMetrics,
  BusinessPerformanceData,
  NeedsAttentionItem,
  AuthoritativeFinancialSnapshot,
  TeamWorkloadSummary,
  DashboardNavigationFilter
} from '../../../services/dashboardMetricsService';
import {
  DASHBOARD_SECTION_MAP,
  DashboardColumnSpan,
  DashboardLayoutConfig,
  DashboardSectionId,
  areDashboardLayoutsEqual,
  buildDashboardLayoutRows,
  createDefaultDashboardLayoutConfig,
  loadDashboardLayoutPreferenceAsync,
  loadLocalDashboardLayout,
  moveDashboardSectionByDelta,
  reorderDashboardSections,
  saveDashboardLayoutPreferenceAsync,
  setAllDashboardSectionsExpanded,
  setDashboardSectionColumnSpan,
  toggleDashboardSectionExpanded
} from '../../../services/dashboardLayoutService';
import { executeOperationalHorizonQuery } from '../../../services/bookingManagementEngine';
import { formatDisplayMoney } from '../../../services/displayCurrencyService';
import { useDisplayCurrency } from '../../../context/DisplayCurrencyContext';
import { toast } from '../../../services/toastService';

import { OverviewHeader } from './OverviewHeader';
import { DashboardSectionShell } from './DashboardSectionShell';
import { KeyBusinessMetricsGrid } from './KeyBusinessMetricsGrid';
import { NeedsAttentionSection } from './NeedsAttentionSection';
import { BusinessPerformanceSection } from './BusinessPerformanceSection';
import { FinancialSnapshotSection } from './FinancialSnapshotSection';
import { OperationalHorizonSection } from './OperationalHorizonSection';
import { TeamWorkloadAndTasksSection } from './TeamWorkloadAndTasksSection';
import { QuickActionLaunchpadSection } from './QuickActionLaunchpadSection';
import { QuotationOperationsLaunchpadSection } from './QuotationOperationsLaunchpadSection';
import { AuditStreamSection } from './AuditStreamSection';
import { B2BAgentActivitySection } from './B2BAgentActivitySection';
import {
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  type DashboardAgentActivitySettings
} from '../../../services/b2bAgentActivityEngine';
import { subscribeToDashboardAgentActivitySettings } from '../../../services/b2bAgentActivityApiService';

interface OperationsCommandCenterProps {
  currentUser: User | null;
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
  onLoadQuote?: (quote: Quotation) => void;
  onViewProduct?: (productId: string) => void;
}

export const OperationsCommandCenter: React.FC<OperationsCommandCenterProps> = ({
  currentUser,
  onNavigate
}) => {
  const db = AppDatabase.getInstance();
  const metricsService = DashboardMetricsService.getInstance();
  const currentUid = currentUser?.id || null;

  const { displayCurrency, fxVersion, canEditDisplayCurrency, setGlobalDisplayCurrency } =
    useDisplayCurrency();

  const [dbTick, setDbTick] = useState(0);
  const [selectedDateRange, setSelectedDateRange] = useState<DateRangeOption>('THIS_MONTH');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');
  const [granularity, setGranularity] = useState<PerformanceGranularity>('MONTHLY');
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // ============================================================================
  // PERSISTENT CONFIGURABLE DASHBOARD LAYOUT STATE
  // ============================================================================
  const [layoutConfig, setLayoutConfig] = useState<DashboardLayoutConfig>(() => {
    return (
      loadLocalDashboardLayout(currentUid) ||
      createDefaultDashboardLayoutConfig(currentUid || 'anonymous')
    );
  });
  const [savedLayoutConfig, setSavedLayoutConfig] = useState<DashboardLayoutConfig>(() => {
    return (
      loadLocalDashboardLayout(currentUid) ||
      createDefaultDashboardLayoutConfig(currentUid || 'anonymous')
    );
  });
  const [isLayoutEditMode, setIsLayoutEditMode] = useState<boolean>(false);
  const [isSavingLayout, setIsSavingLayout] = useState<boolean>(false);
  const [draggingSectionId, setDraggingSectionId] = useState<DashboardSectionId | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<DashboardSectionId | null>(null);
  const hydratedUidRef = useRef<string | null>(null);

  // Live System Settings for B2B Agent Activity & Performance (applies dynamically without restart)
  const [agentActivitySettings, setAgentActivitySettings] = useState<DashboardAgentActivitySettings>(
    DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS
  );
  const [agentActivityCollapsedSummary, setAgentActivityCollapsedSummary] = useState<string>(
    'Live online agents, registrations & booking performance'
  );

  useEffect(() => {
    const unsub = subscribeToDashboardAgentActivitySettings((nextSettings) => {
      setAgentActivitySettings(nextSettings);
    });
    return () => unsub();
  }, []);

  // Hydrate persisted per-UID layout from local cache + Firestore (/users/{uid}.adminDashboardLayout)
  useEffect(() => {
    let cancelled = false;
    const uidKey = currentUid || '__anonymous__';
    if (hydratedUidRef.current === uidKey) return;
    hydratedUidRef.current = uidKey;

    const immediate =
      loadLocalDashboardLayout(currentUid) ||
      createDefaultDashboardLayoutConfig(currentUid || 'anonymous');
    setLayoutConfig(immediate);
    setSavedLayoutConfig(immediate);

    if (!currentUid) return;

    loadDashboardLayoutPreferenceAsync(currentUid)
      .then(({ config }) => {
        if (cancelled) return;
        setLayoutConfig(config);
        setSavedLayoutConfig(config);
      })
      .catch((err) => {
        console.warn('[OperationsCommandCenter] Failed to hydrate persisted dashboard layout:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [currentUid]);

  const hasUnsavedLayoutChanges = useMemo(
    () => !areDashboardLayoutsEqual(layoutConfig, savedLayoutConfig),
    [layoutConfig, savedLayoutConfig]
  );

  const allSectionsExpanded = useMemo(
    () => layoutConfig.sections.every((s) => s.isExpanded),
    [layoutConfig.sections]
  );

  const persistLayoutNow = useCallback(
    async (nextConfig: DashboardLayoutConfig, silent = false) => {
      setIsSavingLayout(true);
      try {
        const res = await saveDashboardLayoutPreferenceAsync(currentUid, nextConfig);
        setLayoutConfig(res.config);
        setSavedLayoutConfig(res.config);
        if (!silent) {
          if (res.savedRemotely) {
            toast.success('Dashboard layout saved to your Admin profile.');
          } else if (res.savedLocally) {
            toast.info('Layout saved locally (cloud profile sync unavailable).');
          }
        }
      } catch (err: any) {
        if (!silent) {
          toast.error(err?.message || 'Could not save dashboard layout.');
        }
      } finally {
        setIsSavingLayout(false);
      }
    },
    [currentUid]
  );

  const handleSaveLayout = useCallback(async () => {
    await persistLayoutNow(layoutConfig, false);
    setIsLayoutEditMode(false);
  }, [layoutConfig, persistLayoutNow]);

  const handleResetLayout = useCallback(async () => {
    const defaults = createDefaultDashboardLayoutConfig(currentUid || 'anonymous');
    setLayoutConfig(defaults);
    await persistLayoutNow(defaults, true);
    toast.success('Dashboard restored to default full-width layout.');
  }, [currentUid, persistLayoutNow]);

  // Independent section expand/collapse — auto-persisted so collapse preferences survive refresh/logout/login
  const handleToggleSectionExpand = useCallback(
    (sectionId: DashboardSectionId) => {
      setLayoutConfig((prev) => {
        const next = toggleDashboardSectionExpanded(
          prev,
          sectionId,
          undefined,
          currentUid || 'anonymous'
        );
        if (!isLayoutEditMode) {
          void saveDashboardLayoutPreferenceAsync(currentUid, next).then((res) => {
            setSavedLayoutConfig(res.config);
          });
        }
        return next;
      });
    },
    [currentUid, isLayoutEditMode]
  );

  const handleToggleExpandAll = useCallback(() => {
    const targetExpanded = !allSectionsExpanded;
    setLayoutConfig((prev) => {
      const next = setAllDashboardSectionsExpanded(
        prev,
        targetExpanded,
        currentUid || 'anonymous'
      );
      if (!isLayoutEditMode) {
        void saveDashboardLayoutPreferenceAsync(currentUid, next).then((res) => {
          setSavedLayoutConfig(res.config);
        });
      }
      return next;
    });
  }, [allSectionsExpanded, currentUid, isLayoutEditMode]);

  const handleMoveUp = useCallback(
    (sectionId: DashboardSectionId) => {
      setLayoutConfig((prev) =>
        moveDashboardSectionByDelta(prev, sectionId, -1, currentUid || 'anonymous')
      );
    },
    [currentUid]
  );

  const handleMoveDown = useCallback(
    (sectionId: DashboardSectionId) => {
      setLayoutConfig((prev) =>
        moveDashboardSectionByDelta(prev, sectionId, 1, currentUid || 'anonymous')
      );
    },
    [currentUid]
  );

  const handleChangeColumnSpan = useCallback(
    (sectionId: DashboardSectionId, span: DashboardColumnSpan) => {
      setLayoutConfig((prev) =>
        setDashboardSectionColumnSpan(prev, sectionId, span, currentUid || 'anonymous')
      );
    },
    [currentUid]
  );

  // Drag-and-drop handlers
  const handleDragStart = useCallback((sectionId: DashboardSectionId) => {
    setDraggingSectionId(sectionId);
  }, []);

  const handleDragOver = useCallback(
    (e: React.DragEvent, targetSectionId: DashboardSectionId) => {
      e.preventDefault();
      if (draggingSectionId && draggingSectionId !== targetSectionId) {
        setDragOverSectionId(targetSectionId);
      }
    },
    [draggingSectionId]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent, targetSectionId: DashboardSectionId) => {
      e.preventDefault();
      if (!draggingSectionId || draggingSectionId === targetSectionId) {
        setDraggingSectionId(null);
        setDragOverSectionId(null);
        return;
      }

      setLayoutConfig((prev) => {
        const ordered = [...prev.sections].sort((a, b) => a.order - b.order);
        const targetIndex = ordered.findIndex((s) => s.sectionId === targetSectionId);
        if (targetIndex === -1) return prev;
        return reorderDashboardSections(
          prev,
          draggingSectionId,
          targetIndex,
          currentUid || 'anonymous'
        );
      });

      setDraggingSectionId(null);
      setDragOverSectionId(null);
    },
    [draggingSectionId, currentUid]
  );

  const handleDragEnd = useCallback(() => {
    setDraggingSectionId(null);
    setDragOverSectionId(null);
  }, []);

  // ============================================================================
  // LIVE AUTHORITATIVE MODULE SUBSCRIPTIONS
  // ============================================================================
  useEffect(() => {
    const unsub = db.subscribeToCollections(
      [
        'bookings',
        'leads',
        'saved_quotes',
        'products',
        'hotels',
        'system_users',
        'suppliers',
        'calendar_tasks',
        'audit_logs'
      ],
      () => {
        setDbTick((t) => t + 1);
        setLastUpdated(new Date());
      }
    );
    return () => unsub();
  }, [db]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setDbTick((t) => t + 1);
    setLastUpdated(new Date());
    setTimeout(() => setIsRefreshing(false), 300);
  };

  // Authoritative Records directly from source collections
  const bookings: Booking[] = useMemo(() => db.getAllBookings(), [db, dbTick]);
  const leads: TravelLead[] = useMemo(() => db.getLeads(), [db, dbTick]);
  const quotes: Quotation[] = useMemo(() => db.getAllSavedQuotes(), [db, dbTick]);
  const products: Product[] = useMemo(() => db.getProducts(), [db, dbTick]);
  const hotels: Hotel[] = useMemo(() => db.getHotels(), [db, dbTick]);
  const users: User[] = useMemo(() => db.getUsers(), [db, dbTick]);
  const suppliers: Supplier[] = useMemo(() => db.getSuppliers(), [db, dbTick]);
  const tasks: CalendarTask[] = useMemo(() => db.getCalendarTasks(), [db, dbTick]);
  const auditLogs: AuditLog[] = useMemo(() => db.getAuditLogs(), [db, dbTick]);

  // Financial & internal cost clearance check
  const isAuthorizedForFinance = useMemo(() => {
    if (!currentUser) return false;
    const role = String(currentUser.role || '').toUpperCase();
    return (
      role === 'ADMIN' ||
      role === 'SUPER_ADMIN' ||
      role === 'FINANCE' ||
      currentUser.permissions?.canAccessFinancials === true
    );
  }, [currentUser]);

  // Period comparison for Key Business Metrics & optional Custom Range Business Performance
  const comparison = useMemo(() => {
    return metricsService.getDateInterval(selectedDateRange, customStartDate, customEndDate);
  }, [metricsService, selectedDateRange, customStartDate, customEndDate]);

  // 1. Key Business Metrics
  const keyMetrics: KeyBusinessMetrics = useMemo(() => {
    return metricsService.calculateKeyMetrics({
      bookings,
      leads,
      quotes,
      users,
      suppliers,
      currentUser,
      comparison,
      baseCurrency: displayCurrency
    });
  }, [
    metricsService,
    bookings,
    leads,
    quotes,
    users,
    suppliers,
    currentUser,
    comparison,
    displayCurrency,
    fxVersion
  ]);

  // 2. Business Performance & Conversion Funnel (Unified Central Reporting Context)
  const businessPerformance: BusinessPerformanceData = useMemo(() => {
    return metricsService.calculateBusinessPerformance({
      bookings,
      leads,
      quotes,
      products,
      comparison,
      granularity,
      baseCurrency: displayCurrency,
      isAuthorizedForFinance,
      useExplicitComparisonRange:
        selectedDateRange === 'CUSTOM' && Boolean(customStartDate) && Boolean(customEndDate)
    });
  }, [
    metricsService,
    bookings,
    leads,
    quotes,
    products,
    comparison,
    granularity,
    displayCurrency,
    fxVersion,
    isAuthorizedForFinance,
    selectedDateRange,
    customStartDate,
    customEndDate
  ]);

  // 3. Needs Attention Items (Record-level, grouped, deduplicated)
  const needsAttentionItems: NeedsAttentionItem[] = useMemo(() => {
    return metricsService.calculateNeedsAttention({
      leads,
      quotes,
      bookings,
      suppliers,
      tasks,
      users,
      baseCurrency: displayCurrency,
      isAuthorizedForFinance
    });
  }, [
    metricsService,
    leads,
    quotes,
    bookings,
    suppliers,
    tasks,
    users,
    displayCurrency,
    fxVersion,
    isAuthorizedForFinance
  ]);

  // 4. Authoritative Financial Snapshot (Delegates to resolveAuthoritativeBookingFinancials)
  const financialSnapshot: AuthoritativeFinancialSnapshot = useMemo(() => {
    return metricsService.calculateAuthoritativeFinancialSnapshot({
      bookings,
      currency: displayCurrency,
      isAuthorizedForFinance
    });
  }, [metricsService, bookings, displayCurrency, fxVersion, isAuthorizedForFinance]);

  // 5. Team Workload Summary (Per active internal team member + totals + unassigned queue)
  const teamWorkload: TeamWorkloadSummary = useMemo(() => {
    return metricsService.calculateTeamWorkloadSummary({
      users,
      leads,
      bookings,
      tasks
    });
  }, [metricsService, users, leads, bookings, tasks]);

  // Lightweight collapsed summary count for Operational Horizon (Next 7 Days)
  const horizonCollapsedSummary = useMemo(() => {
    const activeForHorizon = bookings.filter(
      (b) =>
        b &&
        !b.isDeleted &&
        !b.isArchived &&
        String(b.status || '').toUpperCase() !== 'CANCELLED'
    );
    const res = executeOperationalHorizonQuery(activeForHorizon, tasks, products, hotels, {
      datePreset: 'NEXT_7_DAYS',
      pageSize: 1
    });
    const unconfirmed =
      (res.metrics?.pendingConfirmations || 0) +
      (res.metrics?.missingSuppliers || 0);
    const catReview =
      res.metrics?.categoryReviewCount > 0
        ? ` · ${res.metrics.categoryReviewCount} category review`
        : '';
    return `${res.totalCount} scheduled (7d) · ${unconfirmed} unconfirmed${catReview}`;
  }, [bookings, tasks, products, hotels]);

  const handleCurrencyChange = async (curr: CurrencyCode) => {
    if (!canEditDisplayCurrency) {
      toast.error('Only authorised Administrators can change the Global Display Currency.');
      return;
    }
    const res = await setGlobalDisplayCurrency(curr, currentUser);
    if (res.success && !res.unchanged) {
      toast.success(`Display currency updated to ${curr}`);
    } else if (!res.success && res.error) {
      toast.error(res.error);
    }
  };

  // Collapsed summary builder per section ID
  const getCollapsedSummary = useCallback(
    (sectionId: DashboardSectionId): string => {
      switch (sectionId) {
        case 'key_business_metrics': {
          const rev = isAuthorizedForFinance
            ? keyMetrics.bookingValue.hasUnavailableRates && keyMetrics.bookingValue.convertedCount === 0
              ? 'FX unavailable'
              : formatDisplayMoney(keyMetrics.bookingValue.confirmedValue, displayCurrency)
            : 'Restricted';
          return `${keyMetrics.totalBookings.activeBookings} active bookings · ${keyMetrics.totalLeads.pendingCount} pending leads · ${rev}`;
        }
        case 'b2b_agent_activity':
          return agentActivityCollapsedSummary;
        case 'needs_attention': {
          const overdueCount = needsAttentionItems.filter((i) => i.dueState === 'OVERDUE').length;
          return needsAttentionItems.length === 0
            ? 'All clear · 0 open alerts'
            : `${needsAttentionItems.length} open alert${needsAttentionItems.length === 1 ? '' : 's'}${overdueCount > 0 ? ` · ${overdueCount} overdue` : ''}`;
        }
        case 'business_performance':
          return `${businessPerformance.reportingContext.interval} · ${businessPerformance.funnel.leads} leads → ${businessPerformance.funnel.bookings} bookings (${businessPerformance.funnel.overallConversionRate}%)`;
        case 'financial_snapshot': {
          if (!financialSnapshot.isAuthorized) {
            return 'Restricted to Finance & Admin';
          }
          const outText =
            financialSnapshot.hasUnavailableRates && financialSnapshot.convertedCount === 0
              ? 'FX unavailable'
              : formatDisplayMoney(financialSnapshot.outstandingAmount, financialSnapshot.currency);
          return `${financialSnapshot.dueGroupCounts.OVERDUE} overdue · ${financialSnapshot.dueGroupCounts.DUE_TODAY} due today · ${outText} outstanding`;
        }
        case 'operational_horizon':
          return horizonCollapsedSummary;
        case 'team_workload':
          return `${teamWorkload.members.length} team members · ${teamWorkload.totals.pendingLeadsCount} pending leads · ${teamWorkload.totals.pendingTasksCount} tasks`;
        case 'quick_actions':
          return '7 Admin CMS module shortcuts';
        case 'quotation_operations':
          return `${quotes.length} saved quotation${quotes.length === 1 ? '' : 's'} · 8 quick workflows`;
        case 'audit_stream':
          return `${auditLogs.length} logged audit event${auditLogs.length === 1 ? '' : 's'}`;
        default:
          return '';
      }
    },
    [
      isAuthorizedForFinance,
      keyMetrics,
      displayCurrency,
      needsAttentionItems,
      businessPerformance,
      financialSnapshot,
      horizonCollapsedSummary,
      teamWorkload,
      quotes.length,
      auditLogs.length
    ]
  );

  // Render section body by stable Section ID
  const renderSectionContent = useCallback(
    (sectionId: DashboardSectionId, columnSpan: DashboardColumnSpan): React.ReactNode => {
      switch (sectionId) {
        case 'key_business_metrics':
          return (
            <KeyBusinessMetricsGrid
              metrics={keyMetrics}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
            />
          );
        case 'b2b_agent_activity':
          return (
            <B2BAgentActivitySection
              currentUser={currentUser}
              allUsers={users}
              displayCurrency={displayCurrency}
              settings={agentActivitySettings}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
              onSummarySnapshot={setAgentActivityCollapsedSummary}
            />
          );
        case 'needs_attention':
          return (
            <NeedsAttentionSection items={needsAttentionItems} onNavigate={onNavigate} />
          );
        case 'business_performance':
          return (
            <BusinessPerformanceSection
              performance={businessPerformance}
              onSelectGranularity={setGranularity}
              baseCurrency={displayCurrency}
              isAuthorizedForFinance={isAuthorizedForFinance}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
            />
          );
        case 'financial_snapshot':
          return (
            <FinancialSnapshotSection
              snapshot={financialSnapshot}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
            />
          );
        case 'operational_horizon':
          return (
            <OperationalHorizonSection
              bookings={bookings}
              tasks={tasks}
              products={products}
              hotels={hotels}
              canViewInternalCosts={isAuthorizedForFinance}
              onNavigate={onNavigate}
            />
          );
        case 'team_workload':
          return (
            <TeamWorkloadAndTasksSection
              workload={teamWorkload}
              tasks={tasks}
              onNavigate={onNavigate}
            />
          );
        case 'quick_actions':
          return (
            <QuickActionLaunchpadSection
              currentUser={currentUser}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
            />
          );
        case 'quotation_operations':
          return (
            <QuotationOperationsLaunchpadSection
              currentUser={currentUser}
              columnSpan={columnSpan}
              onNavigate={onNavigate}
            />
          );
        case 'audit_stream':
          return <AuditStreamSection auditLogs={auditLogs} onNavigate={onNavigate} />;
        default:
          return null;
      }
    },
    [
      keyMetrics,
      needsAttentionItems,
      businessPerformance,
      displayCurrency,
      isAuthorizedForFinance,
      financialSnapshot,
      bookings,
      tasks,
      products,
      hotels,
      teamWorkload,
      currentUser,
      users,
      agentActivitySettings,
      auditLogs,
      onNavigate
    ]
  );

  // Ordered sections & responsive row grouping (Full-width default; explicit Half-width pairs)
  // Respects System Settings sectionEnabled toggle dynamically without mutating saved layout order
  const orderedSections = useMemo(
    () =>
      [...layoutConfig.sections]
        .filter((s) => !(s.sectionId === 'b2b_agent_activity' && agentActivitySettings.sectionEnabled === false))
        .sort((a, b) => a.order - b.order),
    [layoutConfig.sections, agentActivitySettings.sectionEnabled]
  );

  const layoutRows = useMemo(
    () => buildDashboardLayoutRows(orderedSections),
    [orderedSections]
  );

  return (
    <div id="cms-operations-command-center" className="space-y-5 pb-12">
      {/* Command Centre Header, KPI Period/Currency Controls & Layout Manager */}
      <OverviewHeader
        currentUser={currentUser}
        selectedDateRange={selectedDateRange}
        onSelectDateRange={setSelectedDateRange}
        customStartDate={customStartDate}
        customEndDate={customEndDate}
        onChangeCustomStart={setCustomStartDate}
        onChangeCustomEnd={setCustomEndDate}
        selectedCurrency={displayCurrency}
        onSelectCurrency={handleCurrencyChange}
        lastUpdated={lastUpdated}
        onRefresh={handleRefresh}
        isRefreshing={isRefreshing}
        comparisonLabel={comparison.label}
        onNavigate={onNavigate}
        isLayoutEditMode={isLayoutEditMode}
        hasUnsavedLayoutChanges={hasUnsavedLayoutChanges}
        isSavingLayout={isSavingLayout}
        allSectionsExpanded={allSectionsExpanded}
        onToggleLayoutEditMode={() => setIsLayoutEditMode((v) => !v)}
        onSaveLayout={handleSaveLayout}
        onResetLayout={handleResetLayout}
        onToggleExpandAll={handleToggleExpandAll}
      />

      {/* Configurable Dashboard Sections — Full-Width Default, Explicit Two-Column Pairing */}
      <div className="space-y-5">
        {layoutRows.map((row) => (
          <div
            key={row.rowKey}
            className={
              row.isTwoColumn
                ? 'grid grid-cols-1 lg:grid-cols-2 gap-5 items-start'
                : 'w-full'
            }
          >
            {row.items.map((item) => {
              const def = DASHBOARD_SECTION_MAP[item.sectionId];
              if (!def) return null;

              const isFirst = item.order === 0;
              const isLast = item.order === orderedSections.length - 1;

              return (
                <DashboardSectionShell
                  key={item.sectionId}
                  sectionId={item.sectionId}
                  title={def.title}
                  description={def.description}
                  collapsedSummary={getCollapsedSummary(item.sectionId)}
                  columnSpan={item.columnSpan}
                  isExpanded={item.isExpanded}
                  isLayoutEditMode={isLayoutEditMode}
                  isFirst={isFirst}
                  isLast={isLast}
                  isDragging={draggingSectionId === item.sectionId}
                  isDragOver={dragOverSectionId === item.sectionId}
                  onToggleExpand={handleToggleSectionExpand}
                  onMoveUp={handleMoveUp}
                  onMoveDown={handleMoveDown}
                  onChangeColumnSpan={handleChangeColumnSpan}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDrop={handleDrop}
                  onDragEnd={handleDragEnd}
                >
                  {renderSectionContent(item.sectionId, item.columnSpan)}
                </DashboardSectionShell>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
