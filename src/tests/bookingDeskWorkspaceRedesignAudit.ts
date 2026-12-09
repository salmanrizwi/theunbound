/**
 * Booking Details Workspace Redesign Verification Audit
 * Verifies:
 * 1. Exact 11 sections in exact required order & labels
 * 2. RBAC visibility via canAccessBookingDeskSection (Internal vs External B2B Agent)
 * 3. Legacy 'TIMELINE' deep-link compatibility mapping into Section 11 (Notes & Updates)
 * 4. Structural integrity of Area A header, Area B responsive navigation, Area C viewport
 * 5. Zero window.confirm usage in DeskAssignmentSection & intact DOM hooks
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { canAccessBookingDeskSection } from '../services/permissionEngine';
import type { User } from '../types';

const EXPECTED_SECTIONS = [
  { id: 'OVERVIEW', label: 'Booking Overview' },
  { id: 'ASSIGNMENT', label: 'Assignment & Ownership' },
  { id: 'SERVICES', label: 'Service Items & Supplier Allocation' },
  { id: 'FINANCIALS', label: 'Pricing, Discounts & Financials' },
  { id: 'PROFORMA_INVOICE', label: 'Proforma Invoices & Commercial Accounts' },
  { id: 'PAYMENTS', label: 'Payment Schedule & Instalment Tranches' },
  { id: 'PASSENGERS', label: 'Passenger Manifest & Compliance Documents' },
  { id: 'ACTIVITY_VOUCHERS', label: 'Activity Vouchers' },
  { id: 'COMPLETE_VOUCHER', label: 'Complete Voucher' },
  { id: 'TASKS', label: 'Tasks & Follow-Ups' },
  { id: 'NOTES', label: 'Notes & Updates' },
] as const;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function run() {
  console.log('=== BOOKING DETAILS WORKSPACE REDESIGN AUDIT ===');

  const deskSource = readWorkspaceFile('src/components/Bookings/BookingOperationsDesk.tsx');
  const notesSource = readWorkspaceFile('src/components/Bookings/desk/DeskNotesSection.tsx');
  const assignmentSource = readWorkspaceFile('src/components/Bookings/desk/DeskAssignmentSection.tsx');
  const overviewSource = readWorkspaceFile('src/components/Bookings/desk/DeskOverviewSection.tsx');

  // 1. Verify BOOKING_DESK_SECTIONS array has exact 11 sections in exact order
  const registryMatch = deskSource.match(/export const BOOKING_DESK_SECTIONS[\s\S]*?\] as const;/);
  assert(registryMatch, 'BOOKING_DESK_SECTIONS export must exist in BookingOperationsDesk.tsx');
  const registryBlock = registryMatch[0];

  const foundIds = [...registryBlock.matchAll(/id:\s*'([A-Z_]+)'/g)].map(m => m[1]);
  const foundLabels = [...registryBlock.matchAll(/label:\s*'([^']+)'/g)].map(m => m[1]);

  assert.strictEqual(foundIds.length, 11, `Expected 11 sections, found ${foundIds.length}`);
  assert.deepStrictEqual(
    foundIds,
    EXPECTED_SECTIONS.map(s => s.id),
    'Section IDs must match exact required order'
  );
  assert.deepStrictEqual(
    foundLabels,
    EXPECTED_SECTIONS.map(s => s.label),
    'Section labels must match exact required titles'
  );
  console.log('✓ 1. Exact 11 sections verified in exact order & labels.');

  // 2. Verify RBAC contract via canAccessBookingDeskSection
  const internalUser: User = {
    id: 'u-admin-1',
    name: 'Ops Admin',
    email: 'ops@theunbound.in',
    role: 'ADMIN',
  } as User;

  const externalAgent: User = {
    id: 'u-agent-1',
    name: 'Partner Agent',
    email: 'agent@partner.in',
    role: 'B2B_AGENT',
  } as User;

  const internalAllowed = EXPECTED_SECTIONS.filter(s =>
    canAccessBookingDeskSection(internalUser, s.id)
  ).map(s => s.id);
  assert.strictEqual(internalAllowed.length, 11, 'Internal staff must have access to all 11 sections');

  const externalAllowed = EXPECTED_SECTIONS.filter(s =>
    canAccessBookingDeskSection(externalAgent, s.id)
  ).map(s => s.id);
  assert.deepStrictEqual(
    externalAllowed,
    ['OVERVIEW', 'PASSENGERS'],
    'External B2B Agents must only access OVERVIEW and PASSENGERS'
  );
  console.log('✓ 2. RBAC section access preserved for Internal Staff (11/11) and External Agents (2/11).');

  // 3. Verify legacy TIMELINE deep-link normalization into Section 11 (NOTES -> UPDATES)
  assert(
    deskSource.includes("section === 'TIMELINE'") && deskSource.includes("setNotesSubView('UPDATES')"),
    'Legacy TIMELINE deep-link must normalize to NOTES section with UPDATES view'
  );
  assert(
    notesSource.includes('DeskTimelineSection') &&
      notesSource.includes("activeSubView === 'UPDATES'") &&
      notesSource.includes('CustomerAndInternalNotes'),
    'Section 11 DeskNotesSection must unify Internal Notes, Customer Updates, and Booking Updates / Activity History'
  );
  console.log('✓ 3. Legacy TIMELINE compatibility & unified Section 11 verified.');

  // 4. Verify required DOM IDs, responsive layout hooks, and lifecycle controls
  const requiredDeskTokens = [
    'id="booking-operations-supplier-allocation-desk"',
    'id="btn-desk-back-to-bookings"',
    'id={`desk-nav-btn-${item.id.toLowerCase()}`}',
    'id="desk-active-section-viewport"',
    'w-[268px] xl:w-[280px]',
    'lg:hidden',
    'hidden lg:block',
  ];
  for (const token of requiredDeskTokens) {
    assert(deskSource.includes(token), `Missing required desk layout/DOM token: ${token}`);
  }

  const requiredOverviewIds = [
    'id="admin-booking-lifecycle-panel"',
    'id="select-admin-booking-status"',
    'id="input-admin-status-reason"',
    'id="btn-update-booking-status"',
    'id="btn-release-status-override"',
    'id="btn-archive-booking"',
    'id="btn-restore-archived-booking"',
    'id="btn-restore-deleted-booking"',
    'id="btn-delete-booking"',
  ];
  for (const token of requiredOverviewIds) {
    assert(overviewSource.includes(token), `Missing preserved lifecycle DOM ID: ${token}`);
  }
  console.log('✓ 4. All Booking Desk and Lifecycle DOM IDs & responsive desktop/tablet/mobile containers intact.');

  // 5. Verify no window.confirm in DeskAssignmentSection and no border-l-4 accent clutter in BookingOperationsDesk
  assert(
    !assignmentSource.includes('window.confirm('),
    'DeskAssignmentSection must use in-app confirmation modals instead of window.confirm'
  );
  assert(
    !deskSource.includes('border-l-4'),
    'BookingOperationsDesk should not use thick border-l-4 bars on nav items'
  );
  console.log('✓ 5. Zero window.confirm in DeskAssignmentSection and clean flat navigation styling verified.');

  console.log('=== ALL BOOKING DESK WORKSPACE REDESIGN CHECKS PASSED ===');
}

run();
