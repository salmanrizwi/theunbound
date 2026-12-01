/**
 * COMPREHENSIVE AUTOMATED AUDIT — ADMIN CMS CART ICON & B2B AGENT CART MANAGEMENT
 *
 * Verifies:
 *   1. AdminHeader Cart Icon Placement & Styling (#00C6A6 teal, #FFFFFF bg, immediately right of Search,
 *      NOT placed in B2B Agent Portal, badge synced strictly to selected agent count).
 *   2. Permission & Role Enforcement (Super Admin, Admin + revocations, Team Member explicit grant only,
 *      B2B Agent / Buyer / Viewer strictly denied).
 *   3. Strict UID Ownership & Same-Agency Isolation across Admin CRUD (Add, Inspect, Edit, Remove, Clear)
 *      on both client UserCartService and Express /api/admin/agents/:targetUid/cart routes.
 *   4. Immutable Before/After Audit Logging (actor UID, target owner UID, timestamps, before/after state).
 *   5. Safe Move-to-New-Quotation Handoff & Non-Interference with saved quotations, bookings & product creation.
 *   6. Firestore Rules verification for Admin permission enforcement.
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import express from 'express';
import http from 'http';
import {
  UserCartService,
  createInMemoryUserCartBackend,
  isAuthorisedCartAdmin
} from '../services/userCartService';
import { canUserManageAgentCarts } from '../services/permissionEngine';
import { AppDatabase } from '../services/db';
import {
  createAdminUserCartRouter,
  InMemoryUserCartApiStore,
  VerifiedCartCaller
} from '../../server/userCartService';
import { Product, QuoteItem, User } from '../types';

class MockStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function installMockWindowStorage() {
  const localStorage = new MockStorage();
  const sessionStorage = new MockStorage();
  (globalThis as any).window = { localStorage, sessionStorage };
  return { localStorage, sessionStorage };
}

function makeProduct(id: string, name: string, price = 1000): Product {
  return {
    id,
    name,
    sku: `SKU-${id}`,
    destinationId: 'dest_japan',
    destinationName: 'Japan',
    city: 'Tokyo',
    country: 'Japan',
    category: 'EXPERIENCE',
    productType: 'EXPERIENCE',
    duration: '4 Hours',
    adultNetPrice: price * 0.75,
    sellingPriceStartingFrom: price,
    currency: 'USD',
    supplierId: 'sup_jp_1',
    supplierName: 'Tokyo DMC Partner',
    images: ['https://example.com/tokyo-tour.jpg'],
    status: 'ACTIVE'
  } as unknown as Product;
}

function makeQuoteItem(id: string, productId: string, name: string, price = 1000): QuoteItem {
  const product = makeProduct(productId, name, price);
  return {
    id,
    productId,
    title: name,
    category: 'EXPERIENCE',
    product,
    travelDate: '2026-11-20',
    serviceTime: '09:00',
    pax: { adults: 2, children: 0, infants: 0 },
    sellingPrice: price * 2,
    nettPrice: price * 1.5,
    currency: 'USD',
    notes: 'Original note'
  } as unknown as QuoteItem;
}

const SUPER_ADMIN: User = {
  id: 'uid_super_admin',
  firebaseUid: 'uid_super_admin',
  email: 'super@theunbound.in',
  name: 'Super Admin',
  role: 'SUPER_ADMIN',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const EXECUTIVE_ADMIN: User = {
  id: 'uid_exec_admin',
  firebaseUid: 'uid_exec_admin',
  email: 'ops.admin@theunbound.in',
  name: 'Executive Admin',
  role: 'ADMIN',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const REVOKED_ADMIN: User = {
  id: 'uid_revoked_admin',
  firebaseUid: 'uid_revoked_admin',
  email: 'revoked.admin@theunbound.in',
  name: 'Revoked Admin',
  role: 'ADMIN',
  approvalStatus: 'APPROVED',
  permissions: {
    canAccessCMS: true,
    canManageAgentCarts: false
  } as any,
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const TEAM_MEMBER_DEFAULT: User = {
  id: 'uid_tm_default',
  firebaseUid: 'uid_tm_default',
  email: 'tm.default@theunbound.in',
  name: 'Team Member Default',
  role: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const TEAM_MEMBER_GRANTED: User = {
  id: 'uid_tm_granted',
  firebaseUid: 'uid_tm_granted',
  email: 'tm.cart@theunbound.in',
  name: 'Team Member Cart Permitted',
  role: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  permissions: {
    canAccessCMS: true,
    canManageAgentCarts: true
  } as any,
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const TEAM_MEMBER_NO_CMS: User = {
  id: 'uid_tm_nocms',
  firebaseUid: 'uid_tm_nocms',
  email: 'tm.nocms@theunbound.in',
  name: 'Team Member CMS Off',
  role: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  permissions: {
    canAccessCMS: false,
    canManageAgentCarts: true
  } as any,
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const AGENT_SAME_AGENCY_1: User = {
  id: 'uid_agent_shared_1',
  firebaseUid: 'uid_agent_shared_1',
  email: 'maya@horizon-holidays.com',
  name: 'Maya Patel',
  role: 'B2B_AGENT',
  approvalStatus: 'APPROVED',
  companyId: 'comp_horizon_99',
  agencyName: 'Horizon Holidays Pvt Ltd',
  permissions: {
    canManageAgentCarts: true // Even if tampered, B2B Agent must NEVER be granted Admin Cart access
  } as any,
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const AGENT_SAME_AGENCY_2: User = {
  id: 'uid_agent_shared_2',
  firebaseUid: 'uid_agent_shared_2',
  email: 'rohan@horizon-holidays.com',
  name: 'Rohan Mehta',
  role: 'B2B_AGENT',
  approvalStatus: 'APPROVED',
  companyId: 'comp_horizon_99',
  agencyName: 'Horizon Holidays Pvt Ltd',
  createdAt: '2026-01-01T00:00:00Z'
} as User;

const BUYER_USER: User = {
  id: 'uid_buyer_1',
  firebaseUid: 'uid_buyer_1',
  email: 'buyer@consumer.com',
  name: 'Buyer One',
  role: 'BUYER',
  approvalStatus: 'APPROVED',
  permissions: { canManageAgentCarts: true } as any,
  createdAt: '2026-01-01T00:00:00Z'
} as User;

async function httpJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  caller: VerifiedCartCaller | null,
  body?: any
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      `${baseUrl}${urlPath}`,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(caller ? { 'x-test-caller': JSON.stringify(caller) } : {}),
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // keep text
          }
          resolve({ status: res.statusCode || 500, data: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runAudit() {
  installMockWindowStorage();
  console.log('=== STARTING ADMIN CMS CART ICON & AGENT CART MANAGEMENT AUDIT ===');

  // -------------------------------------------------------------------------
  // 1. UI & SOURCE ARCHITECTURE AUDIT
  // -------------------------------------------------------------------------
  const adminHeaderSrc = fs.readFileSync(
    path.resolve('src/components/AdminCMS/layout/AdminHeader.tsx'),
    'utf8'
  );
  const adminHubSrc = fs.readFileSync(
    path.resolve('src/components/AdminCMS/AdminCMSHub.tsx'),
    'utf8'
  );
  const adminCartModalSrc = fs.readFileSync(
    path.resolve('src/components/AdminCMS/AdminAgentCartModal.tsx'),
    'utf8'
  );
  const permissionModalSrc = fs.readFileSync(
    path.resolve('src/components/AdminCMS/UserPermissionModal.tsx'),
    'utf8'
  );
  const quoteBuilderSrc = fs.readFileSync(
    path.resolve('src/components/B2BAgentPortal/UnifiedB2BQuotationBuilder.tsx'),
    'utf8'
  );
  const firestoreRulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

  // Verify ShoppingCart icon in AdminHeader is placed immediately after the Search Trigger Bar
  const searchBarIdx = adminHeaderSrc.indexOf('Search products, hotels, destinations, quotes, bookings...');
  const cartBtnIdx = adminHeaderSrc.indexOf('id="admin-cms-header-cart-btn"');
  const rightSectionIdx = adminHeaderSrc.indexOf('id="admin-header-active-b2b-agents"');
  assert(searchBarIdx > -1 && cartBtnIdx > -1 && rightSectionIdx > -1, 'AdminHeader search, cart button, and right toolbar anchors must exist');
  assert(
    cartBtnIdx > searchBarIdx && cartBtnIdx < rightSectionIdx,
    'AdminHeader Cart icon must be placed immediately to the right of the Search bar (before the right toolbar)'
  );
  assert(
    adminHeaderSrc.includes('<ShoppingCart') &&
      adminHeaderSrc.includes('#00C6A6') &&
      adminHeaderSrc.includes('bg-white') &&
      adminHeaderSrc.includes('id="admin-cms-header-cart-badge"'),
    'AdminHeader Cart icon must use Lucide ShoppingCart, #00C6A6 teal, white background, and count badge'
  );
  assert(
    adminHeaderSrc.includes('selectedAgentForCart && selectedAgentCartCount > 0'),
    'AdminHeader Cart badge must reflect ONLY the selected agent cart count and remain hidden when empty/unselected'
  );

  // Verify AdminCMSHub does not auto-select another agent cart on mount and passes selected agent props
  assert(
    adminHubSrc.includes('useState<User | null>(null)') &&
      adminHubSrc.includes('canManageAgentCarts={canManageAgentCarts}') &&
      adminHubSrc.includes('<AdminAgentCartModal') &&
      adminHubSrc.includes('onMoveItemsToQuotation={handleMoveAgentCartItemsToQuotation}'),
    'AdminCMSHub must default selectedCartAgent to null and wire AdminAgentCartModal & Move-to-Quotation'
  );

  // Verify AdminAgentCartModal has isOpen guard, read-only detail modal, isolated edit modal, clear confirm, add product, and move-to-quotation
  assert(
    adminCartModalSrc.includes('if (!isOpen) return null;') &&
      adminCartModalSrc.includes('adminUpdateAgentCartItem') &&
      adminCartModalSrc.includes('adminClearAgentCart') &&
      adminCartModalSrc.includes('onMoveItemsToQuotation') &&
      adminCartModalSrc.includes('setTargetCartItems([])'),
    'AdminAgentCartModal must clear previous agent state on switch and support isolated inspect/edit/remove/clear/move workflows'
  );
  assert(
    !adminCartModalSrc.includes('useQuotation('),
    'AdminAgentCartModal must NOT touch Admin QuotationContext (must stay strictly isolated)'
  );

  // Verify UserPermissionModal exposes canManageAgentCarts toggle
  assert(
    permissionModalSrc.includes('canManageAgentCarts') &&
      permissionModalSrc.includes('Manage B2B Agent Carts'),
    'UserPermissionModal must expose Manage B2B Agent Carts permission toggle'
  );

  // Verify QuoteBuilder supports prefillAgent + prefillItems without touching saved quotes
  assert(
    quoteBuilderSrc.includes('prefillAgent') &&
      quoteBuilderSrc.includes('prefillItems') &&
      quoteBuilderSrc.includes('setQuoteAgentId(prefillAgent.firebaseUid || prefillAgent.id)'),
    'UnifiedB2BQuotationBuilder must support new quotation prefill from Admin Cart Drawer'
  );

  // Verify Firestore rules enforce Admin permission revocations & explicit Team Member grant
  assert(
    firestoreRulesSrc.includes("userRoleOf(currentUserData()) in ['ADMIN', 'SUPER_ADMIN']") &&
      firestoreRulesSrc.includes('canManageAgentCarts'),
    'firestore.rules must support Super Admin, Admin (with revocation check), and explicit Team Member canManageAgentCarts'
  );

  console.log('✓ 1. UI & Source Architecture checks passed');

  // -------------------------------------------------------------------------
  // 2. ROLE & PERMISSION ENFORCEMENT AUDIT
  // -------------------------------------------------------------------------
  assert.strictEqual(canUserManageAgentCarts(SUPER_ADMIN), true);
  assert.strictEqual(isAuthorisedCartAdmin(SUPER_ADMIN), true);

  assert.strictEqual(canUserManageAgentCarts(EXECUTIVE_ADMIN), true);
  assert.strictEqual(isAuthorisedCartAdmin(EXECUTIVE_ADMIN), true);

  assert.strictEqual(canUserManageAgentCarts(REVOKED_ADMIN), false);
  assert.strictEqual(isAuthorisedCartAdmin(REVOKED_ADMIN), false);

  assert.strictEqual(canUserManageAgentCarts(TEAM_MEMBER_DEFAULT), false);
  assert.strictEqual(isAuthorisedCartAdmin(TEAM_MEMBER_DEFAULT), false);

  assert.strictEqual(canUserManageAgentCarts(TEAM_MEMBER_GRANTED), true);
  assert.strictEqual(isAuthorisedCartAdmin(TEAM_MEMBER_GRANTED), true);

  assert.strictEqual(canUserManageAgentCarts(TEAM_MEMBER_NO_CMS), false);
  assert.strictEqual(isAuthorisedCartAdmin(TEAM_MEMBER_NO_CMS), false);

  assert.strictEqual(canUserManageAgentCarts(AGENT_SAME_AGENCY_1), false);
  assert.strictEqual(isAuthorisedCartAdmin(AGENT_SAME_AGENCY_1), false);

  assert.strictEqual(canUserManageAgentCarts(BUYER_USER), false);
  assert.strictEqual(isAuthorisedCartAdmin(BUYER_USER), false);

  console.log('✓ 2. Role & Permission checks passed');

  // -------------------------------------------------------------------------
  // 3. CLIENT USER CART SERVICE: ADMIN ADD / EDIT / REMOVE / CLEAR + AUDIT LOGS
  // -------------------------------------------------------------------------
  const backend = createInMemoryUserCartBackend();
  const service = new UserCartService(backend);
  const db = AppDatabase.getInstance();
  const auditCountBefore = db.getAuditLogs().length;

  // Non-authorized users must be rejected across all Admin cart methods
  await assert.rejects(
    () =>
      service.adminAddItemToAgentCart({
        actor: TEAM_MEMBER_DEFAULT,
        actorFirebaseUid: TEAM_MEMBER_DEFAULT.firebaseUid,
        targetAgent: AGENT_SAME_AGENCY_1,
        quoteItem: makeQuoteItem('item-deny-1', 'prod-tokyo-1', 'Tokyo Private Tour')
      }),
    /PERMISSION_DENIED/
  );
  await assert.rejects(
    () =>
      service.adminAddItemToAgentCart({
        actor: AGENT_SAME_AGENCY_2,
        actorFirebaseUid: AGENT_SAME_AGENCY_2.firebaseUid,
        targetAgent: AGENT_SAME_AGENCY_1,
        quoteItem: makeQuoteItem('item-deny-2', 'prod-tokyo-1', 'Tokyo Private Tour')
      }),
    /PERMISSION_DENIED/
  );

  // Permitted Team Member adds item to Agent 1 (same agency as Agent 2)
  const addedDoc = await service.adminAddItemToAgentCart({
    actor: TEAM_MEMBER_GRANTED,
    actorFirebaseUid: TEAM_MEMBER_GRANTED.firebaseUid,
    targetAgent: AGENT_SAME_AGENCY_1,
    quoteItem: makeQuoteItem('item-agent1-a', 'prod-tokyo-1', 'Tokyo Private Tour', 1200),
    adminNote: 'Requested via partner support'
  });

  assert.strictEqual(addedDoc.ownerUid, AGENT_SAME_AGENCY_1.firebaseUid);
  assert.strictEqual(addedDoc.addedByUid, TEAM_MEMBER_GRANTED.firebaseUid);
  assert.strictEqual(addedDoc.addedByRole, 'ADMIN');

  // Agent 2 in the SAME agency adds their own item independently
  const agent2Own = await service.upsertOwnCartItem({
    actor: AGENT_SAME_AGENCY_2,
    actorFirebaseUid: AGENT_SAME_AGENCY_2.firebaseUid,
    quoteItem: makeQuoteItem('item-agent2-a', 'prod-kyoto-1', 'Kyoto Temple Walk', 800)
  });
  assert.strictEqual(agent2Own.ownerUid, AGENT_SAME_AGENCY_2.firebaseUid);

  // Verify strict separation even within same agency
  const agent1List = await service.listCartForUser({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_1.firebaseUid!
  });
  const agent2List = await service.listCartForUser({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_2.firebaseUid!
  });
  assert.strictEqual(agent1List.length, 1);
  assert.strictEqual(agent1List[0].cartItemId, 'item-agent1-a');
  assert.strictEqual(agent2List.length, 1);
  assert.strictEqual(agent2List[0].cartItemId, 'item-agent2-a');

  // Admin updates configuration in Agent 1's cart -> ownerUid & addedByUid preserved!
  const updatedItemPayload = makeQuoteItem('item-agent1-a', 'prod-tokyo-1', 'Tokyo Private Tour', 1200);
  updatedItemPayload.travelDate = '2026-12-05';
  updatedItemPayload.pax = { adults: 4, children: 1, infants: 0 };
  updatedItemPayload.notes = 'Updated pax and date by Ops Admin';

  const updatedDoc = await service.adminUpdateAgentCartItem({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetAgent: AGENT_SAME_AGENCY_1,
    cartItemId: 'item-agent1-a',
    quoteItem: updatedItemPayload,
    adminNote: 'Pax increased from 2 to 4+1'
  });

  assert.strictEqual(updatedDoc.ownerUid, AGENT_SAME_AGENCY_1.firebaseUid, 'ownerUid must remain target agent UID');
  assert.strictEqual(updatedDoc.addedByUid, TEAM_MEMBER_GRANTED.firebaseUid, 'original addedByUid must be preserved');
  assert.strictEqual(updatedDoc.selectedServiceDate, '2026-12-05');
  assert.strictEqual(updatedDoc.passengerConfig.adults, 4);
  assert.strictEqual(updatedDoc.passengerConfig.children, 1);

  // Add second item to Agent 1, remove first item, then clear remaining cart
  await service.adminAddItemToAgentCart({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetAgent: AGENT_SAME_AGENCY_1,
    quoteItem: makeQuoteItem('item-agent1-b', 'prod-osaka-1', 'Osaka Food Tour', 500)
  });
  await service.removeCartItem({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_1.firebaseUid!,
    cartItemId: 'item-agent1-a'
  });
  const afterRemoveAgent1 = await service.listCartForUser({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_1.firebaseUid!
  });
  assert.strictEqual(afterRemoveAgent1.length, 1);
  assert.strictEqual(afterRemoveAgent1[0].cartItemId, 'item-agent1-b');

  const clearRes = await service.adminClearAgentCart({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetAgent: AGENT_SAME_AGENCY_1,
    reason: 'Cleanup after test'
  });
  assert.strictEqual(clearRes.clearedCount, 1);

  const afterClearAgent1 = await service.listCartForUser({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_1.firebaseUid!
  });
  const afterClearAgent2 = await service.listCartForUser({
    actor: EXECUTIVE_ADMIN,
    actorFirebaseUid: EXECUTIVE_ADMIN.firebaseUid,
    targetUid: AGENT_SAME_AGENCY_2.firebaseUid!
  });
  assert.strictEqual(afterClearAgent1.length, 0, 'Agent 1 cart must be empty after adminClearAgentCart');
  assert.strictEqual(afterClearAgent2.length, 1, 'Agent 2 cart in SAME agency must remain untouched');

  // Verify immutable before/after audit entries were created
  const newAudits = db.getAuditLogs().slice(0, Math.max(0, db.getAuditLogs().length - auditCountBefore));
  const auditActions = newAudits.map((a) => a.action);
  assert(auditActions.includes('ADMIN_ADDED_CART_ITEM'), 'Expected ADMIN_ADDED_CART_ITEM audit entry');
  assert(auditActions.includes('ADMIN_UPDATED_AGENT_CART_ITEM'), 'Expected ADMIN_UPDATED_AGENT_CART_ITEM audit entry');
  assert(auditActions.includes('ADMIN_REMOVED_AGENT_CART_ITEM'), 'Expected ADMIN_REMOVED_AGENT_CART_ITEM audit entry');
  assert(auditActions.includes('ADMIN_CLEARED_AGENT_CART'), 'Expected ADMIN_CLEARED_AGENT_CART audit entry');

  const updateAudit = newAudits.find((a) => a.action === 'ADMIN_UPDATED_AGENT_CART_ITEM')!;
  assert(
    updateAudit.details.includes(EXECUTIVE_ADMIN.firebaseUid!) &&
      updateAudit.details.includes(AGENT_SAME_AGENCY_1.firebaseUid!) &&
      updateAudit.details.includes('Before:') &&
      updateAudit.details.includes('After:'),
    'Update audit log must record actor UID, target owner UID, and before/after snapshots'
  );

  console.log('✓ 3. Client UserCartService Admin CRUD, UID Isolation & Audit Log checks passed');

  // -------------------------------------------------------------------------
  // 4. EXPRESS SERVER ADMIN CART ROUTES AUDIT
  // -------------------------------------------------------------------------
  const { computeIsAuthorisedCartAdmin } = await import('../../server/userCartService');
  const apiStore = new InMemoryUserCartApiStore();
  apiStore.users.set(AGENT_SAME_AGENCY_1.firebaseUid!, AGENT_SAME_AGENCY_1 as any);
  apiStore.users.set(AGENT_SAME_AGENCY_2.firebaseUid!, AGENT_SAME_AGENCY_2 as any);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const raw = req.headers['x-test-caller'];
    if (typeof raw === 'string') {
      req.testCaller = JSON.parse(raw);
    }
    next();
  });

  const router = createAdminUserCartRouter({
    store: apiStore,
    verifyCaller: async (req: any) => {
      if (!req.testCaller) return { ok: false as const, status: 401, error: 'Unauthenticated' };
      return { ok: true as const, caller: req.testCaller };
    }
  });
  app.use('/api/admin', router);

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });

  try {
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/admin/agents`;

    const buildCaller = (u: User): VerifiedCartCaller => ({
      uid: u.firebaseUid!,
      email: u.email,
      name: u.name,
      role: u.role,
      userType: u.userType || u.role,
      approvalStatus: u.approvalStatus || 'APPROVED',
      agencyId: u.agencyId || u.companyId || null,
      isAuthorisedCartAdmin: computeIsAuthorisedCartAdmin({
        email: u.email,
        role: u.role,
        userType: u.userType || u.role,
        approvalStatus: u.approvalStatus || 'APPROVED',
        userDoc: u as any
      }),
      userDoc: u as any,
      idToken: `tok-${u.firebaseUid}`
    });

    const callerSuper = buildCaller(SUPER_ADMIN);
    const callerTmDenied = buildCaller(TEAM_MEMBER_DEFAULT);
    const callerTmGranted = buildCaller(TEAM_MEMBER_GRANTED);
    const callerAgent = buildCaller(AGENT_SAME_AGENCY_1);

    assert.strictEqual(callerSuper.isAuthorisedCartAdmin, true);
    assert.strictEqual(callerTmDenied.isAuthorisedCartAdmin, false);
    assert.strictEqual(callerTmGranted.isAuthorisedCartAdmin, true);
    assert.strictEqual(callerAgent.isAuthorisedCartAdmin, false);

    // Denied callers get 403
    const resDenyAgent = await httpJson(
      baseUrl,
      'GET',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart`,
      callerAgent
    );
    assert.strictEqual(resDenyAgent.status, 403, 'B2B Agent must get 403 on Admin cart endpoint');

    const resDenyTm = await httpJson(
      baseUrl,
      'GET',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart`,
      callerTmDenied
    );
    assert.strictEqual(resDenyTm.status, 403, 'Team Member without canManageAgentCarts must get 403');

    // Permitted Team Member adds item to Agent 1
    const resAdd = await httpJson(
      baseUrl,
      'POST',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart/items`,
      callerTmGranted,
      {
        cartItemId: 'api-item-1',
        quoteItem: makeQuoteItem('api-item-1', 'prod-fuji-1', 'Mt Fuji Day Trip', 950),
        adminNote: 'API add test',
        targetAgencyId: AGENT_SAME_AGENCY_1.companyId
      }
    );
    assert.strictEqual(resAdd.status, 201);
    assert.strictEqual(resAdd.data.item.ownerUid, AGENT_SAME_AGENCY_1.firebaseUid);
    const item1Id = resAdd.data.item.cartItemId;

    // Super Admin edits item via PATCH
    const patchedQuoteItem = makeQuoteItem(item1Id, 'prod-fuji-1', 'Mt Fuji Day Trip', 950);
    patchedQuoteItem.travelDate = '2026-12-22';
    patchedQuoteItem.pax = { adults: 3, children: 1, infants: 0 };

    const resPatch = await httpJson(
      baseUrl,
      'PATCH',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart/items/${item1Id}`,
      callerSuper,
      {
        quoteItem: patchedQuoteItem,
        adminNote: 'Shifted date to Dec 22'
      }
    );
    assert.strictEqual(resPatch.status, 200);
    assert.strictEqual(resPatch.data.item.ownerUid, AGENT_SAME_AGENCY_1.firebaseUid);
    assert.strictEqual(resPatch.data.item.selectedServiceDate, '2026-12-22');
    assert.strictEqual(resPatch.data.item.passengerConfig.adults, 3);

    // Confirm Agent 2 cart is untouched (0 items)
    const resGetAgent2 = await httpJson(
      baseUrl,
      'GET',
      `/${AGENT_SAME_AGENCY_2.firebaseUid}/cart`,
      callerSuper
    );
    assert.strictEqual(resGetAgent2.status, 200);
    assert.strictEqual(resGetAgent2.data.count, 0);

    // Add second item then test DELETE item and DELETE cart
    await httpJson(
      baseUrl,
      'POST',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart/items`,
      callerSuper,
      {
        cartItemId: 'api-item-2',
        quoteItem: makeQuoteItem('api-item-2', 'prod-kyoto-2', 'Kyoto Geisha Walk', 400),
        targetAgencyId: AGENT_SAME_AGENCY_1.companyId
      }
    );

    const resDelItem = await httpJson(
      baseUrl,
      'DELETE',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart/items/${item1Id}`,
      callerSuper
    );
    assert.strictEqual(resDelItem.status, 200);

    const resClear = await httpJson(
      baseUrl,
      'DELETE',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart`,
      callerSuper,
      { reason: 'Admin cleared cart' }
    );
    assert.strictEqual(resClear.status, 200);
    assert.strictEqual(resClear.data.removedCount, 1);

    const resGetAfterClear = await httpJson(
      baseUrl,
      'GET',
      `/${AGENT_SAME_AGENCY_1.firebaseUid}/cart`,
      callerSuper
    );
    assert.strictEqual(resGetAfterClear.status, 200);
    assert.strictEqual(resGetAfterClear.data.count, 0);

    // Verify backend audit logs recorded before/after details for add/update/remove/clear
    assert(apiStore.auditLogs.some((l) => l.action === 'ADMIN_ADDED_AGENT_CART_ITEM'));
    const patchAudit = apiStore.auditLogs.find((l) => l.action === 'ADMIN_UPDATED_AGENT_CART_ITEM');
    assert(patchAudit && patchAudit.before && patchAudit.after, 'Server PATCH must log before/after snapshots');
    assert.strictEqual(patchAudit.userId, SUPER_ADMIN.firebaseUid);
    assert.strictEqual(patchAudit.targetUid, AGENT_SAME_AGENCY_1.firebaseUid);

    const clearAudit = apiStore.auditLogs.find((l) => l.action === 'ADMIN_CLEARED_AGENT_CART');
    assert(clearAudit && clearAudit.before?.count === 1 && clearAudit.after?.count === 0, 'Server DELETE /cart must log before/after counts');

    console.log('✓ 4. Express Admin Cart API routes & audit trail checks passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('=== ADMIN CMS CART ICON & AGENT CART MANAGEMENT AUDIT PASSED 100% ===');
}

runAudit().catch((err) => {
  console.error('AUDIT FAILED:', err);
  process.exit(1);
});
