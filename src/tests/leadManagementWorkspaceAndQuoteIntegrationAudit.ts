import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canCallerAccessLead,
  canCallerManageSharedViews,
  canCallerSeeInternalCosts,
  computeLeadManagementMetrics,
  filterAndSortLeads,
  sanitizeLeadForCaller,
  sanitizeQuotationSummaryForCaller,
  validateLeadTransitionPayload,
  validateSavedViewPayload
} from '../../server/leadManagementService';
import {
  canUserAccessLeadRecord,
  canUserManageSharedLeadViews,
  canUserTransitionLeadStatus
} from '../services/permissionEngine';
import {
  LEAD_LIST_COLUMNS,
  LEAD_PRESET_VIEWS,
  computeClientSideLeadMetrics,
  resolveLeadAccountManagerDisplay
} from '../services/leadManagementService';
import {
  getLeadStatusLabel,
  formatLeadStageDisplayName,
  normalizeLeadStatus
} from '../services/crmOperationsEngine';
import { AppDatabase } from '../services/db';
import type { TravelLead, User, Quotation } from '../types';

async function runAudit() {
  let passed = 0;
  const check = (label: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  [PASS] ${label}`);
  };

  console.log('\n=== Lead Management Full-Page Workspace, Views & Create Quote Integration Audit ===\n');

  const superAdmin: User = {
    id: 'uid-super-admin',
    name: 'Master Admin',
    email: 'business@theunbound.in',
    role: 'SUPER_ADMIN',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z'
  };

  const regularAdmin: User = {
    id: 'uid-admin-1',
    name: 'Operations Admin',
    email: 'ops.admin@theunbound.in',
    role: 'ADMIN',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z'
  };

  const teamMemberA: User = {
    id: 'uid-tm-a',
    name: 'Aiko Tanaka',
    email: 'aiko@theunbound.in',
    role: 'TEAM_MEMBER',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z',
    permissions: {
      canAccessFinancials: false
    }
  };

  const teamMemberB: User = {
    id: 'uid-tm-b',
    name: 'Kenji Sato',
    email: 'kenji@theunbound.in',
    role: 'TEAM_MEMBER',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z'
  };

  const b2bAgentAssignedToA: User = {
    id: 'uid-agent-a1',
    name: 'Riya Kapoor',
    email: 'riya@luxuryagency.com',
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z',
    agencyName: 'Aurora Travel Co',
    accountManagerUid: teamMemberA.id,
    accountManagerName: teamMemberA.name
  };

  const b2bAgentSiblingSameAgency: User = {
    id: 'uid-agent-a2',
    name: 'Dev Mehta',
    email: 'dev@luxuryagency.com',
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-01T00:00:00.000Z',
    agencyName: 'Aurora Travel Co',
    accountManagerUid: teamMemberB.id,
    accountManagerName: teamMemberB.name
  };

  const sampleLeads: TravelLead[] = [
    {
      id: 'lead-audit-1',
      leadNumber: 'LED-2026-9001',
      contactName: 'Sora Takahashi',
      email: 'sora@example.com',
      phone: '+81-90-1111-2222',
      agencyName: 'Aurora Travel Co',
      source: 'B2B_PARTNER',
      status: 'NEW',
      stageId: 'NEW_ENQUIRY',
      stageName: 'New Enquiry',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '10 Nov 2026 - 18 Nov 2026',
      travelStartDate: '2026-11-10',
      travelEndDate: '2026-11-18',
      paxAdults: 2,
      paxChildren: 1,
      paxInfants: 0,
      travelRequirements: 'Private Kyoto cultural experiences',
      responsibleAgentId: b2bAgentAssignedToA.id,
      assignedAgentId: b2bAgentAssignedToA.id,
      assignedTeamMemberId: teamMemberA.id,
      assignedTeamMemberNameSnapshot: teamMemberA.name,
      notes: [],
      estimatedBudget: 12000,
      expectedMargin: 2400,
      currency: 'USD',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      lastActivityAt: '2026-11-02T10:00:00.000Z',
      nextFollowUpAt: '2026-11-03T10:00:00.000Z'
    },
    {
      id: 'lead-audit-2',
      leadNumber: 'LED-2026-9002',
      contactName: 'Elena Rossi',
      email: 'elena@example.com',
      phone: '+39-333-444-5555',
      agencyName: 'Aurora Travel Co',
      source: 'WEBSITE',
      status: 'QUALIFIED',
      stageId: 'REQUIREMENTS_COLLECTED',
      stageName: 'Customisation Required',
      destinationId: 'bali',
      destinationName: 'Bali',
      travelDates: '05 Dec 2026 - 12 Dec 2026',
      travelStartDate: '2026-12-05',
      travelEndDate: '2026-12-12',
      paxAdults: 4,
      paxChildren: 0,
      travelRequirements: 'Private villa + Ubud yacht day',
      responsibleAgentId: b2bAgentSiblingSameAgency.id,
      assignedAgentId: b2bAgentSiblingSameAgency.id,
      assignedTeamMemberId: teamMemberB.id,
      assignedTeamMemberNameSnapshot: teamMemberB.name,
      linkedQuotationIds: ['qt-audit-existing'],
      quotationCount: 1,
      notes: [],
      estimatedBudget: 18500,
      expectedMargin: 3700,
      currency: 'USD',
      createdAt: '2026-11-02T09:00:00.000Z',
      updatedAt: '2026-11-04T09:00:00.000Z',
      lastActivityAt: '2026-11-04T09:00:00.000Z'
    },
    {
      id: 'lead-audit-3',
      leadNumber: 'LED-2026-9003',
      contactName: 'Liam Chen',
      email: 'liam@example.com',
      phone: '+65-8888-9999',
      source: 'QUOTATION_SAVED',
      status: 'BOOKING_SUBMITTED',
      stageId: 'BOOKING_EXPECTED',
      stageName: 'Booking Requested',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '20 Jan 2027 - 27 Jan 2027',
      paxAdults: 2,
      paxChildren: 0,
      travelRequirements: 'Hokkaido winter luxury ski',
      notes: [],
      estimatedBudget: 24000,
      currency: 'USD',
      createdAt: '2026-11-03T08:00:00.000Z',
      updatedAt: '2026-11-05T08:00:00.000Z'
    }
  ];

  // 1. Canonical status & label preservation ("Customisation required" never "Qualified")
  check('Preserves Customisation required display label for canonical CUSTOMISATION_REQUIRED status', () => {
    assert.equal(normalizeLeadStatus('QUALIFIED'), 'CUSTOMISATION_REQUIRED');
    assert.equal(normalizeLeadStatus('Customisation Required'), 'CUSTOMISATION_REQUIRED');
    assert.equal(getLeadStatusLabel('CUSTOMISATION_REQUIRED'), 'Customisation required');
    assert.equal(getLeadStatusLabel('QUALIFIED'), 'Customisation required');
    assert.equal(formatLeadStageDisplayName('Qualified'), 'Customisation required');
  });

  // 2. Built-in presets & 17-column list definitions
  check('Provides all 9 operational preset views and 17 list columns built strictly on the 8 approved statuses', () => {
    assert.equal(LEAD_PRESET_VIEWS.length, 9);
    const customisationPreset = LEAD_PRESET_VIEWS.find((p) => p.id === 'preset_customisation_required');
    assert.ok(customisationPreset);
    assert.equal(customisationPreset.name, 'Customisation required');
    assert.deepEqual(customisationPreset.filters.statuses, ['CUSTOMISATION_REQUIRED']);
    assert.equal(LEAD_LIST_COLUMNS.length, 17);
  });

  // 3. Strict RBAC & user-level Account Manager isolation
  check('Enforces user-level Account Manager scoping and prevents sibling-agent agency leakage', () => {
    const assignedToA = new Set([b2bAgentAssignedToA.id]);
    assert.equal(canCallerAccessLead({ uid: teamMemberA.id, role: 'TEAM_MEMBER', email: teamMemberA.email, approvalStatus: 'APPROVED' }, sampleLeads[0], assignedToA), true);
    // Sibling B2B agent belongs to same agency "Aurora Travel Co" but different Account Manager (teamMemberB)
    assert.equal(canCallerAccessLead({ uid: teamMemberA.id, role: 'TEAM_MEMBER', email: teamMemberA.email, approvalStatus: 'APPROVED' }, sampleLeads[1], assignedToA), false);
    assert.equal(canCallerAccessLead({ uid: teamMemberA.id, role: 'TEAM_MEMBER', email: teamMemberA.email, approvalStatus: 'APPROVED' }, sampleLeads[2], assignedToA), false);

    // Frontend permissionEngine mirrors backend scoping
    assert.equal(canUserAccessLeadRecord(teamMemberA, sampleLeads[0], { assignedAgentIds: assignedToA }), true);
    assert.equal(canUserAccessLeadRecord(teamMemberA, sampleLeads[1], { assignedAgentIds: assignedToA }), false);
    assert.equal(canUserAccessLeadRecord(regularAdmin, sampleLeads[1], { assignedAgentIds: new Set() }), true);
    assert.equal(canUserTransitionLeadStatus(teamMemberA, sampleLeads[1], 'CONTACTED', { assignedAgentIds: assignedToA }).allowed, false);
    assert.equal(canUserTransitionLeadStatus(teamMemberA, sampleLeads[0], 'CONTACTED', { assignedAgentIds: assignedToA }).allowed, true);
  });

  // 4. User-level Account Manager display resolution
  check('Resolves Assigned Account Manager cleanly from direct assignment or user-level agent mapping', () => {
    const leadWithoutDirectStaff: Partial<TravelLead> = {
      id: 'lead-via-agent',
      responsibleAgentId: b2bAgentAssignedToA.id
    };
    const resolved = resolveLeadAccountManagerDisplay(leadWithoutDirectStaff, [
      teamMemberA,
      teamMemberB,
      b2bAgentAssignedToA,
      b2bAgentSiblingSameAgency
    ]);
    assert.equal(resolved.uid, teamMemberA.id);
    assert.equal(resolved.name, teamMemberA.name);
    assert.equal(resolved.isUnassigned, false);
  });

  // 5. Saved Views permission & schema validation
  check('Validates saved views schema and restricts SHARED views strictly to Admins', () => {
    assert.equal(canCallerManageSharedViews({ role: 'SUPER_ADMIN', email: superAdmin.email, approvalStatus: 'APPROVED' }), true);
    assert.equal(canCallerManageSharedViews({ role: 'ADMIN', email: regularAdmin.email, approvalStatus: 'APPROVED' }), true);
    assert.equal(canCallerManageSharedViews({ role: 'TEAM_MEMBER', email: teamMemberA.email, approvalStatus: 'APPROVED' }), false);
    assert.equal(canUserManageSharedLeadViews(teamMemberA), false);
    assert.equal(canUserManageSharedLeadViews(regularAdmin), true);

    const badEmpty = validateSavedViewPayload({ name: '   ', visibility: 'PERSONAL', viewMode: 'list' });
    assert.equal(badEmpty.valid, false);

    const goodShared = validateSavedViewPayload({
      name: 'Japan Customisations',
      visibility: 'SHARED',
      viewMode: 'kanban',
      filters: { destination: 'Japan', statuses: ['Customisation Required'] },
      sortBy: 'updatedAt',
      sortDir: 'desc'
    });
    assert.equal(goodShared.valid, true);
    assert.deepEqual(goodShared.normalized?.filters?.statuses, ['CUSTOMISATION_REQUIRED']);
  });

  // 6. Real KPI calculation & server-side filter/sort accuracy
  check('Computes accurate real KPI metrics and backend filter/sort results', () => {
    const refNow = Date.parse('2026-11-03T12:00:00.000Z');
    const backendMetrics = computeLeadManagementMetrics(sampleLeads, refNow);
    assert.equal(backendMetrics.totalLeads, 3);
    assert.equal(backendMetrics.newLeads, 1);
    assert.equal(backendMetrics.customisationRequired, 1);
    assert.equal(backendMetrics.quotationsCreated, 1);
    assert.equal(backendMetrics.followUpDue, 1);
    assert.equal(backendMetrics.convertedLeads, 1);

    const clientMetrics = computeClientSideLeadMetrics(sampleLeads, [], [], refNow);
    assert.deepEqual(clientMetrics, backendMetrics);

    const filtered = filterAndSortLeads(
      sampleLeads,
      { destination: 'Japan', sortBy: 'createdAt', sortDir: 'asc' },
      { uid: superAdmin.id, role: 'SUPER_ADMIN', email: superAdmin.email, approvalStatus: 'APPROVED' }
    );
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].id, 'lead-audit-1');
    assert.equal(filtered[1].id, 'lead-audit-3');
  });

  // 7. Internal cost / margin stripping for unprivileged internal staff
  check('Strips internal margin and nett cost fields from lead & quotation summaries for non-financial staff', () => {
    assert.equal(
      canCallerSeeInternalCosts({
        role: 'TEAM_MEMBER',
        email: teamMemberA.email,
        approvalStatus: 'APPROVED',
        permissions: { canAccessFinancials: false }
      }),
      false
    );
    const sanitizedLead = sanitizeLeadForCaller(sampleLeads[0], false);
    assert.equal('expectedMargin' in sanitizedLead, false);

    const sanitizedQuote = sanitizeQuotationSummaryForCaller(
      {
        id: 'qt-1',
        quoteNumber: 'QT-2026-001',
        title: 'Japan Luxury',
        version: 2,
        status: 'QUOTED',
        currency: 'USD',
        totalSellingPrice: 12000,
        totalNetCost: 9600,
        internalProfit: 2400
      },
      true
    );
    assert.equal(sanitizedQuote.totalSellingPrice, 12000);
    assert.equal('totalNetCost' in (sanitizedQuote as any), false);
    assert.equal('internalProfit' in (sanitizedQuote as any), false);
  });

  // 8. Transition payload validation
  check('Validates Kanban/status transition payloads and resolves canonical stage names', () => {
    const validStage = validateLeadTransitionPayload({
      stageId: 'CUSTOMISATION_REQUIRED',
      source: 'KANBAN',
      expectedUpdatedAt: '2026-11-02T10:00:00.000Z'
    });
    assert.equal(validStage.valid, true);
    assert.equal(validStage.targetStatus, 'CUSTOMISATION_REQUIRED');
    assert.equal(validStage.targetStageName, 'Customisation required');
    assert.equal(validStage.source, 'KANBAN');

    const invalidStage = validateLeadTransitionPayload({ stageId: 'NON_EXISTENT_STAGE' });
    assert.equal(invalidStage.valid, false);
  });

  // 9. Multi-quotation per lead linkage without duplicating lead or overwriting historical versions
  check('Links multiple quotations to the same Lead ID without duplicating leads or dropping prior quotations', () => {
    const db = AppDatabase.getInstance();
    const leadId = `lead-multi-${Date.now()}`;
    const leadNumber = `LED-2026-M${Math.floor(100 + Math.random() * 899)}`;
    const now = new Date().toISOString();

    const createdLead: TravelLead = {
      id: leadId,
      leadNumber,
      contactName: 'Kenzo Watanabe',
      email: 'kenzo@example.com',
      phone: '+81-80-2222-3333',
      agencyName: 'Sakura Concierge',
      source: 'B2B_PARTNER',
      status: 'QUALIFIED',
      stageId: 'REQUIREMENTS_COLLECTED',
      stageName: 'Customisation Required',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '01 Oct 2026 - 08 Oct 2026',
      paxAdults: 2,
      paxChildren: 0,
      travelRequirements: 'Tokyo & Hakone ryokan',
      notes: [],
      estimatedBudget: 15000,
      currency: 'USD',
      createdAt: now,
      updatedAt: now
    };
    db.saveLead(createdLead, superAdmin);

    const quote1: Quotation = {
      id: `qt-multi-1-${Date.now()}`,
      quoteNumber: `QT-2026-A1`,
      title: 'Japan Option A - 5 Star',
      clientName: createdLead.contactName,
      clientEmail: createdLead.email,
      destination: createdLead.destinationName,
      startDate: '2026-10-01',
      endDate: '2026-10-08',
      currency: 'USD',
      totalPrice: 14800,
      totalSellingPrice: 14800,
      status: 'DRAFT',
      version: 1,
      leadId,
      linkedLeadId: leadId,
      leadNumber,
      items: [],
      createdAt: now,
      updatedAt: now
    } as any;

    const quote2: Quotation = {
      id: `qt-multi-2-${Date.now()}`,
      quoteNumber: `QT-2026-B2`,
      title: 'Japan Option B - Ultra Luxury',
      clientName: createdLead.contactName,
      clientEmail: createdLead.email,
      destination: createdLead.destinationName,
      startDate: '2026-10-01',
      endDate: '2026-10-08',
      currency: 'USD',
      totalPrice: 21500,
      totalSellingPrice: 21500,
      status: 'DRAFT',
      version: 1,
      leadId,
      linkedLeadId: leadId,
      leadNumber,
      items: [],
      createdAt: now,
      updatedAt: now
    } as any;

    db.saveQuote(quote1, superAdmin);
    db.updateQuotationLeadId(quote1.id, leadId, superAdmin);
    db.saveQuote(quote2, superAdmin);
    db.updateQuotationLeadId(quote2.id, leadId, superAdmin);

    const refreshedLead = db.getLeadById(leadId);
    assert.ok(refreshedLead);
    assert.equal(refreshedLead.quotationCount, 2);
    assert.ok(refreshedLead.linkedQuotationIds?.includes(quote1.id));
    assert.ok(refreshedLead.linkedQuotationIds?.includes(quote2.id));
    assert.equal(refreshedLead.latestQuotationId, quote2.id);

    const linkedQuotes = db.getQuotesForLead(leadId, superAdmin);
    assert.equal(linkedQuotes.length, 2);
    assert.ok(linkedQuotes.some((q) => q.id === quote1.id && q.leadId === leadId));
    assert.ok(linkedQuotes.some((q) => q.id === quote2.id && q.leadId === leadId));

    // Verify no duplicate lead created
    const matchingLeads = db.getLeads().filter((l) => l.leadNumber === leadNumber);
    assert.equal(matchingLeads.length, 1);

    // Cleanup test records
    db.deleteLead(leadId, superAdmin);
  });

  // 10. Static verification: all 4 views & Create Quote wiring exist in LeadManager & AdminCMSHub
  check('Static UI wiring audit: four view controls, Create Quote CTAs, and zero hardcoded Qualified labels', () => {
    const leadMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/LeadManager.tsx'), 'utf-8');
    const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/LeadKanbanBoard.tsx'), 'utf-8');
    const quotesTabSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCMS/leads/LeadQuotesTab.tsx'), 'utf-8');
    const builderSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/B2BAgentPortal/UnifiedB2BQuotationBuilder.tsx'), 'utf-8');

    assert.ok(leadMgrSrc.includes('List View') && leadMgrSrc.includes('Kanban View') && leadMgrSrc.includes('Cards View') && leadMgrSrc.includes('Views'));
    assert.ok(leadMgrSrc.includes('Manage enquiries, track opportunities, create quotations and monitor booking conversions.'));
    assert.ok(leadMgrSrc.includes('onCreateQuoteForLead'));
    assert.ok(kanbanSrc.includes('onCreateQuoteForLead'));
    assert.ok(quotesTabSrc.includes('Create Another Quote'));
    assert.ok(builderSrc.includes('builder-linked-lead-banner'));
    assert.ok(builderSrc.includes('linkQuotationToLeadBackend'));
    assert.equal(/>Qualified</.test(leadMgrSrc), false);
    assert.equal(/>Qualified</.test(kanbanSrc), false);
  });

  console.log(`\nAll ${passed} Lead Management & Create Quote integration assertions PASSED.\n`);
}

runAudit().catch((err) => {
  console.error('\n[AUDIT FAILED]', err);
  process.exit(1);
});
