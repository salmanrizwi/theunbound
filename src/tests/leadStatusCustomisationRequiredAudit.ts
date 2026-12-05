/**
 * Automated End-to-End Verification Audit:
 * Unified Lead Status ("Customisation required" & Exact 8 Approved Statuses)
 *
 * Verifies:
 * 1. Exact 8 approved statuses with exact spelling, spacing, and capitalisation ("Customisation required").
 * 2. Legacy QUALIFIED / Qualified / Customisation Required values map cleanly to CUSTOMISATION_REQUIRED -> "Customisation required".
 * 3. Admin filtering & search by "Customisation required" works across canonical and legacy tokens.
 * 4. B2B Agents see "Customisation required" per authorization permissions with internal notes stripped.
 * 5. Lead creation, editing, and status changes persist after reload and log "Customisation required" in statusHistory & timeline.
 * 6. Kanban stages match the exact 8 approved statuses without extra stages.
 * 7. Dashboard analytics & metrics count CUSTOMISATION_REQUIRED accurately.
 */

import fs from 'fs';
import path from 'path';
import {
  APPROVED_LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_OPTIONS,
  DEFAULT_LEAD_STAGES,
  normalizeLeadStatus,
  getLeadStatusLabel,
  formatLeadStageDisplayName,
  replaceLegacyQualifiedStatusText
} from '../services/crmOperationsEngine';
import { AppDatabase, safeStorage } from '../services/db';
import { DashboardMetricsService } from '../services/dashboardMetricsService';
import type { TravelLead, User } from '../types';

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

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function runAudit() {
  console.log('\n=== Lead Status Unified Label Audit ("Customisation required" & 8 Approved Statuses) ===\n');

  // 1. Canonical Label & Option Integrity (Exact 8 statuses, zero duplicates)
  console.log('[1] Checking canonical label mapping, dropdown options, and zero duplicates');
  assert(
    APPROVED_LEAD_STATUSES.length === 8,
    'APPROVED_LEAD_STATUSES contains exactly 8 statuses'
  );
  assert(
    LEAD_STATUS_LABELS.CUSTOMISATION_REQUIRED === 'Customisation required',
    'LEAD_STATUS_LABELS.CUSTOMISATION_REQUIRED === "Customisation required"'
  );
  assert(
    getLeadStatusLabel('QUALIFIED') === 'Customisation required',
    'getLeadStatusLabel("QUALIFIED") returns "Customisation required"'
  );
  assert(
    getLeadStatusLabel('Qualified') === 'Customisation required',
    'getLeadStatusLabel("Qualified") returns "Customisation required"'
  );
  assert(
    getLeadStatusLabel('CUSTOMISATION_REQUIRED') === 'Customisation required',
    'getLeadStatusLabel("CUSTOMISATION_REQUIRED") returns "Customisation required"'
  );
  assert(
    getLeadStatusLabel('Customisation Required') === 'Customisation required',
    'getLeadStatusLabel("Customisation Required") returns "Customisation required"'
  );

  const optionValues = LEAD_STATUS_OPTIONS.map(o => o.value);
  const optionLabels = LEAD_STATUS_OPTIONS.map(o => o.label);
  assert(
    new Set(optionValues).size === optionValues.length,
    'LEAD_STATUS_OPTIONS contains no duplicate canonical values'
  );
  assert(
    optionLabels.filter(l => l === 'Customisation required').length === 1,
    'LEAD_STATUS_OPTIONS contains exactly one "Customisation required" option'
  );
  assert(
    !optionLabels.some(l => /\bqualified\b/i.test(l)),
    'LEAD_STATUS_OPTIONS contains zero occurrences of "Qualified"'
  );
  assert(
    LEAD_STATUS_OPTIONS.length === 8,
    'LEAD_STATUS_OPTIONS contains exactly the 8 approved statuses'
  );

  // 2. All 8 approved statuses exact spelling & capitalisation
  console.log('\n[2] Checking all 8 approved lead status labels');
  const expectedEight: Array<[string, string]> = [
    ['NEW_LEAD', 'New Lead'],
    ['QUOTE_SHARED', 'Quote Shared'],
    ['QUOTE_DOWNLOADED', 'Quote Downloaded'],
    ['CUSTOMISATION_REQUIRED', 'Customisation required'],
    ['FOLLOWING_UP', 'Following Up'],
    ['CANCELLED', 'Cancelled'],
    ['BOOKED_OUTSIDE', 'Booked Outside'],
    ['CONVERTED', 'Converted']
  ];
  for (const [code, expectedLabel] of expectedEight) {
    assert(
      normalizeLeadStatus(code) === code && getLeadStatusLabel(code) === expectedLabel,
      `Approved status ${code} renders exact label "${expectedLabel}"`
    );
  }

  // 3. Static source check across Admin CMS & B2B Agent Portal UI components
  console.log('\n[3] Verifying zero stale "Qualified" UI labels in Admin CMS & B2B Agent Portal');
  const uiFiles = [
    'src/components/AdminCMS/LeadManager.tsx',
    'src/components/AdminCMS/LeadDetailDrawer.tsx',
    'src/components/AdminCMS/LeadEditModal.tsx',
    'src/components/AdminCMS/LeadKanbanBoard.tsx',
    'src/components/AdminCMS/MyAssignedAgentsView.tsx',
    'src/components/AdminCMS/QuoteMasterManager.tsx',
    'src/components/B2BAgentPortal/B2BMyLeadsAndClientsCRMView.tsx',
    'src/components/B2BAgentPortal/B2BLeadsManagerView.tsx'
  ];
  for (const relPath of uiFiles) {
    const absPath = path.resolve(process.cwd(), relPath);
    const content = fs.readFileSync(absPath, 'utf-8');
    const hasStaleOption = />Qualified</i.test(content) || /'Qualified\b/.test(content) || /"Qualified\b/.test(content);
    const hasRawReplaceStatus = /lead\.status\s*\?\s*lead\.status\.replace|\(lead\.status\s*\|\|\s*'NEW'\)\.replace/.test(content);
    assert(!hasStaleOption, `${relPath} has no hardcoded "Qualified" label`);
    assert(!hasRawReplaceStatus, `${relPath} does not render raw lead.status.replace(/_/g, ' ')`);
  }

  // 4. Database backward compatibility, persistence, linked records & permissions
  console.log('\n[4] Verifying DB persistence, legacy QUALIFIED mapping, linked quotes, and B2B Agent visibility');
  const db = AppDatabase.getInstance();

  const adminUser: User = {
    id: 'usr-admin-audit',
    name: 'Audit Super Admin',
    email: 'business@theunbound.in',
    role: 'ADMIN',
    approvalStatus: 'APPROVED'
  } as User;

  const agentUser: User = {
    id: 'usr-agent-audit-1',
    name: 'Sakura Agency Partner',
    email: 'partner@sakura-travel.test',
    role: 'B2B_AGENT',
    agencyName: 'Sakura Luxury Journeys',
    approvalStatus: 'APPROVED'
  } as User;

  const otherAgentUser: User = {
    id: 'usr-agent-audit-2',
    name: 'Other Partner',
    email: 'other@agency.test',
    role: 'B2B_AGENT',
    agencyName: 'Other Voyages',
    approvalStatus: 'APPROVED'
  } as User;

  const nowIso = new Date().toISOString();

  const preExistingLeads: TravelLead[] = [
    {
      id: 'lead-existing-qual-1',
      leadNumber: 'LED-2026-9001',
      contactName: 'Kenji Takahashi',
      email: 'kenji@client.test',
      phone: '+81-90-0000-0001',
      agencyName: 'Sakura Luxury Journeys',
      userType: 'B2B_AGENT',
      source: 'B2B_PARTNER',
      status: 'QUALIFIED',
      stageId: 'REQUIREMENTS_COLLECTED',
      stageName: 'Qualified',
      priority: 'HIGH',
      responsibleAgentId: agentUser.id,
      responsibleAgentNameSnapshot: agentUser.name,
      assignedAgentId: agentUser.id,
      assignedTeamMemberId: 'staff-1',
      assignedTeamMemberNameSnapshot: 'Operations Lead',
      leadVisibilityStatus: 'ASSIGNED',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '2026-11-10 to 2026-11-20',
      paxAdults: 4,
      paxChildren: 0,
      estimatedBudget: 18000,
      currency: 'USD',
      quoteId: 'qt-linked-9001',
      quoteNumber: 'QT-2026-9001',
      quoteIds: ['qt-linked-9001'],
      travelRequirements: 'Private Kyoto ryokan + Shinkansen Green Car',
      notes: [
        {
          id: 'note-public-1',
          authorName: 'Partner',
          text: 'Client requested bespoke autumn foliage tour',
          timestamp: nowIso,
          isInternal: false
        },
        {
          id: 'note-internal-1',
          authorName: 'Ops',
          text: 'Internal margin note',
          timestamp: nowIso,
          isInternal: true
        }
      ],
      timeline: [
        {
          id: 'tl-legacy-1',
          type: 'STATUS_CHANGED',
          title: 'Status Changed to QUALIFIED',
          description: 'Status transitioned from NEW to QUALIFIED',
          timestamp: nowIso,
          performedBy: 'Legacy Admin'
        }
      ],
      followUps: [],
      requestedProducts: [],
      createdAt: nowIso,
      updatedAt: nowIso
    } as TravelLead,
    {
      id: 'lead-legacy-label-2',
      leadNumber: 'LED-2026-9002',
      contactName: 'Elena Rostova',
      email: 'elena@client.test',
      phone: '+44-20-0000-0002',
      source: 'WEBSITE',
      status: 'Qualified' as any,
      priority: 'NORMAL',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '2026-12-01 to 2026-12-10',
      paxAdults: 2,
      paxChildren: 0,
      estimatedBudget: 9500,
      currency: 'USD',
      travelRequirements: 'Tokyo & Hakone honeymoon',
      notes: [],
      timeline: [],
      followUps: [],
      requestedProducts: [],
      createdAt: nowIso,
      updatedAt: nowIso
    } as TravelLead
  ];

  safeStorage.setItem('theunbound_db_leads', JSON.stringify(preExistingLeads));
  (db as any).memoryCache.delete('leads');

  const loadedLeads = db.getLeads();
  const existingLead1 = loadedLeads.find(l => l.id === 'lead-existing-qual-1');
  const legacyLead2 = loadedLeads.find(l => l.id === 'lead-legacy-label-2');

  assert(
    existingLead1?.status === 'CUSTOMISATION_REQUIRED' &&
      getLeadStatusLabel(existingLead1?.status) === 'Customisation required',
    'Existing QUALIFIED lead resolves cleanly to CUSTOMISATION_REQUIRED -> "Customisation required"'
  );
  assert(
    existingLead1?.stageId === 'CUSTOMISATION_REQUIRED' &&
      existingLead1?.stageName === 'Customisation required',
    'Existing lead stageId/stageName synchronised to CUSTOMISATION_REQUIRED / "Customisation required"'
  );
  assert(
    legacyLead2?.status === 'CUSTOMISATION_REQUIRED' &&
      getLeadStatusLabel(legacyLead2?.status) === 'Customisation required',
    'Legacy "Qualified" lead resolves cleanly to CUSTOMISATION_REQUIRED -> "Customisation required"'
  );
  assert(
    replaceLegacyQualifiedStatusText(existingLead1?.timeline?.[0]?.title) ===
      'Status Changed to Customisation required',
    'Historical timeline title with legacy QUALIFIED renders as "Status Changed to Customisation required"'
  );

  // Admin filter & search simulation
  const filteredByStatus = loadedLeads.filter(
    l => normalizeLeadStatus(l.status) === normalizeLeadStatus('CUSTOMISATION_REQUIRED')
  );
  const filteredByLegacyFilter = loadedLeads.filter(
    l => normalizeLeadStatus(l.status) === normalizeLeadStatus('Qualified')
  );
  const filteredByNewLabelSearch = loadedLeads.filter(l =>
    getLeadStatusLabel(l.status).toLowerCase().includes('customisation required')
  );
  assert(filteredByStatus.length === 2, 'Admin filter by CUSTOMISATION_REQUIRED matches both leads');
  assert(filteredByLegacyFilter.length === 2, 'Backward-compatible saved filter "Qualified" matches both leads');
  assert(filteredByNewLabelSearch.length === 2, 'Search for "customisation required" matches both leads');

  // B2B Agent permissions check
  const agentLeads = db.getLeadsAuthorized(agentUser);
  const otherAgentLeads = db.getLeadsAuthorized(otherAgentUser);
  assert(
    agentLeads.length === 1 && agentLeads[0].id === 'lead-existing-qual-1',
    'Authorized B2B Agent sees only their assigned lead'
  );
  assert(
    getLeadStatusLabel(agentLeads[0].status) === 'Customisation required',
    'Authorized B2B Agent sees lead status as "Customisation required"'
  );
  assert(
    (agentLeads[0].notes || []).every(n => !n.isInternal),
    'Internal notes remain stripped for B2B Agent visibility'
  );
  assert(
    otherAgentLeads.length === 0,
    'Unrelated B2B Agent cannot see another agency lead'
  );

  // 5. Creating & editing a lead with Customisation required
  console.log('\n[5] Verifying Lead creation, editing, status updates & persistence');
  const createdLead = db.saveLead(
    {
      id: 'lead-created-3',
      leadNumber: 'LED-2026-9003',
      contactName: 'Marcus Vance',
      email: 'marcus@client.test',
      phone: '+1-415-000-0003',
      source: 'WEBSITE',
      status: 'CUSTOMISATION_REQUIRED',
      priority: 'NORMAL',
      destinationId: 'japan',
      destinationName: 'Japan',
      travelDates: '2027-04-01 to 2027-04-12',
      paxAdults: 2,
      paxChildren: 0,
      estimatedBudget: 14000,
      currency: 'USD',
      travelRequirements: 'Cherry blossom luxury tour',
      notes: [],
      timeline: [],
      followUps: [],
      requestedProducts: [],
      createdAt: nowIso,
      updatedAt: nowIso
    } as TravelLead,
    adminUser
  );
  assert(
    createdLead.status === 'CUSTOMISATION_REQUIRED' &&
      getLeadStatusLabel(createdLead.status) === 'Customisation required',
    'Newly created lead with Customisation required persists CUSTOMISATION_REQUIRED status'
  );

  db.updateLeadStatus('lead-existing-qual-1', 'FOLLOWING_UP', adminUser);
  const transitioned = db.updateLeadStatus(
    'lead-existing-qual-1',
    'CUSTOMISATION_REQUIRED',
    adminUser,
    'Needs custom ryokan itinerary',
    'LEAD_DETAILS'
  );
  assert(
    transitioned !== null &&
      transitioned.status === 'CUSTOMISATION_REQUIRED' &&
      transitioned.stageId === 'CUSTOMISATION_REQUIRED',
    'updateLeadStatus transitions lead to CUSTOMISATION_REQUIRED with synced stageId'
  );
  assert(
    transitioned?.lastActivitySummary === 'Status updated to Customisation required',
    'lastActivitySummary logs "Customisation required"'
  );
  assert(
    transitioned?.timeline?.[0]?.title === 'Status Changed to Customisation required' &&
      transitioned?.timeline?.[0]?.description?.includes('Customisation required') === true,
    'New timeline event logs "Customisation required"'
  );
  assert(
    (transitioned?.statusHistory?.length || 0) >= 2,
    'Chronological statusHistory records all transitions without overwriting prior entries'
  );
  assert(
    transitioned?.quoteId === 'qt-linked-9001' &&
      transitioned?.quoteNumber === 'QT-2026-9001' &&
      transitioned?.responsibleAgentId === agentUser.id &&
      transitioned?.assignedTeamMemberId === 'staff-1',
    'Existing lead ID, agency ownership, team assignment, and quotation links remain intact after transition'
  );

  // Simulate reload
  const serializedSnapshot = JSON.parse(JSON.stringify(db.getLeads()));
  safeStorage.setItem('theunbound_db_leads', JSON.stringify(serializedSnapshot));
  (db as any).memoryCache.delete('leads');
  const persistedAfterReload = db.getLeadById('lead-existing-qual-1');
  assert(
    persistedAfterReload?.status === 'CUSTOMISATION_REQUIRED' &&
      getLeadStatusLabel(persistedAfterReload?.status) === 'Customisation required' &&
      persistedAfterReload?.lastActivitySummary === 'Status updated to Customisation required',
    'Status change persists cleanly after reload'
  );

  // 6. Kanban & Pipeline Stages
  console.log('\n[6] Verifying Kanban & pipeline stage alignment with exact 8 statuses');
  assert(
    DEFAULT_LEAD_STAGES.length === 8,
    'DEFAULT_LEAD_STAGES contains exactly 8 stages matching APPROVED_LEAD_STATUSES'
  );
  const customStage = DEFAULT_LEAD_STAGES.find(s => s.id === 'CUSTOMISATION_REQUIRED');
  assert(
    customStage?.name === 'Customisation required' &&
      customStage?.defaultLeadStatus === 'CUSTOMISATION_REQUIRED',
    'DEFAULT_LEAD_STAGES CUSTOMISATION_REQUIRED displays "Customisation required"'
  );
  assert(
    formatLeadStageDisplayName('Qualified') === 'Customisation required' &&
      formatLeadStageDisplayName('Qualified & In Progress') === 'Customisation required',
    'formatLeadStageDisplayName sanitizes legacy stage names'
  );

  const sanitizedStages = db.getLeadStages();
  assert(
    sanitizedStages.length === 8 &&
      sanitizedStages.some(s => s.id === 'CUSTOMISATION_REQUIRED' && s.name === 'Customisation required'),
    'db.getLeadStages() always returns the exact 8 authoritative Lead Status stages'
  );

  const stageMoveResult = db.updateLeadStage('lead-created-3', 'CUSTOMISATION_REQUIRED', adminUser, undefined, 'KANBAN');
  assert(
    stageMoveResult?.lead.stageName === 'Customisation required' &&
      stageMoveResult?.lead.status === 'CUSTOMISATION_REQUIRED',
    'Moving a lead on Kanban to CUSTOMISATION_REQUIRED sets synced stageName and status'
  );

  // 7. Analytics & Dashboard Metrics
  console.log('\n[7] Verifying Dashboard Metrics & Analytics counts');
  const metricsService = DashboardMetricsService.getInstance();
  const comparison = metricsService.getDateInterval('THIS_MONTH');
  const keyMetrics = metricsService.calculateKeyMetrics({
    bookings: [],
    leads: db.getLeads(),
    quotes: [],
    users: [adminUser, agentUser],
    suppliers: [],
    currentUser: adminUser,
    comparison,
    baseCurrency: 'USD'
  });
  assert(
    keyMetrics.totalLeads.customisationRequiredCount === 3,
    `Dashboard metrics customisationRequiredCount === 3 (got ${keyMetrics.totalLeads.customisationRequiredCount})`
  );
  assert(
    keyMetrics.totalLeads.qualifiedCount === 3,
    `Backward-compatible qualifiedCount alias matches customisationRequiredCount (${keyMetrics.totalLeads.qualifiedCount})`
  );

  console.log(`\n=== Audit Complete: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
