import {
  Booking,
  BookingItem,
  ConsolidatedAllocationItemDistribution,
  ConsolidatedPriceAllocationMethod,
  CurrencyCode,
  Hotel,
  ItineraryDayMetadata,
  OrderFxSnapshot,
  Product,
  ServiceItemFxConversionSnapshot,
  Supplier,
  SupplierAllocationRecord,
  SupplierAllocationStatus,
  SupplierCategory
} from '../types';
import { currencyEngine } from './currencyEngine';
import { currencyConversionService } from './currencyConversionService';
import {
  DISPLAY_TO_CATEGORY_ENUM,
  ProductCategoryEnum
} from './configuratorRegistry';

// ============================================================================
// DECIMAL-SAFE CURRENCY ARITHMETIC & MARGIN ENGINE
// ============================================================================

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function roundCurrencyForCode(value: number, currency: CurrencyCode | string = 'USD'): number {
  if (!Number.isFinite(value)) return 0;
  const cur = String(currency || 'USD').toUpperCase();
  const zeroDec = ['JPY', 'THB', 'IDR', 'KRW', 'VND'].includes(cur);
  const factor = zeroDec ? 1 : 100;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function getCurrencyPrecision(currency: CurrencyCode | string = 'USD'): number {
  const cur = String(currency || 'USD').toUpperCase();
  return ['JPY', 'THB', 'IDR', 'KRW', 'VND'].includes(cur) ? 0 : 2;
}

export function toCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

// ============================================================================
// AUTHORITATIVE CENTRAL FX CONVERSION ADAPTER (NO DUPLICATE FX ENGINE)
// ============================================================================

export interface ServiceFxConversionResult {
  valid: boolean;
  error?: string;
  originalAmount: number;
  sourceCurrency: CurrencyCode;
  targetCurrency: CurrencyCode;
  convertedAmount: number;
  appliedFxRate: number;
  fxRateTimestamp: string;
  fxSource: string;
  roundingPrecision: number;
  snapshot?: ServiceItemFxConversionSnapshot;
}

/**
 * Converts a monetary amount strictly through the existing central FX engine
 * (`currencyEngine` / `currencyConversionService`).
 * - Same-currency identity returns the exact original amount with rate = 1 and zero drift.
 * - Different currencies strictly require an active, positive, approved FX rate.
 * - Missing or paused FX pairs fail cleanly with diagnostic logging and NEVER default to rate = 1.
 */
export function convertServiceAmountWithCentralFx(
  amount: number,
  sourceCurrency: CurrencyCode,
  targetCurrency: CurrencyCode,
  options?: {
    snapshotRateOverride?: number;
    pricingSnapshotId?: string;
    contextLabel?: string;
  }
): ServiceFxConversionResult {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const from = (sourceCurrency || 'USD') as CurrencyCode;
  const to = (targetCurrency || from) as CurrencyCode;
  const precision = getCurrencyPrecision(to);
  const now = new Date().toISOString();

  if (from === to) {
    const exact = roundCurrencyForCode(safeAmount, to);
    const snapshot: ServiceItemFxConversionSnapshot = {
      sourceAmount: exact,
      sourceCurrency: from,
      targetCurrency: to,
      appliedFxRate: 1,
      fxRateTimestamp: now,
      fxSource: 'IDENTITY',
      convertedAmount: exact,
      roundingPrecision: precision,
      ...(options?.pricingSnapshotId ? { pricingSnapshotId: options.pricingSnapshotId } : {})
    };
    return {
      valid: true,
      originalAmount: exact,
      sourceCurrency: from,
      targetCurrency: to,
      convertedAmount: exact,
      appliedFxRate: 1,
      fxRateTimestamp: now,
      fxSource: 'IDENTITY',
      roundingPrecision: precision,
      snapshot
    };
  }

  // If caller supplies an explicit approved snapshot rate override (e.g. authorizedFxRates)
  if (
    typeof options?.snapshotRateOverride === 'number' &&
    Number.isFinite(options.snapshotRateOverride) &&
    options.snapshotRateOverride > 0
  ) {
    const conv = currencyEngine.convertWithMetadata(safeAmount, from, to, options.snapshotRateOverride);
    const convertedAmount = roundCurrencyForCode(conv.convertedAmount, to);
    const snapshot: ServiceItemFxConversionSnapshot = {
      sourceAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      appliedFxRate: conv.exchangeRate,
      fxRateTimestamp: conv.conversionTimestamp || now,
      fxSource: conv.fxSource || 'AUTHORIZED_SNAPSHOT',
      convertedAmount,
      roundingPrecision: precision,
      ...(options?.pricingSnapshotId ? { pricingSnapshotId: options.pricingSnapshotId } : {})
    };
    return {
      valid: true,
      originalAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      convertedAmount,
      appliedFxRate: conv.exchangeRate,
      fxRateTimestamp: snapshot.fxRateTimestamp,
      fxSource: snapshot.fxSource,
      roundingPrecision: precision,
      snapshot
    };
  }

  // Strictly validate active pair in central FX engine (never silently default to 1)
  const validation = currencyEngine.validateConversion(from, to);
  if (!validation.isValid) {
    const errMsg =
      validation.error ||
      `Approved FX rate unavailable for ${from} -> ${to}. Update Exchange Rates in Admin CMS before converting.`;
    currencyConversionService.logDiagnostic({
      configurator: options?.contextLabel || 'SERVICE_ITEMS_SUPPLIER_ALLOCATION',
      sourceCurrency: from,
      targetCurrency: to,
      requestedPair: `${from}_${to}`,
      rateLookupStatus: 'UNAVAILABLE',
      cacheStatus: 'MISSING',
      errorDetails: `${options?.contextLabel ? `[${options.contextLabel}] ` : ''}${errMsg}`
    });
    return {
      valid: false,
      error: errMsg,
      originalAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      convertedAmount: NaN,
      appliedFxRate: NaN,
      fxRateTimestamp: now,
      fxSource: 'UNAVAILABLE',
      roundingPrecision: precision
    };
  }

  try {
    const conv = currencyEngine.convertWithMetadata(safeAmount, from, to);
    if (!conv.isValid || !Number.isFinite(conv.exchangeRate) || conv.exchangeRate <= 0 || !Number.isFinite(conv.convertedAmount)) {
      throw new Error(conv.error || `Invalid FX conversion result for ${from} -> ${to}`);
    }
    const convertedAmount = roundCurrencyForCode(conv.convertedAmount, to);
    const snapshot: ServiceItemFxConversionSnapshot = {
      sourceAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      appliedFxRate: conv.exchangeRate,
      fxRateTimestamp: conv.conversionTimestamp || now,
      fxSource: conv.fxSource || 'CENTRAL_FX_ENGINE',
      convertedAmount,
      roundingPrecision: precision,
      ...(options?.pricingSnapshotId ? { pricingSnapshotId: options.pricingSnapshotId } : {})
    };
    return {
      valid: true,
      originalAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      convertedAmount,
      appliedFxRate: conv.exchangeRate,
      fxRateTimestamp: snapshot.fxRateTimestamp,
      fxSource: snapshot.fxSource,
      roundingPrecision: precision,
      snapshot
    };
  } catch (err: any) {
    const errMsg =
      err?.message ||
      `FX conversion failed for ${from} -> ${to}. Cannot display converted price without an approved FX rate.`;
    currencyConversionService.logDiagnostic({
      configurator: options?.contextLabel || 'SERVICE_ITEMS_SUPPLIER_ALLOCATION',
      sourceCurrency: from,
      targetCurrency: to,
      requestedPair: `${from}_${to}`,
      rateLookupStatus: 'UNAVAILABLE',
      cacheStatus: 'MISSING',
      errorDetails: `${options?.contextLabel ? `[${options.contextLabel}] ` : ''}${errMsg}`
    });
    return {
      valid: false,
      error: errMsg,
      originalAmount: roundCurrencyForCode(safeAmount, from),
      sourceCurrency: from,
      targetCurrency: to,
      convertedAmount: NaN,
      appliedFxRate: NaN,
      fxRateTimestamp: now,
      fxSource: 'ERROR',
      roundingPrecision: precision
    };
  }
}

// ============================================================================
// AUTHORITATIVE DAY-WISE QUOTATION SEQUENCE ORDERING (NEVER ALPHABETICAL / CLICK)
// ============================================================================

export interface DayWiseSequenceableItem {
  daySequence?: number;
  dayNumber?: number;
  dayItemSequence?: number;
  itemSequence?: number;
  quotationSequence?: number;
  itineraryDayId?: string;
  dayId?: string;
  serviceDate?: string;
  travelDate?: string;
  hub?: string;
  city?: string;
  destination?: string;
  destinationName?: string;
  dayTheme?: string;
  sequenceReviewRequired?: boolean;
}

/**
 * Extracts the authoritative 1-based within-day sequence from a service/order item.
 * Reads dedicated `itemSequence` first (synchronized with `dayItemSequence`).
 */
export function resolveAuthoritativeItemSequence(
  item: DayWiseSequenceableItem | null | undefined
): number | null {
  if (!item) return null;
  if (typeof item.itemSequence === 'number' && Number.isFinite(item.itemSequence) && item.itemSequence >= 1) {
    return Math.floor(item.itemSequence);
  }
  if (typeof item.dayItemSequence === 'number' && Number.isFinite(item.dayItemSequence) && item.dayItemSequence >= 1) {
    return Math.floor(item.dayItemSequence);
  }
  return null;
}

/**
 * Extracts the authoritative 1-based itinerary day order from a service/order item.
 * Returns null if the item has no reliable day association (never guesses Day 1).
 */
export function resolveAuthoritativeDayOrder(item: DayWiseSequenceableItem | null | undefined): number | null {
  if (!item) return null;
  if (typeof item.daySequence === 'number' && Number.isFinite(item.daySequence) && item.daySequence >= 1) {
    return Math.floor(item.daySequence);
  }
  if (typeof item.dayNumber === 'number' && Number.isFinite(item.dayNumber) && item.dayNumber >= 1) {
    return Math.floor(item.dayNumber);
  }
  const rawDayId = item.itineraryDayId || item.dayId;
  if (typeof rawDayId === 'string') {
    const match = rawDayId.trim().match(/^day[-_\s]?(\d+)$/i);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
    }
  }
  return null;
}

/**
 * Deterministically orders Service Items / Order Items strictly by their authoritative
 * itinerary arrangement:
 *   1. Itinerary day sequence (`daySequence` / `dayNumber`: Day 1 → Day 2 → Day 3 ...; unassigned last)
 *   2. Within each day, saved item sequence (`itemSequence` / `dayItemSequence` → `quotationSequence`)
 *   3. Original global `quotationSequence`
 *   4. Original relative array index (stable tie-breaker)
 * Never sorts alphabetically, by product category, by supplier, by creation timestamp, by ID, or by click order.
 */
export function sortItemsByQuotationSequence<T extends DayWiseSequenceableItem>(items: T[]): T[] {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const dayA = resolveAuthoritativeDayOrder(a.item) ?? Number.MAX_SAFE_INTEGER;
      const dayB = resolveAuthoritativeDayOrder(b.item) ?? Number.MAX_SAFE_INTEGER;
      if (dayA !== dayB) return dayA - dayB;

      const explicitWithinA = resolveAuthoritativeItemSequence(a.item);
      const explicitWithinB = resolveAuthoritativeItemSequence(b.item);
      const withinA =
        explicitWithinA !== null
          ? explicitWithinA
          : typeof a.item.quotationSequence === 'number' &&
              Number.isFinite(a.item.quotationSequence) &&
              a.item.quotationSequence >= 1
            ? a.item.quotationSequence
            : Number.MAX_SAFE_INTEGER;
      const withinB =
        explicitWithinB !== null
          ? explicitWithinB
          : typeof b.item.quotationSequence === 'number' &&
              Number.isFinite(b.item.quotationSequence) &&
              b.item.quotationSequence >= 1
            ? b.item.quotationSequence
            : Number.MAX_SAFE_INTEGER;
      if (withinA !== withinB) return withinA - withinB;

      const seqA =
        typeof a.item.quotationSequence === 'number' &&
        Number.isFinite(a.item.quotationSequence) &&
        a.item.quotationSequence >= 1
          ? a.item.quotationSequence
          : Number.MAX_SAFE_INTEGER;
      const seqB =
        typeof b.item.quotationSequence === 'number' &&
        Number.isFinite(b.item.quotationSequence) &&
        b.item.quotationSequence >= 1
          ? b.item.quotationSequence
          : Number.MAX_SAFE_INTEGER;
      if (seqA !== seqB) return seqA - seqB;

      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

export interface ItineraryDayGroup<T> {
  groupKey: string;
  dayNumber?: number;
  daySequence?: number;
  itineraryDayId?: string;
  label: string;
  date?: string;
  hubName?: string;
  destinationName?: string;
  theme?: string;
  narrativeOverview?: string;
  narrativeOverviewHtml?: string;
  originalQuotationNarrativeOverview?: string;
  narrativeRevisionVersion?: number;
  narrativeUpdatedAt?: string;
  narrativeUpdatedByName?: string;
  isAdminNarrativeOverride?: boolean;
  isUnassigned: boolean;
  items: T[];
}

/**
 * Groups Service Items / Order Items strictly by itinerary day (`DAY 1`, `DAY 2`, `DAY 3`, ...)
 * matching authoritative `itineraryDayId` first and preserving exact within-day `itemSequence` / `dayItemSequence`.
 * Repeated destinations/hubs across different days ALWAYS stay in their own separate day sections.
 * Items lacking reliable day association are placed in an explicit bottom review section — never guessed into Day 1.
 */
export function groupItemsByItineraryDay<T extends DayWiseSequenceableItem>(
  items: T[],
  itineraryDays?: ItineraryDayMetadata[]
): ItineraryDayGroup<T>[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const metaByOrder = new Map<number, ItineraryDayMetadata>();
  const metaById = new Map<string, ItineraryDayMetadata>();
  if (Array.isArray(itineraryDays)) {
    itineraryDays.forEach((d, idx) => {
      const seq = typeof d.daySequence === 'number' && d.daySequence >= 1
        ? Math.floor(d.daySequence)
        : typeof d.dayNumber === 'number' && d.dayNumber >= 1
          ? Math.floor(d.dayNumber)
          : idx + 1;
      if (!metaByOrder.has(seq)) metaByOrder.set(seq, d);
      if (d.itineraryDayId) metaById.set(d.itineraryDayId, d);
      if (d.dayId) metaById.set(d.dayId, d);
      if (d.id) metaById.set(d.id, d);
    });
  }

  const ordered = sortItemsByQuotationSequence(items);
  const groups: ItineraryDayGroup<T>[] = [];
  const groupIndexByKey = new Map<string, number>();

  for (const item of ordered) {
    const rawDayId = (item.itineraryDayId || item.dayId || '').trim();
    const matchedMetaById = rawDayId ? metaById.get(rawDayId) : undefined;
    const dayOrder = matchedMetaById
      ? (matchedMetaById.daySequence ?? matchedMetaById.dayNumber ?? resolveAuthoritativeDayOrder(item))
      : resolveAuthoritativeDayOrder(item);
    const isUnassigned = !matchedMetaById && dayOrder === null;
    const canonicalMeta = !isUnassigned
      ? matchedMetaById || (dayOrder !== null ? metaByOrder.get(dayOrder) : undefined)
      : undefined;
    const resolvedDayNum = !isUnassigned ? (canonicalMeta?.dayNumber ?? item.dayNumber ?? dayOrder ?? undefined) : undefined;
    const resolvedDaySeq = !isUnassigned ? (canonicalMeta?.daySequence ?? item.daySequence ?? dayOrder ?? resolvedDayNum) : undefined;
    const resolvedDayId = !isUnassigned
      ? (canonicalMeta?.itineraryDayId || canonicalMeta?.dayId || canonicalMeta?.id || rawDayId || (resolvedDayNum !== undefined ? `day-${resolvedDayNum}` : undefined))
      : undefined;
    const groupKey = isUnassigned
      ? 'unassigned'
      : (resolvedDayId || `day-${resolvedDaySeq ?? resolvedDayNum}`);

    let groupIdx = groupIndexByKey.get(groupKey);
    if (groupIdx === undefined) {
      const group: ItineraryDayGroup<T> = {
        groupKey,
        dayNumber: resolvedDayNum,
        daySequence: resolvedDaySeq,
        itineraryDayId: resolvedDayId,
        label: isUnassigned ? 'UNASSIGNED / DAY MAPPING REVIEW REQUIRED' : `DAY ${resolvedDayNum ?? resolvedDaySeq}`,
        date: canonicalMeta?.date || item.serviceDate || item.travelDate,
        hubName: canonicalMeta?.hubName || item.hub || item.city,
        destinationName: canonicalMeta?.destinationName || item.destination || item.destinationName,
        theme: canonicalMeta?.theme || item.dayTheme,
        narrativeOverview: canonicalMeta?.narrativeOverview || canonicalMeta?.overview || undefined,
        narrativeOverviewHtml: canonicalMeta?.narrativeOverviewHtml || undefined,
        originalQuotationNarrativeOverview: canonicalMeta?.originalQuotationNarrativeOverview || undefined,
        narrativeRevisionVersion: canonicalMeta?.narrativeRevisionVersion,
        narrativeUpdatedAt: canonicalMeta?.narrativeUpdatedAt,
        narrativeUpdatedByName: canonicalMeta?.narrativeUpdatedByName,
        isAdminNarrativeOverride: canonicalMeta?.isAdminNarrativeOverride,
        isUnassigned,
        items: []
      };
      groupIdx = groups.length;
      groups.push(group);
      groupIndexByKey.set(groupKey, groupIdx);
    }

    const targetGroup = groups[groupIdx];
    targetGroup.items.push(item);
    if (!targetGroup.date && (item.serviceDate || item.travelDate)) {
      targetGroup.date = item.serviceDate || item.travelDate;
    }
    if (!targetGroup.hubName && (item.hub || item.city)) {
      targetGroup.hubName = item.hub || item.city;
    }
    if (!targetGroup.destinationName && (item.destination || item.destinationName)) {
      targetGroup.destinationName = item.destination || item.destinationName;
    }
    if (!targetGroup.theme && item.dayTheme) {
      targetGroup.theme = item.dayTheme;
    }
  }

  // Sort day groups deterministically by daySequence / dayNumber (unassigned always last),
  // and within each group enforce exact saved itemSequence / dayItemSequence order.
  groups.sort((a, b) => {
    if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
    const seqA = a.daySequence ?? a.dayNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.daySequence ?? b.dayNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return a.groupKey.localeCompare(b.groupKey);
  });

  groups.forEach(group => {
    group.items = sortItemsByQuotationSequence(group.items);
  });

  return groups;
}

export interface MarginMetrics {
  netPrice: number;
  sellingOrCommercialPrice: number;
  marginAmount: number;
  /** (Margin Amount / Net Price) * 100; null when netPrice <= 0 to prevent division by zero */
  marginPercent: number | null;
}

/**
 * Authoritative Margin Calculation:
 *   Margin Amount = Selling/Commercial Price - Net Price
 *   Margin Percentage = (Margin Amount / Net Price) * 100  (null if Net Price <= 0)
 */
export function calculateMarginMetrics(
  netPrice: number,
  sellingOrCommercialPrice: number
): MarginMetrics {
  const safeNet = roundCurrency(Math.max(0, Number.isFinite(netPrice) ? netPrice : 0));
  const safePrice = roundCurrency(Math.max(0, Number.isFinite(sellingOrCommercialPrice) ? sellingOrCommercialPrice : 0));
  const marginAmount = roundCurrency(safePrice - safeNet);
  const marginPercent = safeNet > 0 ? roundCurrency((marginAmount / safeNet) * 100) : null;

  return {
    netPrice: safeNet,
    sellingOrCommercialPrice: safePrice,
    marginAmount,
    marginPercent
  };
}

export interface ServiceItemFinancials {
  netPrice: number;
  sellingPrice: number;
  marginAmount: number;
  marginPercent: number | null;
  allocatedCommercialPrice?: number;
  allocatedCommercialMarginAmount?: number;
  allocatedCommercialMarginPercent?: number | null;
  currency: CurrencyCode;
  netCurrency: CurrencyCode;
  hasCurrencyMismatch: boolean;
  hasNetPrice: boolean;
  hasSellingPrice: boolean;
  isLegacyMissingNet: boolean;
}

/**
 * Resolves authoritative Net Price, Selling Price, and Margin for an individual Service Item.
 * - Preserves approved quotation/booking selling price without overwriting it.
 * - Maps existing supplier/net fields cleanly without creating competing sources of truth.
 */
export function resolveServiceItemFinancials(
  item: BookingItem,
  booking?: Booking | null,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null
): ServiceItemFinancials {
  const bookingCurrency = (item.currency || booking?.currency || 'USD') as CurrencyCode;

  // Authoritative Selling Price (never silently recalculates/overwrites approved booking/quote totalPrice)
  const rawSelling =
    typeof item.sellingPrice === 'number' && item.sellingPrice >= 0
      ? item.sellingPrice
      : typeof item.totalPrice === 'number' && item.totalPrice >= 0
      ? item.totalPrice
      : typeof item.unitSellingPrice === 'number' && item.unitSellingPrice > 0
      ? roundCurrency(item.unitSellingPrice * Math.max(1, item.totalPax || 1))
      : 0;
  const sellingPrice = roundCurrency(rawSelling);
  const hasSellingPrice = sellingPrice > 0;

  // Authoritative Net Price (internal supplier/product cost)
  let rawNet = 0;
  let hasNetPrice = false;
  let netCurrency: CurrencyCode = (item.originalNetCurrency || item.supplierCurrency || bookingCurrency) as CurrencyCode;

  if (typeof item.originalNetPrice === 'number' && item.originalNetPrice > 0 && item.originalNetCurrency && !item.netPrice) {
    rawNet = item.originalNetPrice;
    netCurrency = item.originalNetCurrency;
    hasNetPrice = true;
  } else if (typeof item.netPrice === 'number' && item.netPrice > 0) {
    rawNet = item.netPrice;
    netCurrency = (item.originalNetCurrency || item.supplierCurrency || bookingCurrency) as CurrencyCode;
    hasNetPrice = true;
  } else if (typeof item.supplierTotalCost === 'number' && item.supplierTotalCost > 0) {
    rawNet = item.supplierTotalCost;
    netCurrency = (item.supplierCurrency || item.originalNetCurrency || bookingCurrency) as CurrencyCode;
    hasNetPrice = true;
  } else if (typeof item.supplierPrice === 'number' && item.supplierPrice > 0) {
    const paxCount = Math.max(1, item.totalPax || (item.adults || 0) + (item.children || 0) || 1);
    rawNet =
      item.supplierPriceType === 'Per Person'
        ? roundCurrency(item.supplierPrice * paxCount)
        : item.supplierPrice;
    netCurrency = (item.supplierCurrency || item.originalNetCurrency || bookingCurrency) as CurrencyCode;
    hasNetPrice = true;
  } else if (typeof item.unitNetPrice === 'number' && item.unitNetPrice > 0) {
    // unitNetPrice in quote-to-booking conversion often already stores totalNetCost for the item;
    // preserve it directly if it's <= sellingPrice (or no sellingPrice), never inflate arbitrarily
    rawNet = item.unitNetPrice;
    netCurrency = (item.originalNetCurrency || item.supplierCurrency || bookingCurrency) as CurrencyCode;
    hasNetPrice = true;
  } else if (productRecord) {
    const adults = Math.max(0, item.adults ?? 0);
    const children = Math.max(0, item.children ?? 0);
    const infants = Math.max(0, item.infants ?? 0);
    const adultNet = Number(productRecord.adultNetPrice ?? productRecord.adultNettCost ?? 0);
    const childNet = Number(productRecord.childNetPrice ?? productRecord.childNettCost ?? 0);
    const infantNet = Number(productRecord.infantNetPrice ?? productRecord.infantNettCost ?? 0);
    const computedFromProduct =
      adults + children + infants > 0
        ? adultNet * adults + childNet * children + infantNet * infants
        : adultNet * Math.max(1, item.totalPax || 1);
    if (computedFromProduct > 0) {
      rawNet = roundCurrency(computedFromProduct);
      netCurrency = (productRecord.nativeCurrency || productRecord.currency || bookingCurrency) as CurrencyCode;
      hasNetPrice = true;
    }
  } else if (hotelRecord && hotelRecord.startingNetPrice > 0) {
    rawNet = roundCurrency(hotelRecord.startingNetPrice);
    netCurrency = (hotelRecord.currency || bookingCurrency) as CurrencyCode;
    hasNetPrice = true;
  }

  const netPrice = roundCurrencyForCode(rawNet, netCurrency);
  const metrics = calculateMarginMetrics(netPrice, sellingPrice);

  let allocatedCommercialMarginAmount: number | undefined;
  let allocatedCommercialMarginPercent: number | null | undefined;
  if (typeof item.allocatedCommercialPrice === 'number' && item.allocatedCommercialPrice >= 0) {
    const commMetrics = calculateMarginMetrics(netPrice, item.allocatedCommercialPrice);
    allocatedCommercialMarginAmount = commMetrics.marginAmount;
    allocatedCommercialMarginPercent = commMetrics.marginPercent;
  }

  return {
    netPrice,
    sellingPrice,
    marginAmount: metrics.marginAmount,
    marginPercent: metrics.marginPercent,
    allocatedCommercialPrice: item.allocatedCommercialPrice,
    allocatedCommercialMarginAmount,
    allocatedCommercialMarginPercent,
    currency: bookingCurrency,
    netCurrency,
    hasCurrencyMismatch: Boolean(hasNetPrice && netCurrency !== bookingCurrency),
    hasNetPrice,
    hasSellingPrice,
    isLegacyMissingNet: !hasNetPrice
  };
}

// ============================================================================
// AUTHORITATIVE PRODUCT / HOTEL CATEGORY IDENTITY & FILTERING
// ============================================================================

export type CanonicalCategoryId =
  | 'ACTIVITY'
  | 'TOUR'
  | 'TRANSFER'
  | 'RAIL'
  | 'GUIDE'
  | 'VISA'
  | 'HOTEL'
  | 'YACHT'
  | 'FERRY'
  | 'RESTAURANT'
  | 'PACKAGE'
  | 'OTHER';

export interface CanonicalCategoryDescriptor {
  id: CanonicalCategoryId;
  label: string;
  shortLabel: string;
}

export const CANONICAL_SERVICE_CATEGORIES: CanonicalCategoryDescriptor[] = [
  { id: 'ACTIVITY', label: 'Activity', shortLabel: 'Activity' },
  { id: 'TOUR', label: 'Tour', shortLabel: 'Tour' },
  { id: 'TRANSFER', label: 'Transfer', shortLabel: 'Transfer' },
  { id: 'RAIL', label: 'Rail', shortLabel: 'Rail' },
  { id: 'GUIDE', label: 'Guide', shortLabel: 'Guide' },
  { id: 'VISA', label: 'Visa', shortLabel: 'Visa' },
  { id: 'HOTEL', label: 'Hotel / Accommodation', shortLabel: 'Hotel' },
  { id: 'YACHT', label: 'Private Yacht', shortLabel: 'Yacht' },
  { id: 'FERRY', label: 'Ferry', shortLabel: 'Ferry' },
  { id: 'RESTAURANT', label: 'Meals & Dining', shortLabel: 'Dining' },
  { id: 'PACKAGE', label: 'Package', shortLabel: 'Package' },
  { id: 'OTHER', label: 'Other Travel Service', shortLabel: 'Other' }
];

const CATEGORY_LABEL_MAP = new Map<CanonicalCategoryId, string>(
  CANONICAL_SERVICE_CATEGORIES.map(c => [c.id, c.label])
);

export function normalizeRawCategoryToCanonicalId(raw?: string | null): CanonicalCategoryId {
  const val = String(raw || '').trim().toLowerCase();
  if (!val) return 'OTHER';

  // Exact canonical codes first
  if (val === 'hotel' || val === 'hotels' || val === 'accommodation' || val === 'stay' || val === 'lodging' || val === 'ryokan' || val === 'resort') {
    return 'HOTEL';
  }
  if (val === 'activity' || val === 'activities' || val === 'ticket' || val === 'tickets' || val === 'attraction' || val === 'attractions' || val === 'experience' || val === 'experiences' || val === 'activity/experience') {
    return 'ACTIVITY';
  }
  if (val === 'tour' || val === 'tours' || val === 'private tours' || val === 'group tours' || val === 'guided tour' || val === 'day trips' || val === 'day tour' || val === 'sightseeing' || val === 'excursion' || val === 'excursions') {
    return 'TOUR';
  }
  if (val === 'transfer' || val === 'transfers' || val === 'private transfer' || val === 'transport' || val === 'airport transfer' || val === 'chauffeur' || val === 'chauffeur driven' || val === 'car rental' || val === 'vehicle') {
    return 'TRANSFER';
  }
  if (val === 'rail' || val === 'rail / shinkansen' || val === 'shinkansen' || val === 'train' || val === 'rail ticket' || val === 'jr pass') {
    return 'RAIL';
  }
  if (val === 'guide' || val === 'guides' || val === 'guide service' || val === 'licensed guide') {
    return 'GUIDE';
  }
  if (val === 'visa' || val === 'visa & ancillary services' || val === 'visa assistance' || val === 'visa service' || val === 'ancillary' || val === 'concierge') {
    return 'VISA';
  }
  if (val === 'yacht' || val === 'private yacht' || val === 'private yacht charter' || val === 'cruise') {
    return 'YACHT';
  }
  if (val === 'ferry' || val === 'ferries' || val === 'boat') {
    return 'FERRY';
  }
  if (val === 'meal' || val === 'meals' || val === 'dining' || val === 'restaurant' || val === 'lunch / dinner restaurant') {
    return 'RESTAURANT';
  }
  if (val === 'package' || val === 'packages' || val === 'ready made package') {
    return 'PACKAGE';
  }

  // Substring checks strictly against category strings (never product names or supplier names)
  if (val.includes('hotel') || val.includes('accommodat') || val.includes('lodging') || val.includes('ryokan')) return 'HOTEL';
  if (val.includes('rail') || val.includes('shinkansen') || val.includes('train')) return 'RAIL';
  if (val.includes('yacht') || val.includes('cruise')) return 'YACHT';
  if (val.includes('ferr')) return 'FERRY';
  if (val.includes('visa') || val.includes('ancillary')) return 'VISA';
  if (val.includes('guide')) return 'GUIDE';
  if (val.includes('transfer') || val.includes('transport') || val.includes('chauffeur')) return 'TRANSFER';
  if (val.includes('restaurant') || val.includes('meal') || val.includes('dining')) return 'RESTAURANT';
  if (val.includes('package')) return 'PACKAGE';
  if (val.includes('tour') || val.includes('sightseeing') || val.includes('day trip')) return 'TOUR';
  if (val.includes('activit') || val.includes('ticket') || val.includes('experience') || val.includes('excursion')) return 'ACTIVITY';

  return 'OTHER';
}

export function resolveProductCategoryEnum(raw?: string | null): ProductCategoryEnum | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  if (trimmed in DISPLAY_TO_CATEGORY_ENUM) {
    return DISPLAY_TO_CATEGORY_ENUM[trimmed as keyof typeof DISPLAY_TO_CATEGORY_ENUM];
  }
  const lower = trimmed.toLowerCase();
  for (const [label, enumVal] of Object.entries(DISPLAY_TO_CATEGORY_ENUM)) {
    if (label.toLowerCase() === lower) return enumVal;
  }
  if (lower.includes('private tour')) return 'PRIVATE_TOURS';
  if (lower.includes('group tour')) return 'GROUP_TOURS';
  if (lower.includes('ticket')) return 'TICKETS';
  if (lower.includes('transfer')) return 'TRANSFERS';
  if (lower.includes('guide')) return 'GUIDES';
  if (lower.includes('restaurant') || lower.includes('lunch') || lower.includes('dinner')) return 'RESTAURANT';
  if (lower.includes('yacht')) return 'PRIVATE_YACHT';
  if (lower.includes('ferr')) return 'FERRIES';
  if (lower.includes('shinkansen') || lower.includes('rail')) return 'RAIL';
  if (lower.includes('hotel') || lower.includes('accommodation')) return 'HOTELS';
  if (lower.includes('visa') || lower.includes('ancillary')) return 'VISA_ANCILLARY';
  return undefined;
}

export interface ResolvedCategoryIdentity {
  categoryId: CanonicalCategoryId;
  /** Exact authoritative Product Management / Hotel Management display category (e.g. "Private Tours", "Tickets", "Transfers") */
  categoryLabel: string;
  sourceCategoryLabel: string;
  productCategoryEnum?: ProductCategoryEnum;
  source: 'HOTEL_MANAGEMENT' | 'PRODUCT_MANAGEMENT' | 'SERVICE_ITEM_SNAPSHOT';
  categoryDriftDetected?: boolean;
  liveProductCategory?: string;
  liveProductCategoryId?: CanonicalCategoryId;
}

export interface ResolveCategoryOptions {
  bookingStatus?: string;
  respectConfirmedSnapshot?: boolean;
}

/**
 * Resolves stable Category ID and exact Product Management display category strictly from
 * authoritative Hotel Management or Product Management records (via stable IDs), while preserving
 * locked confirmed-booking category snapshots and surfacing live category drift when the master
 * product's category is later updated in Product Management.
 * Never derives category from product names, descriptions, narratives, or supplier names.
 */
export function resolveAuthoritativeCategory(
  item: BookingItem,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null,
  options?: ResolveCategoryOptions
): ResolvedCategoryIdentity {
  // 1. Separate Hotel Management Architecture takes precedence for hotel records
  if (hotelRecord || item.hotelId || item.isHotel || item.isManualHotel || item.manualHotelDetails || item.serviceHotelDetails) {
    const rawLabel = (hotelRecord?.category || item.sourceCategoryLabel || 'Hotels').trim();
    return {
      categoryId: 'HOTEL',
      categoryLabel: rawLabel || 'Hotels',
      sourceCategoryLabel: rawLabel || 'Hotels',
      productCategoryEnum: 'HOTELS',
      source: 'HOTEL_MANAGEMENT'
    };
  }

  const bookingStatusUpper = String(options?.bookingStatus || '').toUpperCase();
  const isConfirmedBooking =
    bookingStatusUpper === 'CONFIRMED' ||
    bookingStatusUpper === 'COMPLETED' ||
    bookingStatusUpper === 'IN_PROGRESS';

  const hasLockedSnapshot = Boolean(
    item.categorySnapshotLocked &&
      (item.sourceCategoryLabel || item.category) &&
      String(item.sourceCategoryLabel || item.category).trim().length > 0
  );

  // 2. Preserve historical category snapshot on confirmed bookings when snapshot is locked,
  // while still detecting live Product Management drift for Admin review / supplier eligibility checks.
  if (hasLockedSnapshot && (options?.respectConfirmedSnapshot !== false || isConfirmedBooking)) {
    const snapLabel = String(item.sourceCategoryLabel || item.category).trim();
    const snapCanonicalId = item.categoryId
      ? normalizeRawCategoryToCanonicalId(item.categoryId)
      : normalizeRawCategoryToCanonicalId(snapLabel);
    const snapEnum = (item.productCategoryEnum as ProductCategoryEnum | undefined) || resolveProductCategoryEnum(snapLabel);

    const liveCat = productRecord?.category ? productRecord.category.trim() : undefined;
    const liveCanonicalId = liveCat ? normalizeRawCategoryToCanonicalId(liveCat) : undefined;
    const categoryDriftDetected = Boolean(
      liveCat && liveCat.toLowerCase() !== snapLabel.toLowerCase()
    );

    return {
      categoryId: snapCanonicalId,
      categoryLabel: snapLabel,
      sourceCategoryLabel: snapLabel,
      productCategoryEnum: snapEnum,
      source: 'SERVICE_ITEM_SNAPSHOT',
      ...(categoryDriftDetected
        ? {
            categoryDriftDetected: true,
            liveProductCategory: liveCat,
            liveProductCategoryId: liveCanonicalId
          }
        : {})
    };
  }

  // 3. Authoritative Product Management record via stable productId (exact category label preserved!)
  if (productRecord && productRecord.category && productRecord.category.trim().length > 0) {
    const exactLabel = productRecord.category.trim();
    const id = normalizeRawCategoryToCanonicalId(exactLabel);
    return {
      categoryId: id,
      categoryLabel: exactLabel,
      sourceCategoryLabel: exactLabel,
      productCategoryEnum: resolveProductCategoryEnum(exactLabel),
      source: 'PRODUCT_MANAGEMENT'
    };
  }

  // 4. Preserved Service Item category snapshot (sourceCategoryLabel -> category -> categoryId -> productType -> service_type)
  const rawSnap = (item.sourceCategoryLabel || item.category || item.productType || item.service_type || '').trim();
  if (item.categoryId) {
    const id = normalizeRawCategoryToCanonicalId(item.categoryId);
    const displayLabel = rawSnap || CATEGORY_LABEL_MAP.get(id) || 'Other Travel Service';
    return {
      categoryId: id,
      categoryLabel: displayLabel,
      sourceCategoryLabel: displayLabel,
      productCategoryEnum: (item.productCategoryEnum as ProductCategoryEnum | undefined) || resolveProductCategoryEnum(displayLabel),
      source: 'SERVICE_ITEM_SNAPSHOT'
    };
  }

  const id = normalizeRawCategoryToCanonicalId(rawSnap);
  const displayLabel = rawSnap || CATEGORY_LABEL_MAP.get(id) || 'Other Travel Service';
  return {
    categoryId: id,
    categoryLabel: displayLabel,
    sourceCategoryLabel: displayLabel,
    productCategoryEnum: (item.productCategoryEnum as ProductCategoryEnum | undefined) || resolveProductCategoryEnum(displayLabel),
    source: 'SERVICE_ITEM_SNAPSHOT'
  };
}

export function matchesCategoryFilter(
  item: BookingItem,
  selectedCategoryId: string,
  productRecord?: Product | null,
  hotelRecord?: Hotel | null,
  options?: ResolveCategoryOptions
): boolean {
  if (!selectedCategoryId || selectedCategoryId === 'ALL') return true;
  const resolved = resolveAuthoritativeCategory(item, productRecord, hotelRecord, options);
  // Support exact Product Management label match as well as canonical category ID match
  if (resolved.categoryLabel.toLowerCase() === selectedCategoryId.trim().toLowerCase()) {
    return true;
  }
  const targetCanonical = normalizeRawCategoryToCanonicalId(selectedCategoryId);
  return resolved.categoryId === targetCanonical;
}

export interface CategoryFilterOption {
  id: CanonicalCategoryId;
  label: string;
  count: number;
}

export function buildConfiguredCategoryFilterOptions(
  items: BookingItem[],
  productMap?: Map<string, Product>,
  hotelMap?: Map<string, Hotel>
): CategoryFilterOption[] {
  const counts = new Map<CanonicalCategoryId, number>();
  CANONICAL_SERVICE_CATEGORIES.forEach(c => counts.set(c.id, 0));

  for (const item of items) {
    const prod = item.productId && productMap ? productMap.get(item.productId) || null : null;
    const hotel = (item.hotelId || item.productId) && hotelMap
      ? hotelMap.get(item.hotelId || item.productId) || null
      : null;
    const resolved = resolveAuthoritativeCategory(item, prod, hotel);
    counts.set(resolved.categoryId, (counts.get(resolved.categoryId) || 0) + 1);
  }

  return CANONICAL_SERVICE_CATEGORIES.map(c => ({
    id: c.id,
    label: c.label,
    count: counts.get(c.id) || 0
  }));
}

// ============================================================================
// SUPPLIER-CATEGORY ELIGIBILITY VALIDATION
// ============================================================================

const CATEGORY_TO_ELIGIBLE_SUPPLIER_CATEGORIES: Record<CanonicalCategoryId, SupplierCategory[]> = {
  ACTIVITY: ['ACTIVITY', 'SIGHTSEEING', 'TOUR', 'EVENT', 'DMC_GROUND'],
  TOUR: ['TOUR', 'SIGHTSEEING', 'ACTIVITY', 'DMC_GROUND'],
  TRANSFER: ['TRANSFER', 'TRANSPORT', 'DMC_GROUND'],
  RAIL: ['RAIL', 'TRANSPORT', 'DMC_GROUND'],
  GUIDE: ['GUIDE', 'TOUR', 'SIGHTSEEING', 'DMC_GROUND'],
  VISA: ['VISA', 'INSURANCE', 'ESIM', 'DMC_GROUND'],
  HOTEL: ['HOTEL', 'DMC_GROUND'],
  YACHT: ['YACHT', 'CRUISE', 'DMC_GROUND'],
  FERRY: ['CRUISE', 'TRANSPORT', 'TRANSFER', 'DMC_GROUND'],
  RESTAURANT: ['RESTAURANT', 'DMC_GROUND'],
  PACKAGE: ['TOUR', 'ACTIVITY', 'SIGHTSEEING', 'DMC_GROUND'],
  OTHER: ['OTHER', 'DMC_GROUND', 'ACTIVITY', 'TOUR', 'TRANSFER', 'TRANSPORT']
};

export function normalizeSupplierCategoryToken(raw: string): SupplierCategory {
  const v = String(raw || '').trim().toUpperCase().replace(/[\s/-]+/g, '_');
  if (v.includes('DMC') || v.includes('GROUND')) return 'DMC_GROUND';
  if (v.includes('HOTEL') || v.includes('ACCOMMODATION') || v.includes('LODG')) return 'HOTEL';
  if (v.includes('TRANSFER')) return 'TRANSFER';
  if (v.includes('TRANSPORT') || v.includes('CHAUFFEUR') || v.includes('VEHICLE')) return 'TRANSPORT';
  if (v.includes('RAIL') || v.includes('SHINKANSEN') || v.includes('TRAIN')) return 'RAIL';
  if (v.includes('GUIDE')) return 'GUIDE';
  if (v.includes('VISA')) return 'VISA';
  if (v.includes('YACHT')) return 'YACHT';
  if (v.includes('CRUISE') || v.includes('FERR')) return 'CRUISE';
  if (v.includes('RESTAURANT') || v.includes('DINING') || v.includes('MEAL')) return 'RESTAURANT';
  if (v.includes('SIGHTSEEING')) return 'SIGHTSEEING';
  if (v.includes('TOUR')) return 'TOUR';
  if (v.includes('ACTIVIT') || v.includes('TICKET') || v.includes('EXPERIENCE')) return 'ACTIVITY';
  if (v.includes('EVENT')) return 'EVENT';
  if (v.includes('FLIGHT')) return 'FLIGHT';
  if (v.includes('INSURANCE')) return 'INSURANCE';
  if (v.includes('ESIM')) return 'ESIM';
  return 'OTHER';
}

export function getSupplierNormalizedCategories(supplier: Supplier): Set<SupplierCategory> {
  const set = new Set<SupplierCategory>();
  (supplier.categories || []).forEach(c => set.add(normalizeSupplierCategoryToken(String(c))));
  (supplier.serviceCoverage?.supportedCategories || []).forEach(c => set.add(normalizeSupplierCategoryToken(String(c))));
  (supplier.serviceCoverage?.serviceCategories || []).forEach(c => set.add(normalizeSupplierCategoryToken(String(c))));
  if (supplier.supplierType) {
    set.add(normalizeSupplierCategoryToken(supplier.supplierType));
  }
  return set;
}

export interface SupplierEligibilityIssue {
  serviceItemId: string;
  productName: string;
  categoryId: CanonicalCategoryId;
  categoryLabel: string;
  requiredSupplierCategories: SupplierCategory[];
  reason: string;
}

export interface SupplierEligibilityResult {
  eligible: boolean;
  supplierCategories: SupplierCategory[];
  incompatibleItems: SupplierEligibilityIssue[];
  warnings: string[];
}

export function validateSupplierEligibilityForItems(
  supplier: Supplier | null | undefined,
  items: BookingItem[],
  productMap?: Map<string, Product>,
  hotelMap?: Map<string, Hotel>
): SupplierEligibilityResult {
  if (!supplier) {
    return {
      eligible: false,
      supplierCategories: [],
      incompatibleItems: [],
      warnings: ['Please select an active supplier from the Supplier Management database.']
    };
  }

  const warnings: string[] = [];
  if (supplier.status && supplier.status !== 'ACTIVE') {
    warnings.push(`Supplier "${supplier.name}" is currently "${supplier.status}" and cannot receive new allocations.`);
    return {
      eligible: false,
      supplierCategories: Array.from(getSupplierNormalizedCategories(supplier)),
      incompatibleItems: [],
      warnings
    };
  }

  const supplierCats = getSupplierNormalizedCategories(supplier);
  const incompatibleItems: SupplierEligibilityIssue[] = [];

  for (const item of items) {
    const prod = item.productId && productMap ? productMap.get(item.productId) || null : null;
    const hotel = (item.hotelId || item.productId) && hotelMap
      ? hotelMap.get(item.hotelId || item.productId) || null
      : null;
    const resolvedCat = resolveAuthoritativeCategory(item, prod, hotel);
    const allowedSupplierCats = CATEGORY_TO_ELIGIBLE_SUPPLIER_CATEGORIES[resolvedCat.categoryId] || ['DMC_GROUND', 'OTHER'];

    const isEligibleForItem = allowedSupplierCats.some(reqCat => supplierCats.has(reqCat));
    if (!isEligibleForItem) {
      const reason = `Supplier "${supplier.name}" (${Array.from(supplierCats).join(', ') || 'No Categories'}) is not eligible for "${item.productName}" (${resolvedCat.categoryLabel}). Required: ${allowedSupplierCats.join(' / ')}.`;
      incompatibleItems.push({
        serviceItemId: item.id,
        productName: item.productName,
        categoryId: resolvedCat.categoryId,
        categoryLabel: resolvedCat.categoryLabel,
        requiredSupplierCategories: allowedSupplierCats,
        reason
      });
      warnings.push(reason);
    }
  }

  return {
    eligible: incompatibleItems.length === 0 && warnings.length === 0,
    supplierCategories: Array.from(supplierCats),
    incompatibleItems,
    warnings
  };
}

export interface SupplierEligibilityRevalidationResult {
  changed: boolean;
  flaggedItemIds: string[];
  updatedBooking: Booking;
}

/**
 * Revalidates existing supplier assignments on a Booking when a source product's category
 * changes in Admin CMS -> Product Management.
 * - Preserves confirmed booking category snapshots & confirmation history untouched.
 * - Updates unfinalised (DRAFT/PENDING) unlocked items to the updated category.
 * - Flags `supplierEligibilityReviewRequired: true` whenever an assigned supplier is no longer
 *   eligible for the updated product category (NEVER silently reassigns supplier).
 */
export function revalidateBookingSupplierEligibilityForProduct(
  booking: Booking,
  updatedProduct: Product,
  suppliers: Supplier[] = [],
  productMap?: Map<string, Product>,
  hotelMap?: Map<string, Hotel>
): SupplierEligibilityRevalidationResult {
  if (!booking || !Array.isArray(booking.items) || !updatedProduct?.id) {
    return { changed: false, flaggedItemIds: [], updatedBooking: booking };
  }

  const supplierMap = new Map<string, Supplier>();
  suppliers.forEach(s => { if (s?.id) supplierMap.set(s.id, s); });

  const isConfirmedOrFinal = ['CONFIRMED', 'COMPLETED', 'IN_PROGRESS'].includes(
    String(booking.status || '').toUpperCase()
  );
  const nextCanonicalId = normalizeRawCategoryToCanonicalId(updatedProduct.category);
  const nextEnum = resolveProductCategoryEnum(updatedProduct.category);
  const nextExactLabel = (updatedProduct.category || '').trim();

  let changed = false;
  const flaggedItemIds: string[] = [];

  const nextItems = booking.items.map(item => {
    if (item.productId !== updatedProduct.id || item.isCancelled) return item;

    const patched: BookingItem = { ...item };
    let itemChanged = false;

    // For unfinalised unlocked bookings, sync category directly to updated Product Management category.
    // For confirmed bookings or locked snapshots, preserve historical category snapshot intact.
    if (!isConfirmedOrFinal && !item.categorySnapshotLocked && nextExactLabel) {
      if (patched.category !== nextExactLabel || patched.sourceCategoryLabel !== nextExactLabel || patched.categoryId !== nextCanonicalId) {
        patched.category = nextExactLabel;
        patched.sourceCategoryLabel = nextExactLabel;
        patched.categoryId = nextCanonicalId;
        if (nextEnum) patched.productCategoryEnum = nextEnum;
        itemChanged = true;
      }
    }

    // Revalidate assigned supplier eligibility against the updated Product Management category
    if (item.supplierId) {
      const assignedSupplier = supplierMap.get(item.supplierId);
      if (assignedSupplier) {
        const tempProductMap = new Map(productMap || []);
        tempProductMap.set(updatedProduct.id, updatedProduct);
        // Evaluate strictly against the updated live product category (bypassing snapshot lock)
        const evalItem: BookingItem = {
          ...item,
          category: nextExactLabel || item.category,
          sourceCategoryLabel: nextExactLabel || item.sourceCategoryLabel,
          categoryId: nextCanonicalId,
          categorySnapshotLocked: false
        };
        const check = validateSupplierEligibilityForItems(assignedSupplier, [evalItem], tempProductMap, hotelMap);
        if (!check.eligible) {
          const reason = `Product category updated to "${nextExactLabel}" in Product Management. Existing supplier "${assignedSupplier.name}" is no longer eligible (${check.warnings.join(' ')}). Admin review required — supplier was NOT silently reassigned.`;
          if (!patched.supplierEligibilityReviewRequired || patched.supplierEligibilityReviewReason !== reason) {
            patched.supplierEligibilityReviewRequired = true;
            patched.supplierEligibilityReviewReason = reason;
            itemChanged = true;
          }
          flaggedItemIds.push(item.id);
        } else if (patched.supplierEligibilityReviewRequired) {
          delete patched.supplierEligibilityReviewRequired;
          delete patched.supplierEligibilityReviewReason;
          itemChanged = true;
        }
      }
    }

    if (itemChanged) {
      changed = true;
      return patched;
    }
    return item;
  });

  if (!changed) {
    return { changed: false, flaggedItemIds, updatedBooking: booking };
  }

  return {
    changed: true,
    flaggedItemIds,
    updatedBooking: {
      ...booking,
      items: nextItems
    }
  };
}

// ============================================================================
// CONSOLIDATED CURRENCY VALIDATION & EXACT PRICE DISTRIBUTION
// ============================================================================

export interface ConsolidatedCurrencyValidation {
  valid: boolean;
  currency: CurrencyCode;
  detectedCurrencies: CurrencyCode[];
  appliedFxRates?: Record<string, number>;
  fxSnapshot?: OrderFxSnapshot;
  error?: string;
}

/**
 * Ensures all selected items share an identical currency or have an approved FX conversion basis
 * before consolidated pricing. Never assumes an exchange rate of 1 when currencies differ.
 */
export function validateConsolidatedCurrency(
  items: BookingItem[],
  booking?: Booking | null,
  productMap?: Map<string, Product>,
  hotelMap?: Map<string, Hotel>,
  authorizedCommonCurrency?: CurrencyCode,
  authorizedFxRates?: Record<string, number>,
  useCentralFxEngine: boolean = false
): ConsolidatedCurrencyValidation {
  const detectedSet = new Set<CurrencyCode>();

  for (const item of items) {
    const prod = item.productId && productMap ? productMap.get(item.productId) || null : null;
    const hotel = (item.hotelId || item.productId) && hotelMap
      ? hotelMap.get(item.hotelId || item.productId) || null
      : null;
    const fin = resolveServiceItemFinancials(item, booking, prod, hotel);
    detectedSet.add(fin.hasNetPrice ? fin.netCurrency : fin.currency);
  }

  const detectedCurrencies = Array.from(detectedSet);
  const targetCurrency = (authorizedCommonCurrency || detectedCurrencies[0] || booking?.currency || 'USD') as CurrencyCode;

  // Check if any item currency differs from targetCurrency (including single-currency JPY -> selected INR!)
  const needsConversion = detectedCurrencies.some(cur => cur !== targetCurrency);

  if (!needsConversion) {
    return {
      valid: true,
      currency: targetCurrency,
      detectedCurrencies,
      appliedFxRates: {}
    };
  }

  // If explicit authorizedFxRates supplied, verify completeness first
  const appliedRates: Record<string, number> = {};
  const missingPairs: string[] = [];
  let fxTimestamp = new Date().toISOString();
  let fxSource = 'AUTHORIZED_SNAPSHOT';

  for (const cur of detectedCurrencies) {
    if (cur === targetCurrency) continue;
    const pairKey = `${cur}_${targetCurrency}`;
    const explicitRate = authorizedFxRates?.[pairKey];
    if (typeof explicitRate === 'number' && Number.isFinite(explicitRate) && explicitRate > 0) {
      appliedRates[pairKey] = explicitRate;
      continue;
    }

    if (useCentralFxEngine && authorizedCommonCurrency) {
      const conv = convertServiceAmountWithCentralFx(1, cur, targetCurrency, {
        contextLabel: 'ConsolidatedSupplierAllocation'
      });
      if (conv.valid && Number.isFinite(conv.appliedFxRate) && conv.appliedFxRate > 0) {
        appliedRates[pairKey] = conv.appliedFxRate;
        fxTimestamp = conv.fxRateTimestamp;
        fxSource = conv.fxSource;
        continue;
      }
      return {
        valid: false,
        currency: targetCurrency,
        detectedCurrencies,
        error:
          conv.error ||
          `Approved FX rate unavailable for ${cur} -> ${targetCurrency}. Configure Exchange Rates before converting consolidated pricing.`
      };
    }

    missingPairs.push(`${cur} -> ${targetCurrency}`);
  }

  if (missingPairs.length > 0) {
    return {
      valid: false,
      currency: targetCurrency,
      detectedCurrencies,
      error: `Currency mismatch detected across selected Service Items (${detectedCurrencies.join(', ')}). Establish an authorised common currency and FX conversion rate (${missingPairs.join(', ')}) before consolidated pricing.`
    };
  }

  return {
    valid: true,
    currency: targetCurrency,
    detectedCurrencies,
    appliedFxRates: appliedRates,
    fxSnapshot: {
      targetCurrency,
      fxSource,
      fxRateTimestamp: fxTimestamp,
      appliedRates,
      roundingPrecision: getCurrencyPrecision(targetCurrency)
    }
  };
}

export interface DistributeConsolidatedPriceInput {
  items: BookingItem[];
  booking?: Booking | null;
  productMap?: Map<string, Product>;
  hotelMap?: Map<string, Hotel>;
  consolidatedCommercialPrice: number;
  allocationMethod: ConsolidatedPriceAllocationMethod;
  manualAllocations?: Record<string, number>;
  authorizedCommonCurrency?: CurrencyCode;
  authorizedFxRates?: Record<string, number>;
  /** When true and authorizedCommonCurrency is provided, converts item source currencies via central FX engine */
  useCentralFxEngine?: boolean;
}

export interface ConsolidatedDistributionResult {
  valid: boolean;
  errors: string[];
  currency: CurrencyCode;
  sourceCurrencies: CurrencyCode[];
  fxSnapshot?: OrderFxSnapshot;
  allocationMethod: ConsolidatedPriceAllocationMethod;
  totalNetCost: number;
  totalSellingPrice: number;
  consolidatedCommercialPrice: number;
  totalMarginAmount: number;
  totalMarginPercent: number | null;
  reconciliationDelta: number;
  itemAllocations: ConsolidatedAllocationItemDistribution[];
}

/**
 * Decimal-safe distribution of a Consolidated Supplier Commercial Price across N Service Items.
 * Supports ONLY two explicit methods:
 *   1. PROPORTIONAL_NET_COST: Individual = Consolidated * (Individual Net / Total Net) with cent-exact largest-remainder reconciliation.
 *   2. MANUAL: Admin specifies each individual amount; sum must reconcile exactly (0.00 delta) with consolidated price.
 * Strictly preserves exact quotation sequence order (`quotationSequence`) and central FX conversion audit metadata.
 */
export function distributeConsolidatedCommercialPrice(
  input: DistributeConsolidatedPriceInput
): ConsolidatedDistributionResult {
  const {
    items,
    booking,
    productMap,
    hotelMap,
    consolidatedCommercialPrice,
    allocationMethod,
    manualAllocations,
    authorizedCommonCurrency,
    authorizedFxRates,
    useCentralFxEngine = false
  } = input;

  const orderedItems = sortItemsByQuotationSequence(items);
  const errors: string[] = [];
  const currCheck = validateConsolidatedCurrency(
    orderedItems,
    booking,
    productMap,
    hotelMap,
    authorizedCommonCurrency,
    authorizedFxRates,
    useCentralFxEngine
  );

  if (orderedItems.length === 0) {
    errors.push('At least one Service Item must be selected for consolidated allocation.');
  }

  if (!currCheck.valid && currCheck.error) {
    errors.push(currCheck.error);
  }

  if (!Number.isFinite(consolidatedCommercialPrice) || consolidatedCommercialPrice < 0) {
    errors.push('Consolidated Supplier Commercial Price must be a valid non-negative amount.');
  }

  if (allocationMethod !== 'PROPORTIONAL_NET_COST' && allocationMethod !== 'MANUAL') {
    errors.push('Unsupported allocation method. Select Proportional (by Net Cost) or Manual allocation.');
  }

  const targetCurrency = currCheck.currency;
  const resolvedRates = currCheck.appliedFxRates || authorizedFxRates || {};
  const fxSnap = currCheck.fxSnapshot;
  const normalizedTargetCents = toCents(Math.max(0, Number.isFinite(consolidatedCommercialPrice) ? consolidatedCommercialPrice : 0));
  const normalizedConsolidatedPrice = fromCents(normalizedTargetCents);

  // Resolve each item's net cost (converting from immutable source currency via central FX or explicit approved rate) & selling price
  const prepared = orderedItems.map(item => {
    const prod = item.productId && productMap ? productMap.get(item.productId) || null : null;
    const hotel = (item.hotelId || item.productId) && hotelMap
      ? hotelMap.get(item.hotelId || item.productId) || null
      : null;
    const fin = resolveServiceItemFinancials(item, booking, prod, hotel);
    const cat = resolveAuthoritativeCategory(item, prod, hotel, {
      bookingStatus: booking?.status,
      respectConfirmedSnapshot: true
    });

    const originalNetCurrency = fin.hasNetPrice ? fin.netCurrency : fin.currency;
    const originalNetCost = roundCurrencyForCode(fin.netPrice, originalNetCurrency);
    let effectiveNet = originalNetCost;
    let appliedFxRate = 1;
    let fxRateTimestamp = fxSnap?.fxRateTimestamp;
    let fxSource = fxSnap?.fxSource;

    if (fin.hasNetPrice && originalNetCurrency !== targetCurrency) {
      const rate = resolvedRates[`${originalNetCurrency}_${targetCurrency}`];
      if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
        appliedFxRate = rate;
        effectiveNet = roundCurrencyForCode(originalNetCost * rate, targetCurrency);
      }
    }

    // Also convert selling price into targetCurrency if needed for consistent margin calculation
    let effectiveSelling = fin.sellingPrice;
    if (fin.hasSellingPrice && fin.currency !== targetCurrency) {
      const sellingConv = convertServiceAmountWithCentralFx(fin.sellingPrice, fin.currency, targetCurrency, {
        snapshotRateOverride: resolvedRates[`${fin.currency}_${targetCurrency}`],
        contextLabel: 'ConsolidatedSellingPreview'
      });
      if (sellingConv.valid) {
        effectiveSelling = sellingConv.convertedAmount;
      }
    }

    return {
      item,
      cat,
      originalNetCost,
      originalNetCurrency,
      appliedFxRate,
      fxRateTimestamp,
      fxSource,
      netCost: roundCurrency(effectiveNet),
      netCostCents: toCents(effectiveNet),
      sellingPrice: roundCurrency(effectiveSelling)
    };
  });

  const totalNetCents = prepared.reduce((acc, p) => acc + p.netCostCents, 0);
  const totalNetCost = fromCents(totalNetCents);
  const totalSellingPrice = roundCurrency(prepared.reduce((acc, p) => acc + p.sellingPrice, 0));

  const allocatedCentsByItem = new Map<string, number>();

  if (allocationMethod === 'PROPORTIONAL_NET_COST') {
    if (totalNetCents <= 0) {
      errors.push('Proportional allocation requires a positive Total Net Cost (> 0). Enter Net Prices on selected items or choose Manual allocation.');
      prepared.forEach(p => allocatedCentsByItem.set(p.item.id, 0));
    } else {
      // Exact largest-remainder method in integer cents so sum(allocated) === consolidatedCommercialPrice strictly
      const exactShares = prepared.map((p, idx) => {
        const exactCents = (normalizedTargetCents * p.netCostCents) / totalNetCents;
        const floorCents = Math.floor(exactCents);
        const remainder = exactCents - floorCents;
        return { id: p.item.id, idx, floorCents, remainder };
      });

      const distributedCents = exactShares.reduce((sum, s) => sum + s.floorCents, 0);
      let remainingCents = normalizedTargetCents - distributedCents;

      // Sort by largest fractional remainder descending, breaking ties deterministically by quotation order index
      const byRemainder = [...exactShares].sort((a, b) => {
        if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
        return a.idx - b.idx;
      });

      let cursor = 0;
      while (remainingCents > 0 && byRemainder.length > 0) {
        byRemainder[cursor % byRemainder.length].floorCents += 1;
        remainingCents -= 1;
        cursor += 1;
      }

      exactShares.forEach(s => allocatedCentsByItem.set(s.id, s.floorCents));
    }
  } else if (allocationMethod === 'MANUAL') {
    let manualSumCents = 0;
    for (const p of prepared) {
      const rawVal = manualAllocations?.[p.item.id];
      if (rawVal === undefined || rawVal === null || !Number.isFinite(Number(rawVal)) || Number(rawVal) < 0) {
        errors.push(`Manual allocated commercial price for "${p.item.productName}" must be a valid non-negative number.`);
        allocatedCentsByItem.set(p.item.id, 0);
      } else {
        const c = toCents(Number(rawVal));
        allocatedCentsByItem.set(p.item.id, c);
        manualSumCents += c;
      }
    }

    if (manualSumCents !== normalizedTargetCents) {
      const delta = fromCents(normalizedTargetCents - manualSumCents);
      errors.push(
        `Manual allocation total (${fromCents(manualSumCents).toFixed(2)} ${targetCurrency}) must equal the Consolidated Supplier Commercial Price (${normalizedConsolidatedPrice.toFixed(2)} ${targetCurrency}). Variance: ${delta.toFixed(2)} ${targetCurrency}.`
      );
    }
  }

  const itemAllocations: ConsolidatedAllocationItemDistribution[] = prepared.map(p => {
    const allocatedPrice = fromCents(allocatedCentsByItem.get(p.item.id) || 0);
    const m = calculateMarginMetrics(p.netCost, allocatedPrice);
    return {
      serviceItemId: p.item.id,
      productId: p.item.productId,
      productName: p.item.productName,
      categoryId: p.cat.categoryId,
      categoryLabel: p.cat.categoryLabel,
      ...(p.item.quotationId ? { quotationId: p.item.quotationId } : {}),
      ...(p.item.quotationVersionId ? { quotationVersionId: p.item.quotationVersionId } : {}),
      ...(p.item.quotationItemId || p.item.sourceQuoteItemId ? { quotationItemId: p.item.quotationItemId || p.item.sourceQuoteItemId } : {}),
      ...(p.item.itineraryDayId || p.item.dayId ? { itineraryDayId: p.item.itineraryDayId || p.item.dayId, dayId: p.item.dayId || p.item.itineraryDayId } : {}),
      ...(p.item.dayNumber !== undefined ? { dayNumber: p.item.dayNumber } : {}),
      ...(p.item.daySequence !== undefined ? { daySequence: p.item.daySequence } : {}),
      ...(p.item.dayItemSequence !== undefined ? { dayItemSequence: p.item.dayItemSequence } : {}),
      ...(p.item.quotationSequence !== undefined ? { quotationSequence: p.item.quotationSequence } : {}),
      destination: p.item.destination || p.item.destinationName || booking?.destination,
      hub: p.item.hub || p.item.city,
      serviceDate: p.item.serviceDate || p.item.travelDate || booking?.travelStartDate,
      netCost: p.netCost,
      originalNetCost: p.originalNetCost,
      originalNetCurrency: p.originalNetCurrency,
      ...(p.originalNetCurrency !== targetCurrency
        ? {
            appliedFxRate: p.appliedFxRate,
            fxRateTimestamp: p.fxRateTimestamp,
            fxSource: p.fxSource,
            convertedNetCost: p.netCost
          }
        : {}),
      sellingPrice: p.sellingPrice,
      allocatedCommercialPrice: allocatedPrice,
      marginAmount: m.marginAmount,
      marginPercent: m.marginPercent,
      currency: targetCurrency,
      confirmationStatus: (p.item.supplierAllocationStatus || 'Supplier Selected') as SupplierAllocationStatus,
      itemConfirmationRef: p.item.supplierConfirmationRef
    };
  });

  const sumAllocatedCents = itemAllocations.reduce((acc, a) => acc + toCents(a.allocatedCommercialPrice), 0);
  const reconciliationDelta = fromCents(normalizedTargetCents - sumAllocatedCents);
  const totalMargin = calculateMarginMetrics(totalNetCost, normalizedConsolidatedPrice);

  return {
    valid: errors.length === 0 && reconciliationDelta === 0,
    errors,
    currency: targetCurrency,
    sourceCurrencies: currCheck.detectedCurrencies,
    ...(fxSnap ? { fxSnapshot: fxSnap } : {}),
    allocationMethod,
    totalNetCost,
    totalSellingPrice,
    consolidatedCommercialPrice: normalizedConsolidatedPrice,
    totalMarginAmount: totalMargin.marginAmount,
    totalMarginPercent: totalMargin.marginPercent,
    reconciliationDelta,
    itemAllocations
  };
}

// ============================================================================
// DUPLICATE ACTIVE ALLOCATION GUARD
// ============================================================================

export function isItemInActiveConsolidatedAllocation(
  item: BookingItem,
  existingAllocations: SupplierAllocationRecord[] = []
): { inActiveAllocation: boolean; allocationId?: string; supplierName?: string } {
  const activeStatuses = new Set(['ALLOCATED', 'CONFIRMED', 'SENT_TO_SUPPLIER', 'AWAITING_CONFIRMATION', 'AMENDMENT_REQUIRED', 'COMPLETED']);

  if (item.consolidatedAllocationId) {
    const parent = existingAllocations.find(a => a.id === item.consolidatedAllocationId);
    if (!parent || activeStatuses.has(parent.status)) {
      return {
        inActiveAllocation: true,
        allocationId: item.consolidatedAllocationId,
        supplierName: parent?.supplierNameSnapshot || item.supplierName
      };
    }
  }

  for (const alloc of existingAllocations) {
    if (alloc.allocationType !== 'CONSOLIDATED') continue;
    if (!activeStatuses.has(alloc.status)) continue;
    if (alloc.serviceItemIds?.includes(item.id) || alloc.serviceItemId === item.id) {
      return {
        inActiveAllocation: true,
        allocationId: alloc.id,
        supplierName: alloc.supplierNameSnapshot
      };
    }
  }

  return { inActiveAllocation: false };
}

export function isItemEligibleForNewConsolidatedAllocation(
  item: BookingItem,
  existingAllocations: SupplierAllocationRecord[] = []
): { eligible: boolean; reason?: string } {
  if (item.isCancelled || item.operationalStatus === 'Cancelled') {
    return { eligible: false, reason: 'Cancelled Service Items cannot be allocated.' };
  }

  const consolidatedCheck = isItemInActiveConsolidatedAllocation(item, existingAllocations);
  if (consolidatedCheck.inActiveAllocation) {
    return {
      eligible: false,
      reason: `Already linked to active Consolidated Allocation ${consolidatedCheck.allocationId} (${consolidatedCheck.supplierName || 'Allocated Supplier'}).`
    };
  }

  const hasActiveIndividualAllocation = Boolean(
    (item.supplierId || item.supplierName) &&
    item.supplierAllocationStatus &&
    !['Not Allocated', 'Pending Allocation', 'Allocation Pending', 'Cancelled', 'Supplier Cancelled', 'Rejected by Supplier'].includes(item.supplierAllocationStatus)
  );

  if (hasActiveIndividualAllocation) {
    return {
      eligible: false,
      reason: `Already allocated individually to "${item.supplierName}" (${item.supplierAllocationStatus}). Unallocate first to include in a consolidated allocation.`
    };
  }

  return { eligible: true };
}
