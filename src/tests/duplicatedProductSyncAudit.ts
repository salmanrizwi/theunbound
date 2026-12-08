/**
 * End-to-End Duplicated Product Synchronization & Data Integrity Audit
 *
 * Verifies:
 * 1. Live Firestore `-COPY` products are normalized cleanly without touching originals or overwriting descriptions.
 * 2. Duplicating a product creates an independent record with its own id, sku, title, slug, configuration.product_id,
 *    configuration.configuration_data, and historical duplicatedFromProductId metadata.
 * 3. Editing & saving a duplicated product synchronizes name, title, slug, shortDescription/summary,
 *    longDescription/description, overview, inclusions, exclusions, and nested configuration_data everywhere.
 * 4. Original product remains 100% untouched.
 * 5. B2B Product Discovery search finds the duplicate by its UPDATED name/description and does NOT match stale original title.
 * 6. Display helpers, Quote Content Snapshot, Quotation Presentation Model, PDF, Complete Quotation Email (Option 1 & Option 2 Table),
 *    WhatsApp, and Booking Operations (buildBookingItemFromQuoteItem) all render the updated duplicate details.
 * 7. Historical saved quotation snapshots and historical bookings remain 100% preserved when the master duplicate is edited again (V2).
 * 8. Pricing & margin calculations remain unaffected.
 */

import fs from 'fs';
import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, collection, getDocs } from 'firebase/firestore';
import { AppDatabase } from '../services/db';
import { inventoryDiscoveryService } from '../services/inventoryDiscoveryService';
import { getInventoryDisplayName } from '../utils/inventoryDisplayHelpers';
import { createQuoteItemContentSnapshot } from '../utils/quoteContentSnapshot';
import {
  buildQuotePresentationModel,
  renderQuoteWhatsAppFromPresentationModel
} from '../services/quotePresentationModel';
import {
  renderProposalViewHtmlEmail,
  renderOption2CompleteFormattedHtmlEmail,
  renderSimpleSemanticQuotationEmailFromModel
} from '../services/quoteEmailFormatter';
import { paginateQuotePresentationModel } from '../services/pdfPaginationEngine';
import { buildBookingItemFromQuoteItem } from '../services/bookingOperationsSyncService';
import { calculateProductPrice } from '../services/pricingEngine';
import { MasterDataService } from '../services/masterDataService';
import type { Product, QuoteItem, Quotation, User } from '../types';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

const adminUser: User = {
  id: 'usr-admin-audit',
  name: 'Admin Auditor',
  email: 'business@theunbound.in',
  role: 'ADMIN'
} as User;

async function runAudit() {
  const results: Array<{ check: string; status: 'PASS' | 'FAIL'; detail?: string }> = [];
  const record = (check: string, fn: () => void | Promise<void>) =>
    Promise.resolve()
      .then(fn)
      .then(() => {
        results.push({ check, status: 'PASS' });
        console.log(`  [PASS] ${check}`);
      })
      .catch((err: any) => {
        results.push({ check, status: 'FAIL', detail: err?.message || String(err) });
        console.error(`  [FAIL] ${check}: ${err?.message || err}`);
        throw err;
      });

  console.log('\n=== DUPLICATED PRODUCT SYNCHRONIZATION & DATA INTEGRITY AUDIT ===\n');

  const db = AppDatabase.getInstance();

  // 1. Live Firestore Read-Only Audit of all existing `-COPY` products
  const cfg = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
  const fbApp = getApps().length > 0 ? getApps()[0] : initializeApp(cfg);
  const fsDb = getFirestore(fbApp, cfg.firestoreDatabaseId);
  const safeGet = (col: string) =>
    getDocs(collection(fsDb, col))
      .then(s => s.docs.map(d => ({ ...(d.data() as any), id: (d.data() as any).id || d.id })))
      .catch(() => []);

  const [rawFirestoreProducts, liveDests, liveRegs, liveDestRegs, liveHubs, liveVehs] = await Promise.all([
    safeGet('products') as Promise<Product[]>,
    safeGet('destinations'),
    safeGet('regions'),
    safeGet('destination_regions'),
    safeGet('city_hubs'),
    safeGet('master_vehicles')
  ]);

  // Hydrate into local in-memory db cache for realistic read-time verification (no writes to Firestore!)
  if (liveDests.length > 0) (db as any).setItem('destinations', liveDests, false);
  if (liveRegs.length > 0) (db as any).setItem('regions', liveRegs, false);
  if (liveDestRegs.length > 0) (db as any).setItem('destination_regions', liveDestRegs, false);
  if (liveHubs.length > 0) (db as any).setItem('city_hubs', liveHubs, false);
  if (liveVehs.length > 0) (db as any).setItem('master_vehicles', liveVehs, false);
  (db as any).setItem('products', rawFirestoreProducts, false);
  const hydratedProducts = db.getProducts();
  const hydratedCopies = hydratedProducts.filter(
    p => String(p.sku || '').toLowerCase().includes('copy') || String(p.id || '').toLowerCase().includes('copy')
  );

  await record(`Live Firestore audit: loaded ${rawFirestoreProducts.length} products, ${hydratedCopies.length} copy-SKU products`, () => {
    assert(hydratedCopies.length >= 16, `Expected >= 16 copy-SKU products, got ${hydratedCopies.length}`);
    for (const c of hydratedCopies) {
      const trimmedName = c.name.trim();
      assert(c.title === trimmedName, `Copy ${c.sku} title "${c.title}" should equal trimmed name "${trimmedName}"`);
      if (c.configuration) {
        assert(
          c.configuration.product_id === c.id,
          `Copy ${c.sku} configuration.product_id "${c.configuration.product_id}" should equal own id "${c.id}"`
        );
        const cd = c.configuration.configuration_data || {};
        if ('routeTitle' in cd) {
          assert(cd.routeTitle === trimmedName, `Copy ${c.sku} routeTitle "${cd.routeTitle}" should equal trimmed name "${trimmedName}"`);
        }
        if ('tourName' in cd) {
          assert(cd.tourName === trimmedName, `Copy ${c.sku} tourName "${cd.tourName}" should equal trimmed name "${trimmedName}"`);
        }
        if ('restaurantName' in cd) {
          assert(cd.restaurantName === trimmedName, `Copy ${c.sku} restaurantName "${cd.restaurantName}" should equal trimmed name "${trimmedName}"`);
        }
      }
      assert(
        getInventoryDisplayName(c) === trimmedName,
        `getInventoryDisplayName(${c.sku}) returned "${getInventoryDisplayName(c)}", expected "${trimmedName}"`
      );
    }
  });

  await record('Live copy-SKU search: searching "Kaiyukan" finds UB-152546-COPY and "Sumo" finds UB-863124-COPY', () => {
    const kaiyukanSearch = inventoryDiscoveryService.searchProducts(
      { searchQuery: 'Kaiyukan', page: 1, pageSize: 50 },
      hydratedProducts
    );
    assert(
      kaiyukanSearch.items.some(p => p.sku === 'UB-152546-COPY'),
      'Expected UB-152546-COPY (Kaiyukan Aquarium Two Way Transfer) in search results for "Kaiyukan"'
    );

    const sumoSearch = inventoryDiscoveryService.searchProducts(
      { searchQuery: 'Kyoto Sumo', page: 1, pageSize: 50 },
      hydratedProducts
    );
    assert(
      sumoSearch.items.some(p => p.sku === 'UB-863124-COPY'),
      'Expected UB-863124-COPY (Kyoto Sumo - Two Way Transfers) in search results for "Kyoto Sumo"'
    );

    // UB-286566-COPY has blank descriptions and was renamed from Disney Land to Ueno Zoo:
    // searching "Disney Land" must NOT return Ueno Zoo via stale title!
    const disneySearch = inventoryDiscoveryService.searchProducts(
      { searchQuery: 'Disney Land', page: 1, pageSize: 50 },
      hydratedProducts
    );
    assert(
      !disneySearch.items.some(p => p.sku === 'UB-286566-COPY'),
      'UB-286566-COPY (Ueno Zoo) must NOT match stale original "Disney Land" title'
    );
  });

  // 2. Full Synthetic End-to-End Duplicate -> Edit -> Save -> Search -> Quote -> Outputs -> Booking -> Historical Preservation
  // Pick a real Private Tour original from hydratedProducts so hierarchy & capacity pricing are 100% authentic
  const sourceOrig = hydratedProducts.find(
    p =>
      p.status === 'ACTIVE' &&
      !String(p.sku || '').toLowerCase().includes('copy') &&
      p.category === 'Private Tours' &&
      Array.isArray(p.tieredPricing) &&
      p.tieredPricing.length > 0
  ) || hydratedProducts.find(p => p.status === 'ACTIVE' && !String(p.sku || '').toLowerCase().includes('copy'))!;

  assert(Boolean(sourceOrig), 'Could not locate an active non-copy original product for lifecycle test');

  const origSnapshotBefore = JSON.stringify({
    id: sourceOrig.id,
    sku: sourceOrig.sku,
    name: sourceOrig.name,
    title: sourceOrig.title,
    shortDescription: sourceOrig.shortDescription,
    longDescription: sourceOrig.longDescription,
    inclusions: sourceOrig.inclusions,
    exclusions: sourceOrig.exclusions,
    adultNetPrice: sourceOrig.adultNetPrice,
    tieredPricing: sourceOrig.tieredPricing
  });

  // Stub out live Firestore writes on syncFirestoreDoc during the synthetic test so we never pollute live Firestore
  const origSyncFirestoreDoc = (db as any).syncFirestoreDoc.bind(db);
  (db as any).syncFirestoreDoc = () => {};

  let dupProduct: Product;
  const UPDATED_NAME_V1 = 'Tokyo Private Cultural Heritage Experience (Audit V1)';
  const UPDATED_SHORT_V1 = 'Exclusive bespoke cultural heritage tour across historic Tokyo quarters.';
  const UPDATED_LONG_V1 = '<p>Discover artisan workshops, hidden Zen gardens, and private tea masters across Tokyo.</p>';
  const UPDATED_OVERVIEW_V1 = 'Tailored 9-hour cultural immersion curated specifically for luxury B2B travelers.';
  const UPDATED_INCLUSIONS_V1 = ['Private luxury chauffeur vehicle', 'Private tea master session', 'Artisan studio entrance'];
  const UPDATED_EXCLUSIONS_V1 = ['Personal shopping expenses', 'Gratuities'];

  try {
    await record('Step A: Duplicate product creates independent record with unique ID/SKU and own configuration.product_id', () => {
      dupProduct = db.duplicateProduct(sourceOrig.id, adminUser);
      assert(dupProduct.id !== sourceOrig.id, 'Duplicate must have its own unique ID');
      assert(dupProduct.sku !== sourceOrig.sku, 'Duplicate must have its own unique SKU');
      assert(dupProduct.sku.toUpperCase().includes('COPY'), `Duplicate SKU should include COPY, got ${dupProduct.sku}`);
      assert(dupProduct.duplicatedFromProductId === sourceOrig.id, 'duplicatedFromProductId metadata should be recorded');
      assert(dupProduct.title === dupProduct.name, 'Initial duplicate title must match duplicate name');
      if (dupProduct.configuration) {
        assert(
          dupProduct.configuration.product_id === dupProduct.id,
          `Duplicate configuration.product_id must equal ${dupProduct.id}, got ${dupProduct.configuration.product_id}`
        );
        if (sourceOrig.configuration?.configuration_id) {
          assert(
            dupProduct.configuration.configuration_id !== sourceOrig.configuration.configuration_id,
            'Duplicate must receive a fresh independent configuration_id'
          );
        }
      }
    });

    await record('Step B: Edit & save duplicate product updates name, title, slug, descriptions, overview, inclusions, exclusions & config_data', () => {
      const savedV1 = db.saveProduct(
        {
          ...dupProduct,
          name: UPDATED_NAME_V1,
          shortDescription: UPDATED_SHORT_V1,
          longDescription: UPDATED_LONG_V1,
          description: UPDATED_LONG_V1,
          overview: UPDATED_OVERVIEW_V1,
          inclusions: UPDATED_INCLUSIONS_V1,
          exclusions: UPDATED_EXCLUSIONS_V1,
          status: 'ACTIVE'
        },
        adminUser
      );

      const refetched = db.getProductById(dupProduct.id)!;
      assert(Boolean(refetched), 'Refetched duplicate by ID must exist');
      assert(refetched.id === dupProduct.id, 'Refetched ID must match duplicate ID');
      assert(refetched.name === UPDATED_NAME_V1, `Expected name "${UPDATED_NAME_V1}", got "${refetched.name}"`);
      assert(refetched.title === UPDATED_NAME_V1, `Expected title "${UPDATED_NAME_V1}", got "${refetched.title}"`);
      assert(!String(refetched.slug || '').includes('-copy-'), `Expected refreshed slug without -copy-, got "${refetched.slug}"`);
      assert(refetched.shortDescription === UPDATED_SHORT_V1, 'shortDescription must match updated value');
      assert(refetched.summary === UPDATED_SHORT_V1, 'summary must sync with shortDescription');
      assert(refetched.longDescription === UPDATED_LONG_V1, 'longDescription must match updated value');
      assert(refetched.description === UPDATED_LONG_V1, 'description must sync with longDescription');
      assert(refetched.overview === UPDATED_OVERVIEW_V1, 'overview must match updated value');
      assert(JSON.stringify(refetched.inclusions) === JSON.stringify(UPDATED_INCLUSIONS_V1), 'inclusions must match');
      assert(JSON.stringify(refetched.exclusions) === JSON.stringify(UPDATED_EXCLUSIONS_V1), 'exclusions must match');
      assert(refetched.configuration?.product_id === dupProduct.id, 'configuration.product_id must remain duplicate ID');
      const cd = refetched.configuration?.configuration_data || {};
      if ('tourName' in cd) assert(cd.tourName === UPDATED_NAME_V1, 'configuration_data.tourName must equal updated name');
      if ('routeTitle' in cd) assert(cd.routeTitle === UPDATED_NAME_V1, 'configuration_data.routeTitle must equal updated name');

      // Confirm original product is 100% untouched
      const origAfter = db.getProductById(sourceOrig.id)!;
      const origSnapshotAfter = JSON.stringify({
        id: origAfter.id,
        sku: origAfter.sku,
        name: origAfter.name,
        title: origAfter.title,
        shortDescription: origAfter.shortDescription,
        longDescription: origAfter.longDescription,
        inclusions: origAfter.inclusions,
        exclusions: origAfter.exclusions,
        adultNetPrice: origAfter.adultNetPrice,
        tieredPricing: origAfter.tieredPricing
      });
      assert(origSnapshotAfter === origSnapshotBefore, 'Original product was mutated after duplicating/editing duplicate!');
      dupProduct = savedV1;
    });

    await record('Step C: B2B Product Discovery finds updated duplicate by new name/description and excludes old name', () => {
      const latestAll = db.getProducts();
      const byNewName = inventoryDiscoveryService.searchProducts(
        { searchQuery: 'Cultural Heritage Experience', page: 1, pageSize: 50 },
        latestAll
      );
      assert(byNewName.items.some(p => p.id === dupProduct.id), 'Duplicate must appear when searching updated name');

      const byNewDesc = inventoryDiscoveryService.searchProducts(
        { searchQuery: 'artisan workshops', page: 1, pageSize: 50 },
        latestAll
      );
      assert(byNewDesc.items.some(p => p.id === dupProduct.id), 'Duplicate must appear when searching updated description');

      const bySku = inventoryDiscoveryService.searchProducts(
        { searchQuery: dupProduct.sku, page: 1, pageSize: 50 },
        latestAll
      );
      assert(bySku.items.length === 1 && bySku.items[0].name === UPDATED_NAME_V1, 'SKU lookup must return updated duplicate name');
    });

    // Build QuoteItem & Quotation from the updated duplicate
    const liveDupV1 = db.getProductById(dupProduct.id)!;
    const priceCalc = calculateProductPrice(liveDupV1, {
      productId: liveDupV1.id,
      productName: liveDupV1.name,
      pricingTier: 'B2B',
      adults: 2,
      children: 0,
      infants: 0,
      travelDate: '2026-11-15',
      targetCurrency: 'USD'
    });

    const quoteItemV1: QuoteItem = {
      id: 'qi-audit-dup-1',
      product: liveDupV1,
      // Intentionally simulate a legacy stale item.title to verify downstream defense-in-depth!
      title: `${sourceOrig.name} (Copy)`,
      pax: { adults: 2, children: 0, infants: 0 },
      travelDate: '2026-11-15',
      dayNumber: 1,
      category: liveDupV1.category,
      categoryLabel: liveDupV1.category,
      calculation: priceCalc
    } as QuoteItem;
    quoteItemV1.contentSnapshot = createQuoteItemContentSnapshot(liveDupV1, quoteItemV1);

    const quotationV1: Quotation = {
      id: 'quote-audit-dup-1',
      quoteNumber: 'QT-AUDIT-DUP-001',
      referenceNumber: 'QT-AUDIT-DUP-001',
      title: 'Japan Bespoke Cultural Audit Quote',
      clientName: 'Audit Guest',
      clientEmail: 'guest@example.com',
      agentId: 'agent-audit',
      agentName: 'Audit Agent',
      agencyName: 'Audit Travel Agency',
      destination: liveDupV1.destinationName || 'Japan',
      destinationId: liveDupV1.destinationId || 'dest-japan',
      travelStartDate: '2026-11-15',
      travelEndDate: '2026-11-16',
      currency: 'USD',
      adults: 2,
      children: 0,
      infants: 0,
      items: [quoteItemV1],
      totalNetCost: priceCalc.totalNetCost || 100,
      totalSellingPrice: priceCalc.finalTotalSellingPrice || 120,
      status: 'DRAFT',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    } as unknown as Quotation;

    const presModelV1 = buildQuotePresentationModel(quotationV1);

    await record('Step D: Quotation Presentation Model & Preview display updated duplicate name, description, inclusions & exclusions', () => {
      const allServices = presModelV1.days.flatMap(d => d.services);
      assert(allServices.length === 1, `Expected 1 service in presentation model, got ${allServices.length}`);
      const svc = allServices[0];
      assert(svc.listingName === UPDATED_NAME_V1, `Presentation listingName was "${svc.listingName}", expected "${UPDATED_NAME_V1}"`);
      assert(!svc.listingName.includes(sourceOrig.name), 'Presentation listingName must NOT contain original product name');
      assert(
        (svc.overview || '').includes('artisan workshops'),
        'Presentation overview must contain updated duplicate description'
      );
      assert(
        svc.inclusions.includes('Private tea master session'),
        'Presentation inclusions must include updated duplicate inclusion'
      );
      assert(
        svc.exclusions.includes('Personal shopping expenses'),
        'Presentation exclusions must include updated duplicate exclusion'
      );
    });

    await record('Step E: PDF, Complete Quotation Email (Option 1 + Option 2 Formatted Table + Plain Text) & WhatsApp all match updated duplicate', () => {
      const pdfPages = paginateQuotePresentationModel(presModelV1);
      const pdfHtml = pdfPages
        .map(p => [p.headerHtml, ...(p.blocks || []).map(b => b.html || ''), p.footerHtml].join('\n'))
        .join('\n');
      assert(pdfHtml.includes(UPDATED_NAME_V1), 'PDF HTML must include updated duplicate product name');
      assert(pdfHtml.includes('artisan workshops'), 'PDF HTML must include updated duplicate description');
      assert(pdfHtml.includes('Private tea master session'), 'PDF HTML must include updated duplicate inclusions');
      assert(!pdfHtml.includes(sourceOrig.name), 'PDF HTML must NOT include original product name');

      const emailOption1 = renderProposalViewHtmlEmail(presModelV1);
      assert(emailOption1.includes(UPDATED_NAME_V1), 'Option 1 Proposal Email HTML must include updated duplicate name');
      assert(emailOption1.includes('artisan workshops'), 'Option 1 Proposal Email HTML must include updated duplicate description');
      assert(!emailOption1.includes(sourceOrig.name), 'Option 1 Proposal Email HTML must NOT include original product name');

      const emailOption2 = renderOption2CompleteFormattedHtmlEmail(presModelV1);
      assert(emailOption2.includes(UPDATED_NAME_V1), 'Option 2 Complete Formatted Spreadsheet Email HTML must include updated duplicate name');
      assert(emailOption2.includes('artisan workshops'), 'Option 2 Email HTML must include updated duplicate description');
      assert(emailOption2.includes('Private tea master session'), 'Option 2 Email HTML must include updated duplicate inclusions');
      assert(!emailOption2.includes(sourceOrig.name), 'Option 2 Email HTML must NOT include original product name');

      const emailSimple = renderSimpleSemanticQuotationEmailFromModel(presModelV1);
      assert(emailSimple.textBody.includes(UPDATED_NAME_V1), 'Plain text email must include updated duplicate name');
      assert(emailSimple.htmlBody.includes(UPDATED_NAME_V1), 'Semantic HTML email must include updated duplicate name');
      assert(!emailSimple.textBody.includes(sourceOrig.name), 'Plain text email must NOT include original product name');

      const whatsappText = renderQuoteWhatsAppFromPresentationModel(presModelV1);
      assert(whatsappText.includes(UPDATED_NAME_V1), 'WhatsApp quotation output must include updated duplicate name');
      assert(!whatsappText.includes(sourceOrig.name), 'WhatsApp quotation output must NOT include original product name');
    });

    const bookingItemV1 = buildBookingItemFromQuoteItem({
      item: quoteItemV1,
      quote: quotationV1,
      masterProduct: liveDupV1,
      finalSellingPrice: priceCalc.finalTotalSellingPrice || 120,
      netCost: priceCalc.totalNetCost || 100
    });

    await record('Step F: Booking conversion preserves duplicate Product ID, SKU, updated name, and content snapshot (even with stale item.title)', () => {
      assert(bookingItemV1.productId === dupProduct.id, `Booking productId must be ${dupProduct.id}, got ${bookingItemV1.productId}`);
      assert(bookingItemV1.productSku === dupProduct.sku, `Booking productSku must be ${dupProduct.sku}, got ${bookingItemV1.productSku}`);
      assert(
        bookingItemV1.productName === UPDATED_NAME_V1,
        `Booking productName must be "${UPDATED_NAME_V1}", got "${bookingItemV1.productName}"`
      );
      assert(
        !bookingItemV1.productName.includes('(Copy)'),
        `Booking productName must NOT leak stale "(Copy)" title: "${bookingItemV1.productName}"`
      );
      assert(
        (bookingItemV1.contentSnapshot?.overviewSpecifications || '').includes('artisan workshops'),
        'Booking contentSnapshot must preserve updated duplicate description'
      );
    });

    await record('Step G: Historical quotation snapshot & booking remain untouched after a subsequent V2 edit to the master duplicate', () => {
      const UPDATED_NAME_V2 = 'Tokyo Imperial Artisan Private Experience (Audit V2)';
      db.saveProduct(
        {
          ...liveDupV1,
          name: UPDATED_NAME_V2,
          shortDescription: 'Updated V2 short summary.'
        },
        adminUser
      );

      // Master catalog reflects V2
      const liveDupV2 = db.getProductById(dupProduct.id)!;
      assert(liveDupV2.name === UPDATED_NAME_V2, 'Master catalog must reflect V2 name');
      assert(liveDupV2.title === UPDATED_NAME_V2, 'Master catalog title must reflect V2 name');

      // Historical quotation & booking created at V1 remain strictly V1 (unmutated!)
      const historicalPresAfterV2 = buildQuotePresentationModel(quotationV1);
      const historicalSvc = historicalPresAfterV2.days.flatMap(d => d.services)[0];
      assert(
        historicalSvc.listingName === UPDATED_NAME_V1,
        `Historical quotation must preserve V1 name "${UPDATED_NAME_V1}", got "${historicalSvc.listingName}"`
      );
      assert(
        bookingItemV1.productName === UPDATED_NAME_V1,
        `Historical booking must preserve V1 name "${UPDATED_NAME_V1}", got "${bookingItemV1.productName}"`
      );
      const bookedSell = (bookingItemV1 as any).sellingPrice ?? (bookingItemV1 as any).finalSellingPrice;
      assert(
        bookedSell === (priceCalc.finalTotalSellingPrice || 120),
        `Historical booking pricing must remain unchanged (got ${bookedSell}, expected ${priceCalc.finalTotalSellingPrice || 120})`
      );

      // Pricing integrity check on V2
      const priceCalcV2 = calculateProductPrice(liveDupV2, {
        productId: liveDupV2.id,
        productName: liveDupV2.name,
        pricingTier: 'B2B',
        adults: 2,
        children: 0,
        infants: 0,
        travelDate: '2026-11-15',
        targetCurrency: 'USD'
      });
      assert(
        priceCalcV2.finalTotalSellingPrice === priceCalc.finalTotalSellingPrice,
        `Renaming duplicate must NOT alter pricing (${priceCalcV2.finalTotalSellingPrice} vs ${priceCalc.finalTotalSellingPrice})`
      );
    });
  } finally {
    // Restore original syncFirestoreDoc
    (db as any).syncFirestoreDoc = origSyncFirestoreDoc;
  }

  console.log(`\nALL ${results.length}/${results.length} CHECKS PASSED SUCCESSFULLY!\n`);
  process.exit(0);
}

runAudit().catch(err => {
  console.error('\nAUDIT FAILED:', err);
  process.exit(1);
});
