/**
 * Comprehensive 17-Scenario Regression Audit:
 * Unified Lead Status System (Exact 8 Approved Statuses) & Kanban Drag-vs-Click Separation
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  APPROVED_LEAD_STATUSES,
  DEFAULT_LEAD_STAGES,
  LEAD_STATUS_CONFIG_MAP,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_OPTIONS,
  getLeadStatusBadgeClasses,
  getLeadStatusConfig,
  getLeadStatusLabel,
  isApprovedLeadStatus,
  mapLegacyLeadStatus,
  migrateLeadRecordStatus,
  normalizeLeadStatus,
  parseApprovedLeadStatusOrNull,
  resolveAuthoritativeLeadStatus
} from '../services/crmOperationsEngine';
import { AppDatabase, safeStorage } from '../services/db';
import {
  computeLeadManagementMetrics,
  sanitizeLeadForCaller,
  validateLeadTransitionPayload
} from '../../server/leadManagementService';
import {
  LEAD_PRESET_VIEWS,
  applyClientSideLeadFilters,
  computeClientSideLeadMetrics
} from '../services/leadManagementService';
import {
  KANBAN_DRAG_MOVE_THRESHOLD_PX,
  createKanbanCardInteractionGuard
} from '../components/AdminCMS/LeadKanbanBoard';
import type { ApprovedLeadStatusId, TravelLead, User } from '../types';

// In-memory localStorage polyfill for headless Node verification
const memoryStore = new Map<string, string>();
if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = {
    getItem: (key: string) => (memoryStore.has(key) ? memoryStore.get(key)! : null),
    setItem: (key: string, value: string) => {
      memoryStore.set(key, String(value));
    },
    removeItem: (key: string) => {
      memoryStore.delete(key);
    },
    clear: () => {
      memoryStore.clear();
    },
    key: (index: number) => Array.from(memoryStore.keys())[index] ?? null,
    get length() {
      return memoryStore.size;
    }
  };
}

async function runUnifiedAudit() {
  let passed = 0;
  const check = (scenario: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  [PASS] ${scenario}`);
  };

  console.log('\n=== Unified Lead Status & Kanban Stage Movement Regression Suite ===\n');

  const EXPECTED_STATUSES: Array<{ id: ApprovedLeadStatusId; label: string; order: number }> = [
    { id: 'NEW_LEAD', label: 'New Lead', order: 1 },
    { id: 'QUOTE_SHARED', label: 'Quote Shared', order: 2 },
    { id: 'QUOTE_DOWNLOADED', label: 'Quote Downloaded', order: 3 },
    { id: 'CUSTOMISATION_REQUIRED', label: 'Customisation required', order: 4 },
    { id: 'FOLLOWING_UP', label: 'Following Up', order: 5 },
    { id: 'CANCELLED', label: 'Cancelled', order: 6 },
    { id: 'BOOKED_OUTSIDE', label: 'Booked Outside', order: 7 },
    { id: 'CONVERTED', label: 'Converted', order: 8 }
  ];

  // Scenario 1: Exact 8 approved statuses with exact spelling, spacing, capitalisation & order
  check('1. Single authoritative config contains exact 8 approved statuses in exact order & casing', () => {
    assert.equal(APPROVED_LEAD_STATUSES.length, 8);
    assert.equal(LEAD_STATUS_OPTIONS.length, 8);
    assert.equal(DEFAULT_LEAD_STAGES.length, 8);

    EXPECTED_STATUSES.forEach((exp, idx) => {
      const cfg = APPROVED_LEAD_STATUSES[idx];
      assert.equal(cfg.id, exp.id);
      assert.equal(cfg.label, exp.label);
      assert.equal(cfg.order, exp.order);
      assert.equal(cfg.isActive, true);
      assert.ok(cfg.color.startsWith('#'));
      assert.ok(cfg.badgeClass.length > 0);
      assert.equal(LEAD_STATUS_LABELS[exp.id], exp.label);
      assert.equal(getLeadStatusLabel(exp.id), exp.label);
      assert.equal(getLeadStatusConfig(exp.id).color, cfg.color);
      assert.equal(getLeadStatusBadgeClasses(exp.id), cfg.badgeClass);
      assert.equal(DEFAULT_LEAD_STAGES[idx].id, exp.id);
      assert.equal(DEFAULT_LEAD_STAGES[idx].name, exp.label);
      assert.equal(DEFAULT_LEAD_STAGES[idx].defaultLeadStatus, exp.id);
    });
  });

  // Scenario 2: Zero extra / invented statuses accepted
  check('2. Strict validator rejects non-approved or invented status values', () => {
    assert.equal(isApprovedLeadStatus('CUSTOMISATION_REQUIRED'), true);
    assert.equal(isApprovedLeadStatus('QUALIFIED'), false);
    assert.equal(isApprovedLeadStatus('ON_HOLD'), false);
    assert.equal(parseApprovedLeadStatusOrNull('ON_HOLD'), null);
    assert.equal(parseApprovedLeadStatusOrNull('CUSTOM_VIP_STAGE'), null);
    assert.equal(parseApprovedLeadStatusOrNull(''), null);
    assert.equal(parseApprovedLeadStatusOrNull('Customisation required'), 'CUSTOMISATION_REQUIRED');
  });

  // Scenario 3: Kanban drag-vs-click deterministic state machine — drag/drop NEVER opens Lead Details
  check('3. Kanban drag gesture NEVER opens Lead Details (even when browser fires trailing synthetic click)', () => {
    const guard = createKanbanCardInteractionGuard(KANBAN_DRAG_MOVE_THRESHOLD_PX);
    guard.onPointerDown('lead-1', 100, 100);
    guard.onPointerMove(120, 105);
    guard.onDragStart('lead-1');
    guard.onDrop();
    guard.onDragEnd();

    // Trailing synthetic click right after dragEnd must be suppressed deterministically (no setTimeout needed)
    assert.equal(guard.shouldOpenLeadOnClick('lead-1'), false);
  });

  // Scenario 4: Pointer movement beyond threshold suppresses click even without HTML5 dragstart
  check('4. Pointer drag movement > threshold (6px) suppresses card click', () => {
    const guard = createKanbanCardInteractionGuard(6);
    guard.onPointerDown('lead-2', 200, 200);
    guard.onPointerMove(210, 200); // 10px > 6px
    guard.onPointerUp();
    assert.equal(guard.shouldOpenLeadOnClick('lead-2'), false);
  });

  // Scenario 5: Clean stationary click opens Lead Details after a previous drag completes
  check('5. Normal stationary click (<= 6px, no drag) cleanly opens Lead Details even right after a prior drag', () => {
    const guard = createKanbanCardInteractionGuard(6);
    // First perform a drag
    guard.onPointerDown('lead-1', 50, 50);
    guard.onDragStart('lead-1');
    guard.onDrop();
    guard.onDragEnd();
    assert.equal(guard.shouldOpenLeadOnClick('lead-1'), false);

    // Next user intentionally clicks stationary card
    guard.onPointerDown('lead-1', 150, 150);
    guard.onPointerMove(152, 151); // ~2.2px <= 6px
    guard.onPointerUp();
    assert.equal(guard.shouldOpenLeadOnClick('lead-1'), true);
  });

  // Scenario 6: Interactive child controls (Open button / Quote button / Advance button) do not double-trigger card click
  check('6. Interactive child controls suppress parent card click handler', () => {
    const guard = createKanbanCardInteractionGuard(6);
    guard.onPointerDown('lead-3', 10, 10);
    guard.onPointerUp();
    assert.equal(guard.shouldOpenLeadOnClick('lead-3', { isInteractiveTarget: true }), false);
    assert.equal(guard.shouldOpenLeadOnClick('lead-3', { defaultPrevented: true }), false);
  });

  // Scenario 7: Backend transition validation accepts all 8 statuses and rejects invalid/mismatched payloads
  check('7. Backend validateLeadTransitionPayload accepts all 8 statuses & rejects invalid or conflicting payloads', () => {
    for (const exp of EXPECTED_STATUSES) {
      const res = validateLeadTransitionPayload({ status: exp.id, stageId: exp.id, source: 'KANBAN' });
      assert.equal(res.valid, true);
      assert.equal(res.targetStatus, exp.id);
      assert.equal(res.targetStageId, exp.id);
      assert.equal(res.targetStageName, exp.label);
      assert.equal(res.source, 'KANBAN');
    }

    assert.equal(validateLeadTransitionPayload({ status: 'INVENTED_STATUS' }).valid, false);
    assert.equal(validateLeadTransitionPayload({ stageId: 'ON_HOLD' }).valid, false);
    assert.equal(
      validateLeadTransitionPayload({ status: 'NEW_LEAD', stageId: 'CONVERTED' }).valid,
      false
    );
    assert.equal(validateLeadTransitionPayload({}).valid, false);
  });

  // Setup DB test actors & leads
  const db = AppDatabase.getInstance();
  const adminUser: User = {
    id: 'uid-admin-unified',
    name: 'Super Admin',
    email: 'business@theunbound.in',
    role: 'SUPER_ADMIN',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  const unauthorizedTeamMember: User = {
    id: 'uid-tm-unassigned',
    name: 'Unassigned Staff',
    email: 'staff@theunbound.in',
    role: 'TEAM_MEMBER',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z'
  };

  const nowIso = new Date().toISOString();

  // Scenario 8 & 9: Non-destructive, idempotent legacy migration (maps unambiguous + flags ambiguous)
  check('8 & 9. Non-destructive, idempotent legacy data migration preserves history and flags ambiguous records', () => {
    const legacyFixtures: TravelLead[] = [
      {
        id: 'mig-1',
        leadNumber: 'LED-MIG-001',
        contactName: 'Legacy New',
        email: 'a@test.com',
        phone: '111',
        source: 'WEBSITE',
        status: 'NEW',
        stageId: 'NEW_ENQUIRY',
        stageName: 'New Enquiry',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Tokyo',
        notes: [],
        timeline: [{ id: 'tl-keep-1', type: 'CUSTOM_ACTIVITY', title: 'Original Note', description: 'Keep me', timestamp: '2026-01-01T00:00:00.000Z', performedBy: 'System' }],
        estimatedBudget: 5000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-2',
        leadNumber: 'LED-MIG-002',
        contactName: 'Legacy Qualified',
        email: 'b@test.com',
        phone: '222',
        source: 'WEBSITE',
        status: 'QUALIFIED',
        stageId: 'REQUIREMENTS_COLLECTED',
        stageName: 'Qualified',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Kyoto',
        notes: [],
        timeline: [],
        estimatedBudget: 8000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-3',
        leadNumber: 'LED-MIG-003',
        contactName: 'Legacy Quoted',
        email: 'c@test.com',
        phone: '333',
        source: 'QUOTATION_SAVED',
        status: 'PROPOSAL_SAVED',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Osaka',
        notes: [],
        timeline: [],
        estimatedBudget: 9000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-4',
        leadNumber: 'LED-MIG-004',
        contactName: 'Legacy Contacted',
        email: 'd@test.com',
        phone: '444',
        source: 'WEBSITE',
        status: 'CONTACTED',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Hokkaido',
        notes: [],
        timeline: [],
        estimatedBudget: 10000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-5',
        leadNumber: 'LED-MIG-005',
        contactName: 'Legacy Lost',
        email: 'e@test.com',
        phone: '555',
        source: 'WEBSITE',
        status: 'LOST',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Nara',
        notes: [],
        timeline: [],
        estimatedBudget: 6000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-6',
        leadNumber: 'LED-MIG-006',
        contactName: 'Legacy Won',
        email: 'f@test.com',
        phone: '666',
        source: 'BOOKING_SUBMISSION',
        status: 'BOOKING_SUBMITTED',
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Fuji',
        notes: [],
        timeline: [],
        estimatedBudget: 15000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead,
      {
        id: 'mig-7',
        leadNumber: 'LED-MIG-007',
        contactName: 'Ambiguous Custom Legacy',
        email: 'g@test.com',
        phone: '777',
        source: 'WEBSITE',
        status: 'CUSTOM_HOLD_LEGACY' as any,
        destinationId: 'japan',
        destinationName: 'Japan',
        travelDates: '2026-10-01',
        paxAdults: 2,
        travelRequirements: 'Okinawa',
        notes: [],
        timeline: [],
        estimatedBudget: 7000,
        currency: 'USD',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      } as TravelLead
    ];

    safeStorage.setItem('theunbound_db_leads', JSON.stringify(legacyFixtures));
    (db as any).memoryCache.delete('leads');

    const run1 = db.migrateLegacyLeadStatuses(adminUser);
    assert.equal(run1.totalScanned, 7);
    assert.equal(run1.migrated, 6);
    assert.equal(run1.flaggedForReview, 1);
    assert.equal(run1.unchanged, 0);

    // Verify exact mapped statuses & preserved createdAt/timeline
    const afterMig = db.getLeads();
    assert.equal(afterMig.length, 7); // Zero records deleted
    assert.equal(afterMig.find(l => l.id === 'mig-1')?.status, 'NEW_LEAD');
    assert.equal(afterMig.find(l => l.id === 'mig-1')?.timeline?.length, 1);
    assert.equal(afterMig.find(l => l.id === 'mig-1')?.createdAt, '2026-01-01T00:00:00.000Z');
    assert.equal(afterMig.find(l => l.id === 'mig-2')?.status, 'CUSTOMISATION_REQUIRED');
    assert.equal(afterMig.find(l => l.id === 'mig-2')?.stageName, 'Customisation required');
    assert.equal(afterMig.find(l => l.id === 'mig-3')?.status, 'QUOTE_SHARED');
    assert.equal(afterMig.find(l => l.id === 'mig-4')?.status, 'FOLLOWING_UP');
    assert.equal(afterMig.find(l => l.id === 'mig-5')?.status, 'CANCELLED');
    assert.equal(afterMig.find(l => l.id === 'mig-6')?.status, 'CONVERTED');

    // Ambiguous record flagged cleanly without guessing
    const ambig = afterMig.find(l => l.id === 'mig-7')!;
    assert.equal(ambig.statusReviewRequired, true);
    assert.equal(ambig.legacyStatusRaw, 'CUSTOM_HOLD_LEGACY');
    assert.equal(resolveAuthoritativeLeadStatus(ambig).isAmbiguous, true);

    // Second run must be a pure idempotent no-op
    const run2 = db.migrateLegacyLeadStatuses(adminUser);
    assert.equal(run2.migrated, 0);
    assert.equal(run2.flaggedForReview, 0);
    assert.equal(run2.unchanged, 7);
  });

  // Scenario 10 & 11: Multi-source sequential transitions preserve full chronological statusHistory & sync views
  check('10 & 11. Sequential transitions (Kanban -> List View -> Lead Details) sync status/stage and append chronological statusHistory', () => {
    const move1 = db.updateLeadStage('mig-1', 'QUOTE_SHARED', adminUser, 'Moved on Kanban', 'KANBAN');
    assert.ok(move1);
    assert.equal(move1.lead.status, 'QUOTE_SHARED');
    assert.equal(move1.lead.stageId, 'QUOTE_SHARED');
    assert.equal(move1.lead.stageName, 'Quote Shared');

    const move2 = db.updateLeadStatus('mig-1', 'QUOTE_DOWNLOADED', adminUser, 'PDF downloaded', 'LIST_VIEW');
    assert.ok(move2);
    assert.equal(move2.status, 'QUOTE_DOWNLOADED');
    assert.equal(move2.stageId, 'QUOTE_DOWNLOADED');
    assert.equal(move2.stageName, 'Quote Downloaded');

    const move3 = db.updateLeadStatus('mig-1', 'BOOKED_OUTSIDE', adminUser, 'Booked directly elsewhere', 'LEAD_DETAILS');
    assert.ok(move3);
    assert.equal(move3.status, 'BOOKED_OUTSIDE');
    assert.equal(move3.stageId, 'BOOKED_OUTSIDE');
    assert.equal(move3.stageName, 'Booked Outside');

    // Verify all transitions preserved chronologically (migration + 3 transitions = 4 entries)
    const history = move3.statusHistory || [];
    assert.equal(history.length, 4);
    assert.equal(history[1].source, 'KANBAN');
    assert.equal(history[1].newStatus, 'QUOTE_SHARED');
    assert.equal(history[1].changedByUid, adminUser.id);
    assert.equal(history[2].source, 'LIST_VIEW');
    assert.equal(history[2].previousStatus, 'QUOTE_SHARED');
    assert.equal(history[2].newStatus, 'QUOTE_DOWNLOADED');
    assert.equal(history[3].source, 'LEAD_DETAILS');
    assert.equal(history[3].previousStatus, 'QUOTE_DOWNLOADED');
    assert.equal(history[3].newStatus, 'BOOKED_OUTSIDE');
  });

  // Scenario 12: Reload/re-read retains updated status, synchronized stage, and status history
  check('12. Reloading from persisted storage retains updated status, synced stage, and statusHistory', () => {
    const snapshot = JSON.parse(JSON.stringify(db.getLeads()));
    safeStorage.setItem('theunbound_db_leads', JSON.stringify(snapshot));
    (db as any).memoryCache.delete('leads');

    const reloaded = db.getLeadById('mig-1');
    assert.ok(reloaded);
    assert.equal(reloaded.status, 'BOOKED_OUTSIDE');
    assert.equal(reloaded.stageId, 'BOOKED_OUTSIDE');
    assert.equal(reloaded.stageName, 'Booked Outside');
    assert.equal(reloaded.statusHistory?.length, 4);
  });

  // Scenario 13: Duplicate no-op transitions do not create redundant history entries
  check('13. Duplicate transition to the exact same status does not create duplicate statusHistory entries', () => {
    const beforeCount = db.getLeadById('mig-1')?.statusHistory?.length || 0;
    const dupRes = db.updateLeadStatus('mig-1', 'BOOKED_OUTSIDE', adminUser, undefined, 'KANBAN');
    assert.ok(dupRes);
    assert.equal(dupRes.statusHistory?.length, beforeCount);
  });

  // Scenario 14: RBAC & invalid status rejection leave lead status unchanged (rollback/preservation)
  check('14. Unauthorized user or invalid status leaves lead status unchanged without corrupting state', () => {
    const before = db.getLeadById('mig-2')!;
    const blockedAuth = db.updateLeadStatus('mig-2', 'CONVERTED', unauthorizedTeamMember, undefined, 'KANBAN');
    assert.equal(blockedAuth, null);

    const blockedInvalid = db.updateLeadStatus('mig-2', 'INVALID_FAKE_STATUS' as any, adminUser, undefined, 'KANBAN');
    assert.equal(blockedInvalid, null);

    const after = db.getLeadById('mig-2')!;
    assert.equal(after.status, before.status);
    assert.equal(after.stageId, before.stageId);
  });

  // Scenario 15: Admin resolving an ambiguous legacy record clears statusReviewRequired & records history
  check('15. Resolving an ambiguous legacy lead assigns approved status and clears statusReviewRequired', () => {
    const resolved = db.updateLeadStatus('mig-7', 'FOLLOWING_UP', adminUser, 'Reviewed by Admin', 'LEAD_DETAILS');
    assert.ok(resolved);
    assert.equal(resolved.status, 'FOLLOWING_UP');
    assert.equal(resolved.stageId, 'FOLLOWING_UP');
    assert.equal(resolved.stageName, 'Following Up');
    assert.equal(resolved.statusReviewRequired, false);
    assert.equal(resolved.statusHistory?.[resolved.statusHistory.length - 1]?.previousStatus, 'CUSTOM_HOLD_LEGACY');
  });

  // Scenario 16: Backend & Client metrics and Saved Views filtering stay 100% synchronised across all 8 statuses
  check('16. Backend and Client Lead Management metrics & filters align identically across all 8 statuses', () => {
    const allLeads = db.getLeads();
    const refNow = Date.now();
    const backendMetrics = computeLeadManagementMetrics(allLeads, refNow);
    const clientMetrics = computeClientSideLeadMetrics(allLeads, [], [], refNow);

    assert.deepEqual(clientMetrics.byStatus, backendMetrics.byStatus);
    assert.equal(backendMetrics.totalLeads, 7);
    assert.equal(backendMetrics.byStatus?.BOOKED_OUTSIDE, 1);
    assert.equal(backendMetrics.byStatus?.CUSTOMISATION_REQUIRED, 1);
    assert.equal(backendMetrics.byStatus?.QUOTE_SHARED, 1);
    assert.equal(backendMetrics.byStatus?.FOLLOWING_UP, 2);
    assert.equal(backendMetrics.byStatus?.CANCELLED, 1);
    assert.equal(backendMetrics.byStatus?.CONVERTED, 1);

    // Filter by Booked Outside
    const bookedOutsideOnly = applyClientSideLeadFilters(
      allLeads,
      { statuses: ['BOOKED_OUTSIDE'] },
      'updatedAt',
      'desc',
      adminUser
    );
    assert.equal(bookedOutsideOnly.length, 1);
    assert.equal(bookedOutsideOnly[0].id, 'mig-1');

    // Preset view check
    const customPreset = LEAD_PRESET_VIEWS.find(p => p.id === 'preset_customisation_required');
    assert.equal(customPreset?.name, 'Customisation required');
    assert.deepEqual(customPreset?.filters.statuses, ['CUSTOMISATION_REQUIRED']);

    // Sanitizer preserves unified status/stage
    const sanitized = sanitizeLeadForCaller(allLeads.find(l => l.id === 'mig-2')!, false);
    assert.equal(sanitized.status, 'CUSTOMISATION_REQUIRED');
    assert.equal(sanitized.stageId, 'CUSTOMISATION_REQUIRED');
    assert.equal(sanitized.stageName, 'Customisation required');
  });

  // Scenario 17: Static source verification — zero duplicate status badge maps, zero setTimeout drag hacks, consumedDeepLinkRef present
  check('17. Static code audit: zero duplicate status maps, zero setTimeout drag workarounds, deep-link reopen guard present', () => {
    const leadMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/LeadManager.tsx'), 'utf-8');
    const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/LeadKanbanBoard.tsx'), 'utf-8');
    const detailSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/LeadDetailDrawer.tsx'), 'utf-8');
    const metricsGridSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/overview/KeyBusinessMetricsGrid.tsx'), 'utf-8');

    // No duplicate local getStatusBadge / getStatusBadgeClasses definitions
    assert.equal(/function getStatusBadgeClasses/.test(leadMgrSrc), false);
    assert.equal(/const getStatusBadge\s*=/.test(detailSrc), false);

    // Unified helper usage across all core views
    assert.ok(leadMgrSrc.includes('getLeadStatusBadgeClasses'));
    assert.ok(kanbanSrc.includes('getLeadStatusBadgeClasses'));
    assert.ok(detailSrc.includes('getLeadStatusBadgeClasses'));
    assert.ok(detailSrc.includes('lead-status-history-card'));

    // Deterministic drag-vs-click separation (no setTimeout in LeadKanbanBoard)
    assert.ok(kanbanSrc.includes('createKanbanCardInteractionGuard'));
    assert.ok(kanbanSrc.includes('kanban-open-lead-'));
    assert.equal(/\bsetTimeout\s*\(/.test(kanbanSrc), false);

    // Deep-link auto-reopen fix & optimistic rollback in LeadManager
    assert.ok(leadMgrSrc.includes('consumedDeepLinkRef'));
    assert.ok(leadMgrSrc.includes('optimisticStatusByLeadId'));
    assert.ok(leadMgrSrc.includes('inFlightTransitionsRef'));

    // Zero hardcoded wrong-case "Customisation Required" in core Lead UI & KeyBusinessMetricsGrid
    assert.equal(leadMgrSrc.includes('Customisation Required'), false);
    assert.equal(kanbanSrc.includes('Customisation Required'), false);
    assert.equal(detailSrc.includes('Customisation Required'), false);
    assert.equal(metricsGridSrc.includes('Customisation Required'), false);
  });

  // Also test mapLegacyLeadStatus directly on edge cases
  check('Bonus: mapLegacyLeadStatus covers all documented unambiguous mappings', () => {
    const cases: Array<[string, ApprovedLeadStatusId]> = [
      ['NEW', 'NEW_LEAD'],
      ['QUALIFIED', 'CUSTOMISATION_REQUIRED'],
      ['QUOTED', 'QUOTE_SHARED'],
      ['PROPOSAL_SAVED', 'QUOTE_SHARED'],
      ['QUOTE_CREATED', 'QUOTE_SHARED'],
      ['QUOTE_DOWNLOADED', 'QUOTE_DOWNLOADED'],
      ['CONTACTED', 'FOLLOWING_UP'],
      ['FOLLOW_UP', 'FOLLOWING_UP'],
      ['LOST', 'CANCELLED'],
      ['ARCHIVED', 'CANCELLED'],
      ['BOOKED_OUTSIDE', 'BOOKED_OUTSIDE'],
      ['WON', 'CONVERTED'],
      ['BOOKED', 'CONVERTED'],
      ['CONFIRMED', 'CONVERTED'],
      ['COMPLETED', 'CONVERTED'],
      ['BOOKING_SUBMITTED', 'CONVERTED']
    ];
    for (const [legacy, expected] of cases) {
      const m = mapLegacyLeadStatus(legacy);
      assert.equal(m.isAmbiguous, false);
      assert.equal(m.status, expected);
    }
    const unknown = mapLegacyLeadStatus('SOME_CUSTOM_STATUS');
    assert.equal(unknown.isAmbiguous, true);
    assert.equal(unknown.status, null);
  });

  console.log(`\nAll ${passed} unified Lead Status & Kanban regression checks PASSED.\n`);
}

runUnifiedAudit().catch((err) => {
  console.error('\n[UNIFIED LEAD STATUS AUDIT FAILED]', err);
  process.exit(1);
});
