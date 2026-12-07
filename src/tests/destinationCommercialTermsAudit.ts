import assert from 'assert';
import {
  DestinationCommercialTermsConfig,
  Quotation,
  DestinationTermsSection,
  QuotationTermsExceptionApproval,
  User
} from '../types';
import {
  COMMERCIAL_QUOTATION_TERMS_16_TEMPLATE_SECTIONS,
  COMMERCIAL_QUOTATION_TERMS_ITEMS,
  resolveAuthoritativeCommercialTerms
} from '../constants/commercialQuotationTerms';
import { destinationTermsService } from '../services/destinationTermsService';
import {
  buildQuotePresentationModel,
  renderQuoteEmailFromPresentationModel,
  renderQuoteWhatsAppFromPresentationModel
} from '../services/quotePresentationModel';
import { renderOption2CompleteFormattedHtmlEmail } from '../services/quoteEmailFormatter';
import {
  paginateQuotePresentationModel,
  validatePaginatedQuoteCompleteness
} from '../services/pdfPaginationEngine';
import {
  buildQuoteCommunicationPayload,
  formatProposalEmailFromPayload,
  formatWhatsAppQuoteFromPayload
} from '../services/communicationDataBuilder';
import {
  richTextToPlainText,
  richTextToWhatsApp,
  sanitizeRichText
} from '../utils/richTextFormatter';

// Minimal in-memory localStorage shim for headless Node execution
const memoryStorageStore = new Map<string, string>();
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {};
}
if (typeof (globalThis as any).localStorage === 'undefined' || !(globalThis as any).window.localStorage) {
  const shim: Storage = {
    get length() {
      return memoryStorageStore.size;
    },
    clear() {
      memoryStorageStore.clear();
    },
    getItem(key: string) {
      return memoryStorageStore.has(key) ? memoryStorageStore.get(key)! : null;
    },
    key(idx: number) {
      return Array.from(memoryStorageStore.keys())[idx] || null;
    },
    removeItem(key: string) {
      memoryStorageStore.delete(key);
    },
    setItem(key: string, val: string) {
      memoryStorageStore.set(key, String(val));
    }
  };
  (globalThis as any).localStorage = shim;
  (globalThis as any).window.localStorage = shim;
}
if (typeof (globalThis as any).sessionStorage === 'undefined' || !(globalThis as any).window.sessionStorage) {
  const sessionMap = new Map<string, string>();
  const sShim: Storage = {
    get length() {
      return sessionMap.size;
    },
    clear() {
      sessionMap.clear();
    },
    getItem(key: string) {
      return sessionMap.has(key) ? sessionMap.get(key)! : null;
    },
    key(idx: number) {
      return Array.from(sessionMap.keys())[idx] || null;
    },
    removeItem(key: string) {
      sessionMap.delete(key);
    },
    setItem(key: string, val: string) {
      sessionMap.set(key, String(val));
    }
  };
  (globalThis as any).sessionStorage = sShim;
  (globalThis as any).window.sessionStorage = sShim;
}

const adminUser: Partial<User> = {
  id: 'usr-admin-test',
  name: 'Elena Admin',
  email: 'elena@theunbound.com',
  role: 'ADMIN'
};

const contentManagerUser: Partial<User> = {
  id: 'usr-cms-test',
  name: 'Kenji CMS Manager',
  email: 'kenji@theunbound.com',
  role: 'TEAM_MEMBER',
  permissions: {
    cmsContent: { enabled: true }
  } as any
};

const b2bAgentUser: Partial<User> = {
  id: 'usr-agent-test',
  name: 'Rohan Mehta',
  email: 'rohan@luxuryvoyages.in',
  agencyName: 'Luxury Voyages India',
  role: 'B2B_AGENT'
};

function makeBaseQuote(overrides: Partial<Quotation> = {}): Quotation {
  return {
    id: 'qte-dest-terms-test-01',
    quoteNumber: 'UBQ-2026-TERM-01',
    version: 1,
    status: 'DRAFT',
    title: 'Curated Japan & Korea Journey',
    destination: 'Japan',
    currency: 'INR',
    overallDiscountPercent: 0,
    validUntil: '2026-12-31',
    totalNetCost: 150000,
    totalSellingPrice: 200000,
    finalCustomerSellingPrice: 200000,
    baseFinalSellingPrice: 185000,
    totalTaxes: 0,
    totalMargin: 50000,
    clientName: 'Aarav Sharma',
    clientEmail: 'aarav.sharma@example.com',
    clientPhone: '+91-9988776655',
    agentId: 'usr-agent-test',
    agentName: 'Rohan Mehta',
    agentAgency: 'Luxury Voyages India',
    agentEmail: 'rohan@luxuryvoyages.in',
    agentPhone: '+91-9811112222',
    agentNotes: '',
    termsAndConditions: '',
    travelStartDate: '2026-11-10',
    travelEndDate: '2026-11-18',
    totalPax: 2,
    adultsCount: 2,
    childrenCount: 0,
    infantsCount: 0,
    routeHubs: [
      { id: 'rh-tokyo', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 3, order: 0, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-osaka', hubId: 'hub-osaka', hubName: 'Osaka', nights: 2, order: 1, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-kyoto', hubId: 'hub-kyoto', hubName: 'Kyoto', nights: 2, order: 2, destinationId: 'DST-JPN', destinationName: 'Japan' }
    ],
    items: [
      {
        id: 'itm-tokyo-hotel',
        hubId: 'hub-tokyo',
        category: 'Hotels',
        service_type: 'HOTEL',
        product: {
          id: 'prod-tokyo-hotel',
          name: 'Park Hyatt Tokyo',
          category: 'Hotels',
          productType: 'Hotel',
          city: 'Tokyo',
          hubId: 'hub-tokyo',
          destinationId: 'DST-JPN',
          destinationName: 'Japan',
          country: 'Japan',
          duration: '3 Nights',
          inclusions: ['Daily Breakfast'],
          exclusions: ['Personal expenses']
        } as any,
        pax: { adults: 2, children: 0, infants: 0 },
        travelDate: '2026-11-10',
        calculation: {
          productId: 'prod-tokyo-hotel',
          productName: 'Park Hyatt Tokyo',
          pricingTier: 'B2B',
          currency: 'INR',
          price: 200000,
          finalTotalSellingPrice: 200000,
          sellingPriceFinal: 200000,
          pricePerPerson: 100000,
          adultsSubtotalSelling: 200000,
          childrenSubtotalSelling: 0,
          infantsSubtotalSelling: 0
        } as any
      }
    ],
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    ...overrides
  };
}

async function runAudit(): Promise<void> {
  console.log('=== DESTINATION-ONLY COMMERCIAL QUOTATION TERMS AUDIT ===');
  destinationTermsService.clearCacheForTests();

  // --------------------------------------------------------------------------
  // GUARD CHECK: Reject creating/saving separate HUB or REGION terms configs
  // --------------------------------------------------------------------------
  let hubCreateBlocked = false;
  try {
    await destinationTermsService.initializeTermsForDestinationAsync({
      target: {
        targetId: 'hub-tokyo',
        targetName: 'Tokyo',
        targetType: 'HUB',
        parentDestinationId: 'DST-JPN',
        parentDestinationName: 'Japan'
      },
      mode: 'TEMPLATE_16',
      publishImmediately: true,
      user: adminUser
    });
  } catch (err: any) {
    hubCreateBlocked = String(err?.message || '').includes('Destination level only');
  }
  assert.strictEqual(hubCreateBlocked, true, 'Creating HUB-level Commercial Quotation Terms MUST be rejected');

  let regionSaveBlocked = false;
  try {
    await destinationTermsService.saveDestinationTermsAsync({
      target: {
        targetId: 'region-kansai',
        targetName: 'Kansai',
        targetType: 'REGION',
        parentDestinationId: 'DST-JPN',
        parentDestinationName: 'Japan'
      },
      sections: [],
      publish: true,
      user: adminUser
    });
  } catch (err: any) {
    regionSaveBlocked = String(err?.message || '').includes('Destination level only');
  }
  assert.strictEqual(regionSaveBlocked, true, 'Saving REGION-level Commercial Quotation Terms MUST be rejected');
  console.log('✓ Guard Check Passed: HUB & REGION Commercial Quotation Terms writes strictly blocked');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 1 — JAPAN (Tokyo, Osaka, Kyoto -> ONE common Japan terms record)
  // --------------------------------------------------------------------------
  assert.strictEqual(
    COMMERCIAL_QUOTATION_TERMS_16_TEMPLATE_SECTIONS.length,
    16,
    'Initial template must have 16 sections'
  );

  const japanV1 = await destinationTermsService.initializeTermsForDestinationAsync({
    target: {
      targetId: 'DST-JPN',
      targetName: 'Japan',
      targetType: 'DESTINATION'
    },
    mode: 'TEMPLATE_16',
    publishImmediately: true,
    user: adminUser
  });
  assert.strictEqual(japanV1.targetType, 'DESTINATION');
  assert.strictEqual(japanV1.sections.length, 16);
  assert.strictEqual(japanV1.version, 1);
  assert.strictEqual(japanV1.status, 'PUBLISHED');

  const richJapanHtml = `
    <p>Japan hotel and rail allocations require mandatory prepayment as detailed below.</p>
    <ul><li>Peak cherry blossom &amp; autumn foliage surcharge applies nationwide</li><li>Non-refundable within 21 days of arrival</li></ul>
    <table>
      <thead><tr><th>Window</th><th>Deposit</th><th>Cancellation</th></tr></thead>
      <tbody><tr><td>30+ Days Prior</td><td>30% Deposit</td><td>10% Admin Fee</td></tr><tr><td>0-14 Days</td><td>100% Due</td><td>Non-Refundable</td></tr></tbody>
    </table>
    <p>Inspect supplier policy at <a href="https://japan.example.com/policy">Japan Ground Policy</a>.</p>
  `;
  const sanitizedRich = sanitizeRichText(richJapanHtml);
  assert.ok(sanitizedRich.includes('<table>') && sanitizedRich.includes('<th>Window</th>'));
  assert.ok(sanitizedRich.includes('<a href="https://japan.example.com/policy"'));

  const updatedJapanSections: DestinationTermsSection[] = japanV1.sections.map((s, idx) => {
    if (idx === 0) {
      return {
        ...s,
        heading: '1. Japan Payment & Prepayment Matrix',
        htmlContent: richJapanHtml,
        displayOrder: 2
      };
    }
    if (idx === 1) {
      return { ...s, displayOrder: 1 };
    }
    if (idx === 15) {
      return { ...s, isActive: false };
    }
    return s;
  });

  const japanV2 = await destinationTermsService.saveDestinationTermsAsync({
    target: { targetId: 'DST-JPN', targetName: 'Japan', targetType: 'DESTINATION' },
    sections: updatedJapanSections,
    publish: true,
    changeSummary: 'Published Japan Destination-level v2 terms with payment matrix',
    user: adminUser
  });
  assert.strictEqual(japanV2.version, 2);

  // Unpublished draft edits must NOT leak to live quotations
  await destinationTermsService.saveDestinationTermsAsync({
    target: { targetId: 'DST-JPN', targetName: 'Japan', targetType: 'DESTINATION' },
    sections: updatedJapanSections.map((s, idx) =>
      idx === 0 ? { ...s, htmlContent: '<p>UNPUBLISHED DRAFT SECRET RULE</p>' } : s
    ),
    publish: false,
    user: contentManagerUser
  });

  // Seed a legacy Tokyo hub record in cache to prove legacy hub records NEVER override Japan destination terms!
  const legacyTokyoConfig: DestinationCommercialTermsConfig = {
    id: 'terms-hub-tokyo',
    targetId: 'hub-tokyo',
    targetType: 'HUB',
    targetName: 'Tokyo',
    parentDestinationId: 'DST-JPN',
    parentDestinationName: 'Japan',
    version: 1,
    status: 'PUBLISHED',
    isActive: true,
    allowParentInheritance: false,
    sections: [
      {
        sectionId: 'leg-tok-1',
        heading: 'Legacy Tokyo Hub Clause',
        htmlContent: '<p>LEGACY TOKYO HUB OVERRIDE MUST NEVER APPEAR</p>',
        displayOrder: 1,
        isActive: true
      }
    ],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  };
  destinationTermsService.seedLegacyConfigForMigrationTests(legacyTokyoConfig);

  const japanMultiHubEval = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-japan-multi-hub',
    quoteVersion: 1,
    destinationId: 'DST-JPN',
    destinationName: 'Japan',
    routeHubs: [
      { id: 'rh-t', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 3, order: 0, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-o', hubId: 'hub-osaka', hubName: 'Osaka', nights: 2, order: 1, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-k', hubId: 'hub-kyoto', hubName: 'Kyoto', nights: 2, order: 2, destinationId: 'DST-JPN', destinationName: 'Japan' }
    ],
    user: b2bAgentUser
  });

  assert.strictEqual(japanMultiHubEval.termsStatus, 'TERMS_CONFIGURED');
  assert.strictEqual(
    japanMultiHubEval.resolvedEntries.length,
    1,
    'Japan with Tokyo + Osaka + Kyoto must produce exactly ONE Destination-level entry'
  );
  assert.strictEqual(japanMultiHubEval.resolvedEntries[0].targetType, 'DESTINATION');
  assert.strictEqual(japanMultiHubEval.resolvedEntries[0].targetName, 'Japan');
  assert.strictEqual(japanMultiHubEval.resolvedEntries[0].version, 2);
  assert.ok(japanMultiHubEval.resolvedEntries[0].publishedAt, 'Committed entry must carry publishedAt metadata');
  assert.strictEqual(japanMultiHubEval.resolvedEntries[0].sections.length, 15, 'Deactivated section 16 must be excluded');
  assert.ok(japanMultiHubEval.snapshot.combinedPlainText.includes('Peak cherry blossom'));
  assert.ok(!japanMultiHubEval.snapshot.combinedHtml.includes('UNPUBLISHED DRAFT SECRET RULE'), 'Unpublished draft must never leak');
  assert.ok(!japanMultiHubEval.snapshot.combinedPlainText.includes('LEGACY TOKYO HUB OVERRIDE'), 'Legacy hub config must NEVER override Japan destination terms');
  console.log('✓ Acceptance Test 1 Passed: Japan (Tokyo + Osaka + Kyoto) resolves ONE authoritative Japan terms record; legacy hub overrides ignored');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 2 — SOUTH KOREA (Multiple cities/hubs -> same South Korea terms)
  // --------------------------------------------------------------------------
  const koreaV1 = await destinationTermsService.saveDestinationTermsAsync({
    target: { targetId: 'DST-KOR', targetName: 'South Korea', targetType: 'DESTINATION' },
    sections: [
      {
        sectionId: 'kor-1',
        heading: '1. South Korea Commercial & Hotel Guarantee Terms',
        htmlContent: '<p>South Korea bookings require K-ETA passport verification and 40% land deposit 25 days prior.</p>',
        displayOrder: 1,
        isActive: true
      }
    ],
    publish: true,
    changeSummary: 'Published South Korea Destination-level terms v1',
    user: adminUser
  });
  assert.strictEqual(koreaV1.targetType, 'DESTINATION');
  assert.strictEqual(koreaV1.version, 1);

  const koreaMultiHubEval = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-korea-multi-hub',
    quoteVersion: 1,
    destinationId: 'DST-KOR',
    destinationName: 'South Korea',
    routeHubs: [
      { id: 'rh-s', hubId: 'hub-seoul', hubName: 'Seoul', nights: 3, order: 0, destinationId: 'DST-KOR', destinationName: 'South Korea' },
      { id: 'rh-b', hubId: 'hub-busan', hubName: 'Busan', nights: 2, order: 1, destinationId: 'DST-KOR', destinationName: 'South Korea' },
      { id: 'rh-j', hubId: 'hub-jeju', hubName: 'Jeju Island', nights: 2, order: 2, destinationId: 'DST-KOR', destinationName: 'South Korea' }
    ],
    user: b2bAgentUser
  });
  assert.strictEqual(koreaMultiHubEval.termsStatus, 'TERMS_CONFIGURED');
  assert.strictEqual(koreaMultiHubEval.resolvedEntries.length, 1, 'South Korea across Seoul + Busan + Jeju must produce ONE South Korea terms entry');
  assert.strictEqual(koreaMultiHubEval.resolvedEntries[0].targetName, 'South Korea');
  assert.ok(koreaMultiHubEval.snapshot.combinedPlainText.includes('K-ETA passport verification'));
  console.log('✓ Acceptance Test 2 Passed: South Korea (Seoul + Busan + Jeju) resolves ONE authoritative South Korea terms record');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 3 — MULTI-DESTINATION (Japan + South Korea -> separate headings,
  // once per destination in itinerary order, NEVER merged even if content identical!)
  // --------------------------------------------------------------------------
  const multiDestEval = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-jpn-kor-multi',
    quoteVersion: 1,
    destinationId: 'DST-JPN',
    destinationName: 'Japan',
    routeHubs: [
      { id: 'rh-1', hubId: 'hub-tokyo', hubName: 'Tokyo', nights: 3, order: 0, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-2', hubId: 'hub-seoul', hubName: 'Seoul', nights: 3, order: 1, destinationId: 'DST-KOR', destinationName: 'South Korea' },
      { id: 'rh-3', hubId: 'hub-osaka', hubName: 'Osaka', nights: 2, order: 2, destinationId: 'DST-JPN', destinationName: 'Japan' },
      { id: 'rh-4', hubId: 'hub-busan', hubName: 'Busan', nights: 2, order: 3, destinationId: 'DST-KOR', destinationName: 'South Korea' }
    ],
    user: b2bAgentUser
  });

  assert.strictEqual(multiDestEval.termsStatus, 'TERMS_CONFIGURED');
  assert.strictEqual(multiDestEval.resolvedEntries.length, 2, 'Japan + South Korea must produce 2 separate entries (once per unique destination)');
  assert.strictEqual(multiDestEval.resolvedEntries[0].targetName, 'Japan');
  assert.strictEqual(multiDestEval.resolvedEntries[1].targetName, 'South Korea');
  assert.ok(multiDestEval.snapshot.combinedHtml.includes('Japan — Commercial Quotation Terms'));
  assert.ok(multiDestEval.snapshot.combinedHtml.includes('South Korea — Commercial Quotation Terms'));

  // Verify copy-from-destination creates independent config AND even with identical text,
  // multi-destination quotation NEVER merges two distinct destinations into one combined entry!
  const thailandCopied = await destinationTermsService.initializeTermsForDestinationAsync({
    target: { targetId: 'DST-THA', targetName: 'Thailand', targetType: 'DESTINATION' },
    mode: 'COPY_FROM',
    sourceTargetId: 'DST-KOR',
    publishImmediately: true,
    user: adminUser
  });
  assert.strictEqual(thailandCopied.targetType, 'DESTINATION');
  assert.strictEqual(thailandCopied.copiedFromTargetId, 'DST-KOR');

  const identicalContentMultiDest = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-kor-tha-same-hash',
    quoteVersion: 1,
    routeHubs: [
      { id: 'rh-k1', hubId: 'hub-seoul', hubName: 'Seoul', nights: 2, order: 0, destinationId: 'DST-KOR', destinationName: 'South Korea' },
      { id: 'rh-th1', hubId: 'hub-bangkok', hubName: 'Bangkok', nights: 2, order: 1, destinationId: 'DST-THA', destinationName: 'Thailand' }
    ],
    user: b2bAgentUser
  });
  assert.strictEqual(
    identicalContentMultiDest.resolvedEntries.length,
    2,
    'Two different destinations must NEVER be merged into one entry even if their text is identical'
  );
  assert.strictEqual(identicalContentMultiDest.resolvedEntries[0].targetName, 'South Korea');
  assert.strictEqual(identicalContentMultiDest.resolvedEntries[1].targetName, 'Thailand');
  console.log('✓ Acceptance Test 3 Passed: Multi-destination (Japan + South Korea, and identical-text pairs) stay strictly separated under individual headings in itinerary order');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 4 — TERMS UPDATE (Finalised quotes stay frozen; new quotes get updated terms)
  // --------------------------------------------------------------------------
  const finalisedJapanQuote = makeBaseQuote({
    id: 'qte-japan-finalised-v2',
    status: 'SENT',
    isLocked: true,
    termsStatus: 'QUOTATION_FINALISED',
    commercialTermsSnapshot: japanMultiHubEval.snapshot
  });

  const japanV3 = await destinationTermsService.saveDestinationTermsAsync({
    target: { targetId: 'DST-JPN', targetName: 'Japan', targetType: 'DESTINATION' },
    sections: [
      {
        sectionId: 'jpn-v3',
        heading: '1. Japan 2027 National Deposit Policy (v3)',
        htmlContent: '<p>JAPAN V3 UPDATED POLICY: 50% Deposit Mandatory 45 Days Prior.</p>',
        displayOrder: 1,
        isActive: true
      }
    ],
    publish: true,
    changeSummary: 'Updated Japan deposit terms to v3',
    user: adminUser
  });
  assert.strictEqual(japanV3.version, 3);

  const history = await destinationTermsService.getVersionHistoryAsync('DST-JPN');
  assert.strictEqual(history.length, 3, 'Japan version history must retain v1, v2, and v3');
  assert.strictEqual(history[0].version, 3);

  const finalisedResolved = destinationTermsService.resolveQuoteEffectiveSnapshot(finalisedJapanQuote, b2bAgentUser);
  assert.strictEqual(finalisedResolved.isImmutableFrozen, true);
  assert.strictEqual(finalisedResolved.readiness.resolvedEntries[0].version, 2, 'Finalised Japan quote must stay locked to v2');
  assert.ok(finalisedResolved.readiness.snapshot.combinedPlainText.includes('Peak cherry blossom'));
  assert.ok(!finalisedResolved.readiness.snapshot.combinedPlainText.includes('JAPAN V3 UPDATED POLICY'));

  const newJapanDraft = destinationTermsService.resolveQuoteEffectiveSnapshot(makeBaseQuote({ status: 'DRAFT' }), b2bAgentUser);
  assert.strictEqual(newJapanDraft.isImmutableFrozen, false);
  assert.strictEqual(newJapanDraft.readiness.resolvedEntries[0].version, 3, 'New Japan quotation must receive v3');
  assert.ok(newJapanDraft.readiness.snapshot.combinedPlainText.includes('JAPAN V3 UPDATED POLICY'));
  console.log('✓ Acceptance Test 4 Passed: Updating Japan to v3 gives new quotes v3 while previously finalised Japan quotes remain frozen on v2');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 5 — MISSING TERMS (Clear warning, blocked finalisation, zero silent substitution)
  // --------------------------------------------------------------------------
  // Seed a legacy Singapore hub record to prove it is NOT substituted when Singapore Destination has no published terms!
  destinationTermsService.seedLegacyConfigForMigrationTests({
    id: 'terms-hub-sentosa',
    targetId: 'hub-sentosa',
    targetType: 'HUB',
    targetName: 'Sentosa',
    parentDestinationId: 'DST-SGP',
    parentDestinationName: 'Singapore',
    version: 1,
    status: 'PUBLISHED',
    isActive: true,
    allowParentInheritance: false,
    sections: [
      {
        sectionId: 'leg-sgp-1',
        heading: 'Legacy Sentosa Clause',
        htmlContent: '<p>LEGACY SENTOSA HUB TERMS MUST NOT BE SUBSTITUTED</p>',
        displayOrder: 1,
        isActive: true
      }
    ],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  });

  const missingSingaporeEval = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-missing-sgp',
    quoteVersion: 1,
    destinationId: 'DST-SGP',
    destinationName: 'Singapore',
    routeHubs: [
      { id: 'rh-sgp', hubId: 'hub-sentosa', hubName: 'Sentosa', nights: 3, order: 0, destinationId: 'DST-SGP', destinationName: 'Singapore' }
    ],
    user: b2bAgentUser
  });
  assert.strictEqual(missingSingaporeEval.termsStatus, 'TERMS_MISSING');
  assert.strictEqual(missingSingaporeEval.canFinalise, false);
  assert.strictEqual(missingSingaporeEval.canExportCompleteQuote, false);
  assert.strictEqual(missingSingaporeEval.missingTargets.length, 1);
  assert.strictEqual(missingSingaporeEval.missingTargets[0].targetType, 'DESTINATION');
  assert.strictEqual(missingSingaporeEval.missingTargets[0].targetName, 'Singapore');
  assert.strictEqual(missingSingaporeEval.resolvedEntries.length, 0);
  assert.ok(!missingSingaporeEval.snapshot.combinedPlainText.includes('LEGACY SENTOSA'));
  assert.ok(!missingSingaporeEval.snapshot.combinedPlainText.includes('JAPAN'));

  // Missing terms snapshot in resolveAuthoritativeCommercialTerms must NOT fall back to generic default text
  const missingAuthTerms = resolveAuthoritativeCommercialTerms({
    commercialTermsSnapshot: missingSingaporeEval.snapshot,
    termsStatus: 'TERMS_MISSING'
  });
  assert.strictEqual(missingAuthTerms.snapshotEntriesCount, 0);
  assert.strictEqual(missingAuthTerms.items.length, 0);
  assert.strictEqual(missingAuthTerms.plainText, '');
  assert.strictEqual(missingAuthTerms.htmlText, '');
  assert.strictEqual(missingAuthTerms.whatsAppText, '');

  // Admin exception override path still works cleanly with audit reason
  const approval: QuotationTermsExceptionApproval = {
    approved: true,
    approvedBy: 'Elena Admin',
    approvedByEmail: 'elena@theunbound.com',
    approvedAt: new Date().toISOString(),
    reason: 'Special MICE charter agreement covers Singapore terms pending CMS publication',
    missingDestinationIds: [missingSingaporeEval.missingTargets[0].targetId],
    missingDestinationNames: ['Singapore']
  };
  const approvedMissingEval = destinationTermsService.evaluateQuotationCommercialTerms({
    quoteId: 'qte-missing-sgp',
    quoteVersion: 1,
    destinationId: 'DST-SGP',
    destinationName: 'Singapore',
    routeHubs: [
      { id: 'rh-sgp', hubId: 'hub-sentosa', hubName: 'Sentosa', nights: 3, order: 0, destinationId: 'DST-SGP', destinationName: 'Singapore' }
    ],
    user: adminUser,
    termsExceptionApproval: approval
  });
  assert.strictEqual(approvedMissingEval.termsStatus, 'TERMS_APPROVED');
  assert.strictEqual(approvedMissingEval.canFinalise, true);
  console.log('✓ Acceptance Test 5 Passed: Missing Singapore terms surface TERMS_MISSING with zero hub/destination substitution');

  // --------------------------------------------------------------------------
  // ACCEPTANCE TEST 6 — OUTPUT CONSISTENCY (Preview, PDF, Email Option 1 & 2,
  // WhatsApp, White-Label, and Booking Conversion all render exact committed snapshot)
  // --------------------------------------------------------------------------
  const multiDestFinalisedQuote = makeBaseQuote({
    id: 'qte-output-parity-01',
    destination: 'Japan & South Korea',
    commercialTermsSnapshot: multiDestEval.snapshot,
    termsAndConditions: multiDestEval.snapshot.combinedPlainText,
    termsStatus: 'QUOTATION_FINALISED',
    status: 'SENT',
    isLocked: true,
    brandingMode: 'WHITE_LABEL',
    brandingSnapshot: {
      mode: 'WHITE_LABEL',
      agencyName: 'Luxury Voyages India',
      email: 'desk@luxuryvoyages.in',
      phone: '+91-9811112222'
    } as any
  });

  // 6a. Quotation Preview / Presentation Model
  const presentationModel = buildQuotePresentationModel(multiDestFinalisedQuote, {
    name: 'Rohan Mehta',
    agencyName: 'Luxury Voyages India',
    email: 'desk@luxuryvoyages.in',
    phone: '+91-9811112222',
    brandingMode: 'WHITE_LABEL'
  });
  assert.strictEqual(presentationModel.isDestinationWiseCommercialTerms, true);
  assert.strictEqual(presentationModel.commercialTermsSnapshot?.entries.length, 2);
  assert.ok(presentationModel.commercialTerms.includes('JAPAN — COMMERCIAL QUOTATION TERMS'));
  assert.ok(presentationModel.commercialTerms.includes('SOUTH KOREA — COMMERCIAL QUOTATION TERMS'));
  assert.ok(presentationModel.commercialTerms.includes('Peak cherry blossom'));
  assert.ok(presentationModel.commercialTerms.includes('K-ETA passport verification'));
  assert.ok(presentationModel.commercialTerms.includes('Window | Deposit | Cancellation'));
  assert.ok(presentationModel.commercialTerms.includes('https://japan.example.com/policy'));

  // 6b. WhatsApp Output
  const waFromModel = renderQuoteWhatsAppFromPresentationModel(presentationModel);
  assert.ok(!/<[^>]+>/.test(waFromModel), 'WhatsApp output must NEVER contain raw HTML tags');
  assert.ok(waFromModel.includes('Peak cherry blossom'));
  assert.ok(waFromModel.includes('K-ETA passport verification'));
  assert.ok(!waFromModel.toLowerCase().includes('theunbound'), 'White-Label WhatsApp must not expose TheUnbound');

  // 6c. Complete Quotation Email — Option 1 & Option 2 (Formatted Spreadsheet Table)
  const emailFromModel = renderQuoteEmailFromPresentationModel(presentationModel);
  assert.ok(emailFromModel.htmlBody.includes('Peak cherry blossom'));
  assert.ok(emailFromModel.htmlBody.includes('K-ETA passport verification'));
  assert.ok(emailFromModel.textBody.includes('Peak cherry blossom'));
  assert.ok(emailFromModel.textBody.includes('K-ETA passport verification'));
  assert.ok(!emailFromModel.htmlBody.toLowerCase().includes('theunbound'));

  const option2EmailHtml = renderOption2CompleteFormattedHtmlEmail(presentationModel);
  assert.ok(option2EmailHtml.includes('Japan &mdash; Commercial Quotation Terms'), 'Option 2 Email must display Japan destination heading');
  assert.ok(option2EmailHtml.includes('South Korea &mdash; Commercial Quotation Terms'), 'Option 2 Email must display South Korea destination heading');
  assert.ok(option2EmailHtml.includes('Peak cherry blossom'));
  assert.ok(option2EmailHtml.includes('K-ETA passport verification'));

  // 6d. CommunicationDataBuilder Email & WhatsApp
  const commPayload = buildQuoteCommunicationPayload(multiDestFinalisedQuote, { role: 'BUYER' });
  const waFromComm = formatWhatsAppQuoteFromPayload(commPayload);
  const emailFromComm = formatProposalEmailFromPayload(commPayload);
  assert.ok(waFromComm.includes('Peak cherry blossom') && waFromComm.includes('K-ETA passport verification'));
  assert.ok(emailFromComm.htmlBody.includes('Peak cherry blossom') && emailFromComm.htmlBody.includes('K-ETA passport verification'));

  // 6e. PDF A4 Multi-Page Pagination
  const pdfPages = paginateQuotePresentationModel(presentationModel);
  const completeness = validatePaginatedQuoteCompleteness(presentationModel, pdfPages);
  assert.strictEqual(completeness.valid, true, `PDF pagination validation failed: ${completeness.errors.join('; ')}`);
  const allPdfHtml = pdfPages.map((p) => p.blocks.map((b) => b.html).join('\n')).join('\n');
  assert.ok(allPdfHtml.includes('Japan — Commercial Quotation Terms'));
  assert.ok(allPdfHtml.includes('South Korea — Commercial Quotation Terms'));
  assert.ok(allPdfHtml.includes('Peak cherry blossom'));
  assert.ok(allPdfHtml.includes('K-ETA passport verification'));
  assert.ok(allPdfHtml.includes('Window</th>'));
  assert.ok(pdfPages.length >= 2);

  // 6f. Booking Conversion Snapshot Parity Check (simulating db.ts booking conversion handoff)
  const convertedBookingTerms = resolveAuthoritativeCommercialTerms({
    commercialTermsSnapshot: multiDestFinalisedQuote.commercialTermsSnapshot,
    termsAndConditions: multiDestFinalisedQuote.termsAndConditions,
    status: 'CONVERTED',
    isLocked: true
  });
  assert.strictEqual(convertedBookingTerms.plainText, presentationModel.commercialTerms);
  assert.strictEqual(convertedBookingTerms.isDestinationWiseSnapshot, true);

  // RichTextFormatter table / link helpers
  const plainFromTable = richTextToPlainText(richJapanHtml);
  assert.ok(!/<[^>]+>/.test(plainFromTable) && plainFromTable.includes('30% Deposit'));
  const waFromTable = richTextToWhatsApp(richJapanHtml);
  assert.ok(!/<[^>]+>/.test(waFromTable) && waFromTable.includes('Japan Ground Policy'));
  console.log('✓ Acceptance Test 6 Passed: Preview, PDF, Email (Option 1 & Option 2), WhatsApp, White-Label, and Booking Conversion all render identical committed Destination-level terms');

  // --------------------------------------------------------------------------
  // MIGRATION AUDIT & CONFLICT SAFETY TESTS (Section 7)
  // --------------------------------------------------------------------------
  // 1. Japan has Destination config v3 AND legacy hub-tokyo with different content -> CONFLICTING_REVIEW_REQUIRED
  const japanLegacyAudits = destinationTermsService.auditLegacySubDestinationTerms('DST-JPN');
  assert.strictEqual(japanLegacyAudits.length, 1);
  assert.strictEqual(japanLegacyAudits[0].conflictCount, 1, 'Legacy Tokyo differing from Japan v3 must be flagged as CONFLICTING_REVIEW_REQUIRED');
  assert.strictEqual(japanLegacyAudits[0].canAutoConsolidateUnambiguously, false);

  // 2. Singapore has NO Destination config and ONLY 1 legacy hub (Sentosa) -> SAFE_CONSOLIDATABLE
  const sgpAuditSingle = destinationTermsService.auditLegacySubDestinationTerms('DST-SGP');
  assert.strictEqual(sgpAuditSingle.length, 1);
  assert.strictEqual(sgpAuditSingle[0].safeConsolidatableCount, 1);
  assert.strictEqual(sgpAuditSingle[0].canAutoConsolidateUnambiguously, true);
  assert.strictEqual(sgpAuditSingle[0].unambiguousSourceTargetId, 'hub-sentosa');

  // 3. Add a SECOND conflicting Singapore legacy hub (Marina Bay) -> conflict! NEVER auto-pick one!
  destinationTermsService.seedLegacyConfigForMigrationTests({
    id: 'terms-hub-marina',
    targetId: 'hub-marina',
    targetType: 'HUB',
    targetName: 'Marina Bay',
    parentDestinationId: 'DST-SGP',
    parentDestinationName: 'Singapore',
    version: 1,
    status: 'PUBLISHED',
    isActive: true,
    allowParentInheritance: false,
    sections: [
      {
        sectionId: 'leg-marina-1',
        heading: 'Legacy Marina Bay Clause',
        htmlContent: '<p>Different Marina Bay terms requiring Admin conflict resolution</p>',
        displayOrder: 1,
        isActive: true
      }
    ],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  });
  const sgpAuditConflict = destinationTermsService.auditLegacySubDestinationTerms('DST-SGP');
  assert.strictEqual(sgpAuditConflict[0].conflictCount, 2, 'Conflicting legacy Singapore hubs must BOTH be flagged for Admin review');
  assert.strictEqual(sgpAuditConflict[0].canAutoConsolidateUnambiguously, false, 'Must NEVER auto-consolidate when legacy hub records conflict');

  // 4. Explicit Admin consolidation promotes chosen legacy record to Destination draft WITHOUT deleting legacy source record
  const promotedSgp = await destinationTermsService.consolidateLegacyTermsToDestinationAsync({
    destinationId: 'DST-SGP',
    destinationName: 'Singapore',
    sourceLegacyTargetId: 'hub-sentosa',
    publish: false,
    user: adminUser
  });
  assert.strictEqual(promotedSgp.targetType, 'DESTINATION');
  assert.strictEqual(promotedSgp.status, 'DRAFT');
  assert.ok(destinationTermsService.getCachedConfigByTargetId('hub-sentosa'), 'Legacy source record MUST NOT be deleted during consolidation');

  // 5. Explicit post-verification non-destructive archival marks legacy record ARCHIVED while preserving it
  const archivedSentosa = await destinationTermsService.archiveLegacySubDestinationRecordAsync('hub-sentosa', adminUser);
  assert.strictEqual(archivedSentosa.status, 'ARCHIVED');
  assert.strictEqual(archivedSentosa.isActive, false);
  console.log('✓ Migration & Conflict Safety Passed: Legacy hub/region detection, conflict flagging, non-destructive consolidation & archival verified');

  // --------------------------------------------------------------------------
  // RBAC, PERSISTENCE RELOAD, & LEGACY NON-SNAPSHOT COMPATIBILITY
  // --------------------------------------------------------------------------
  let agentWriteBlocked = false;
  try {
    await destinationTermsService.saveDestinationTermsAsync({
      target: { targetId: 'DST-JPN', targetName: 'Japan', targetType: 'DESTINATION' },
      sections: [],
      publish: true,
      user: b2bAgentUser
    });
  } catch (err: any) {
    agentWriteBlocked = String(err?.message || '').includes('Unauthorized');
  }
  assert.strictEqual(agentWriteBlocked, true, 'B2B Agent must be strictly blocked from writing destination terms');

  // Persistence reload check
  (destinationTermsService as any).memoryConfigs.clear();
  (destinationTermsService as any).loadFromLocalCache();
  const reloadedKorea = destinationTermsService.getCachedDestinationConfig('DST-KOR');
  assert.ok(reloadedKorea && reloadedKorea.sections[0].heading.includes('South Korea'), 'Destination terms must survive cache reload');

  // Legacy non-snapshot quotation backward compatibility
  const legacyResolved = resolveAuthoritativeCommercialTerms({
    termsAndConditions: '',
    status: 'ISSUED',
    isLocked: true
  });
  assert.strictEqual(legacyResolved.items.length, COMMERCIAL_QUOTATION_TERMS_ITEMS.length);

  console.log('✓ RBAC, Persistence Reload & Historical Compatibility Passed');
  console.log('ALL DESTINATION-ONLY COMMERCIAL QUOTATION TERMS ACCEPTANCE TESTS PASSED CLEANLY!');
}

runAudit().catch((err) => {
  console.error('❌ DESTINATION COMMERCIAL TERMS AUDIT FAILED:', err);
  process.exit(1);
});
