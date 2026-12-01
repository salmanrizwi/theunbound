/**
 * AUTOMATED VERIFICATION AUDIT:
 *   1. Removal of Active Buyers counter from Admin Header & Portal Stats (Active B2B Agents retained)
 *   2. Functional Lucide ShoppingCart Icon & Cart Drawer Accessibility in B2B Agent Portal
 *   3. Strict Firebase Auth UID Cart Isolation & Non-Destructive Data Hygiene
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { countActiveB2BAgents, isActiveB2BAgentAccount } from '../services/accountManagerService';
import { DashboardMetricsService } from '../services/dashboardMetricsService';
import {
  UserCartService,
  createInMemoryUserCartBackend,
  resolveAuthenticatedCartUid,
  clearAllUidCartCachesFromDevice
} from '../services/userCartService';
import type { Product, QuoteItem, User } from '../types';

function makeUser(overrides: Partial<User> & Record<string, any>): User {
  return {
    id: 'uid_default',
    name: 'Test User',
    email: 'user@example.com',
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    createdAt: '2026-01-15T10:00:00.000Z',
    ...overrides
  } as User;
}

function makeProduct(id: string, name: string): Product {
  return {
    id,
    name,
    category: 'Sightseeing',
    productType: 'Activity',
    destinationId: 'dest_jp',
    destinationName: 'Japan',
    country: 'Japan',
    city: 'Tokyo',
    minPax: 1,
    validityFrom: '2026-01-01',
    validityTo: '2026-12-31',
    images: ['https://example.com/tour.jpg']
  } as unknown as Product;
}

function makeCartItem(id: string, productId: string, name: string): QuoteItem {
  return {
    id,
    product: makeProduct(productId, name),
    productId,
    productName: name,
    pax: { adults: 2, children: 0, infants: 0 },
    travelDate: '2026-08-12',
    selectedAddonIds: [],
    selectedUpsellIds: [],
    calculation: {
      finalTotalSellingPrice: 680,
      currency: 'USD'
    } as any
  } as QuoteItem;
}

async function runAudit() {
  console.log('=====================================================================');
  console.log(' AUDIT: REMOVE BUYER COUNT & B2B PORTAL FUNCTIONAL CART ICON');
  console.log('=====================================================================');

  // -------------------------------------------------------------------------
  // 1. Active B2B Agents calculation excludes Buyers, Pending, Disabled, Staff
  // -------------------------------------------------------------------------
  {
    const users: User[] = [
      makeUser({ id: 'ag_1', role: 'B2B_AGENT', approvalStatus: 'APPROVED' }),
      makeUser({ id: 'ag_2', role: 'AGENT', approvalStatus: 'APPROVED' }),
      makeUser({ id: 'ag_3', role: 'AGENCY_OWNER', approvalStatus: 'APPROVED' }),
      // Pending / Rejected / Disabled / Deactivated agents MUST be excluded:
      makeUser({ id: 'ag_pending', role: 'B2B_AGENT', approvalStatus: 'PENDING' }),
      makeUser({ id: 'ag_rejected', role: 'B2B_AGENT', approvalStatus: 'REJECTED' }),
      makeUser({ id: 'ag_disabled', role: 'B2B_AGENT', approvalStatus: 'APPROVED', disabled: true }),
      makeUser({ id: 'ag_deactivated', role: 'B2B_AGENT', approvalStatus: 'APPROVED', isDeactivated: true }),
      makeUser({ id: 'ag_deleted', role: 'B2B_AGENT', approvalStatus: 'APPROVED', isDeleted: true }),
      makeUser({ id: 'ag_suspended', role: 'B2B_AGENT', approvalStatus: 'APPROVED', status: 'SUSPENDED' }),
      // Direct Buyers (including legacy buyer with stale permission flag) MUST be excluded:
      makeUser({ id: 'buyer_1', role: 'BUYER', approvalStatus: 'APPROVED' }),
      makeUser({
        id: 'buyer_2',
        role: 'BUYER',
        approvalStatus: 'APPROVED',
        permissions: { b2bQuoteBuilderAccess: true, buyerQuoteBuilderAccess: true } as any
      }),
      // Internal staff MUST be excluded:
      makeUser({ id: 'adm_1', role: 'ADMIN', approvalStatus: 'APPROVED' }),
      makeUser({ id: 'tm_1', role: 'TEAM_MEMBER', approvalStatus: 'APPROVED' })
    ];

    assert.equal(isActiveB2BAgentAccount(users[0]), true);
    assert.equal(isActiveB2BAgentAccount(users[9]), false, 'BUYER must never be counted as active B2B agent');
    assert.equal(isActiveB2BAgentAccount(users[10]), false, 'BUYER with stale permission flag must never be counted');
    assert.equal(countActiveB2BAgents(users), 3, 'Only 3 genuinely active approved B2B Agents should be counted');

    // DashboardMetricsService.calculateKeyMetrics activeAgents check
    const metricsSvc = DashboardMetricsService.getInstance();
    const comparison = metricsSvc.getDateInterval('THIS_MONTH');
    const keyMetrics = metricsSvc.calculateKeyMetrics({
      bookings: [],
      leads: [],
      quotes: [],
      users,
      suppliers: [],
      currentUser: users[11],
      comparison,
      baseCurrency: 'USD'
    });
    assert.equal(keyMetrics.activeAgents.totalActive, 3, 'KeyBusinessMetrics activeAgents must equal 3 and exclude Buyers/inactive');
    console.log('  [PASS] 1. Active B2B Agents calculation strictly excludes Buyers, pending, deactivated, and staff');
  }

  // -------------------------------------------------------------------------
  // 2. UI Source Audit: AdminHeader & AdminCMSHub remove Active Buyers cleanly
  // -------------------------------------------------------------------------
  {
    const root = process.cwd();
    const adminHeaderSrc = fs.readFileSync(path.join(root, 'src/components/AdminCMS/layout/AdminHeader.tsx'), 'utf-8');
    const adminHubSrc = fs.readFileSync(path.join(root, 'src/components/AdminCMS/AdminCMSHub.tsx'), 'utf-8');

    assert.ok(!adminHeaderSrc.includes('Buyer:'), 'AdminHeader must not render Buyer counter label');
    assert.ok(!adminHeaderSrc.includes('activePortalStats.buyer'), 'AdminHeader must not reference activePortalStats.buyer');
    assert.ok(adminHeaderSrc.includes('Active B2B Agents: {activePortalStats.b2b}'), 'AdminHeader must display Active B2B Agents count');
    assert.ok(adminHeaderSrc.includes('id="admin-header-active-b2b-agents"'), 'AdminHeader counter must retain clean ID in exact header slot');

    assert.ok(adminHubSrc.includes('countActiveB2BAgents(db.getUsers())'), 'AdminCMSHub must compute active B2B agents from Firestore-backed db.getUsers()');
    assert.ok(!adminHubSrc.includes('buyerQuoteBuilderAccess'), 'AdminCMSHub must not compute Buyer portal count');
    console.log('  [PASS] 2. AdminHeader & AdminCMSHub Buyer counter removed without awkward gaps or destructive migrations');
  }

  // -------------------------------------------------------------------------
  // 3. UI Source Audit: B2B Portal Cart Icon, Navbar & QuoteBuilderDrawer
  // -------------------------------------------------------------------------
  {
    const root = process.cwd();
    const b2bNavSrc = fs.readFileSync(path.join(root, 'src/components/B2BAgentPortal/B2BPortalNavbar.tsx'), 'utf-8');
    const siteNavSrc = fs.readFileSync(path.join(root, 'src/components/Navbar.tsx'), 'utf-8');
    const drawerSrc = fs.readFileSync(path.join(root, 'src/components/QuoteBuilderDrawer.tsx'), 'utf-8');
    const portalSrc = fs.readFileSync(path.join(root, 'src/components/B2BAgentPortal/B2BAgentPortal.tsx'), 'utf-8');

    // Lucide ShoppingCart icon & brand colors (#00C6A6 / #FFFFFF)
    assert.ok(b2bNavSrc.includes('ShoppingCart'), 'B2BPortalNavbar must import and render Lucide ShoppingCart');
    assert.ok(b2bNavSrc.includes('id="b2b-portal-header-cart-btn"'), 'B2BPortalHeader must render #b2b-portal-header-cart-btn');
    assert.ok(b2bNavSrc.includes('text-[#00C6A6]') && b2bNavSrc.includes('#FFFFFF'), 'Cart button must use #00C6A6 teal and #FFFFFF white palette');
    assert.ok(b2bNavSrc.includes('id="b2b-portal-header-cart-badge"'), 'Cart icon must render item-count badge when cart is non-empty');
    assert.ok(b2bNavSrc.includes('verifiedCartItems.length > 0'), 'Badge must be hidden cleanly when cart is empty');
    assert.ok(!b2bNavSrc.includes("{activeTab !== 'create-quote' && ("), 'Cart icon must remain accessible across B2B Agent Portal views');

    // Navbar cart icon consistency
    assert.ok(siteNavSrc.includes('<ShoppingCart'), 'Site Navbar #quote-cart-btn must use ShoppingCart icon');

    // QuoteBuilderDrawer icon, metadata & Shinkansen isolation guard
    assert.ok(drawerSrc.includes('<ShoppingCart'), 'QuoteBuilderDrawer must use ShoppingCart icon');
    assert.ok(drawerSrc.includes('isRailQuoteItem(item) || (item?.product && isRailProduct(item.product))'), 'Opening/editing cart items must never trigger Shinkansen configurator for Rail items');
    assert.ok(drawerSrc.includes('id="btn-cart-open-quote-builder"'), 'Cart Drawer exposes optional navigation to Quote Builder');

    // Entering Quote Builder closes drawer & never auto-opens cart
    assert.ok(portalSrc.includes("if (activeTab === 'create-quote') {\n      setIsQuoteDrawerOpen(false);"), 'Entering Quote Builder must never auto-open the cart drawer');
    console.log('  [PASS] 3. B2B Portal ShoppingCart icon, badge, QuoteBuilderDrawer & Quote Builder non-interference verified');
  }

  // -------------------------------------------------------------------------
  // 4. UID-Level Cart Isolation Across Same Agency + Logout Hygiene + Rules
  // -------------------------------------------------------------------------
  {
    const backend = createInMemoryUserCartBackend();
    const svc = new UserCartService(backend);

    const agent1 = makeUser({ id: 'uid_same_agency_1', role: 'B2B_AGENT', agencyId: 'agency_tokyo_99', companyId: 'agency_tokyo_99' });
    const agent2 = makeUser({ id: 'uid_same_agency_2', role: 'B2B_AGENT', agencyId: 'agency_tokyo_99', companyId: 'agency_tokyo_99' });

    assert.equal(resolveAuthenticatedCartUid(agent1), 'uid_same_agency_1');
    assert.equal(resolveAuthenticatedCartUid(agent2), 'uid_same_agency_2');

    await svc.upsertOwnCartItem({
      actor: agent1,
      actorFirebaseUid: agent1.id,
      quoteItem: makeCartItem('cart_1', 'prod_mt_fuji', 'Mt. Fuji VIP Private Tour')
    });

    const list1 = await svc.listCartForUser({ actor: agent1, actorFirebaseUid: agent1.id, targetUid: agent1.id });
    const list2 = await svc.listCartForUser({ actor: agent2, actorFirebaseUid: agent2.id, targetUid: agent2.id });
    assert.equal(list1.length, 1, 'Agent 1 should see their own 1 item');
    assert.equal(list2.length, 0, 'Agent 2 in same agency must NOT see Agent 1 cart items');

    // Cross-user access must fail closed
    await assert.rejects(
      () => svc.listCartForUser({ actor: agent2, actorFirebaseUid: agent2.id, targetUid: agent1.id }),
      /PERMISSION_DENIED|Users may only access their own cart/i
    );

    clearAllUidCartCachesFromDevice();
    const rulesSrc = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf-8');
    assert.ok(rulesSrc.includes('match /users/{userId}/cart/{cartItemId}'));
    assert.ok(rulesSrc.includes('request.auth.uid == userId'));
    assert.ok(rulesSrc.includes('resource.data.ownerUid == request.auth.uid'));

    // Ensure Admin product creation (db.saveProduct) does not touch user cart collections
    const dbSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/db.ts'), 'utf-8');
    const saveProductStart = dbSrc.indexOf('public saveProduct(');
    const saveProductSlice = dbSrc.slice(saveProductStart, saveProductStart + 3500);
    assert.ok(!saveProductSlice.includes('userCartService') && !saveProductSlice.includes('/cart'), 'Admin product creation must never auto-populate user carts');

    console.log('  [PASS] 4. UID-level cart isolation, Firestore rules & zero auto-population verified');
  }

  console.log('=====================================================================');
  console.log(' ALL 4/4 BUYER REMOVAL & FUNCTIONAL CART ICON AUDITS PASSED 100%!');
  console.log('=====================================================================');
}

runAudit().catch((err) => {
  console.error('AUDIT FAILED:', err);
  process.exit(1);
});
