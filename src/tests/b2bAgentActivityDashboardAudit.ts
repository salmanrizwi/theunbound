import assert from 'assert';
import type { Booking, User } from '../types';
import {
  computeActiveB2BAgents,
  computeBookingsByAgentMetrics,
  computeRegisteredB2BAgents,
  deduplicateLivePresenceSessions,
  DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
  getDeduplicatedB2BAgents,
  resolveAgentActivityDateRange,
  validateDashboardAgentActivitySettingsInput,
  type B2BPresenceSessionRecord,
  type DashboardAgentActivitySettings
} from '../services/b2bAgentActivityEngine';
import {
  createDefaultDashboardLayoutConfig,
  moveDashboardSectionByDelta,
  normalizeDashboardLayoutConfig,
  setDashboardSectionColumnSpan,
  toggleDashboardSectionExpanded
} from '../services/dashboardLayoutService';

function runAudit() {
  console.log('=== B2B Agent Activity & Performance Audit Suite ===');

  const now = new Date('2026-06-15T10:00:00.000Z'); // Monday, 15 June 2026 15:30 IST
  const nowMs = now.getTime();

  const baseSettings: DashboardAgentActivitySettings = {
    ...DEFAULT_DASHBOARD_AGENT_ACTIVITY_SETTINGS,
    businessTimezone: 'Asia/Kolkata',
    inactivityTimeoutMinutes: 15,
    staleSessionExpiryMinutes: 3,
    includeCancelledBookings: false,
    showBookingValueColumn: true
  };

  // Fixture users covering all edge cases
  const users: User[] = [
    {
      id: 'agent_1',
      name: 'Aarav Mehta',
      email: 'aarav@horizontravels.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Horizon Travels',
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-15T04:00:00.000Z', // Today in IST
      verifiedAt: '2026-06-15T04:30:00.000Z'
    },
    {
      id: 'agent_2',
      name: 'Priya Sharma',
      email: 'priya@horizontravels.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Horizon Travels', // Same agency as agent_1!
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-10T09:00:00.000Z', // This Month (not Today / not This Week)
      verifiedAt: '2026-06-10T10:00:00.000Z'
    },
    {
      id: 'agent_zero',
      name: 'Karan Kapoor',
      email: 'karan@alpinevoyages.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Alpine Voyages',
      approvalStatus: 'APPROVED',
      createdAt: '2026-05-01T08:00:00.000Z', // Previous month
      verifiedAt: '2026-05-02T08:00:00.000Z'
    },
    {
      id: 'agent_pending',
      name: 'Pending Partner',
      email: 'pending@newagency.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'New Agency',
      approvalStatus: 'PENDING',
      createdAt: '2026-06-15T06:00:00.000Z'
    },
    {
      id: 'agent_suspended',
      name: 'Suspended Partner',
      email: 'suspended@oldagency.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Old Agency',
      approvalStatus: 'APPROVED',
      isDeactivated: true,
      deactivatedAt: '2026-06-12T00:00:00.000Z',
      createdAt: '2026-04-01T08:00:00.000Z',
      verifiedAt: '2026-04-02T08:00:00.000Z'
    },
    {
      id: 'agent_deleted',
      name: 'Deleted Partner',
      email: 'deleted@gone.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Gone Agency',
      approvalStatus: 'APPROVED',
      isDeleted: true,
      createdAt: '2026-06-15T05:00:00.000Z'
    } as any,
    {
      id: 'owner_1',
      name: 'Agency Owner Account',
      email: 'owner@horizontravels.in',
      role: 'AGENCY_OWNER',
      category: 'EXTERNAL',
      agencyName: 'Horizon Travels',
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-15T05:00:00.000Z'
    },
    {
      id: 'admin_1',
      name: 'Master Admin',
      email: 'business@theunbound.in',
      role: 'SUPER_ADMIN',
      category: 'INTERNAL',
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-15T01:00:00.000Z'
    },
    {
      id: 'buyer_1',
      name: 'Direct Consumer',
      email: 'buyer@gmail.com',
      role: 'BUYER',
      category: 'EXTERNAL',
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-15T02:00:00.000Z'
    },
    // Duplicate UID artifact (must be deduplicated)
    {
      id: 'agent_1',
      name: 'Aarav Mehta Duplicate',
      email: 'aarav@horizontravels.in',
      role: 'B2B_AGENT',
      category: 'EXTERNAL',
      agencyName: 'Horizon Travels',
      approvalStatus: 'APPROVED',
      createdAt: '2026-06-15T04:00:00.000Z'
    }
  ];

  const b2bAgents = getDeduplicatedB2BAgents(users);
  assert.strictEqual(
    b2bAgents.length,
    5,
    'Should include only unique non-deleted B2B_AGENT accounts (excluding ADMIN, BUYER, AGENCY_OWNER, deleted, duplicate)'
  );
  console.log('✓ Test 1: Strict B2B Agent classification & deduplication passed');

  // 2. LIVE USERS — Real-Time Presence Tests
  const sessions: B2BPresenceSessionRecord[] = [
    // agent_1 logged in on 3 tabs/devices -> must count ONCE
    {
      sessionId: 'agent_1__tab1',
      uid: 'agent_1',
      status: 'ONLINE',
      deviceLabel: 'Chrome · macOS',
      startedAt: new Date(nowMs - 20 * 60_000).toISOString(),
      lastHeartbeatAt: new Date(nowMs - 20_000).toISOString(),
      lastActivityAt: new Date(nowMs - 30_000).toISOString(),
      expiresAt: new Date(nowMs + 160_000).toISOString()
    },
    {
      sessionId: 'agent_1__tab2',
      uid: 'agent_1',
      status: 'ONLINE',
      deviceLabel: 'Safari · iOS',
      startedAt: new Date(nowMs - 10 * 60_000).toISOString(),
      lastHeartbeatAt: new Date(nowMs - 10_000).toISOString(),
      lastActivityAt: new Date(nowMs - 15_000).toISOString(),
      expiresAt: new Date(nowMs + 170_000).toISOString()
    },
    // agent_2 logged out -> must NOT be counted
    {
      sessionId: 'agent_2__tab1',
      uid: 'agent_2',
      status: 'OFFLINE',
      deviceLabel: 'Edge · Windows',
      startedAt: new Date(nowMs - 30 * 60_000).toISOString(),
      lastHeartbeatAt: new Date(nowMs - 15_000).toISOString(),
      lastActivityAt: new Date(nowMs - 15_000).toISOString(),
      expiresAt: new Date(nowMs - 1000).toISOString(),
      disconnectedAt: new Date(nowMs - 15_000).toISOString()
    },
    // agent_zero stale heartbeat (abrupt tab close 5 min ago > 3 min stale expiry) -> must NOT be counted
    {
      sessionId: 'agent_zero__stale',
      uid: 'agent_zero',
      status: 'ONLINE',
      deviceLabel: 'Firefox · Linux',
      startedAt: new Date(nowMs - 25 * 60_000).toISOString(),
      lastHeartbeatAt: new Date(nowMs - 5 * 60_000).toISOString(),
      lastActivityAt: new Date(nowMs - 5 * 60_000).toISOString(),
      expiresAt: new Date(nowMs - 2 * 60_000).toISOString()
    },
    // agent_zero idle for 20 min (> 15 min inactivity timeout) even with fresh heartbeat -> must NOT be counted
    {
      sessionId: 'agent_zero__idle',
      uid: 'agent_zero',
      status: 'ONLINE',
      deviceLabel: 'Chrome · Windows',
      startedAt: new Date(nowMs - 40 * 60_000).toISOString(),
      lastHeartbeatAt: new Date(nowMs - 10_000).toISOString(),
      lastActivityAt: new Date(nowMs - 20 * 60_000).toISOString(),
      expiresAt: new Date(nowMs + 170_000).toISOString()
    },
    // Non-eligible accounts attempting presence -> strictly excluded
    {
      sessionId: 'admin_1__tab1',
      uid: 'admin_1',
      status: 'ONLINE',
      startedAt: now.toISOString(),
      lastHeartbeatAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      expiresAt: new Date(nowMs + 180_000).toISOString()
    },
    {
      sessionId: 'agent_suspended__tab1',
      uid: 'agent_suspended',
      status: 'ONLINE',
      startedAt: now.toISOString(),
      lastHeartbeatAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      expiresAt: new Date(nowMs + 180_000).toISOString()
    },
    {
      sessionId: 'agent_pending__tab1',
      uid: 'agent_pending',
      status: 'ONLINE',
      startedAt: now.toISOString(),
      lastHeartbeatAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      expiresAt: new Date(nowMs + 180_000).toISOString()
    },
    {
      sessionId: 'owner_1__tab1',
      uid: 'owner_1',
      status: 'ONLINE',
      startedAt: now.toISOString(),
      lastHeartbeatAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      expiresAt: new Date(nowMs + 180_000).toISOString()
    }
  ];

  const liveOnline = deduplicateLivePresenceSessions({
    sessions,
    b2bAgents,
    settings: baseSettings,
    canViewAgentEmails: true,
    nowMs
  });
  assert.strictEqual(liveOnline.length, 1, 'Exactly 1 unique B2B Agent should be online');
  assert.strictEqual(liveOnline[0].uid, 'agent_1');
  assert.strictEqual(liveOnline[0].activeSessionCount, 2, 'Multi-device sessions should aggregate count');
  assert.strictEqual(liveOnline[0].devices.length, 2, 'Distinct devices should be summarized');

  const liveMaskedEmail = deduplicateLivePresenceSessions({
    sessions,
    b2bAgents,
    settings: baseSettings,
    canViewAgentEmails: false,
    nowMs
  });
  assert.strictEqual(liveMaskedEmail[0].email, null, 'Emails must be hidden when permission denied');

  const liveDisabled = deduplicateLivePresenceSessions({
    sessions,
    b2bAgents,
    settings: { ...baseSettings, presenceEnabled: false },
    canViewAgentEmails: true,
    nowMs
  });
  assert.strictEqual(liveDisabled.length, 0, 'Disabled presence tracking must return 0 live agents');
  console.log('✓ Test 2: LIVE USERS multi-device deduplication, expiry, logout & role exclusion passed');

  // 3. Date Range Selector & Timezone Boundaries
  const todayRange = resolveAgentActivityDateRange({ preset: 'TODAY', timezone: 'Asia/Kolkata', now });
  const weekRange = resolveAgentActivityDateRange({ preset: 'THIS_WEEK', timezone: 'Asia/Kolkata', now });
  const monthRange = resolveAgentActivityDateRange({ preset: 'THIS_MONTH', timezone: 'Asia/Kolkata', now });
  const customRange = resolveAgentActivityDateRange({
    preset: 'CUSTOM',
    customStartDate: '2026-06-01',
    customEndDate: '2026-06-11',
    timezone: 'Asia/Kolkata',
    now
  });
  const invalidCustom = resolveAgentActivityDateRange({
    preset: 'CUSTOM',
    customStartDate: '2026-06-20',
    customEndDate: '2026-06-10',
    timezone: 'Asia/Kolkata',
    now
  });

  assert.strictEqual(todayRange.isValid, true);
  assert.strictEqual(todayRange.startDateStr, '2026-06-15');
  assert.strictEqual(todayRange.endDateStr, '2026-06-15');
  assert.strictEqual(monthRange.startDateStr, '2026-06-01');
  assert.strictEqual(monthRange.endDateStr, '2026-06-30');
  assert.strictEqual(invalidCustom.isValid, false, 'Inverted custom date range must be rejected');

  // Registered B2B Agents per period
  const regToday = computeRegisteredB2BAgents(b2bAgents, todayRange);
  assert.strictEqual(regToday.count, 2, 'Today should include agent_1 (approved) and agent_pending (pending)');
  assert.strictEqual(regToday.approvedCount, 1);
  assert.strictEqual(regToday.pendingCount, 1);

  const regMonth = computeRegisteredB2BAgents(b2bAgents, monthRange);
  assert.strictEqual(regMonth.count, 3, 'This Month should include agent_1, agent_2, and agent_pending');

  const regCustom = computeRegisteredB2BAgents(b2bAgents, customRange);
  assert.strictEqual(regCustom.count, 1, 'Custom June 1-11 should include only agent_2');
  console.log('✓ Test 3: Registered B2B Agents timezone-aware date range filtering passed');

  // 4. Active B2B Agents & Historical Honesty
  const activeToday = computeActiveB2BAgents({ b2bAgents, dateRange: todayRange, nowMs });
  assert.strictEqual(activeToday.currentActiveCount, 3, 'Currently active B2B Agents = agent_1, agent_2, agent_zero');
  assert.strictEqual(activeToday.periodActiveCount, 3, 'Today active B2B Agents = 3 (agent_suspended deactivated June 12)');
  assert.strictEqual(activeToday.historicalAccuracy, 'HISTORICAL_VERIFIED');

  const activeEarlyJune = computeActiveB2BAgents({ b2bAgents, dateRange: customRange, nowMs });
  assert.strictEqual(
    activeEarlyJune.periodActiveCount,
    3,
    'June 1-11 active should include agent_2, agent_zero, and agent_suspended (deactivated June 12), excluding agent_1 (created June 15)'
  );
  console.log('✓ Test 4: Active B2B Agents current vs historical lifecycle accuracy passed');

  // 5. Bookings by Agent — Authoritative Ownership, Multi-item, Revisions, Cancelled, Permissions
  const bookings: Booking[] = [
    // agent_1: Booking #1 with 3 service items + manual discount revision (authoritative revisedBookingAmount = 1800 GBP, NOT supplier nett 1200)
    {
      id: 'bkg_1',
      bookingId: 'UNB-2026-001',
      assignedAgentId: 'agent_1',
      agencyName: 'Horizon Travels',
      status: 'CONFIRMED',
      currency: 'GBP',
      totalAmount: 2000,
      pricingSnapshotHistory: [
        {
          snapshotId: 'bps-bkg_1-v2',
          bookingId: 'bkg_1',
          version: 2,
          currency: 'GBP',
          original_selling_price: 2000,
          originalCustomerSellingPrice: 2000,
          originalBaseSellingPrice: 2000,
          b2bPromotionDiscountAmount: 0,
          cumulativeAdminManualDiscount: 200,
          current_selling_price: 1800,
          revisedCustomerSellingPrice: 1800,
          revisedBaseSellingPrice: 1800,
          supplierNettCost: 1200,
          originalTheUnboundMargin: 800,
          remainingTheUnboundMargin: 600,
          createdAt: '2026-06-15T07:10:00.000Z'
        }
      ],
      createdAt: '2026-06-15T07:00:00.000Z',
      items: [
        { id: 'it1', supplierPrice: 400 },
        { id: 'it2', supplierPrice: 400 },
        { id: 'it3', supplierPrice: 400 }
      ],
      customer: { leadTravelerName: 'John Smith' }
    } as any,
    // Duplicate of bkg_1 (must NOT double count)
    {
      id: 'bkg_1',
      bookingId: 'UNB-2026-001',
      assignedAgentId: 'agent_1',
      status: 'CONFIRMED',
      currency: 'GBP',
      totalAmount: 2000,
      createdAt: '2026-06-15T07:00:00.000Z'
    } as any,
    // agent_1: Booking #2 (Pending)
    {
      id: 'bkg_2',
      bookingId: 'UNB-2026-002',
      b2bAgentId: 'agent_1',
      agencyName: 'Horizon Travels',
      status: 'PENDING_CONFIRMATION',
      currency: 'GBP',
      totalAmount: 950,
      createdAt: '2026-06-15T08:00:00.000Z',
      customer: { leadTravelerName: 'Emily Clark' }
    } as any,
    // agent_1: Cancelled booking (excluded by default, included when toggle ON)
    {
      id: 'bkg_3_cancelled',
      bookingId: 'UNB-2026-003',
      agentId: 'agent_1',
      status: 'CANCELLED',
      currency: 'GBP',
      totalAmount: 1500,
      createdAt: '2026-06-15T09:00:00.000Z'
    } as any,
    // agent_2 (SAME agency as agent_1): must attribute ONLY to agent_2!
    {
      id: 'bkg_4_agent2',
      bookingId: 'UNB-2026-004',
      submittingAgentId: 'agent_2',
      agencyName: 'Horizon Travels',
      status: 'CONFIRMED',
      currency: 'GBP',
      totalAmount: 3200,
      createdAt: '2026-06-10T12:00:00.000Z'
    } as any,
    // Internal Admin created booking with agencyName text "Horizon Travels" but NO agent UID -> MUST NOT be guessed/attributed!
    {
      id: 'bkg_5_internal',
      bookingId: 'UNB-2026-005',
      submittedByUserId: 'admin_1',
      submittedByUserRole: 'SUPER_ADMIN',
      agencyName: 'Horizon Travels',
      status: 'CONFIRMED',
      currency: 'GBP',
      totalAmount: 5000,
      createdAt: '2026-06-15T08:30:00.000Z'
    } as any
  ];

  // With Finance permission (This Month, excluding cancelled)
  const monthFinanceRes = computeBookingsByAgentMetrics({
    bookings,
    b2bAgents,
    dateRange: monthRange,
    settings: baseSettings,
    displayCurrency: 'GBP',
    canViewFinancials: true,
    canViewAgentEmails: true,
    sortBy: 'bookingCount',
    sortDir: 'desc',
    page: 1,
    pageSize: 10
  });

  assert.strictEqual(monthFinanceRes.metric.totalBookings, 3, 'Should count 2 for agent_1 + 1 for agent_2 (excluding cancelled, duplicate, internal)');
  assert.strictEqual(monthFinanceRes.metric.totalBookingValue, 5950, 'Total committed booking value = 1800 + 950 + 3200 = 5950 GBP');
  assert.strictEqual(monthFinanceRes.metric.rows.length, 3, 'Should include agent_zero with 0 bookings');
  assert.strictEqual(monthFinanceRes.metric.rows[0].agentUid, 'agent_1');
  assert.strictEqual(monthFinanceRes.metric.rows[0].totalBookings, 2);
  assert.strictEqual(monthFinanceRes.metric.rows[0].bookingValue, 2750, 'agent_1 value = 1800 (discounted) + 950');
  assert.strictEqual(monthFinanceRes.metric.rows[1].agentUid, 'agent_2');
  assert.strictEqual(monthFinanceRes.metric.rows[1].totalBookings, 1);
  assert.strictEqual(monthFinanceRes.metric.rows[2].agentUid, 'agent_zero');
  assert.strictEqual(monthFinanceRes.metric.rows[2].totalBookings, 0);

  // Include cancelled bookings toggle ON
  const withCancelledRes = computeBookingsByAgentMetrics({
    bookings,
    b2bAgents,
    dateRange: monthRange,
    settings: { ...baseSettings, includeCancelledBookings: true },
    displayCurrency: 'GBP',
    canViewFinancials: true,
    canViewAgentEmails: true
  });
  assert.strictEqual(withCancelledRes.metric.totalBookings, 4, 'Should include cancelled booking when configured');

  // Non-financial user permission masking
  const nonFinanceRes = computeBookingsByAgentMetrics({
    bookings,
    b2bAgents,
    dateRange: monthRange,
    settings: baseSettings,
    displayCurrency: 'GBP',
    canViewFinancials: false,
    canViewAgentEmails: false
  });
  assert.strictEqual(nonFinanceRes.metric.totalBookingValue, null, 'Unauthorized user must receive null totalBookingValue');
  assert.strictEqual(nonFinanceRes.metric.rows[0].bookingValue, null, 'Unauthorized user must receive null row bookingValue');
  assert.strictEqual(nonFinanceRes.metric.rows[0].email, null, 'Unauthorized user must receive null email');

  // Search & Pagination
  const searchRes = computeBookingsByAgentMetrics({
    bookings,
    b2bAgents,
    dateRange: monthRange,
    settings: baseSettings,
    displayCurrency: 'GBP',
    canViewFinancials: true,
    canViewAgentEmails: true,
    search: 'Alpine',
    page: 1,
    pageSize: 1
  });
  assert.strictEqual(searchRes.metric.totalFilteredRows, 1);
  assert.strictEqual(searchRes.metric.rows[0].agentUid, 'agent_zero');
  console.log('✓ Test 5: Bookings by Agent attribution, financial snapshots, cancelled rule, permissions & search passed');

  // 6. System Settings Validation & Dashboard Layout Integration
  const badTz = validateDashboardAgentActivitySettingsInput({ businessTimezone: 'Invalid/Zone' });
  assert.strictEqual(badTz.ok, false, 'Invalid IANA timezone must be rejected');

  const badHb = validateDashboardAgentActivitySettingsInput({ heartbeatIntervalSeconds: 5 });
  assert.strictEqual(badHb.ok, false, 'Heartbeat interval < 15s must be rejected');

  const goodSettings = validateDashboardAgentActivitySettingsInput({
    businessTimezone: 'Europe/London',
    heartbeatIntervalSeconds: 45,
    inactivityTimeoutMinutes: 20,
    staleSessionExpiryMinutes: 5,
    defaultDateRange: 'THIS_WEEK',
    bookingDateBasis: 'CONFIRMED_AT',
    includeCancelledBookings: true,
    liveUserVisibilityRoles: ['TEAM_MEMBER']
  });
  assert.strictEqual(goodSettings.ok, true);
  if (goodSettings.ok) {
    assert.strictEqual(goodSettings.settings.liveUserVisibilityRoles.includes('SUPER_ADMIN'), true);
    assert.strictEqual(goodSettings.settings.liveUserVisibilityRoles.includes('ADMIN'), true);
    assert.strictEqual(goodSettings.settings.liveUserVisibilityRoles.includes('TEAM_MEMBER'), true);
  }

  // Dashboard Layout Manager compatibility
  const defaultLayout = createDefaultDashboardLayoutConfig('admin_uid');
  const sectionItem = defaultLayout.sections.find((s) => s.sectionId === 'b2b_agent_activity');
  assert.ok(sectionItem, 'b2b_agent_activity must be registered in DashboardLayoutService');
  assert.strictEqual(sectionItem?.columnSpan, 'full', 'Default layout must be full-width');
  assert.strictEqual(sectionItem?.isExpanded, true, 'Default state must be expanded');

  const movedUp = moveDashboardSectionByDelta(defaultLayout, 'b2b_agent_activity', -1, 'admin_uid');
  assert.strictEqual(movedUp.sections[0].sectionId, 'b2b_agent_activity', 'Section must move up cleanly');

  const halfWidth = setDashboardSectionColumnSpan(movedUp, 'b2b_agent_activity', 'half', 'admin_uid');
  assert.strictEqual(
    halfWidth.sections.find((s) => s.sectionId === 'b2b_agent_activity')?.columnSpan,
    'half'
  );

  const collapsed = toggleDashboardSectionExpanded(halfWidth, 'b2b_agent_activity', false, 'admin_uid');
  assert.strictEqual(
    collapsed.sections.find((s) => s.sectionId === 'b2b_agent_activity')?.isExpanded,
    false
  );

  // Legacy saved layout without b2b_agent_activity must auto-append it cleanly
  const legacyNormalized = normalizeDashboardLayoutConfig(
    {
      layoutVersion: 1,
      sections: [
        { sectionId: 'key_business_metrics', order: 0, columnSpan: 'full', isExpanded: true },
        { sectionId: 'needs_attention', order: 1, columnSpan: 'half', isExpanded: false }
      ]
    },
    'admin_uid'
  );
  assert.ok(
    legacyNormalized.sections.some((s) => s.sectionId === 'b2b_agent_activity'),
    'Legacy persisted layouts must auto-append b2b_agent_activity with default full-width'
  );
  console.log('✓ Test 6: System Settings validation & Dashboard Layout Manager persistence compatibility passed');

  console.log('=== ALL B2B AGENT ACTIVITY & PERFORMANCE AUDIT CHECKS PASSED ===');
}

runAudit();
