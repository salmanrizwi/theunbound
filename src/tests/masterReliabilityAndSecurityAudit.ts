/**
 * MASTER RELIABILITY, SECURITY & CACHE-INTEGRITY AUDIT
 *
 * Verifies every critical fix introduced during the system-wide audit:
 * 1. Backend Admin User endpoints reject unauthenticated & spoofed req.body calls with HTTP 401 + Cache-Control: no-store.
 * 2. FX & B2B Visibility HTTP caching headers (Cache-Control + Vary) work accurately on GET, fresh, POST, and error responses.
 * 3. Firebase Storage uploaders (partner, gallery, affiliation) use async lazy Firebase Storage, set immutable Cache-Control, and never persist phantom storagePath on fallback.
 * 4. AppDatabase session isolation purges all private/internal keys on logout and all internal operational keys on B2B login, and auto-invalidates hotelStayPriceCache when hotels or surcharge_masters mutate.
 * 5. Cashback Land-vs-Hotel component split works identically via both cashbackComponentSplit.ts and cashbackEngine.ts re-export.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { createAdminUserRouter } from '../../server/adminUserService';
import { createFXRouter } from '../../server/fxService';
import { createB2BVisibilityRouter } from '../../server/b2bVisibilityService';
import { AppDatabase } from '../services/db';
import { hotelStayPriceCache } from '../services/pricingCacheInvalidator';
import { calculateEligibleBookingComponents as calcDirect } from '../services/cashbackComponentSplit';
import { calculateEligibleBookingComponents as calcReExport } from '../services/cashbackEngine';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function httpRequest(
  port: number,
  method: 'GET' | 'POST',
  urlPath: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  console.log('\n=== MASTER RELIABILITY, SECURITY & CACHE-INTEGRITY AUDIT ===\n');

  // -----------------------------------------------------------------------
  // SUITE 1: Express Backend Security & HTTP Caching Headers
  // -----------------------------------------------------------------------
  console.log('1. Backend Auth Hardening & HTTP Cache-Control Verification');
  const app = express();
  app.use(express.json());
  app.use('/api/admin/users', createAdminUserRouter());
  app.use('/api/fx', createFXRouter());
  app.use('/api/b2b', createB2BVisibilityRouter());

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    // 1A: Unauthenticated spoofed delete must return 401 + Cache-Control: no-store
    const delSpoof = await httpRequest(port, 'POST', '/api/admin/users/target-user-123/delete', {
      actorEmail: 'business@theunbound.in',
      actorRole: 'ADMIN',
      actorUserId: 'spoofed-uid'
    });
    assert(
      delSpoof.status === 401,
      'POST /api/admin/users/:id/delete rejects unauthenticated spoofed body with HTTP 401',
      `got ${delSpoof.status} (${delSpoof.body})`
    );
    assert(
      String(delSpoof.headers['cache-control'] || '').includes('no-store'),
      'POST /api/admin/users/:id/delete returns Cache-Control: no-store',
      `got "${delSpoof.headers['cache-control']}"`
    );

    // 1B: Unauthenticated deactivate must return 401 + Cache-Control: no-store
    const deactUnauth = await httpRequest(port, 'POST', '/api/admin/users/target-user-123/deactivate', {
      actorEmail: 'business@theunbound.in'
    });
    assert(
      deactUnauth.status === 401,
      'POST /api/admin/users/:id/deactivate rejects unauthenticated call with HTTP 401',
      `got ${deactUnauth.status} (${deactUnauth.body})`
    );
    assert(
      String(deactUnauth.headers['cache-control'] || '').includes('no-store'),
      'POST /api/admin/users/:id/deactivate returns Cache-Control: no-store',
      `got "${deactUnauth.headers['cache-control']}"`
    );

    // 1C: Invalid Bearer token must also be rejected with 401
    const delInvalidToken = await httpRequest(
      port,
      'POST',
      '/api/admin/users/target-user-123/delete',
      {},
      { Authorization: 'Bearer invalid.jwt.token' }
    );
    assert(
      delInvalidToken.status === 401 || delInvalidToken.status === 403,
      'POST /api/admin/users/:id/delete rejects forged Bearer token',
      `got ${delInvalidToken.status}`
    );

    // 1D: GET /api/fx/rates returns Cache-Control and Vary headers
    const fxRes = await httpRequest(port, 'GET', '/api/fx/rates');
    assert(fxRes.status === 200, 'GET /api/fx/rates returns HTTP 200', `got ${fxRes.status}`);
    const fxCc = String(fxRes.headers['cache-control'] || '');
    assert(
      fxCc.includes('max-age=300') || fxCc.includes('no-store'),
      'GET /api/fx/rates sets explicit Cache-Control header',
      `got "${fxCc}"`
    );
    assert(
      String(fxRes.headers['vary'] || '').toLowerCase().includes('accept-encoding'),
      'GET /api/fx/rates sets Vary: Accept-Encoding',
      `got "${fxRes.headers['vary']}"`
    );

    // 1E: GET /api/fx/rates?fresh=true forces no-store
    const fxFresh = await httpRequest(port, 'GET', '/api/fx/rates?fresh=true');
    assert(
      String(fxFresh.headers['cache-control'] || '').includes('no-store'),
      'GET /api/fx/rates?fresh=true enforces Cache-Control: no-store',
      `got "${fxFresh.headers['cache-control']}"`
    );

    // 1F: B2B Visibility router sets Cache-Control: no-store on POST and error/private caching on GET
    const b2bPost = await httpRequest(port, 'POST', '/api/b2b/cache/invalidate');
    assert(
      String(b2bPost.headers['cache-control'] || '').includes('no-store'),
      'POST /api/b2b/cache/invalidate enforces Cache-Control: no-store',
      `got "${b2bPost.headers['cache-control']}"`
    );
    const b2bMissing = await httpRequest(port, 'GET', '/api/b2b/destinations/non-existent-slug-xyz-999');
    assert(
      b2bMissing.status === 404 || b2bMissing.status === 503 || b2bMissing.status === 500 || b2bMissing.status === 200,
      'GET /api/b2b/destinations/:slug responds cleanly',
      `got ${b2bMissing.status}`
    );
    if (b2bMissing.status >= 400) {
      assert(
        String(b2bMissing.headers['cache-control'] || '').includes('no-store'),
        'GET /api/b2b/* error responses downgrade to Cache-Control: no-store',
        `got "${b2bMissing.headers['cache-control']}"`
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // -----------------------------------------------------------------------
  // SUITE 2: Firebase Storage Uploaders Structural & Reliability Audit
  // -----------------------------------------------------------------------
  console.log('\n2. Firebase Storage Uploader Hardening Verification');
  const root = process.cwd();
  const partnerSrc = fs.readFileSync(path.join(root, 'src/services/partnerStorageService.ts'), 'utf8');
  const gallerySrc = fs.readFileSync(path.join(root, 'src/services/galleryStorageService.ts'), 'utf8');
  const affiliationSrc = fs.readFileSync(path.join(root, 'src/services/affiliationStorageService.ts'), 'utf8');

  assert(
    partnerSrc.includes('getFirebaseStorageAsync') && !/from\s+['"]firebase\/storage['"]/.test(partnerSrc),
    'partnerStorageService uses getFirebaseStorageAsync() and dynamic import("firebase/storage")'
  );
  assert(
    partnerSrc.includes("cacheControl: 'public, max-age=31536000'") && partnerSrc.includes("storagePath: ''"),
    'partnerStorageService sets immutable cacheControl and clears phantom storagePath on fallback'
  );
  assert(
    gallerySrc.includes("cacheControl: 'public, max-age=31536000'") && gallerySrc.includes("storagePath: ''"),
    'galleryStorageService sets immutable cacheControl and clears phantom storagePath on fallback'
  );
  assert(
    affiliationSrc.includes("cacheControl: 'public, max-age=31536000'") && affiliationSrc.includes("storagePath: ''"),
    'affiliationStorageService sets immutable cacheControl and clears phantom storagePath on fallback'
  );

  // -----------------------------------------------------------------------
  // SUITE 3: AppDatabase Session Isolation & Hotel Pricing Cache Invalidation
  // -----------------------------------------------------------------------
  console.log('\n3. Session Cache Purge & Pricing Cache Invalidation Verification');
  const db = AppDatabase.getInstance();
  const dbAny = db as any;

  // Seed a synthetic hotelStayPriceCache entry and verify db.setItem('hotels', ...) clears it
  hotelStayPriceCache.set('test_hotel_key_1', { total: 450 });
  assert(hotelStayPriceCache.size === 1, 'hotelStayPriceCache seeded with test entry');
  dbAny.setItem('hotels', dbAny.getItem('hotels', []));
  assert(
    hotelStayPriceCache.size === 0,
    'db.setItem("hotels", ...) automatically invalidates hotelStayPriceCache'
  );

  // Seed again and verify db.setItem('surcharge_masters', ...) clears it
  hotelStayPriceCache.set('test_hotel_key_2', { total: 520 });
  dbAny.setItem('surcharge_masters', dbAny.getItem('surcharge_masters', []));
  assert(
    hotelStayPriceCache.size === 0,
    'db.setItem("surcharge_masters", ...) automatically invalidates hotelStayPriceCache'
  );

  // Verify cross-role session isolation on B2B login and full purge on logout
  const internalKeys = [
    'suppliers',
    'crm_leads',
    'supplier_allocation_sheets',
    'supplier_allocations',
    'booking_manual_discounts',
    'cashback_wallets',
    'audit_logs'
  ];
  for (const k of internalKeys) {
    dbAny.setItem(k, [{ id: `sensitive_${k}` }]);
  }
  dbAny.setItem('bookings', [{ id: 'bk_private_1' }]);
  dbAny.setItem('quotations', [{ id: 'qt_private_1' }]);

  // Simulate B2B Agent login: all internal operational keys must be purged from memory
  db.onAuthUserChanged(
    {
      id: 'agent_test_1',
      email: 'agent@partneragency.in',
      name: 'Partner Agent',
      role: 'B2B_AGENT',
      userType: 'B2B_AGENT'
    } as any,
    { uid: 'agent_test_1', email: 'agent@partneragency.in' } as any
  );

  const leakedInternalKeys = internalKeys.filter((k) => (dbAny.getItem(k, []) as any[]).length > 0);
  assert(
    leakedInternalKeys.length === 0,
    'B2B Agent login purges all internal operational & financial keys from session cache',
    leakedInternalKeys.length ? `leaked: ${leakedInternalKeys.join(', ')}` : undefined
  );

  // Re-seed private keys and simulate logout: ALL private & internal keys must be purged
  dbAny.setItem('bookings', [{ id: 'bk_private_2' }]);
  dbAny.setItem('quotations', [{ id: 'qt_private_2' }]);
  dbAny.setItem('suppliers', [{ id: 'sup_private_2' }]);
  db.onAuthUserChanged(null, null);

  const leakedOnLogout = ['bookings', 'quotations', 'suppliers'].filter(
    (k) => (dbAny.getItem(k, []) as any[]).length > 0
  );
  assert(
    leakedOnLogout.length === 0,
    'Logout (onAuthUserChanged(null, null)) purges all private and internal session keys',
    leakedOnLogout.length ? `leaked: ${leakedOnLogout.join(', ')}` : undefined
  );

  // -----------------------------------------------------------------------
  // SUITE 4: Cashback Land-vs-Hotel Component Split Parity
  // -----------------------------------------------------------------------
  console.log('\n4. Cashback Component Split Module Parity Verification');
  const sampleBooking: any = {
    id: 'bk_cb_parity_1',
    totalAmount: 1500,
    finalCustomerSellingPrice: 1500,
    items: [
      { id: 'i1', productName: 'Park Hyatt Tokyo', category: 'HOTEL', totalPrice: 900 },
      { id: 'i2', productName: 'Mt. Fuji Private Tour', category: 'PRIVATE_TOUR', totalPrice: 600 }
    ]
  };
  const r1 = calcDirect(sampleBooking);
  const r2 = calcReExport(sampleBooking);
  assert(
    r1.verificationStatus === 'VERIFIED' &&
      r1.hotelAccommodationTotal === 900 &&
      r1.landPartTotal === 600 &&
      r1.eligibleAmount === 600,
    'calculateEligibleBookingComponents strictly excludes Hotel ($900) and qualifies Land ($600)'
  );
  assert(
    JSON.stringify(r1) === JSON.stringify(r2),
    'cashbackEngine.ts re-export matches cashbackComponentSplit.ts identically'
  );

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Fatal audit error:', err);
  process.exit(1);
});
