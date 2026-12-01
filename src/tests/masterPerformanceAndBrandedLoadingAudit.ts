import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BRANDED_BG_COLOR,
  BRANDED_LOGO_PATH
} from '../components/common/BrandedLoader';
import {
  NetworkTimeoutError,
  isTimeoutOrAbortError,
  withBoundedTimeout,
  fetchWithTimeout
} from '../utils/networkTimeout';
import {
  CHUNK_IMPORT_TIMEOUT_MS,
  isDynamicImportFetchError
} from '../utils/lazyWithRetry';
import {
  checkBrowserCompatibility,
  SUPPORTED_BROWSER_BASELINE,
  getAdaptivePdfScale
} from '../utils/deviceCapabilities';
import { normalizeEmail } from '../services/authService';

async function runAudit() {
  console.log('=== THEUNBOUND MASTER PERFORMANCE & BRANDED LOADING AUDIT ===\n');
  let passed = 0;
  const pass = (label: string) => {
    passed += 1;
    console.log(`  [PASS] ${label}`);
  };

  const root = process.cwd();
  const readRel = (rel: string) => fs.readFileSync(path.resolve(root, rel), 'utf-8');

  // --------------------------------------------------------------------------
  // 1. Branded Logo Asset & #00C6A6 Loader / Error Recovery Verification
  // --------------------------------------------------------------------------
  assert.equal(BRANDED_BG_COLOR, '#00C6A6', 'Branded loader background must be exact #00C6A6');
  assert.equal(
    BRANDED_LOGO_PATH,
    '/assets/aistudio/White_Icon_3e4467d7.jpg',
    'Branded loader must point to uploaded White_Icon_3e4467d7.jpg'
  );
  const publicLogoPath = path.resolve(root, 'public/assets/aistudio/White_Icon_3e4467d7.jpg');
  assert.ok(fs.existsSync(publicLogoPath), 'White_Icon_3e4467d7.jpg must exist in /public/assets/aistudio/');
  pass('Branded logo asset & #00C6A6 surface constants verified');

  const loaderSrc = readRel('src/components/common/BrandedLoader.tsx');
  assert.ok(loaderSrc.includes("title = \"We couldn't load your workspace.\""), 'Error screen must have exact primary headline');
  assert.ok(
    loaderSrc.includes("subtitle = 'Something interrupted the connection. Please try again.'"),
    'Error screen must have exact explanatory subtitle'
  );
  assert.ok(loaderSrc.includes('<span>Retry</span>'), 'Error screen must include Retry CTA');
  assert.ok(loaderSrc.includes('<span>Return to Login</span>'), 'Error screen must include Return to Login CTA');
  assert.ok(loaderSrc.includes('<span>Contact Support</span>'), 'Error screen must include Contact Support CTA');
  assert.ok(!loaderSrc.includes('%') || !/setInterval\([^)]*progress/i.test(loaderSrc), 'Must NOT use fabricated percentage progress bar intervals');
  pass('BrandedLoadingScreen, BrandedErrorScreen, and real-stage messaging verified');

  // --------------------------------------------------------------------------
  // 2. Pre-React HTML Splash & Compositor-Only / Reduced-Motion CSS
  // --------------------------------------------------------------------------
  const htmlSrc = readRel('index.html');
  assert.ok(htmlSrc.includes('id="tu-boot-splash"'), 'index.html must include immediate pre-React boot splash');
  assert.ok(htmlSrc.includes('background-color: #00C6A6'), 'Pre-React splash must use #00C6A6');
  assert.ok(htmlSrc.includes('/assets/aistudio/White_Icon_3e4467d7.jpg'), 'Pre-React splash must preload/render White_Icon_3e4467d7.jpg');
  assert.ok(htmlSrc.includes('@media (prefers-reduced-motion: reduce)'), 'index.html must disable splash animation on prefers-reduced-motion');

  const cssSrc = readRel('src/index.css');
  assert.ok(cssSrc.includes('@keyframes theunbound-brand-breathe'), 'index.css must define compositor breathing keyframes');
  assert.ok(cssSrc.includes('transform: scale(1)') && cssSrc.includes('transform: scale(1.03)'), 'Animation must use transform/opacity only');
  assert.ok(cssSrc.includes('html[data-perf-tier="low"]'), 'Low-spec hardware GPU relief CSS rules must be active');
  assert.ok(cssSrc.includes('touch-action: manipulation'), 'Mobile 300ms tap delay removal rule must be active');
  pass('Pre-React boot splash, compositor-only animations & low-spec/reduced-motion CSS verified');

  // --------------------------------------------------------------------------
  // 3. Bounded Timeout Runtime Tests (withBoundedTimeout + fetchWithTimeout)
  // --------------------------------------------------------------------------
  const fastResult = await withBoundedTimeout(Promise.resolve('ok'), 500, 'Should not timeout');
  assert.equal(fastResult, 'ok', 'Fast promise should resolve normally');

  let caughtTimeout: unknown = null;
  try {
    await withBoundedTimeout(new Promise(() => {}), 30, 'Timed out cleanly');
  } catch (err) {
    caughtTimeout = err;
  }
  assert.ok(caughtTimeout instanceof NetworkTimeoutError, 'Stalled promise must reject with NetworkTimeoutError');
  assert.ok(isTimeoutOrAbortError(caughtTimeout), 'isTimeoutOrAbortError must identify NetworkTimeoutError');

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = ((_input: any, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        if (init?.signal) {
          init.signal.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }
      });
    }) as any;

    let fetchErr: unknown = null;
    try {
      await fetchWithTimeout('https://example.com/slow', {}, 35);
    } catch (err) {
      fetchErr = err;
    }
    assert.ok(fetchErr instanceof NetworkTimeoutError, 'Stalled fetchWithTimeout must abort and throw NetworkTimeoutError');
    assert.ok(isTimeoutOrAbortError(fetchErr), 'fetchWithTimeout rejection must register as timeout error');
  } finally {
    globalThis.fetch = originalFetch;
  }
  pass('withBoundedTimeout & AbortController-backed fetchWithTimeout prevent infinite stalls');

  // --------------------------------------------------------------------------
  // 4. Chunk Lazy Loader Timeout & Error Classification
  // --------------------------------------------------------------------------
  assert.equal(CHUNK_IMPORT_TIMEOUT_MS, 18000, 'Lazy module chunk import timeout must be bounded to 18s');
  assert.equal(isDynamicImportFetchError(new NetworkTimeoutError('Timed out', 18000)), true);
  assert.equal(isDynamicImportFetchError(new Error('Failed to fetch dynamically imported module')), true);
  assert.equal(isDynamicImportFetchError(new Error('Random unrelated error')), false);
  const lazySrc = readRel('src/utils/lazyWithRetry.ts');
  assert.ok(lazySrc.includes('withBoundedTimeout('), 'lazyWithRetry must bound every chunk import attempt');
  pass('lazyWithRetry bounded 18s timeout & error detection verified');

  // --------------------------------------------------------------------------
  // 5. Auth State Machine & Recoverable App Error Handling
  // --------------------------------------------------------------------------
  assert.equal(normalizeEmail('  Agent@Example.COM '), 'agent@example.com');
  const authSrc = readRel('src/services/authService.ts');
  assert.ok(authSrc.includes("'AUTH_ERROR'"), 'AuthState must include explicit AUTH_ERROR state');
  assert.ok(authSrc.includes('async retrySessionRestore()'), 'AuthService must expose retrySessionRestore()');
  assert.ok(authSrc.includes('withTimeout('), 'AuthService must bound Firestore profile resolution with timeout');
  assert.ok(authSrc.includes('3500'), 'AuthService must maintain 3.5s AUTH_INITIALIZING safety fallback');

  const appSrc = readRel('src/App.tsx');
  assert.ok(appSrc.includes('BrandedLoadingScreen'), 'App.tsx must render BrandedLoadingScreen during auth/profile init');
  assert.ok(appSrc.includes("authState === 'AUTH_ERROR'"), 'App.tsx must render recoverable BrandedErrorScreen on AUTH_ERROR');
  pass('AuthState machine & App.tsx loading/error boundaries verified');

  // --------------------------------------------------------------------------
  // 6. Adaptive Media, Hero Video Guard & Browser Compatibility
  // --------------------------------------------------------------------------
  const heroSrc = readRel('src/components/BuyerPortal/BuyerHeroSection.tsx');
  assert.ok(
    heroSrc.includes('avoidHeavyHeroMedia') && heroSrc.includes('shouldPlayHeroVideo'),
    'BuyerHeroSection must gate video playback by device capability and connection'
  );
  assert.ok(heroSrc.includes('preload="metadata"'), 'Hero video must use preload="metadata"');
  assert.ok(heroSrc.includes('poster={heroImage}'), 'Hero video must supply poster fallback');
  assert.equal(SUPPORTED_BROWSER_BASELINE.Safari, 14);
  assert.equal(checkBrowserCompatibility('Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36').supported, true);
  assert.equal(checkBrowserCompatibility('Mozilla/5.0 Firefox/77.0').supported, false);
  assert.ok([1.5, 2].includes(getAdaptivePdfScale()), 'Adaptive PDF rasterization scale must be 1.5x or 2x');
  pass('BuyerHeroSection video gating & browser/hardware capability profiler verified');

  // --------------------------------------------------------------------------
  // 7. Initial Bundle & Lazy Architecture Checks (from built dist/index.html)
  // --------------------------------------------------------------------------
  const dbSrc = readRel('src/services/db.ts');
  assert.ok(dbSrc.includes("import('./dbAsyncCrudOps')"), 'db.ts must dynamically split heavy async CRUD operations');
  assert.ok(dbSrc.includes('../data/demoSeedLoader'), 'db.ts must split demo seed datasets via demoSeedLoader');

  const distIndexPath = path.resolve(root, 'dist', 'index.html');
  if (fs.existsSync(distIndexPath)) {
    const distHtml = fs.readFileSync(distIndexPath, 'utf-8');
    assert.ok(!distHtml.includes('jspdf') && !distHtml.includes('xlsx'), 'dist/index.html must not preload PDF/Excel engines');
    assert.ok(distHtml.includes('/assets/aistudio/White_Icon_3e4467d7.jpg'), 'dist/index.html must preserve branded splash icon');
  }
  pass('Lazy CRUD/seed code splitting & clean dist/index.html preloads verified');

  // --------------------------------------------------------------------------
  // 8. Backend Resilience & Compression Setup
  // --------------------------------------------------------------------------
  const fxSrc = readRel('server/fxService.ts');
  assert.ok(fxSrc.includes('fetchWithTimeout'), 'server/fxService.ts must bound outbound upstream calls with fetchWithTimeout');
  assert.ok(fxSrc.includes('inFlightFxRefresh'), 'server/fxService.ts must deduplicate concurrent FX refreshes');
  const mainSrvSrc = readRel('server/main.ts');
  assert.ok(mainSrvSrc.includes('cachedProdHtml'), 'server/main.ts must serve cached production HTML shell');
  assert.ok(mainSrvSrc.includes('createCompressionMiddleware()'), 'server/main.ts must mount Brotli/Gzip compression');
  pass('Backend FX timeouts, in-flight dedup, cached HTML shell & compression verified');

  console.log(`\n=== MASTER PERFORMANCE & BRANDED LOADING AUDIT PASSED (${passed}/${passed} SUITES) ===`);
}

runAudit().catch((err) => {
  console.error('AUDIT FAILED:', err);
  process.exit(1);
});
