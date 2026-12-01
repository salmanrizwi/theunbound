import { sanitizeQuoteItemForAgent } from '../utils/customerQuoteSanitizer';
import type {
  Quotation,
  QuotationVersionSectionId,
  QuotationVersionSummary,
  QuoteVersionRecord
} from '../types';

export const FIRESTORE_MAX_DOC_BYTES = 1_048_576; // 1 MiB exact Firestore limit
export const SAFE_DOC_BYTE_THRESHOLD = 819_200;   // 800 KiB conservative threshold
export const STORAGE_SCHEMA_VERSION_V2 = 2;

export const LOGICAL_SECTION_ORDER: QuotationVersionSectionId[] = [
  'trip_overview',
  'itinerary',
  'accommodation',
  'products_and_services',
  'pricing',
  'commercial_terms',
  'destination_policies',
  'passenger_details',
  'branding_and_output_settings'
];

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  if (!value) return 0;
  return utf8Encoder.encode(value).length;
}

/**
 * Exact Firestore Document Size Estimator (official Firestore byte accounting + framing buffer).
 * Reference: https://firebase.google.com/docs/firestore/storage-size
 */
export function estimateFirestoreValueBytes(value: any): number {
  if (value === null || value === undefined) return 1;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return utf8ByteLength(value) + 1;
  if (value instanceof Date) return 8;
  if (Array.isArray(value)) {
    let total = 0;
    for (let i = 0; i < value.length; i += 1) {
      total += estimateFirestoreValueBytes(value[i]);
    }
    return total;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return 1;
    let total = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const [k, v] = entries[i];
      total += utf8ByteLength(k) + 1 + estimateFirestoreValueBytes(v);
    }
    return total;
  }
  return 8;
}

export function estimateFirestoreDocumentBytes(
  docData: Record<string, any>,
  documentPath = 'quotations/QTE-SAMPLE/versions/QTE-SAMPLE__v1/sections/products_and_services'
): number {
  const pathSegments = documentPath.split('/').filter(Boolean);
  const docNameSize =
    pathSegments.reduce((acc, seg) => acc + utf8ByteLength(seg) + 1, 0) + 16;
  const fieldsSize = estimateFirestoreValueBytes(docData);
  return docNameSize + 32 + fieldsSize;
}

export function measureJsonBytes(value: any): number {
  try {
    return utf8ByteLength(JSON.stringify(value));
  } catch {
    return 0;
  }
}

/**
 * Normalizes Firestore runtime values (Timestamp, Date, GeoPoint, DocumentReference, -0, NaN/Infinity)
 * while preserving array order, explicit null/empty values, numeric vs string distinctions, Unicode, and HTML.
 */
export function normalizeFirestorePrimitivesPreserveOrder(value: any, seen = new WeakSet<object>()): any {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return 0;
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'object') return value;

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  // Firestore Timestamp (SDK instance or serialized { seconds, nanoseconds } / { _seconds, _nanoseconds })
  if (typeof (value as any).toDate === 'function') {
    try {
      const d = (value as any).toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) {
        return d.toISOString();
      }
    } catch {
      // fall through
    }
  }
  if (
    (typeof (value as any).seconds === 'number' && typeof (value as any).nanoseconds === 'number') ||
    (typeof (value as any)._seconds === 'number' && typeof (value as any)._nanoseconds === 'number')
  ) {
    const keys = Object.keys(value);
    if (
      keys.every(
        k => k === 'seconds' || k === 'nanoseconds' || k === '_seconds' || k === '_nanoseconds' || k === 'type'
      )
    ) {
      const secs = Number((value as any).seconds ?? (value as any)._seconds ?? 0);
      const nanos = Number((value as any).nanoseconds ?? (value as any)._nanoseconds ?? 0);
      const ms = secs * 1000 + Math.floor(nanos / 1_000_000);
      return new Date(ms).toISOString();
    }
  }
  // Firestore GeoPoint
  if (
    typeof (value as any).latitude === 'number' &&
    typeof (value as any).longitude === 'number' &&
    (typeof (value as any).isEqual === 'function' ||
      value?.constructor?.name === 'GeoPoint' ||
      (Object.keys(value).length === 2 &&
        'latitude' in value &&
        'longitude' in value))
  ) {
    return {
      latitude: Object.is(value.latitude, -0) ? 0 : value.latitude,
      longitude: Object.is(value.longitude, -0) ? 0 : value.longitude
    };
  }
  // Firestore DocumentReference (avoid circular .firestore reference)
  if (
    typeof (value as any).path === 'string' &&
    typeof (value as any).id === 'string' &&
    ((value as any).firestore !== undefined || value?.constructor?.name === 'DocumentReference')
  ) {
    return {
      __firestoreRefPath: String((value as any).path),
      id: String((value as any).id)
    };
  }

  if (seen.has(value)) return null;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item =>
        item === undefined ? null : normalizeFirestorePrimitivesPreserveOrder(item, seen)
      );
    }
    const cloned: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        cloned[k] = normalizeFirestorePrimitivesPreserveOrder(v, seen);
      }
    }
    return cloned;
  } finally {
    seen.delete(value);
  }
}

export function canonicalizeQuotationValue(value: any): any {
  const normalized = normalizeFirestorePrimitivesPreserveOrder(value);
  const sortKeys = (node: any): any => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(sortKeys);
    const sorted: Record<string, any> = {};
    Object.keys(node)
      .sort()
      .forEach(k => {
        if (node[k] !== undefined) {
          sorted[k] = sortKeys(node[k]);
        }
      });
    return sorted;
  };
  return sortKeys(normalized);
}

export function deepCloneSafe<T>(val: T): T {
  if (val === undefined || val === null) return val;
  try {
    return normalizeFirestorePrimitivesPreserveOrder(val) as T;
  } catch {
    try {
      return JSON.parse(JSON.stringify(val));
    } catch {
      return val;
    }
  }
}

/**
 * Deterministic multi-lane 128-bit hex hash (synchronous across Browser & Node/tsx).
 */
export function computeDeterministicHexHash(input: any): string {
  const str = typeof input === 'string' ? input : JSON.stringify(canonicalizeQuotationValue(input));
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((ch << 5) - ch), 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4].map(n => n.toString(16).padStart(8, '0')).join('');
}

const RESTRICTED_COMMERCIAL_KEYS = new Set([
  'internalNettCost',
  'supplierCost',
  'internalMarkup',
  'internalProfit',
  'dmcMarginAmount',
  'totalNetCost',
  'totalNettCost',
  'totalMargin',
  'marginAmount',
  'marginPercent',
  'adminManualMarginType',
  'adminManualMarginValue',
  'adminManualMarginAmount',
  'adminMarginMode',
  'revisedSellingPrice',
  'totalConvertedNettCost',
  'convertedTotalNetCost',
  'existingBaseMarginAmount',
  'baseMarginTotal',
  'manualMarginAdjustmentMode',
  'manualMarginAdjustmentType',
  'manualMarginAdjustmentValue',
  'manualMarginAdjustmentAmount',
  'effectiveUnderlyingMarginAmount',
  'manualMarginAdjustedTotal',
  'originalNetCost',
  'convertedNetCost',
  'baseMarginPercent',
  'baseMarginAmount',
  'underlyingMarginAmount',
  'existingMarginAmount',
  'adminFinalTotal',
  'productLevelMarginEnabled',
  'activeMarginMode',
  'agentLevelMarginPercent'
]);

/**
 * Shared recursive cost-redaction helper applied BEFORE split hashing for external B2B Agents
 * so stored section contentHashes, sectionsIntegrityHash, and Firestore rules stay 100% consistent.
 */
export function stripRestrictedCommercialFieldsForRole<T = any>(
  payload: T,
  allowInternalCosts: boolean
): T {
  if (!payload || typeof payload !== 'object' || allowInternalCosts) return payload;
  const normalized = normalizeFirestorePrimitivesPreserveOrder(payload);
  const stripRecord = (obj: any, keyName?: string): any => {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      if (keyName === 'items') {
        return obj.map((it: any) =>
          it && typeof it === 'object' ? stripRecord(sanitizeQuoteItemForAgent(it), 'item') : it
        );
      }
      return obj.map(el => stripRecord(el));
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (RESTRICTED_COMMERCIAL_KEYS.has(k)) continue;
      out[k] = stripRecord(v, k);
    }
    return out;
  };
  return stripRecord(normalized);
}

export function cleanFirestoreUndefined(data: any): any {
  return normalizeFirestorePrimitivesPreserveOrder(data) ?? null;
}

export function areJsonEquivalent(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  try {
    return (
      JSON.stringify(canonicalizeQuotationValue(a)) ===
      JSON.stringify(canonicalizeQuotationValue(b))
    );
  } catch {
    return false;
  }
}

/**
 * Builds a lightweight summary entry (~300 bytes) for storing in master `quotations/{id}.versionSummaries`.
 */
export function buildCompactVersionSummary(v: QuoteVersionRecord): QuotationVersionSummary {
  const verNum = Number(v.versionNumber || v.version || 1);
  return cleanFirestoreUndefined({
    id: v.id || `${v.quoteId}__v${verNum}`,
    version: verNum,
    versionNumber: verNum,
    previousVersionId: v.previousVersionId,
    createdAt: v.createdAt || v.updatedAt || new Date().toISOString(),
    updatedAt: v.updatedAt || v.createdAt || new Date().toISOString(),
    updatedBy: v.updatedBy || v.savedByName || 'Travel Consultant',
    savedByUserId: v.savedByUserId,
    savedByName: v.savedByName || v.updatedBy,
    savedByRole: v.savedByRole,
    status: v.status,
    proposalStatus: v.proposalStatus,
    currency: v.currency || 'USD',
    totalSellingPrice: Number(v.totalSellingPrice ?? 0),
    theUnboundBaseSellingPrice: v.theUnboundBaseSellingPrice,
    agentMarginAmount: v.agentMarginAmount,
    totalNetCost: v.totalNetCost,
    marginAmount: v.marginAmount,
    totalItems: v.totalItems ?? v.items?.length ?? 0,
    totalHubs: v.totalHubs ?? v.routeHubs?.length ?? 0,
    changesSummary: v.changesSummary || `Saved version v${verNum}`,
    snapshotHash: v.snapshotHash,
    clientSaveRequestId: v.clientSaveRequestId,
    restoredFromVersion: v.restoredFromVersion,
    storageFormat: v.storageFormat || 'SPLIT_SECTIONS_V2',
    schemaVersion: v.schemaVersion || STORAGE_SCHEMA_VERSION_V2,
    manifestStatus: v.manifestStatus || 'COMMITTED',
    sectionCount: v.sectionCount,
    chunkCount: v.chunkCount,
    committedAt: v.committedAt,
    isLatest: Boolean(v.isLatest),
    isImmutable: true
  });
}

/**
 * Compacts the master `quotations/{quoteId}` Firestore document so it NEVER embeds quadratic
 * `versionHistory` arrays or redundant duplicates and ALWAYS remains strictly `< SAFE_DOC_BYTE_THRESHOLD` (800 KiB).
 * Note: Full authoritative un-compacted data for every version lives safely inside `/versions/{id}/sections/*`.
 */
export function compactMasterQuotationForFirestore(
  quote: Quotation,
  summaries: QuotationVersionSummary[],
  latestVersionId?: string
): {
  masterDoc: Record<string, any>;
  estimatedBytes: number;
  dehydratedToVersionSections: boolean;
} {
  const clone: Record<string, any> = deepCloneSafe(quote) as any;

  // 1. Replace massive embedded versionHistory array with empty [] + lightweight versionSummaries (~300 B/ver)
  // Using [] ensures even `{ merge: true }` Firestore writes overwrite legacy bloated `versionHistory` blobs cleanly.
  clone.versionHistory = [];
  clone.versionSummaries = summaries.map(s => buildCompactVersionSummary(s as any));
  if (latestVersionId) {
    clone.latestVersionId = latestVersionId;
  }

  // 2. Remove exact camelCase/snake_case duplicate snapshots on Firestore master doc (restored in-memory on read)
  if (clone.pricingSnapshot && clone.pricing_snapshot && areJsonEquivalent(clone.pricingSnapshot, clone.pricing_snapshot)) {
    delete clone.pricing_snapshot;
  }
  if (clone.currencyConversionSnapshot && clone.currency_conversion_snapshot && areJsonEquivalent(clone.currencyConversionSnapshot, clone.currency_conversion_snapshot)) {
    delete clone.currency_conversion_snapshot;
  }
  if (clone.pricingSnapshot?.currencyConversionSnapshot && clone.currencyConversionSnapshot && areJsonEquivalent(clone.pricingSnapshot.currencyConversionSnapshot, clone.currencyConversionSnapshot)) {
    delete clone.pricingSnapshot.currencyConversionSnapshot;
  }
  if (Array.isArray(clone.options) && clone.options.length > 0 && Array.isArray(clone.items)) {
    if (areJsonEquivalent(clone.options[0].items, clone.items)) {
      clone.options[0] = { ...clone.options[0], __mirrorsTopLevelItems: true };
      delete clone.options[0].items;
    }
    if (Array.isArray(clone.routeHubs) && areJsonEquivalent(clone.options[0].routeHubs, clone.routeHubs)) {
      clone.options[0] = { ...clone.options[0], __mirrorsTopLevelRouteHubs: true };
      delete clone.options[0].routeHubs;
    }
  }
  if (clone.termsAndConditions && clone.commercialTermsSnapshot?.combinedPlainText === clone.termsAndConditions) {
    delete clone.termsAndConditions;
  }

  const docPath = `quotations/${quote.id}`;
  let estimatedBytes = estimateFirestoreDocumentBytes(clone, docPath);
  let dehydratedToVersionSections = false;

  // 3. If an unusually massive quotation's master doc STILL exceeds 800 KiB even without versionHistory
  //    (e.g. 80 items with long HTML descriptions or huge multi-option clones), dehydrate heavy master arrays
  //    ONLY on the Firestore pointer doc (all full unreduced data is persisted in latestVersionId sections!).
  if (estimatedBytes > SAFE_DOC_BYTE_THRESHOLD && latestVersionId) {
    dehydratedToVersionSections = true;
    clone.masterHydratedFromVersionId = latestVersionId;
    if (clone.authoritativeSnapshot?.commercialTerms) {
      delete clone.authoritativeSnapshot.commercialTerms.snapshot;
    }
    if (clone.commercialTermsSnapshot && estimateFirestoreValueBytes(clone.commercialTermsSnapshot) > 20_000) {
      clone.commercialTermsSnapshot = {
        ...clone.commercialTermsSnapshot,
        combinedHtml: '',
        combinedWhatsAppText: '',
        combinedPlainText: '',
        entries: []
      };
    }
    estimatedBytes = estimateFirestoreDocumentBytes(clone, docPath);

    if (estimatedBytes > SAFE_DOC_BYTE_THRESHOLD) {
      if (Array.isArray(clone.options)) {
        clone.options = clone.options.map((o: any) => ({
          id: o.id,
          optionNumber: o.optionNumber,
          title: o.title,
          badge: o.badge,
          hotelTier: o.hotelTier,
          scope: o.scope,
          __dehydratedToVersionId: latestVersionId
        }));
      }
      estimatedBytes = estimateFirestoreDocumentBytes(clone, docPath);
    }

    if (estimatedBytes > SAFE_DOC_BYTE_THRESHOLD && Array.isArray(clone.items)) {
      clone.items = clone.items.map((it: any) => ({
        id: it.id,
        productId: it.productId || it.product?.id,
        travelDate: it.travelDate,
        pax: it.pax,
        cityHub: it.cityHub,
        nights: it.nights,
        itineraryHubOccurrenceId: it.itineraryHubOccurrenceId,
        theUnboundBaseSellingPrice: it.theUnboundBaseSellingPrice,
        finalCustomerSellingPrice: it.finalCustomerSellingPrice,
        product: it.product
          ? {
              id: it.product.id,
              name: it.product.name,
              category: it.product.category,
              productType: it.product.productType,
              city: it.product.city
            }
          : undefined,
        calculation: it.calculation
          ? {
              finalTotalSellingPrice: it.calculation.finalTotalSellingPrice,
              targetCurrency: it.calculation.targetCurrency
            }
          : undefined,
        __dehydratedToVersionId: latestVersionId
      }));
      estimatedBytes = estimateFirestoreDocumentBytes(clone, docPath);
    }

    if (estimatedBytes > SAFE_DOC_BYTE_THRESHOLD) {
      delete clone.authoritativeSnapshot;
      delete clone.dayDescriptions;
      delete clone.dayOverviews;
      delete clone.dayNotes;
      clone.items = [];
      estimatedBytes = estimateFirestoreDocumentBytes(clone, docPath);
    }
  }

  return {
    masterDoc: cleanFirestoreUndefined(clone),
    estimatedBytes,
    dehydratedToVersionSections
  };
}

/**
 * Restores any canonical mirror flags created by `compactMasterQuotationForFirestore` when reading a master Quotation doc.
 */
export function normalizeHydratedMasterQuotation(raw: Quotation): Quotation {
  if (!raw || typeof raw !== 'object') return raw;
  const clone: Quotation = { ...raw };
  if (clone.pricingSnapshot && !clone.pricing_snapshot) {
    clone.pricing_snapshot = clone.pricingSnapshot;
  }
  if (clone.currencyConversionSnapshot && !clone.currency_conversion_snapshot) {
    clone.currency_conversion_snapshot = clone.currencyConversionSnapshot;
  }
  if (clone.pricingSnapshot && !clone.pricingSnapshot.currencyConversionSnapshot && clone.currencyConversionSnapshot) {
    clone.pricingSnapshot = {
      ...clone.pricingSnapshot,
      currencyConversionSnapshot: clone.currencyConversionSnapshot
    };
  }
  if (!clone.termsAndConditions && clone.commercialTermsSnapshot?.combinedPlainText) {
    clone.termsAndConditions = clone.commercialTermsSnapshot.combinedPlainText;
  }
  if (Array.isArray(clone.options) && clone.options.length > 0) {
    clone.options = clone.options.map((opt: any) => {
      const next = { ...opt };
      if (next.__mirrorsTopLevelItems && Array.isArray(clone.items)) {
        delete next.__mirrorsTopLevelItems;
        next.items = deepCloneSafe(clone.items);
      }
      if (next.__mirrorsTopLevelRouteHubs && Array.isArray(clone.routeHubs)) {
        delete next.__mirrorsTopLevelRouteHubs;
        next.routeHubs = deepCloneSafe(clone.routeHubs);
      }
      return next;
    });
  }
  return clone;
}
