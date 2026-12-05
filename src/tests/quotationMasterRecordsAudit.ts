import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Quotation, QuoteStatus, TravelLead, User } from '../types';
import {
  canQuotationCallerViewInternalCosts,
  isQuotationVisibleToCaller,
  projectQuotationSummaryDTO,
  queryQuotationSummaries,
  sanitizeFullQuotationForCaller,
  validateQuoteStatusUpdate,
  type VerifiedQuotationCaller
} from '../../server/quotationMasterService';
import {
  DEFAULT_QUOTATION_MASTER_FILTER_STATE,
  buildLocalQuotationSummaries,
  clearPersistedQuotationMasterState,
  getQuotationStatusDisplay,
  loadPersistedQuotationMasterState,
  queryLocalQuotationSummaries,
  savePersistedQuotationMasterState
} from '../services/quotationMasterService';
import { AppDatabase } from '../services/db';

let passed = 0;

function check(label: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

async function runAudit() {
  console.log('\n=== Quotation Master Records Clean UI & Controlled Opening Audit ===\n');

  const adminCaller: VerifiedQuotationCaller = {
    uid: 'uid-super-admin',
    email: 'business@theunbound.in',
    name: 'Super Admin',
    role: 'SUPER_ADMIN',
    approvalStatus: 'APPROVED',
    idToken: 'test-token'
  };

  const staffNoCostCaller: VerifiedQuotationCaller = {
    uid: 'uid-staff-sales',
    email: 'sales@theunbound.in',
    name: 'Sales Coordinator',
    role: 'TEAM_MEMBER',
    approvalStatus: 'APPROVED',
    permissions: { viewInternalCostBreakdown: false },
    idToken: 'test-token'
  };

  const agentCaller: VerifiedQuotationCaller = {
    uid: 'uid-agent-alpha',
    email: 'agent@alphatravel.com',
    name: 'Alpha Agent',
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    idToken: 'test-token'
  };

  const sampleQuotes: Quotation[] = [
    {
      id: 'q-rec-001',
      quoteNumber: 'Q-2026-1001',
      title: 'Kyoto & Tokyo Autumn Luxury',
      destination: 'Japan',
      clientName: 'Aarav Mehta',
      clientEmail: 'aarav@example.com',
      leadId: 'lead-101',
      leadNumber: 'LED-2026-101',
      agentId: 'uid-agent-alpha',
      agentName: 'Alpha Agent',
      agentAgency: 'Alpha Luxury Travel',
      createdBy: 'uid-agent-alpha',
      createdByName: 'Alpha Agent',
      createdByUserType: 'B2B_AGENT',
      assignedTeamMemberId: 'uid-staff-sales',
      assignedToName: 'Sales Coordinator',
      travelStartDate: '2026-10-12',
      travelEndDate: '2026-10-19',
      adultsCount: 2,
      childrenCount: 1,
      infantsCount: 0,
      totalPax: 3,
      currency: 'USD',
      totalNetCost: 9200,
      totalMargin: 2800,
      overallMarkupPercent: 23.3,
      productLevelMarginEnabled: true,
      agentLevelMarginPercent: 10,
      totalSellingPrice: 12000,
      finalCustomerSellingPrice: 12000,
      status: 'SENT_TO_CLIENT',
      version: 2,
      latestVersion: 2,
      versionCount: 2,
      isLocked: false,
      items: [
        {
          id: 'item-1',
          product: { id: 'p-1', name: 'Private Kyoto Guide', category: 'Guides' } as any,
          travelDate: '2026-10-13',
          calculation: {
            totalNetCost: 9200,
            totalSellingPrice: 12000,
            finalTotalSellingPrice: 12000,
            marginAmount: 2800,
            productLevelMarginPercent: 15
          } as any
        } as any
      ],
      overallDiscountPercent: 0,
      agentNotes: '',
      termsAndConditions: '',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-15T14:30:00.000Z'
    } as Quotation,
    {
      id: 'q-rec-002',
      quoteNumber: 'Q-2026-1002',
      title: 'Swiss Alps Panorama Family Trip',
      destination: 'Switzerland',
      clientName: 'Priya Nair',
      clientEmail: 'priya@example.com',
      leadId: 'lead-202',
      leadNumber: 'LED-2026-202',
      agentId: 'uid-agent-beta',
      agentName: 'Beta Holidays',
      agentAgency: 'Beta Escapes',
      createdBy: 'uid-super-admin',
      createdByName: 'Super Admin',
      createdByUserType: 'ADMIN',
      assignedTeamMemberId: 'uid-am-2',
      assignedToName: 'Rohan AM',
      travelStartDate: '2026-12-02',
      travelEndDate: '2026-12-10',
      adultsCount: 4,
      childrenCount: 2,
      infantsCount: 1,
      totalPax: 7,
      currency: 'EUR',
      totalNetCost: 14500,
      totalMargin: 4000,
      totalSellingPrice: 18500,
      finalCustomerSellingPrice: 18500,
      status: 'CONVERTED',
      bookingId: 'bk-9001',
      bookingReference: 'BK-2026-9001',
      version: 3,
      latestVersion: 3,
      versionCount: 3,
      isLocked: true,
      items: [],
      overallDiscountPercent: 0,
      agentNotes: '',
      termsAndConditions: '',
      createdAt: '2026-11-10T09:00:00.000Z',
      updatedAt: '2026-11-22T18:15:00.000Z'
    } as Quotation,
    {
      id: 'q-rec-003',
      quoteNumber: 'Q-2026-1003',
      title: 'London Royal Heritage Weekend',
      destination: 'United Kingdom',
      clientName: 'Vikram Singh',
      clientEmail: 'vikram@example.com',
      agentId: 'uid-agent-alpha',
      agentName: 'Alpha Agent',
      agentAgency: 'Alpha Luxury Travel',
      createdBy: 'uid-agent-alpha',
      createdByName: 'Alpha Agent',
      createdByUserType: 'B2B_AGENT',
      assignedTeamMemberId: 'uid-staff-sales',
      assignedToName: 'Sales Coordinator',
      travelStartDate: '2026-09-05',
      travelEndDate: '2026-09-09',
      adultsCount: 2,
      childrenCount: 0,
      infantsCount: 0,
      totalPax: 2,
      currency: 'GBP',
      totalNetCost: 3500,
      totalMargin: 1000,
      totalSellingPrice: 4500,
      finalCustomerSellingPrice: 4500,
      status: 'DRAFT',
      version: 1,
      latestVersion: 1,
      versionCount: 1,
      isLocked: false,
      items: [],
      overallDiscountPercent: 0,
      agentNotes: '',
      termsAndConditions: '',
      createdAt: '2026-11-20T08:00:00.000Z',
      updatedAt: '2026-11-25T11:00:00.000Z'
    } as Quotation
  ];

  // 1. Server-side internal cost & margin redaction
  check('1. Unauthorised users (B2B Agent & non-cost staff) never receive supplier nett costs or margins', () => {
    assert.equal(canQuotationCallerViewInternalCosts(adminCaller), true);
    assert.equal(canQuotationCallerViewInternalCosts(staffNoCostCaller), false);
    assert.equal(canQuotationCallerViewInternalCosts(agentCaller), false);

    const agentSummary = projectQuotationSummaryDTO(sampleQuotes[0], {
      canViewInternalCosts: false
    });
    assert.equal(agentSummary.finalSellingPrice, 12000);
    assert.equal(agentSummary.currency, 'USD');
    assert.equal('totalNetCost' in agentSummary, false);
    assert.equal('totalMargin' in agentSummary, false);
    assert.equal('marginPercent' in agentSummary, false);

    const sanitizedFull = sanitizeFullQuotationForCaller(sampleQuotes[0], false) as any;
    assert.equal(sanitizedFull.totalNetCost, undefined);
    assert.equal(sanitizedFull.totalMargin, undefined);
    assert.equal(sanitizedFull.productLevelMarginEnabled, undefined);
    assert.equal(sanitizedFull.agentLevelMarginPercent, undefined);
    assert.equal(sanitizedFull.items[0].calculation.totalNetCost, undefined);
    assert.equal(sanitizedFull.items[0].calculation.productLevelMarginPercent, undefined);
    assert.equal(sanitizedFull.items[0].calculation.finalTotalSellingPrice, 12000);
  });

  // 2. Role scoping isolation
  check('2. Role-based scoping isolates B2B Agent to own records and staff to assigned scope', () => {
    assert.equal(isQuotationVisibleToCaller(sampleQuotes[0], agentCaller), true);
    assert.equal(isQuotationVisibleToCaller(sampleQuotes[1], agentCaller), false);
    assert.equal(isQuotationVisibleToCaller(sampleQuotes[2], agentCaller), true);

    assert.equal(isQuotationVisibleToCaller(sampleQuotes[0], staffNoCostCaller), true);
    assert.equal(isQuotationVisibleToCaller(sampleQuotes[1], staffNoCostCaller), false);
    assert.equal(isQuotationVisibleToCaller(sampleQuotes[1], adminCaller), true);
  });

  // 3. Search by Quotation ID, Client Name, Lead ID, Agency, Destination
  const adminSummaries = sampleQuotes.map((q) =>
    projectQuotationSummaryDTO(q, { canViewInternalCosts: true })
  );

  check('3. Search accurately matches Quotation ID, Client Name, Lead ID, Agency, and Destination', () => {
    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'Q-2026-1002' }).items.length, 1);
    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'Q-2026-1002' }).items[0].id, 'q-rec-002');

    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'Aarav Mehta' }).items.length, 1);
    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'LED-2026-101' }).items.length, 1);
    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'Alpha Luxury' }).items.length, 2);
    assert.equal(queryQuotationSummaries(adminSummaries, { search: 'Switzerland' }).items.length, 1);
  });

  // 4. Multi-filter combinations (Status, Agency, Destination, Account Manager, Booking Conversion, Date Ranges)
  check('4. Multi-dimensional filters combine cleanly (Status, Agency, Destination, AM, Dates, Booking Conversion)', () => {
    const converted = queryQuotationSummaries(adminSummaries, { bookingConversion: 'CONVERTED' });
    assert.equal(converted.total, 1);
    assert.equal(converted.items[0].quoteNumber, 'Q-2026-1002');

    const notConvertedAlpha = queryQuotationSummaries(adminSummaries, {
      agency: 'Alpha Luxury Travel',
      bookingConversion: 'NOT_CONVERTED',
      status: 'DRAFT'
    });
    assert.equal(notConvertedAlpha.total, 1);
    assert.equal(notConvertedAlpha.items[0].quoteNumber, 'Q-2026-1003');

    const byDateRange = queryQuotationSummaries(adminSummaries, {
      createdFrom: '2026-11-05',
      createdTo: '2026-11-15'
    });
    assert.equal(byDateRange.total, 1);
    assert.equal(byDateRange.items[0].quoteNumber, 'Q-2026-1002');

    const byAM = queryQuotationSummaries(adminSummaries, {
      accountManagerId: 'uid-staff-sales'
    });
    assert.equal(byAM.total, 2);
  });

  // 5. Sorting & Server-Side Pagination
  check('5. Sorting and pagination return deterministic slices with accurate page metadata', () => {
    const byPriceDesc = queryQuotationSummaries(adminSummaries, {
      sortBy: 'finalSellingPrice',
      sortDir: 'desc'
    });
    assert.deepEqual(
      byPriceDesc.items.map((x) => x.quoteNumber),
      ['Q-2026-1002', 'Q-2026-1001', 'Q-2026-1003']
    );

    const byUpdatedDesc = queryQuotationSummaries(adminSummaries, {
      sortBy: 'updatedAt',
      sortDir: 'desc'
    });
    assert.deepEqual(
      byUpdatedDesc.items.map((x) => x.quoteNumber),
      ['Q-2026-1003', 'Q-2026-1002', 'Q-2026-1001']
    );

    // Build 12 summaries to verify multi-page slicing (pageSize = 5 -> 3 pages: 5, 5, 2)
    const many = Array.from({ length: 12 }, (_, idx) => ({
      ...adminSummaries[0],
      id: `q-page-${idx + 1}`,
      quoteNumber: `Q-2026-${2001 + idx}`
    }));
    const p1 = queryQuotationSummaries(many, { sortBy: 'quoteNumber', sortDir: 'asc', page: 1, pageSize: 5 });
    const p2 = queryQuotationSummaries(many, { sortBy: 'quoteNumber', sortDir: 'asc', page: 2, pageSize: 5 });
    const p3 = queryQuotationSummaries(many, { sortBy: 'quoteNumber', sortDir: 'asc', page: 3, pageSize: 5 });

    assert.equal(p1.total, 12);
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.items.length, 5);
    assert.equal(p2.items.length, 5);
    assert.equal(p3.items.length, 2);
    assert.equal(p3.items[1].quoteNumber, 'Q-2026-2012');
  });

  // 6. Status allowlist validation & authoritative display labels
  check('6. Authoritative QuoteStatus validation accepts existing statuses and rejects arbitrary values', () => {
    assert.equal(validateQuoteStatusUpdate('DRAFT'), 'DRAFT');
    assert.equal(validateQuoteStatusUpdate('SENT_TO_CLIENT'), 'SENT_TO_CLIENT');
    assert.equal(validateQuoteStatusUpdate('CONVERTED'), 'CONVERTED');
    assert.equal(validateQuoteStatusUpdate('INVALID_MADE_UP_STATUS'), null);
    assert.equal(getQuotationStatusDisplay('SENT_TO_CLIENT').label, 'Sent to Client');
    assert.equal(getQuotationStatusDisplay('CONVERTED').label, 'Converted');
  });

  // 7. Filter/sort/pagination state preservation across navigation back from a quote
  check('7. Search, filter, sort, and pagination state persists across navigating back from a quote', () => {
    clearPersistedQuotationMasterState('uid-test-user');
    const customState = {
      ...DEFAULT_QUOTATION_MASTER_FILTER_STATE,
      search: 'Kyoto',
      status: 'SENT_TO_CLIENT',
      destination: 'Japan',
      sortBy: 'finalSellingPrice' as const,
      sortDir: 'desc' as const,
      page: 2,
      pageSize: 50
    };
    savePersistedQuotationMasterState(customState, 'uid-test-user');
    const restored = loadPersistedQuotationMasterState('uid-test-user');
    assert.deepEqual(restored, customState);
    clearPersistedQuotationMasterState('uid-test-user');
  });

  // 8. Local summary builder mirrors server redaction & filtering cleanly
  check('8. Local summary fallback hides internal costs for unauthorized users and keeps version metadata intact', () => {
    const agentUser: User = {
      id: 'uid-agent-alpha',
      name: 'Alpha Agent',
      email: 'agent@alphatravel.com',
      role: 'B2B_AGENT',
      createdAt: '2026-11-01T00:00:00.000Z'
    };
    const leads: TravelLead[] = [];
    const summaries = buildLocalQuotationSummaries(sampleQuotes, leads, agentUser);
    assert.equal('totalNetCost' in summaries[0], false);
    assert.equal('totalMargin' in summaries[0], false);
    assert.equal(summaries[0].latestVersion, 2);
    assert.equal(summaries[0].versionCount, 2);

    const localPage = queryLocalQuotationSummaries(
      summaries,
      { ...DEFAULT_QUOTATION_MASTER_FILTER_STATE, search: 'Aarav' },
      false
    );
    assert.equal(localPage.total, 1);
    assert.equal(localPage.items[0].quoteNumber, 'Q-2026-1001');
  });

  // 9. Historical quotation versions remain immutable on status update & inspection
  check('9. Updating quotation status preserves existing quotation version count and does not create a new version', () => {
    const db = AppDatabase.getInstance();
    const adminUser: User = {
      id: 'uid-super-admin',
      name: 'Super Admin',
      email: 'business@theunbound.in',
      role: 'ADMIN',
      createdAt: '2026-11-01T00:00:00.000Z'
    };
    const existingQuotes = db.getAllSavedQuotes();
    const testQuote: Quotation = {
      ...sampleQuotes[0],
      id: 'q-audit-immutable-1',
      quoteNumber: 'Q-2026-AUDIT-1',
      version: 2,
      latestVersion: 2,
      versionCount: 2,
      versionHistory: [
        { version: 1, updatedAt: '2026-11-01T10:00:00.000Z', updatedBy: 'Admin', totalSellingPrice: 11000, changesSummary: 'Initial v1' },
        { version: 2, updatedAt: '2026-11-10T10:00:00.000Z', updatedBy: 'Admin', totalSellingPrice: 12000, changesSummary: 'Updated v2' }
      ]
    };
    (db as any).setItem('saved_quotes', [testQuote, ...existingQuotes.filter((q) => q.id !== testQuote.id)]);

    const updated = db.updateQuotationStatus(testQuote.id, 'ACCEPTED', adminUser);
    assert.ok(updated);
    assert.equal(updated.status, 'ACCEPTED');
    assert.equal(updated.version, 2);
    assert.equal(updated.latestVersion, 2);
    assert.equal(updated.versionHistory?.length, 2);
    assert.equal(updated.versionHistory?.[0].totalSellingPrice, 11000);
    assert.equal(updated.versionHistory?.[1].totalSellingPrice, 12000);

    // Cleanup test quote
    (db as any).setItem('saved_quotes', existingQuotes);
  });

  // 10. Static Interaction & Anti-Auto-Open Audit on QuoteMasterManager.tsx and AdminCMSHub.tsx
  check('10. Static UI audit: zero row click handlers, zero automatic quote opening on initialQuoteId/refresh, explicit Open Quote & View Versions controls', () => {
    const qmrSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminCMS/QuoteMasterManager.tsx'),
      'utf-8'
    );
    const hubSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminCMS/AdminCMSHub.tsx'),
      'utf-8'
    );

    // Verify zero onClick attached to <tr> elements
    const trMatches = qmrSrc.match(/<tr\b[^>]*>/g) || [];
    assert.ok(trMatches.length > 0, 'Expected table rows in QuoteMasterManager.tsx');
    for (const trTag of trMatches) {
      assert.equal(/onClick\s*=/.test(trTag), false, `Row <tr> must NEVER have onClick: ${trTag}`);
      assert.equal(/onDoubleClick\s*=/.test(trTag), false, `Row <tr> must NEVER have onDoubleClick: ${trTag}`);
    }

    // Verify initialQuoteId NEVER auto-opens preview modal or builder
    assert.equal(/setViewingQuote\s*\(/.test(qmrSrc), false, 'Old auto-opening setViewingQuote must be removed');
    assert.equal(/window\.confirm\s*\(/.test(qmrSrc), false, 'No blocking window.confirm dialogs');
    assert.equal(/window\.alert\s*\(/.test(qmrSrc), false, 'No blocking window.alert dialogs');

    // Verify explicit controls exist
    assert.ok(qmrSrc.includes('id={`qmr-open-quote-${q.id}`}'), 'Explicit Open Quote button must exist');
    assert.ok(qmrSrc.includes('id={`qmr-view-versions-${q.id}`}'), 'Separate View Versions button must exist');
    assert.ok(qmrSrc.includes('Open Quote'), 'Visible Open Quote button label must exist');
    assert.ok(qmrSrc.includes('Preview Proposal'), 'Explicit Preview Proposal action must exist');
    assert.ok(qmrSrc.includes('Download Proposal'), 'Explicit Download Proposal action must exist');
    assert.ok(qmrSrc.includes('View Linked Lead'), 'Explicit View Linked Lead action must exist');
    assert.ok(qmrSrc.includes('qmr-bulk-actions-bar'), 'Bulk selection action bar must exist');

    // Verify AdminCMSHub clears stale quoteId when returning to Quotation Master Records
    assert.ok(
      hubSrc.includes('setInitialRecordIds(prev => ({ ...prev, quoteId: null, quoteVersion: null, quoteMode: null }))'),
      'AdminCMSHub must clear stale quoteId when returning from Builder to Quotation Master Records'
    );

    // Verify stable key={q.id} without array index
    assert.ok(qmrSrc.includes('key={q.id}'), 'Table rows must use stable key={q.id}');
    assert.equal(qmrSrc.includes('ROLE-BASED AUTHORIZATION'), false, 'No noisy dark technical badge in header');
  });

  console.log(`\nAll ${passed} Quotation Master Records regression checks PASSED.\n`);
}

runAudit().catch((err) => {
  console.error('\n[QUOTATION MASTER RECORDS AUDIT FAILED]', err);
  process.exit(1);
});
