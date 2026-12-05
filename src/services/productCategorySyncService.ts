import type { Booking, BookingItem, Hotel, Product } from '../types';
import {
  AUTHORITATIVE_PRODUCT_CATEGORIES,
  CATEGORY_ENUM_TO_DISPLAY,
  DISPLAY_TO_CATEGORY_ENUM,
  PRODUCT_CMS_CATEGORIES,
  type ProductCategoryEnum
} from './configuratorCore';
import {
  type CanonicalCategoryId,
  normalizeRawCategoryToCanonicalId
} from './supplierAllocationEngine';

/**
 * AUTHORITATIVE PRODUCT CATEGORY SYNCHRONISATION ENGINE
 * ----------------------------------------------------------------------------
 * Single Source of Truth: Admin CMS -> Product Management -> Product Category
 * (backed by `PRODUCT_CMS_CATEGORIES` / `AUTHORITATIVE_PRODUCT_CATEGORIES` in
 * `configuratorCore.ts` and live `Product` / `Hotel` master records).
 *
 * Strict invariants:
 * 1. NEVER infer a category from productName, title, description, or narrative.
 * 2. NEVER substitute an authoritative Product Management category with a
 *    generic/alternative label (e.g., never rewrite "Private Tours" -> "Tour",
 *    "Tickets" -> "Activity", "Transfers" -> "Transport",
 *    "Rail / Shinkansen" -> "Train", "Guides" -> "Tour",
 *    "Visa & Ancillary Services" -> "Other").
 * 3. NEVER silently guess a fallback category when category data is missing or
 *    orphaned; explicitly flag `categoryReviewRequired = true` for Admin review.
 * 4. Preserve saved category snapshots on confirmed/committed historical
 *    bookings while detecting live Product Management drift for Admin review.
 */

export const MISSING_PRODUCT_CATEGORY_LABEL = 'Category Missing (Review Required)';

export interface AuthoritativeCategoryDefinition {
  id: ProductCategoryEnum;
  label: string;
  canonicalId: CanonicalCategoryId;
  order: number;
}

/**
 * Exact ordered list of Product Management & Hotel Management categories.
 * Derived directly from `PRODUCT_CMS_CATEGORIES` + `AUTHORITATIVE_PRODUCT_CATEGORIES`.
 */
export const AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS: readonly AuthoritativeCategoryDefinition[] = [
  { id: 'PRIVATE_TOURS', label: 'Private Tours', canonicalId: 'TOUR', order: 1 },
  { id: 'GROUP_TOURS', label: 'Group Tours', canonicalId: 'TOUR', order: 2 },
  { id: 'TRANSFERS', label: 'Transfers', canonicalId: 'TRANSFER', order: 3 },
  { id: 'TICKETS', label: 'Tickets', canonicalId: 'ACTIVITY', order: 4 },
  { id: 'PRIVATE_YACHT', label: 'Private Yacht', canonicalId: 'YACHT', order: 5 },
  { id: 'FERRIES', label: 'Ferries', canonicalId: 'FERRY', order: 6 },
  { id: 'GUIDES', label: 'Guides', canonicalId: 'GUIDE', order: 7 },
  { id: 'HOTELS', label: 'Hotels', canonicalId: 'HOTEL', order: 8 },
  { id: 'VISA_ANCILLARY', label: 'Visa & Ancillary Services', canonicalId: 'VISA', order: 9 },
  { id: 'RAIL', label: 'Rail / Shinkansen', canonicalId: 'RAIL', order: 10 },
  { id: 'RESTAURANT', label: 'Lunch / Dinner Restaurant', canonicalId: 'RESTAURANT', order: 11 }
] as const;

const AUTHORITATIVE_LOWER_TO_EXACT = new Map<string, string>();
for (const cat of AUTHORITATIVE_PRODUCT_CATEGORIES) {
  AUTHORITATIVE_LOWER_TO_EXACT.set(cat.toLowerCase(), cat);
}
for (const cat of PRODUCT_CMS_CATEGORIES) {
  AUTHORITATIVE_LOWER_TO_EXACT.set(cat.toLowerCase(), cat);
}

/**
 * Checks whether a category label is an exact authoritative Product Management
 * or Hotel Management category (case-insensitive exact string match only —
 * zero fuzzy inference).
 */
export function isExactAuthoritativeCategoryLabel(raw?: string | null): boolean {
  const clean = String(raw || '').trim();
  if (!clean) return false;
  return AUTHORITATIVE_LOWER_TO_EXACT.has(clean.toLowerCase());
}

/**
 * Returns the exact canonical casing of an authoritative Product Management
 * category label ONLY if it already matches an authoritative Product Management
 * label (never guesses or substitutes unrelated labels).
 */
export function matchExactAuthoritativeCategoryLabel(raw?: string | null): string | null {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  return AUTHORITATIVE_LOWER_TO_EXACT.get(clean.toLowerCase()) || null;
}

/**
 * Resolves exact `ProductCategoryEnum` strictly from an authoritative category
 * label or enum code. Returns `undefined` when unrecognised — never guesses.
 */
export function resolveStrictProductCategoryEnum(raw?: string | null): ProductCategoryEnum | undefined {
  const clean = String(raw || '').trim();
  if (!clean) return undefined;

  const upper = clean.toUpperCase() as ProductCategoryEnum;
  if (upper in CATEGORY_ENUM_TO_DISPLAY) {
    return upper;
  }

  const exactLabel = matchExactAuthoritativeCategoryLabel(clean);
  if (exactLabel && exactLabel in DISPLAY_TO_CATEGORY_ENUM) {
    return DISPLAY_TO_CATEGORY_ENUM[exactLabel as keyof typeof DISPLAY_TO_CATEGORY_ENUM];
  }

  return undefined;
}

export interface StrictResolvedProductCategory {
  /** Authoritative ProductCategoryEnum ID if valid; undefined if missing/unrecognised */
  productCategoryId?: ProductCategoryEnum;
  /** Exact authoritative Product Management category label (never substituted) */
  productCategoryLabel: string;
  /** Legacy-compatible canonical operational bucket (for supplier eligibility & existing tests) */
  canonicalCategoryId: CanonicalCategoryId;
  /** Source of truth that supplied this category */
  source: 'HOTEL_MANAGEMENT' | 'PRODUCT_MANAGEMENT' | 'SERVICE_ITEM_SNAPSHOT' | 'MISSING_REVIEW_REQUIRED';
  /** True if this record has a missing, unrecognised, or orphaned category requiring Admin review */
  categoryReviewRequired: boolean;
  /** Human-readable explanation when review is required */
  categoryReviewReason?: string;
  /** True when a locked confirmed booking snapshot differs from the live Product Management category */
  categoryDriftDetected: boolean;
  /** Live category currently configured on the master Product record (when drift is detected) */
  liveProductCategory?: string;
  /** True when item references a productId that no longer exists in Product Management */
  productMissingFromCatalog: boolean;
}

export interface StrictResolveCategoryOptions {
  bookingStatus?: string;
  respectConfirmedSnapshot?: boolean;
}

function isRealCatalogProductId(productId?: string | null): boolean {
  const id = String(productId || '').trim();
  if (!id) return false;
  const lower = id.toLowerCase();
  return (
    !lower.startsWith('prod-custom') &&
    !lower.startsWith('manual') &&
    !lower.startsWith('custom-') &&
    lower !== 'custom'
  );
}

/**
 * Authoritative, zero-inference Product Category resolver for Service Items,
 * Quotation Items, Supplier Allocations, Booking Details, Vouchers, and
 * Operational Horizon Scheduled Items.
 */
export function resolveStrictProductCategory(
  item: Partial<BookingItem> & Record<string, any>,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null,
  options?: StrictResolveCategoryOptions
): StrictResolvedProductCategory {
  // 1. Hotel Management (dedicated architecture)
  if (
    hotelRecord ||
    item.hotelId ||
    item.isHotel ||
    item.isManualHotel ||
    item.manualHotelDetails ||
    item.serviceHotelDetails
  ) {
    const hotelLabel = String(hotelRecord?.category || '').trim() || 'Hotels';
    return {
      productCategoryId: 'HOTELS',
      productCategoryLabel: hotelLabel,
      canonicalCategoryId: 'HOTEL',
      source: 'HOTEL_MANAGEMENT',
      categoryReviewRequired: false,
      categoryDriftDetected: false,
      productMissingFromCatalog: false
    };
  }

  const bookingStatusUpper = String(options?.bookingStatus || '').toUpperCase();
  const isCommittedBooking =
    bookingStatusUpper === 'CONFIRMED' ||
    bookingStatusUpper === 'COMPLETED' ||
    bookingStatusUpper === 'IN_PROGRESS';

  const rawStoredLabel = String(
    item.sourceCategoryLabel || item.category || ''
  ).trim();
  const exactStoredLabel = matchExactAuthoritativeCategoryLabel(rawStoredLabel);

  const liveProductCat = String(productRecord?.category || '').trim();
  const hasLockedAuthoritativeSnapshot = Boolean(
    item.categorySnapshotLocked && exactStoredLabel
  );

  // 2. Historical confirmed/committed booking with locked authoritative snapshot:
  // preserve the exact saved Product Management category snapshot while surfacing
  // live Product Management drift for Admin review.
  if (
    hasLockedAuthoritativeSnapshot &&
    exactStoredLabel &&
    (options?.respectConfirmedSnapshot !== false || isCommittedBooking)
  ) {
    const drift = Boolean(
      liveProductCat && liveProductCat.toLowerCase() !== exactStoredLabel.toLowerCase()
    );
    const snapEnum =
      resolveStrictProductCategoryEnum(item.productCategoryEnum) ||
      resolveStrictProductCategoryEnum(exactStoredLabel);

    return {
      productCategoryId: snapEnum,
      productCategoryLabel: exactStoredLabel,
      canonicalCategoryId: normalizeRawCategoryToCanonicalId(exactStoredLabel),
      source: 'SERVICE_ITEM_SNAPSHOT',
      categoryReviewRequired: false,
      categoryDriftDetected: drift,
      ...(drift ? { liveProductCategory: liveProductCat } : {}),
      productMissingFromCatalog: Boolean(isRealCatalogProductId(item.productId) && !productRecord)
    };
  }

  // 3. Authoritative live Product Management record (Single Source of Truth)
  if (productRecord && liveProductCat.length > 0) {
    const liveEnum = resolveStrictProductCategoryEnum(liveProductCat);
    return {
      productCategoryId: liveEnum,
      productCategoryLabel: liveProductCat,
      canonicalCategoryId: normalizeRawCategoryToCanonicalId(liveProductCat),
      source: 'PRODUCT_MANAGEMENT',
      categoryReviewRequired: false,
      categoryDriftDetected: false,
      productMissingFromCatalog: false
    };
  }

  // 4. Product record exists in Product Management, but its category field is blank
  if (productRecord && liveProductCat.length === 0) {
    return {
      productCategoryId: undefined,
      productCategoryLabel: MISSING_PRODUCT_CATEGORY_LABEL,
      canonicalCategoryId: 'OTHER',
      source: 'MISSING_REVIEW_REQUIRED',
      categoryReviewRequired: true,
      categoryReviewReason: `Product "${productRecord.name || productRecord.id}" has no Product Category configured in Product Management.`,
      categoryDriftDetected: false,
      productMissingFromCatalog: false
    };
  }

  // 5. No live product record found — check if item carries an exact authoritative
  // Product Management snapshot label (e.g., manual service item created with an
  // authoritative category, or archived/deleted product with intact snapshot).
  const missingProduct = isRealCatalogProductId(item.productId);
  if (exactStoredLabel) {
    const snapEnum =
      resolveStrictProductCategoryEnum(item.productCategoryEnum) ||
      resolveStrictProductCategoryEnum(exactStoredLabel);
    return {
      productCategoryId: snapEnum,
      productCategoryLabel: exactStoredLabel,
      canonicalCategoryId: normalizeRawCategoryToCanonicalId(exactStoredLabel),
      source: 'SERVICE_ITEM_SNAPSHOT',
      categoryReviewRequired: false,
      categoryDriftDetected: false,
      productMissingFromCatalog: missingProduct
    };
  }

  // 6. Stored enum without label (e.g. legacy item with productCategoryEnum set)
  const storedEnum = resolveStrictProductCategoryEnum(item.productCategoryEnum);
  if (storedEnum && storedEnum in CATEGORY_ENUM_TO_DISPLAY) {
    const labelFromEnum = CATEGORY_ENUM_TO_DISPLAY[storedEnum];
    return {
      productCategoryId: storedEnum,
      productCategoryLabel: labelFromEnum,
      canonicalCategoryId: normalizeRawCategoryToCanonicalId(labelFromEnum),
      source: 'SERVICE_ITEM_SNAPSHOT',
      categoryReviewRequired: false,
      categoryDriftDetected: false,
      productMissingFromCatalog: missingProduct
    };
  }

  // 7. Missing / non-authoritative / orphaned category — NEVER guess or infer
  // from productName or description. Explicitly flag for Admin review.
  const reviewReason = missingProduct
    ? `Linked product (${item.productId}) is missing from Product Management and stored category "${rawStoredLabel || 'empty'}" is not a recognised Product Management category.`
    : rawStoredLabel
    ? `Stored category "${rawStoredLabel}" does not match any authoritative Product Management category.`
    : 'Service item has no Product Category configured.';

  return {
    productCategoryId: undefined,
    productCategoryLabel: MISSING_PRODUCT_CATEGORY_LABEL,
    canonicalCategoryId: 'OTHER',
    source: 'MISSING_REVIEW_REQUIRED',
    categoryReviewRequired: true,
    categoryReviewReason: reviewReason,
    categoryDriftDetected: false,
    productMissingFromCatalog: missingProduct
  };
}

export interface AuthoritativeCategoryFilterOption {
  value: string; // Exact Product Management category label
  label: string; // Exact Product Management category label
  categoryId?: ProductCategoryEnum;
  count: number;
}

/**
 * Returns all authoritative Product Management category options in display
 * order (plus any extra live categories configured on Products in Firestore).
 */
export function getAuthoritativeProductManagementCategories(
  products: Product[] = []
): Array<{ value: string; label: string; categoryId?: ProductCategoryEnum }> {
  const seen = new Set<string>();
  const list: Array<{ value: string; label: string; categoryId?: ProductCategoryEnum }> = [];

  const pushUnique = (label: string) => {
    const clean = label.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({
      value: clean,
      label: clean,
      categoryId: resolveStrictProductCategoryEnum(clean)
    });
  };

  // Start with the authoritative Product Management CMS list + Hotels + Visa + Ferries/Rail labels
  for (const def of AUTHORITATIVE_BOOKING_CATEGORY_DEFINITIONS) {
    pushUnique(def.label);
  }
  for (const cmsCat of PRODUCT_CMS_CATEGORIES) {
    pushUnique(cmsCat);
  }
  // Include any additional live category labels configured in Product Management
  for (const p of products) {
    if (p?.category && p.category.trim()) {
      pushUnique(p.category.trim());
    }
  }

  return list;
}

/**
 * Builds authoritative Product Category filter options with item counts,
 * strictly using exact Product Management category labels.
 */
export function buildAuthoritativeProductCategoryFilterOptions(
  items: Array<Partial<BookingItem> & { bookingStatus?: string }>,
  productMap: Map<string, Product>,
  hotelMap: Map<string, Hotel>,
  allProducts: Product[] = []
): AuthoritativeCategoryFilterOption[] {
  const baseCategories = getAuthoritativeProductManagementCategories(
    allProducts.length > 0 ? allProducts : Array.from(productMap.values())
  );

  const counts = new Map<string, number>();
  baseCategories.forEach(c => counts.set(c.value.toLowerCase(), 0));
  let reviewCount = 0;

  for (const item of items) {
    const prod = item.productId ? productMap.get(item.productId) || null : null;
    const hotel = (item.hotelId || item.productId)
      ? hotelMap.get(item.hotelId || item.productId || '') || null
      : null;
    const resolved = resolveStrictProductCategory(item, prod, hotel, {
      bookingStatus: item.bookingStatus
    });
    if (resolved.categoryReviewRequired) {
      reviewCount += 1;
      continue;
    }
    const key = resolved.productCategoryLabel.toLowerCase();
    if (!counts.has(key)) {
      baseCategories.push({
        value: resolved.productCategoryLabel,
        label: resolved.productCategoryLabel,
        categoryId: resolved.productCategoryId
      });
      counts.set(key, 0);
    }
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const options: AuthoritativeCategoryFilterOption[] = baseCategories.map(c => ({
    value: c.value,
    label: c.label,
    categoryId: c.categoryId,
    count: counts.get(c.value.toLowerCase()) || 0
  }));

  if (reviewCount > 0) {
    options.push({
      value: '__REVIEW_REQUIRED__',
      label: MISSING_PRODUCT_CATEGORY_LABEL,
      count: reviewCount
    });
  }

  return options;
}

/**
 * Exact Product Management category filter matcher.
 * Never conflates "Private Tours" with "Group Tours", or "Tickets" with "Tours".
 */
export function matchesAuthoritativeCategoryFilter(
  resolved: Pick<StrictResolvedProductCategory, 'productCategoryLabel' | 'productCategoryId' | 'categoryReviewRequired'>,
  selectedFilter: string
): boolean {
  const cleanFilter = String(selectedFilter || '').trim();
  if (!cleanFilter || cleanFilter === 'ALL') return true;
  if (cleanFilter === '__REVIEW_REQUIRED__') {
    return resolved.categoryReviewRequired;
  }
  if (resolved.productCategoryLabel.toLowerCase() === cleanFilter.toLowerCase()) {
    return true;
  }
  // Support exact enum match when caller filters by ProductCategoryEnum (e.g. 'FERRIES' matches 'Ferry' & 'Ferries', 'RAIL' matches 'Rail' & 'Rail / Shinkansen')
  const filterEnum = resolveStrictProductCategoryEnum(cleanFilter);
  if (
    filterEnum &&
    resolved.productCategoryId &&
    filterEnum === resolved.productCategoryId &&
    (filterEnum === 'FERRIES' || filterEnum === 'RAIL' || filterEnum === 'SHINKANSEN')
  ) {
    return true;
  }
  return false;
}

// ============================================================================
// NON-DESTRUCTIVE CATEGORY AUDIT & RECONCILIATION WORKFLOW
// ============================================================================

export type CategoryAuditIssueType =
  | 'UNAMBIGUOUS_PRODUCT_MISMATCH'
  | 'HISTORICAL_DRIFT_REVIEW'
  | 'MISSING_PRODUCT_REVIEW'
  | 'MISSING_CATEGORY_REVIEW';

export interface CategoryAuditFinding {
  bookingId: string;
  bookingReference: string;
  bookingStatus: string;
  serviceItemId: string;
  productId?: string;
  productName: string;
  currentStoredCategory: string;
  authoritativeProductCategory?: string;
  issueType: CategoryAuditIssueType;
  autoFixable: boolean;
  appliedFix: boolean;
  reason: string;
}

export interface CategoryReconciliationReport {
  auditedAt: string;
  dryRun: boolean;
  totalBookingsAudited: number;
  totalServiceItemsAudited: number;
  alignedCount: number;
  fixedCount: number;
  flaggedForAdminReviewCount: number;
  historicalDriftCount: number;
  findings: CategoryAuditFinding[];
  updatedBookings: Booking[];
}

/**
 * Audits all Booking Service Items against authoritative Product Management &
 * Hotel Management master records.
 *
 * - Fixes ONLY unambiguous product-backed mismatches (where `productId` maps to
 *   an existing Product Management record with a valid category and the booking
 *   item either is not locked to a valid historical Product Management category
 *   or holds a legacy substituted/missing label).
 * - NEVER guesses categories for deleted products, missing product records, or
 *   ambiguous/unrecognised manual entries — flags them for Admin review.
 * - Idempotent & non-destructive: preserves `serviceItemId`, `productId`,
 *   itinerary sequence, dates, pricing, supplier allocations, and tickets.
 */
export function auditAndReconcileBookingProductCategories(
  bookings: Booking[],
  products: Product[],
  hotels: Hotel[],
  options?: { applyFixes?: boolean; auditedAt?: string }
): CategoryReconciliationReport {
  const applyFixes = Boolean(options?.applyFixes);
  const auditedAt = options?.auditedAt || new Date().toISOString();

  const productMap = new Map<string, Product>();
  products.forEach(p => {
    if (p?.id) productMap.set(p.id, p);
  });

  const hotelMap = new Map<string, Hotel>();
  hotels.forEach(h => {
    if (h?.id) hotelMap.set(h.id, h);
  });

  let totalServiceItemsAudited = 0;
  let alignedCount = 0;
  let fixedCount = 0;
  let flaggedForAdminReviewCount = 0;
  let historicalDriftCount = 0;
  const findings: CategoryAuditFinding[] = [];
  const updatedBookings: Booking[] = [];

  for (const booking of bookings) {
    if (!booking || booking.isDeleted) continue;
    const items = booking.items || [];
    let bookingModified = false;
    const nextItems: BookingItem[] = items.map(item => {
      totalServiceItemsAudited += 1;

      const prod = item.productId ? productMap.get(item.productId) || null : null;
      const hotel = (item.hotelId || item.productId)
        ? hotelMap.get(item.hotelId || item.productId || '') || null
        : null;

      const currentStored = String(item.sourceCategoryLabel || item.category || '').trim();
      const currentIsAuthoritative = isExactAuthoritativeCategoryLabel(currentStored);

      const resolved = resolveStrictProductCategory(item, prod, hotel, {
        bookingStatus: booking.status,
        respectConfirmedSnapshot: true
      });

      // Case 1: Hotel Management record — verify exact hotel category alignment
      if (resolved.source === 'HOTEL_MANAGEMENT') {
        const expectedHotelLabel = resolved.productCategoryLabel;
        if (currentStored.toLowerCase() !== expectedHotelLabel.toLowerCase()) {
          const finding: CategoryAuditFinding = {
            bookingId: booking.id,
            bookingReference: booking.bookingReference,
            bookingStatus: booking.status,
            serviceItemId: item.id,
            productId: item.hotelId || item.productId,
            productName: item.productName,
            currentStoredCategory: currentStored || '(empty)',
            authoritativeProductCategory: expectedHotelLabel,
            issueType: 'UNAMBIGUOUS_PRODUCT_MISMATCH',
            autoFixable: true,
            appliedFix: applyFixes,
            reason: `Hotel Management item stored "${currentStored || 'empty'}" instead of authoritative "${expectedHotelLabel}".`
          };
          findings.push(finding);
          if (applyFixes) {
            fixedCount += 1;
            bookingModified = true;
            return {
              ...item,
              category: expectedHotelLabel,
              sourceCategoryLabel: expectedHotelLabel,
              categoryId: 'HOTEL',
              productCategoryEnum: 'HOTELS'
            };
          }
          return item;
        }
        alignedCount += 1;
        return item;
      }

      // Case 2: Historical drift on a locked confirmed booking (preserve snapshot, flag for review)
      if (resolved.categoryDriftDetected && resolved.liveProductCategory) {
        historicalDriftCount += 1;
        flaggedForAdminReviewCount += 1;
        findings.push({
          bookingId: booking.id,
          bookingReference: booking.bookingReference,
          bookingStatus: booking.status,
          serviceItemId: item.id,
          productId: item.productId,
          productName: item.productName,
          currentStoredCategory: resolved.productCategoryLabel,
          authoritativeProductCategory: resolved.liveProductCategory,
          issueType: 'HISTORICAL_DRIFT_REVIEW',
          autoFixable: false,
          appliedFix: false,
          reason: `Confirmed booking preserves historical category snapshot "${resolved.productCategoryLabel}", while live Product Management is now "${resolved.liveProductCategory}". Review required before changing historical records.`
        });
        return item;
      }

      // Case 3: Missing / unrecognised / orphaned category -> flag for Admin review (NEVER guess)
      if (resolved.categoryReviewRequired) {
        flaggedForAdminReviewCount += 1;
        findings.push({
          bookingId: booking.id,
          bookingReference: booking.bookingReference,
          bookingStatus: booking.status,
          serviceItemId: item.id,
          productId: item.productId,
          productName: item.productName,
          currentStoredCategory: currentStored || '(empty)',
          issueType: resolved.productMissingFromCatalog
            ? 'MISSING_PRODUCT_REVIEW'
            : 'MISSING_CATEGORY_REVIEW',
          autoFixable: false,
          appliedFix: false,
          reason: resolved.categoryReviewReason || 'Category requires manual Admin review.'
        });
        return item;
      }

      // Case 4: Unambiguous live Product Management mismatch (stored label differs or is non-authoritative)
      const liveCat = prod?.category?.trim();
      if (
        liveCat &&
        (currentStored.toLowerCase() !== liveCat.toLowerCase() || !currentIsAuthoritative)
      ) {
        const expectedEnum = resolveStrictProductCategoryEnum(liveCat);
        const expectedCanonical = normalizeRawCategoryToCanonicalId(liveCat);
        findings.push({
          bookingId: booking.id,
          bookingReference: booking.bookingReference,
          bookingStatus: booking.status,
          serviceItemId: item.id,
          productId: item.productId,
          productName: item.productName,
          currentStoredCategory: currentStored || '(empty)',
          authoritativeProductCategory: liveCat,
          issueType: 'UNAMBIGUOUS_PRODUCT_MISMATCH',
          autoFixable: true,
          appliedFix: applyFixes,
          reason: `Service item stored "${currentStored || 'empty'}" instead of authoritative Product Management category "${liveCat}" for product ${prod.id}.`
        });

        if (applyFixes) {
          fixedCount += 1;
          bookingModified = true;
          return {
            ...item,
            category: liveCat,
            sourceCategoryLabel: liveCat,
            categoryId: expectedCanonical,
            ...(expectedEnum ? { productCategoryEnum: expectedEnum } : {}),
            categorySnapshotLocked: true
          };
        }
        return item;
      }

      alignedCount += 1;
      return item;
    });

    if (bookingModified) {
      updatedBookings.push({
        ...booking,
        items: nextItems,
        updatedAt: auditedAt
      });
    }
  }

  return {
    auditedAt,
    dryRun: !applyFixes,
    totalBookingsAudited: bookings.filter(b => b && !b.isDeleted).length,
    totalServiceItemsAudited,
    alignedCount,
    fixedCount,
    flaggedForAdminReviewCount,
    historicalDriftCount,
    findings,
    updatedBookings
  };
}
