import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  UserCartService,
  createInMemoryUserCartBackend,
  extractReadableCartErrorMessage,
  clearAllUidCartCachesFromDevice
} from '../services/userCartService';
import {
  createUserCartRouter,
  InMemoryUserCartApiStore,
  FirestoreUserCartApiStore,
  type VerifiedCartCaller
} from '../../server/userCartService';
import type { Product, QuoteItem, User } from '../types';

function makeAgent(uid: string, name: string, agencyId: string): User {
  return {
    id: uid,
    firebaseUid: uid,
    email: `${uid}@partner.example.com`,
    name,
    role: 'B2B_AGENT',
    approvalStatus: 'APPROVED',
    agencyId,
    companyId: agencyId
  } as unknown as User;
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
    validityTo: '2026-12-31'
  } as unknown as Product;
}

function makeQuoteItem(id: string, productId: string, name: string): QuoteItem {
  const product = makeProduct(productId, name);
  return {
    id,
    product,
    productId,
    productName: name,
    pax: { adults: 2, children: 0, infants: 0 },
    travelDate: '2026-06-15',
    selectedAddonIds: [],
    selectedUpsellIds: [],
    calculation: {
      finalTotalSellingPrice: 450,
      currency: 'USD'
    } as any
  } as QuoteItem;
}

async function runTests() {
  console.log('=====================================================================');
  console.log(' CLEAR CART FIREBASE FIX — COMPREHENSIVE ROOT-CAUSE & FLOW AUDIT');
  console.log('=====================================================================');

  // -------------------------------------------------------------------------
  // TEST 1: Multi-item clear + refresh/re-login persistence + peer isolation
  // -------------------------------------------------------------------------
  {
    const backend = createInMemoryUserCartBackend();
    const svc = new UserCartService(backend);
    const agentA = makeAgent('uid_clear_agent_a', 'Agent A', 'agency_shared_1');
    const agentB = makeAgent('uid_clear_agent_b', 'Agent B (Same Agency)', 'agency_shared_1');

    for (let i = 1; i <= 5; i++) {
      await svc.upsertOwnCartItem({
        actor: agentA,
        actorFirebaseUid: agentA.id,
        quoteItem: makeQuoteItem(`item_a_${i}`, `prod_${i}`, `Tokyo Tour #${i}`)
      });
    }
    await svc.upsertOwnCartItem({
      actor: agentB,
      actorFirebaseUid: agentB.id,
      quoteItem: makeQuoteItem('item_b_1', 'prod_b1', 'Kyoto Cultural Walk')
    });

    assert.equal((await svc.listCartForUser({ actor: agentA, actorFirebaseUid: agentA.id, targetUid: agentA.id })).length, 5);
    assert.equal((await svc.listCartForUser({ actor: agentB, actorFirebaseUid: agentB.id, targetUid: agentB.id })).length, 1);

    await svc.clearOwnCart({ actor: agentA, actorFirebaseUid: agentA.id });

    // Simulate page refresh / logout+login with a brand new UserCartService instance backed by same persisted store
    const freshSvc = new UserCartService(backend);
    const agentAAfterRefresh = await freshSvc.listCartForUser({
      actor: agentA,
      actorFirebaseUid: agentA.id,
      targetUid: agentA.id
    });
    const agentBAfterRefresh = await freshSvc.listCartForUser({
      actor: agentB,
      actorFirebaseUid: agentB.id,
      targetUid: agentB.id
    });

    assert.equal(agentAAfterRefresh.length, 0, 'Agent A cart must stay permanently empty after refresh');
    assert.equal(agentBAfterRefresh.length, 1, 'Agent B in same agency must retain 100% of cart items');
    clearAllUidCartCachesFromDevice();
    console.log('  [PASS] Test 1: 5-item clear + refresh persistence + same-agency peer isolation');
  }

  // -------------------------------------------------------------------------
  // TEST 2: Concurrent clear deduplication + slow write cancellation + re-add
  // -------------------------------------------------------------------------
  {
    const baseBackend = createInMemoryUserCartBackend();
    let slowSaveGate!: () => void;
    let slowSaveStartedResolve!: () => void;
    const slowSaveStarted = new Promise<void>((res) => {
      slowSaveStartedResolve = res;
    });

    const slowBackend = {
      ...baseBackend,
      async saveUserCartItem(ownerUid: string, docData: any) {
        if (docData.cartItemId === 'slow_item') {
          slowSaveStartedResolve();
          await new Promise<void>((res) => {
            slowSaveGate = res;
          });
        }
        return baseBackend.saveUserCartItem(ownerUid, docData);
      }
    };

    let clearCalls = 0;
    const origClear = slowBackend.clearUserCart.bind(slowBackend);
    slowBackend.clearUserCart = async (uid: string) => {
      clearCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return origClear(uid);
    };

    const svc = new UserCartService(slowBackend);
    const agent = makeAgent('uid_concurrent_clear', 'Concurrent Agent', 'agency_2');

    // Start slow write in flight
    const slowWritePromise = svc
      .upsertOwnCartItem({
        actor: agent,
        actorFirebaseUid: agent.id,
        quoteItem: makeQuoteItem('slow_item', 'prod_slow', 'Slow In-Flight Tour')
      })
      .catch((err) => err);

    await slowSaveStarted;

    // Trigger 2 concurrent clears while slow write is in flight
    const clear1 = svc.clearOwnCart({ actor: agent, actorFirebaseUid: agent.id });
    const clear2 = svc.clearOwnCart({ actor: agent, actorFirebaseUid: agent.id });

    // Verify mutation during active clear fails closed
    let blockedError: any = null;
    try {
      await svc.upsertOwnCartItem({
        actor: agent,
        actorFirebaseUid: agent.id,
        quoteItem: makeQuoteItem('during_clear', 'prod_mid', 'During Clear Tour')
      });
    } catch (err) {
      blockedError = err;
    }
    assert.ok(blockedError && String(blockedError.message).includes('CART_CLEAR_IN_PROGRESS'));

    // Release slow write
    slowSaveGate();
    const [writeOutcome] = await Promise.all([slowWritePromise, clear1, clear2]);

    assert.equal(clearCalls, 1, 'Concurrent clearOwnCart calls for same UID must deduplicate to 1 backend call');
    assert.ok(writeOutcome instanceof Error && String(writeOutcome.message).includes('CART_WRITE_SUPERSEDED'));
    assert.equal(
      (await svc.listCartForUser({ actor: agent, actorFirebaseUid: agent.id, targetUid: agent.id })).length,
      0,
      'Superseded in-flight write must not resurrect after clear'
    );

    // Clean re-add immediately after clear finishes must succeed
    await svc.upsertOwnCartItem({
      actor: agent,
      actorFirebaseUid: agent.id,
      quoteItem: makeQuoteItem('fresh_after_clear', 'prod_fresh', 'Post-Clear Experience')
    });
    const afterReadd = await svc.listCartForUser({
      actor: agent,
      actorFirebaseUid: agent.id,
      targetUid: agent.id
    });
    assert.equal(afterReadd.length, 1);
    assert.equal(afterReadd[0].cartItemId, 'fresh_after_clear');
    console.log('  [PASS] Test 2: Concurrent clear deduplication + slow write suppression + clean re-add');
  }

  // -------------------------------------------------------------------------
  // TEST 3: Server Firestore REST :runQuery Pillar-8 + 550-doc batch + partial failure
  // -------------------------------------------------------------------------
  {
    const originalFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    const seenRunQueryBodies: any[] = [];
    const commitBatchSizes: number[] = [];

    // Populate 550 mocked Firestore documents in-memory
    const remainingDocs = Array.from({ length: 550 }, (_, idx) => {
      const id = `doc_${idx + 1}`;
      return {
        name: `projects/p/databases/d/documents/users/uid_rest_agent/cart/${id}`,
        fields: {
          cartItemId: { stringValue: id },
          ownerUid: { stringValue: 'uid_rest_agent' },
          status: { stringValue: 'ACTIVE' },
          addedAt: { stringValue: new Date(1700000000000 + idx).toISOString() }
        }
      };
    });

    try {
      (globalThis as any).fetch = async (url: string, init?: any) => {
        seenUrls.push(url);
        if (url.endsWith(':runQuery')) {
          const body = JSON.parse(init?.body || '{}');
          seenRunQueryBodies.push(body);
          const limitNum = body?.structuredQuery?.limit || 500;
          const slice = remainingDocs.slice(0, limitNum);
          if (slice.length === 0) {
            return new Response(JSON.stringify([{ readTime: new Date().toISOString() }]), { status: 200 });
          }
          return new Response(
            JSON.stringify(slice.map((document) => ({ document }))),
            { status: 200 }
          );
        }
        if (url.endsWith(':commit')) {
          const body = JSON.parse(init?.body || '{}');
          const writes = Array.isArray(body.writes) ? body.writes : [];
          commitBatchSizes.push(writes.length);
          const deleteNames = new Set(writes.map((w: any) => w.delete));
          for (let i = remainingDocs.length - 1; i >= 0; i--) {
            if (deleteNames.has(remainingDocs[i].name)) {
              remainingDocs.splice(i, 1);
            }
          }
          return new Response(JSON.stringify({ writeResults: writes.map(() => ({})) }), { status: 200 });
        }
        throw new Error(`Unexpected REST URL in Test 3: ${url}`);
      };

      const fsStore = new FirestoreUserCartApiStore();
      const deletedCount = await fsStore.clearUserCart('uid_rest_agent', 'fake_token');

      assert.equal(deletedCount, 550, 'All 550 items must be deleted across chunked batches');
      assert.deepEqual(commitBatchSizes, [450, 100], 'Batch deletes must respect 450-op chunking');
      assert.equal(remainingDocs.length, 0);
      assert.ok(seenUrls.every((u) => u.endsWith(':runQuery') || u.endsWith(':commit')));
      assert.equal(
        seenRunQueryBodies[0]?.structuredQuery?.where?.fieldFilter?.field?.fieldPath,
        'ownerUid',
        ':runQuery must filter strictly by ownerUid to satisfy Pillar-8 allow list'
      );
      assert.equal(seenRunQueryBodies[0]?.structuredQuery?.where?.fieldFilter?.value?.stringValue, 'uid_rest_agent');

      // Now simulate partial batch failure on second chunk (450 deleted, 100 fail)
      let failCommitCall = 0;
      const partialDocs = Array.from({ length: 500 }, (_, idx) => ({
        name: `projects/p/databases/d/documents/users/uid_rest_agent/cart/p_${idx + 1}`,
        fields: {
          cartItemId: { stringValue: `p_${idx + 1}` },
          ownerUid: { stringValue: 'uid_rest_agent' },
          status: { stringValue: 'ACTIVE' }
        }
      }));
      (globalThis as any).fetch = async (url: string, init?: any) => {
        if (url.endsWith(':runQuery')) {
          const body = JSON.parse(init?.body || '{}');
          const slice = partialDocs.slice(0, body?.structuredQuery?.limit || 450);
          return new Response(JSON.stringify(slice.map((document) => ({ document }))), { status: 200 });
        }
        if (url.endsWith(':commit')) {
          failCommitCall++;
          if (failCommitCall === 2) {
            return new Response('PERMISSION_DENIED on second chunk', { status: 403 });
          }
          const body = JSON.parse(init?.body || '{}');
          const deleteNames = new Set((body.writes || []).map((w: any) => w.delete));
          for (let i = partialDocs.length - 1; i >= 0; i--) {
            if (deleteNames.has(partialDocs[i].name)) partialDocs.splice(i, 1);
          }
          return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      let partialErr: any = null;
      try {
        await fsStore.clearUserCart('uid_rest_agent', 'fake_token');
      } catch (err) {
        partialErr = err;
      }
      assert.ok(partialErr, 'Second chunk 403 failure must throw');
      assert.equal(partialErr.partialDeletedCount, 450, 'Partial deleted count must be tracked on failure');
      assert.equal(partialDocs.length, 50, 'Uncommitted items must remain traceable in store');
    } finally {
      globalThis.fetch = originalFetch;
    }
    console.log('  [PASS] Test 3: REST :runQuery Pillar-8 compliance + 550-item batch + partial failure tracking');
  }

  // -------------------------------------------------------------------------
  // TEST 4: Express /api/cart HTTP security, concurrent DELETE mutex & 409 lock
  // -------------------------------------------------------------------------
  {
    const store = new InMemoryUserCartApiStore();
    const callers = new Map<string, VerifiedCartCaller>([
      [
        'tok_agent_a',
        {
          uid: 'uid_http_a',
          email: 'a@agency.com',
          name: 'HTTP Agent A',
          role: 'B2B_AGENT',
          userType: 'B2B_AGENT',
          approvalStatus: 'APPROVED',
          agencyId: 'ag_http',
          isAuthorisedCartAdmin: false,
          userDoc: null,
          idToken: 'tok_agent_a'
        }
      ]
    ]);

    let releaseClear!: () => void;
    let clearEntered!: () => void;
    const clearEnteredPromise = new Promise<void>((r) => {
      clearEntered = r;
    });
    let httpClearCalls = 0;
    const origClear = store.clearUserCart.bind(store);
    store.clearUserCart = async (uid: string) => {
      httpClearCalls++;
      clearEntered();
      await new Promise<void>((r) => {
        releaseClear = r;
      });
      return origClear(uid);
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api/cart',
      createUserCartRouter({
        store,
        verifyCaller: async (req) => {
          const authHeader = String(req.headers.authorization || '');
          const tok = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
          const caller = callers.get(tok);
          if (!caller) return { ok: false, status: 401, error: 'Unauthorized' };
          return { ok: true, caller };
        }
      })
    );

    const server = app.listen(0);
    try {
      const addr = server.address() as any;
      const base = `http://127.0.0.1:${addr.port}/api/cart`;

      const unauthRes = await fetch(base, { method: 'DELETE' });
      assert.equal(unauthRes.status, 401, 'Unauthenticated DELETE /api/cart must return 401');

      // Seed 2 items directly
      await store.saveUserCartItem(
        'uid_http_a',
        {
          cartItemId: 'c1',
          ownerUid: 'uid_http_a',
          agencyId: 'ag_http',
          productId: 'p1',
          productName: 'Test Item 1',
          productCategory: 'Tour',
          destinationId: 'jp',
          hubId: null,
          selectedServiceDate: '2026-06-15',
          quantity: 1,
          passengerConfig: { adults: 1, children: 0, infants: 0 },
          selectedOptions: {},
          notes: '',
          itemPayload: makeQuoteItem('c1', 'p1', 'Test Item 1'),
          addedByUid: 'uid_http_a',
          addedByRole: 'B2B_AGENT',
          addedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          status: 'ACTIVE',
          schemaVersion: 2
        },
        'tok_agent_a'
      );

      // Concurrent DELETEs while first is held open
      const del1 = fetch(base, { method: 'DELETE', headers: { Authorization: 'Bearer tok_agent_a' } });
      await clearEnteredPromise;
      const del2 = fetch(base, { method: 'DELETE', headers: { Authorization: 'Bearer tok_agent_a' } });

      // Concurrent POST during active clear must return 409 Conflict
      const conflictPost = await fetch(`${base}/items`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok_agent_a',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(makeQuoteItem('c2', 'p2', 'Blocked During Clear'))
      });
      assert.equal(conflictPost.status, 409, 'POST /api/cart/items during active clear must return 409');

      releaseClear();
      const [r1, r2] = await Promise.all([del1, del2]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(httpClearCalls, 1, 'Express DELETE /api/cart mutex must deduplicate concurrent clears');
    } finally {
      server.close();
    }
    console.log('  [PASS] Test 4: Express DELETE /api/cart 401/dedup/409 lock verified');
  }

  // -------------------------------------------------------------------------
  // TEST 5: Readable error helper & Static UI/Firestore Rules contract audit
  // -------------------------------------------------------------------------
  {
    const parsedPerm = extractReadableCartErrorMessage(
      JSON.stringify({
        error: '7 PERMISSION_DENIED: Missing or insufficient permissions.',
        operationType: 'delete',
        path: 'users/u1/cart'
      })
    );
    assert.ok(!parsedPerm.startsWith('{'), 'UI error message must never leak raw JSON dumps');
    assert.ok(parsedPerm.toLowerCase().includes('permission'));

    const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf-8');
    const clientCartSrc = fs.readFileSync(path.resolve('src/services/userCartService.ts'), 'utf-8');
    const quoteCtxSrc = fs.readFileSync(path.resolve('src/context/QuotationContext.tsx'), 'utf-8');
    const drawerSrc = fs.readFileSync(path.resolve('src/components/QuoteBuilderDrawer.tsx'), 'utf-8');
    const navbarSrc = fs.readFileSync(path.resolve('src/components/Navbar.tsx'), 'utf-8');

    // Rules still strictly enforce Pillar-8 UID isolation (never weakened)
    assert.ok(rulesSrc.includes('resource.data.ownerUid == request.auth.uid'), 'firestore.rules must preserve Pillar-8 ownerUid check');
    assert.ok(rulesSrc.includes("userRoleOf(currentUserData()) in ['ADMIN', 'SUPER_ADMIN']"), 'isAuthorisedCartAdmin must use null-safe userRoleOf');

    // Client SDK queries must filter by ownerUid
    assert.ok(clientCartSrc.includes("where('ownerUid', '==', ownerUid)"), 'Client Firestore cart queries must filter by ownerUid');
    assert.ok(clientCartSrc.includes('getDocsFromServer'), 'Client clear/list must use getDocsFromServer');

    // QuotationContext must not optimistically clear before Firebase confirms
    const clearCartFnSlice = quoteCtxSrc.slice(
      quoteCtxSrc.indexOf('const clearCart = useCallback'),
      quoteCtxSrc.indexOf('const clearQuote = useCallback')
    );
    assert.ok(
      clearCartFnSlice.indexOf('await userCartService.clearOwnCart') <
        clearCartFnSlice.indexOf('setCartItems([])'),
      'QuotationContext clearCart must await Firebase deletion BEFORE setting cartItems to []'
    );
    assert.ok(quoteCtxSrc.includes('isClearingCart'), 'QuotationContext must expose isClearingCart');

    // Drawer UI copy & modal verification
    assert.ok(drawerSrc.includes('Clear your cart?'), 'Drawer confirmation modal must display "Clear your cart?"');
    assert.ok(
      drawerSrc.includes('Are you sure you want to remove all items from your cart? This action cannot be undone.'),
      'Drawer confirmation modal must display exact warning copy'
    );
    assert.ok(drawerSrc.includes('Your cart is empty.'), 'Empty state heading required');
    assert.ok(
      drawerSrc.includes('Explore destinations, products and experiences to add items to your cart.'),
      'Empty state body required'
    );
    assert.ok(drawerSrc.includes('Explore Products'), 'Empty state Explore Products CTA required');
    assert.ok(
      drawerSrc.includes('Your cart has been cleared successfully.'),
      'Confirmed success banner copy required'
    );

    // Navbar cart badge synced to verifiedCartItems
    assert.ok(navbarSrc.includes('verifiedCartItems.length'), 'Navbar badge must sync with verifiedCartItems');
    console.log('  [PASS] Test 5: Readable error extraction + static UI/Rules/Context contracts verified');
  }

  console.log('=====================================================================');
  console.log(' ALL 5/5 CLEAR CART FIREBASE FIX AUDIT TESTS PASSED 100%!');
  console.log('=====================================================================');
}

runTests().catch((err) => {
  console.error('AUDIT FAILED:', err);
  process.exit(1);
});
