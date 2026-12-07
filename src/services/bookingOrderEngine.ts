import {
  Booking,
  BookingItem,
  BookingOrder,
  BookingOrderAllocationLinkType,
  BookingOrderEmailRecord,
  BookingOrderItem,
  BookingOrderStatus,
  BookingOrderVersionEntry,
  BookingOrderVersionSnapshot,
  CentralCompanyProfile,
  CurrencyCode,
  Hotel,
  OrderFxSnapshot,
  Product,
  Supplier,
  SupplierAllocationRecord,
  User
} from '../types';
import {
  formatPassengerBreakdown,
  formatRichContentForDisplay,
  hydrateBookingServiceItem,
  HydratedBookingServiceItem
} from './bookingOperationsSyncService';
import {
  convertServiceAmountWithCentralFx,
  getCurrencyPrecision,
  groupItemsByItineraryDay,
  sortItemsByQuotationSequence
} from './supplierAllocationEngine';
import { sanitizeRichText } from '../utils/richTextFormatter';

// ============================================================================
// AUTHORITATIVE SUPPLIER BOOKING ORDER ENGINE
// Pure, deterministic domain engine for:
//   1. Creating & hydrating Supplier Booking Orders from Booking Service Items
//   2. Strictly isolating Supplier Nett Cost (ZERO customer selling prices / margins)
//   3. Linking to Individual or Consolidated Supplier Allocations
//   4. Diff-gated explicit versioning (v1, v2, ... ONLY on explicit Save with real diffs)
//   5. Status lifecycle transitions (DRAFT / GENERATED / SENT_TO_SUPPLIER / CONFIRMED / CANCELLED)
//   6. Generating structured Excel-style HTML & plain-text Supplier Booking Order emails
// ============================================================================

export function roundOrderMoney(amount: number, currency: CurrencyCode | string = 'USD'): number {
  const num = Number.isFinite(amount) ? amount : 0;
  const zeroDec = ['JPY', 'IDR', 'KRW', 'VND'].includes(String(currency || '').toUpperCase());
  const factor = zeroDec ? 1 : 100;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

export function formatOrderMoney(amount: number, currency: CurrencyCode | string = 'USD'): string {
  const cur = String(currency || 'USD').toUpperCase();
  const zeroDec = ['JPY', 'IDR', 'KRW', 'VND'].includes(cur);
  const numeric = Number.isFinite(amount) ? amount : 0;
  return `${cur} ${numeric.toLocaleString('en-US', {
    minimumFractionDigits: zeroDec ? 0 : 2,
    maximumFractionDigits: zeroDec ? 0 : 2
  })}`;
}

export interface DuplicateOrderWarning {
  hasDuplicates: boolean;
  overlappingOrders: Array<{
    orderId: string;
    orderNumber: string;
    version: number;
    status: BookingOrderStatus;
    supplierName: string;
    overlappingItemIds: string[];
    overlappingItemNames: string[];
  }>;
}

/**
 * Checks if any selected Service Items are already covered by active (non-cancelled, non-superseded)
 * Booking Orders so Admin receives a clear duplicate-generation notice while still retaining control.
 */
export function findExistingOrdersForItems(
  existingOrders: BookingOrder[],
  serviceItemIds: string[],
  excludeOrderId?: string
): DuplicateOrderWarning {
  const selectedSet = new Set(serviceItemIds);
  const overlappingOrders: DuplicateOrderWarning['overlappingOrders'] = [];

  for (const order of existingOrders || []) {
    if (!order || order.id === excludeOrderId) continue;
    if (order.status === 'CANCELLED' || order.status === 'SUPERSEDED') continue;
    const matchedIds = (order.serviceItemIds || []).filter(id => selectedSet.has(id));
    if (matchedIds.length > 0) {
      const matchedNames = (order.items || [])
        .filter(it => matchedIds.includes(it.serviceItemId))
        .map(it => it.productName);
      overlappingOrders.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        version: order.version || 1,
        status: order.status,
        supplierName: order.supplierName,
        overlappingItemIds: matchedIds,
        overlappingItemNames: matchedNames
      });
    }
  }

  return {
    hasDuplicates: overlappingOrders.length > 0,
    overlappingOrders
  };
}

function resolveSupplierForDraft(params: {
  selectedItems: BookingItem[];
  linkedConsolidated: SupplierAllocationRecord | null;
  suppliers: Supplier[];
}): {
  supplierId?: string;
  supplierName: string;
  supplierEmail?: string;
  supplierPhone?: string;
  supplierContactPerson?: string;
  hasMixedSuppliers: boolean;
} {
  const { selectedItems, linkedConsolidated, suppliers } = params;
  const supplierById = new Map<string, Supplier>();
  suppliers.forEach(s => { if (s?.id) supplierById.set(s.id, s); });

  if (linkedConsolidated) {
    const sup = linkedConsolidated.supplierId ? supplierById.get(linkedConsolidated.supplierId) : undefined;
    return {
      supplierId: linkedConsolidated.supplierId,
      supplierName: linkedConsolidated.supplierNameSnapshot || sup?.name || 'Consolidated Supplier',
      supplierEmail: (sup as any)?.primaryContact?.email || sup?.email,
      supplierPhone: (sup as any)?.primaryContact?.phone || sup?.phone,
      supplierContactPerson: (sup as any)?.primaryContact?.name || sup?.contactPerson,
      hasMixedSuppliers: false
    };
  }

  const supplierIds = Array.from(
    new Set(selectedItems.map(i => (i.supplierId || '').trim()).filter(Boolean))
  );
  const supplierNames = Array.from(
    new Set(selectedItems.map(i => (i.supplierName || '').trim()).filter(Boolean))
  );

  const primaryId = supplierIds.length === 1 ? supplierIds[0] : supplierIds[0];
  const sup = primaryId ? supplierById.get(primaryId) : undefined;
  const primaryItem = selectedItems.find(i => i.supplierId === primaryId) || selectedItems[0];

  const resolvedName =
    supplierNames.length > 1
      ? `${sup?.name || primaryItem?.supplierName || 'Primary Supplier'} (+${supplierNames.length - 1} other)`
      : sup?.name || primaryItem?.supplierName || 'Supplier Pending Allocation';

  return {
    supplierId: primaryId || undefined,
    supplierName: resolvedName,
    supplierEmail: (sup as any)?.primaryContact?.email || sup?.email || primaryItem?.supplierEmail,
    supplierPhone: (sup as any)?.primaryContact?.phone || sup?.phone || primaryItem?.supplierPhone,
    supplierContactPerson: (sup as any)?.primaryContact?.name || sup?.contactPerson || primaryItem?.supplierContact,
    hasMixedSuppliers: supplierIds.length > 1 || supplierNames.length > 1
  };
}

function buildOrderItemFromHydrated(params: {
  rawItem: BookingItem;
  hydrated: HydratedBookingServiceItem;
  linkedConsolidated: SupplierAllocationRecord | null;
  targetCurrency: CurrencyCode;
  fallbackCurrency: CurrencyCode;
  orderContextLabel: string;
}): {
  ok: boolean;
  error?: string;
  item?: BookingOrderItem;
  appliedPair?: { key: string; rate: number; source: string; timestamp: string };
} {
  const { rawItem, hydrated, linkedConsolidated, targetCurrency, fallbackCurrency, orderContextLabel } = params;

  const allocDist = linkedConsolidated?.itemAllocations?.find(
    a => a.serviceItemId === rawItem.id
  );

  // Strictly resolve immutable source Supplier Nett Cost & Source Currency ONLY — NEVER customer sellingPrice/margin
  let sourceTotalNett = 0;
  let sourceCurrency: CurrencyCode = fallbackCurrency;

  if (allocDist && typeof allocDist.allocatedCommercialPrice === 'number' && allocDist.allocatedCommercialPrice > 0) {
    sourceTotalNett = allocDist.allocatedCommercialPrice;
    sourceCurrency = (allocDist.currency || linkedConsolidated?.currency || rawItem.supplierCurrency || fallbackCurrency) as CurrencyCode;
  } else if (typeof rawItem.allocatedCommercialPrice === 'number' && rawItem.allocatedCommercialPrice > 0) {
    sourceTotalNett = rawItem.allocatedCommercialPrice;
    sourceCurrency = (linkedConsolidated?.currency || rawItem.originalNetCurrency || rawItem.supplierCurrency || fallbackCurrency) as CurrencyCode;
  } else if (hydrated.resolvedHasNetPrice && hydrated.resolvedNetPrice > 0) {
    sourceTotalNett = hydrated.resolvedOriginalNetPrice ?? hydrated.resolvedNetPrice;
    sourceCurrency = (
      hydrated.resolvedOriginalNetCurrency ||
      hydrated.resolvedNetCurrency ||
      rawItem.originalNetCurrency ||
      rawItem.supplierCurrency ||
      rawItem.currency ||
      fallbackCurrency
    ) as CurrencyCode;
  } else if (typeof rawItem.supplierPrice === 'number' && rawItem.supplierPrice > 0) {
    sourceTotalNett = rawItem.supplierPrice;
    sourceCurrency = (rawItem.originalNetCurrency || rawItem.supplierCurrency || rawItem.currency || fallbackCurrency) as CurrencyCode;
  } else if (typeof rawItem.netPrice === 'number' && rawItem.netPrice > 0) {
    sourceTotalNett = rawItem.netPrice;
    sourceCurrency = (rawItem.originalNetCurrency || rawItem.supplierCurrency || rawItem.currency || fallbackCurrency) as CurrencyCode;
  } else if (typeof rawItem.unitNetPrice === 'number' && rawItem.unitNetPrice > 0) {
    sourceTotalNett = rawItem.unitNetPrice;
    sourceCurrency = (rawItem.originalNetCurrency || rawItem.supplierCurrency || rawItem.currency || fallbackCurrency) as CurrencyCode;
  } else {
    sourceCurrency = (
      hydrated.resolvedOriginalNetCurrency ||
      hydrated.resolvedNetCurrency ||
      rawItem.originalNetCurrency ||
      rawItem.supplierCurrency ||
      rawItem.currency ||
      fallbackCurrency
    ) as CurrencyCode;
  }

  const quantity = Math.max(1, Number((rawItem as any).quantity ?? 1) || 1);
  const roundedOriginalNett = roundOrderMoney(sourceTotalNett, sourceCurrency);

  let roundedTotalNett = 0;
  let appliedFxRate = 1;
  let fxRateTimestamp = new Date().toISOString();
  let fxSource = 'IDENTITY';
  let roundingPrecision = getCurrencyPrecision(targetCurrency);
  let appliedPair: { key: string; rate: number; source: string; timestamp: string } | undefined;

  if (roundedOriginalNett > 0) {
    const conv = convertServiceAmountWithCentralFx(roundedOriginalNett, sourceCurrency, targetCurrency, {
      pricingSnapshotId: hydrated.pricingSnapshotId,
      contextLabel: `${orderContextLabel}:${rawItem.id}`
    });
    if (!conv.valid) {
      return {
        ok: false,
        error: conv.error || `Approved FX rate unavailable for ${sourceCurrency} -> ${targetCurrency}.`
      };
    }
    roundedTotalNett = roundOrderMoney(conv.convertedAmount, targetCurrency);
    appliedFxRate = conv.appliedFxRate;
    fxRateTimestamp = conv.fxRateTimestamp;
    fxSource = conv.fxSource;
    roundingPrecision = conv.roundingPrecision;
    if (sourceCurrency !== targetCurrency) {
      appliedPair = {
        key: `${sourceCurrency}->${targetCurrency}`,
        rate: conv.appliedFxRate,
        source: conv.fxSource,
        timestamp: conv.fxRateTimestamp
      };
    }
  }

  const individualNettPrice =
    roundedTotalNett > 0
      ? roundOrderMoney(roundedTotalNett / quantity, targetCurrency)
      : 0;
  const isPendingSupplierCost = roundedTotalNett <= 0;

  const allocationType: BookingOrderAllocationLinkType = linkedConsolidated
    ? 'CONSOLIDATED'
    : rawItem.supplierId || rawItem.supplierName
    ? 'INDIVIDUAL'
    : 'NONE';

  const item: BookingOrderItem = {
    serviceItemId: rawItem.id,
    productId: rawItem.productId,
    productName: hydrated.productName || rawItem.productName,
    ...(hydrated.resolvedQuotationId ? { quotationId: hydrated.resolvedQuotationId } : {}),
    ...(hydrated.resolvedQuotationVersionId ? { quotationVersionId: hydrated.resolvedQuotationVersionId } : {}),
    ...(hydrated.resolvedQuotationItemId ? { quotationItemId: hydrated.resolvedQuotationItemId } : {}),
    ...(hydrated.resolvedDaySequence !== undefined
      ? { daySequence: hydrated.resolvedDaySequence }
      : rawItem.daySequence !== undefined
      ? { daySequence: rawItem.daySequence }
      : {}),
    ...(hydrated.resolvedDayItemSequence !== undefined
      ? { dayItemSequence: hydrated.resolvedDayItemSequence }
      : rawItem.dayItemSequence !== undefined
      ? { dayItemSequence: rawItem.dayItemSequence }
      : {}),
    ...(hydrated.resolvedQuotationSequence !== undefined
      ? { quotationSequence: hydrated.resolvedQuotationSequence }
      : rawItem.quotationSequence !== undefined
      ? { quotationSequence: rawItem.quotationSequence }
      : {}),
    categoryId: hydrated.resolvedCategoryId,
    categoryLabel: hydrated.resolvedCategoryLabel || rawItem.sourceCategoryLabel || rawItem.category || 'Activity',
    destination: hydrated.destination || rawItem.destination || rawItem.destinationName || '',
    cityHub: hydrated.hub || rawItem.cityHub || rawItem.city || '',
    serviceDate: hydrated.resolvedServiceDate || undefined,
    serviceTime:
      hydrated.resolvedTicketEntryTime ||
      hydrated.resolvedPickupTime ||
      hydrated.resolvedStartTime ||
      undefined,
    reportingTime: hydrated.resolvedReportingTime || undefined,
    meetingPoint: hydrated.resolvedMeetingPoint || undefined,
    pickupLocation: hydrated.resolvedPickupLocation || undefined,
    dropoffLocation: hydrated.resolvedDropoffLocation || undefined,
    address: hydrated.resolvedAddress || undefined,
    adults: hydrated.adults,
    children: hydrated.children,
    infants: hydrated.infants,
    totalPax: hydrated.totalPax,
    // Transport-specific fields strictly ONLY for transport services
    ...(hydrated.isTransportService
      ? {
          vehicleType: hydrated.vehicleType,
          vehicleCategory: hydrated.vehicleCategory,
          vehicleSeaterCapacity: hydrated.vehicleSeaterCapacity,
          vehicleCount: hydrated.vehicleCount,
          luggageCapacity: hydrated.luggageCapacity
        }
      : {}),
    // Exact Ticket Tier strictly ONLY if explicitly configured (never defaulted)
    ...(hydrated.resolvedTicketTierId ? { ticketTierId: hydrated.resolvedTicketTierId } : {}),
    ...(hydrated.resolvedTicketTierName ? { ticketTierName: hydrated.resolvedTicketTierName } : {}),
    ...(hydrated.resolvedTicketTierDescription
      ? { ticketTierDescription: hydrated.resolvedTicketTierDescription }
      : {}),
    ...(hydrated.resolvedSelectedOptionsSummary
      ? { selectedOptionsSummary: hydrated.resolvedSelectedOptionsSummary }
      : {}),
    ...(hydrated.resolvedDayNumber !== undefined ? { dayNumber: hydrated.resolvedDayNumber } : {}),
    ...(hydrated.resolvedDayId ? { dayId: hydrated.resolvedDayId, itineraryDayId: hydrated.resolvedDayId } : {}),
    ...(hydrated.resolvedDayTheme ? { dayTheme: hydrated.resolvedDayTheme } : {}),
    ...(hydrated.resolvedDayNarrativeOverview
      ? { dayNarrativeOverview: hydrated.resolvedDayNarrativeOverview }
      : {}),
    ...(hydrated.resolvedDayNarrativeHtml
      ? { dayNarrativeOverviewHtml: hydrated.resolvedDayNarrativeHtml }
      : {}),
    productDescription: hydrated.resolvedDescription || undefined,
    narrativeOverview: hydrated.resolvedNarrative || undefined,
    operationalOverview: hydrated.resolvedOverview || undefined,
    inclusions: hydrated.resolvedInclusions?.length ? [...hydrated.resolvedInclusions] : undefined,
    exclusions: hydrated.resolvedExclusions?.length ? [...hydrated.resolvedExclusions] : undefined,
    operationalInstructions: hydrated.resolvedImportantInstructions || undefined,
    pricingSnapshotId: hydrated.pricingSnapshotId,
    individualNettPrice,
    quantity,
    totalNettPrice: roundedTotalNett,
    currency: targetCurrency,
    originalNettPrice: roundedOriginalNett,
    originalCurrency: sourceCurrency,
    appliedFxRate,
    fxRateTimestamp,
    fxSource,
    roundingPrecision,
    isPendingSupplierCost,
    supplierAllocationId: linkedConsolidated?.id || rawItem.consolidatedAllocationId || undefined,
    allocationType,
    supplierConfirmationRef: rawItem.supplierConfirmationRef || undefined,
    orderItemNotes: rawItem.supplierNotes || undefined
  };

  return { ok: true, item, appliedPair };
}

/**
 * Converts a BookingOrder's monetary values to `targetCurrency` strictly through the central FX engine.
 * Always converts from immutable `originalNettPrice` / `originalCurrency` (never double-converting
 * converted -> converted). Switching JPY -> INR -> USD -> JPY restores exact original JPY amounts.
 * Blocks cleanly without mutating the order if any required FX rate is missing or paused.
 */
export function convertBookingOrderCurrencyWithCentralFx(
  order: BookingOrder,
  targetCurrency: CurrencyCode
): { ok: boolean; error?: string; order?: BookingOrder } {
  const orderedSourceItems = sortItemsByQuotationSequence(order.items || []);
  const appliedRates: Record<string, number> = {};
  let primaryFxSource = 'IDENTITY';
  let snapshotTimestamp = new Date().toISOString();

  const convertedItems: BookingOrderItem[] = [];

  for (const it of orderedSourceItems) {
    const origCur = (it.originalCurrency || it.currency || order.currency || 'USD') as CurrencyCode;
    const origTotal =
      typeof it.originalNettPrice === 'number' && Number.isFinite(it.originalNettPrice)
        ? it.originalNettPrice
        : roundOrderMoney(it.totalNettPrice || 0, origCur);
    const qty = Math.max(1, Number(it.quantity || 1));

    if (it.isPendingSupplierCost && origTotal <= 0) {
      convertedItems.push({
        ...it,
        currency: targetCurrency,
        originalNettPrice: 0,
        originalCurrency: origCur,
        individualNettPrice: 0,
        totalNettPrice: 0,
        appliedFxRate: origCur === targetCurrency ? 1 : undefined,
        roundingPrecision: getCurrencyPrecision(targetCurrency)
      });
      continue;
    }

    const conv = convertServiceAmountWithCentralFx(origTotal, origCur, targetCurrency, {
      pricingSnapshotId: it.pricingSnapshotId,
      contextLabel: `BookingOrder:${order.orderNumber}:${it.serviceItemId}`
    });
    if (!conv.valid) {
      return {
        ok: false,
        error: conv.error || `Approved FX rate unavailable for ${origCur} -> ${targetCurrency}.`
      };
    }

    if (origCur !== targetCurrency) {
      appliedRates[`${origCur}->${targetCurrency}`] = conv.appliedFxRate;
      primaryFxSource = conv.fxSource;
      snapshotTimestamp = conv.fxRateTimestamp;
    }

    const convertedTotal = roundOrderMoney(conv.convertedAmount, targetCurrency);
    const convertedUnit = convertedTotal > 0 ? roundOrderMoney(convertedTotal / qty, targetCurrency) : 0;

    convertedItems.push({
      ...it,
      currency: targetCurrency,
      individualNettPrice: convertedUnit,
      totalNettPrice: convertedTotal,
      originalNettPrice: origTotal,
      originalCurrency: origCur,
      appliedFxRate: conv.appliedFxRate,
      fxRateTimestamp: conv.fxRateTimestamp,
      fxSource: conv.fxSource,
      roundingPrecision: conv.roundingPrecision,
      isPendingSupplierCost: convertedTotal <= 0 && !order.useConsolidatedPrice
    });
  }

  let nextConsolidatedNettPrice: number | undefined = order.consolidatedNettPrice;
  let nextConsolidatedOriginalNettPrice = order.consolidatedOriginalNettPrice;
  let nextConsolidatedOriginalCurrency = order.consolidatedOriginalCurrency;

  if (order.consolidatedNettPrice !== undefined) {
    const origConsolCur = (order.consolidatedOriginalCurrency || order.currency || 'USD') as CurrencyCode;
    const origConsolVal =
      typeof order.consolidatedOriginalNettPrice === 'number' && Number.isFinite(order.consolidatedOriginalNettPrice)
        ? order.consolidatedOriginalNettPrice
        : roundOrderMoney(order.consolidatedNettPrice, origConsolCur);

    const convConsol = convertServiceAmountWithCentralFx(origConsolVal, origConsolCur, targetCurrency, {
      contextLabel: `BookingOrder:${order.orderNumber}:CONSOLIDATED_TOTAL`
    });
    if (!convConsol.valid) {
      return {
        ok: false,
        error: convConsol.error || `Approved FX rate unavailable for ${origConsolCur} -> ${targetCurrency}.`
      };
    }
    if (origConsolCur !== targetCurrency) {
      appliedRates[`${origConsolCur}->${targetCurrency}`] = convConsol.appliedFxRate;
      primaryFxSource = convConsol.fxSource;
      snapshotTimestamp = convConsol.fxRateTimestamp;
    }
    nextConsolidatedNettPrice = roundOrderMoney(convConsol.convertedAmount, targetCurrency);
    nextConsolidatedOriginalNettPrice = origConsolVal;
    nextConsolidatedOriginalCurrency = origConsolCur;
  }

  const sumLineNett = roundOrderMoney(
    convertedItems.reduce((sum, it) => sum + (it.isPendingSupplierCost ? 0 : it.totalNettPrice), 0),
    targetCurrency
  );
  const useConsolidated = Boolean(
    order.useConsolidatedPrice && nextConsolidatedNettPrice !== undefined && nextConsolidatedNettPrice > 0
  );
  const finalTotal = useConsolidated && nextConsolidatedNettPrice !== undefined ? nextConsolidatedNettPrice : sumLineNett;

  const fxSnapshot: OrderFxSnapshot = {
    targetCurrency,
    fxSource: primaryFxSource,
    fxRateTimestamp: snapshotTimestamp,
    appliedRates,
    roundingPrecision: getCurrencyPrecision(targetCurrency)
  };

  return {
    ok: true,
    order: {
      ...order,
      currency: targetCurrency,
      items: convertedItems,
      serviceItemIds: convertedItems.map(it => it.serviceItemId),
      totalNettPrice: finalTotal,
      ...(nextConsolidatedNettPrice !== undefined
        ? {
            consolidatedNettPrice: nextConsolidatedNettPrice,
            consolidatedOriginalNettPrice: nextConsolidatedOriginalNettPrice,
            consolidatedOriginalCurrency: nextConsolidatedOriginalCurrency
          }
        : {}),
      useConsolidatedPrice: useConsolidated,
      isPendingSupplierCost: finalTotal <= 0 && convertedItems.every(it => it.totalNettPrice <= 0),
      fxSnapshot
    }
  };
}

export interface BuildDraftBookingOrderParams {
  booking: Booking;
  serviceItemIds: string[];
  existingOrders?: BookingOrder[];
  allocations?: SupplierAllocationRecord[];
  products?: Product[];
  hotels?: Hotel[];
  suppliers?: Supplier[];
  user: User | null;
  editReason?: string;
  targetCurrency?: CurrencyCode;
}

export interface DraftBookingOrderResult {
  ok: boolean;
  error?: string;
  draft?: BookingOrder;
  duplicateWarning?: DuplicateOrderWarning;
  warnings: string[];
}

/**
 * Generates an unsaved draft BookingOrder from the selected active Service Items of a Booking.
 * Reads ONLY Supplier Nett Cost and operational content (including Quotation Narrative & Overview).
 */
export function buildDraftBookingOrder(params: BuildDraftBookingOrderParams): DraftBookingOrderResult {
  const {
    booking,
    serviceItemIds,
    existingOrders = [],
    allocations = [],
    products = [],
    hotels = [],
    suppliers = [],
    user
  } = params;

  const uniqueIds = Array.from(new Set((serviceItemIds || []).map(id => String(id).trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { ok: false, error: 'Select at least one active Service Item to generate a Booking Order.', warnings: [] };
  }

  const bookingItems = Array.isArray(booking.items) ? booking.items : [];
  const rawMatchedItems = uniqueIds
    .map(id => bookingItems.find(it => it.id === id))
    .filter((it): it is BookingItem => Boolean(it));

  if (rawMatchedItems.length !== uniqueIds.length) {
    return {
      ok: false,
      error: 'One or more selected Service Items could not be found on this booking.',
      warnings: []
    };
  }

  // Strictly enforce exact original quotation sequence (NEVER selection click order or alphabetical)
  const selectedRawItems = sortItemsByQuotationSequence(rawMatchedItems);
  const orderedServiceItemIds = selectedRawItems.map(it => it.id);

  const cancelledItems = selectedRawItems.filter(
    it => it.isCancelled || it.operationalStatus === 'Cancelled' || it.supplierStatus === 'CANCELLED'
  );
  if (cancelledItems.length > 0) {
    return {
      ok: false,
      error: `Cannot include cancelled service item(s): ${cancelledItems.map(c => c.productName).join(', ')}.`,
      warnings: []
    };
  }

  const warnings: string[] = [];

  // Detect linked Consolidated Supplier Allocation if items belong to one
  const consolidatedIds = Array.from(
    new Set(selectedRawItems.map(it => it.consolidatedAllocationId).filter((v): v is string => Boolean(v)))
  );
  const activeConsolidatedAlloc =
    consolidatedIds.length === 1
      ? (allocations || []).find(a => a.id === consolidatedIds[0] && a.status !== 'CANCELLED' && a.status !== 'REMOVED') ||
        (booking.consolidatedAllocations || []).find(
          a => a.id === consolidatedIds[0] && a.status !== 'CANCELLED' && a.status !== 'REMOVED'
        ) ||
        null
      : null;

  const hasCommercialMismatch =
    consolidatedIds.length > 1 ||
    (consolidatedIds.length === 1 && selectedRawItems.some(it => !it.consolidatedAllocationId));

  if (consolidatedIds.length > 1) {
    warnings.push('Selected items belong to multiple Consolidated Supplier Allocations. Verify supplier & commercial totals carefully.');
  } else if (hasCommercialMismatch) {
    warnings.push('Selection mixes items inside and outside a Consolidated Supplier Allocation.');
  }

  const productMap = new Map<string, Product>();
  products.forEach(p => { if (p?.id) productMap.set(p.id, p); });
  const hotelMap = new Map<string, Hotel>();
  hotels.forEach(h => { if (h?.id) hotelMap.set(h.id, h); });

  const currencies = Array.from(
    new Set(
      selectedRawItems.map(
        it =>
          (it.originalNetCurrency ||
            it.supplierCurrency ||
            activeConsolidatedAlloc?.currency ||
            it.currency ||
            booking.currency ||
            'USD') as CurrencyCode
      )
    )
  );
  const orderCurrency = (
    params.targetCurrency ||
    activeConsolidatedAlloc?.currency ||
    currencies[0] ||
    booking.currency ||
    'USD'
  ) as CurrencyCode;

  if (currencies.length > 1) {
    warnings.push(
      `Multiple source supplier cost currencies detected (${currencies.join(', ')}). All amounts converted to ${orderCurrency} via central FX engine.`
    );
  }

  const supplierMeta = resolveSupplierForDraft({
    selectedItems: selectedRawItems,
    linkedConsolidated: activeConsolidatedAlloc,
    suppliers
  });
  if (supplierMeta.hasMixedSuppliers) {
    warnings.push('Selected Service Items currently reference different suppliers. Confirm the primary recipient supplier before dispatching.');
  }

  const appliedRates: Record<string, number> = {};
  let primaryFxSource = 'IDENTITY';
  let snapshotTimestamp = new Date().toISOString();
  const orderItems: BookingOrderItem[] = [];

  for (const raw of selectedRawItems) {
    const prod = raw.productId ? productMap.get(raw.productId) || null : null;
    const hotel = (raw.hotelId || raw.productId) ? hotelMap.get(raw.hotelId || raw.productId) || null : null;
    const hydrated = hydrateBookingServiceItem(raw, booking, prod, hotel);
    const builtItem = buildOrderItemFromHydrated({
      rawItem: raw,
      hydrated,
      linkedConsolidated: activeConsolidatedAlloc,
      targetCurrency: orderCurrency,
      fallbackCurrency: (booking.currency || 'USD') as CurrencyCode,
      orderContextLabel: `DraftBookingOrder:${booking.bookingReference}`
    });
    if (!builtItem.ok || !builtItem.item) {
      return {
        ok: false,
        error: builtItem.error || `FX conversion failed for "${raw.productName}" into ${orderCurrency}.`,
        warnings
      };
    }
    if (builtItem.appliedPair) {
      appliedRates[builtItem.appliedPair.key] = builtItem.appliedPair.rate;
      primaryFxSource = builtItem.appliedPair.source;
      snapshotTimestamp = builtItem.appliedPair.timestamp;
    }
    orderItems.push(builtItem.item);
  }

  const itemTotalNett = roundOrderMoney(
    orderItems.reduce((sum, it) => sum + (it.isPendingSupplierCost ? 0 : it.totalNettPrice), 0),
    orderCurrency
  );

  let consolidatedNettPrice: number | undefined;
  let consolidatedOriginalNettPrice: number | undefined;
  let consolidatedOriginalCurrency: CurrencyCode | undefined;

  if (activeConsolidatedAlloc && typeof activeConsolidatedAlloc.consolidatedCommercialPrice === 'number') {
    const allocCur = (activeConsolidatedAlloc.currency || booking.currency || 'USD') as CurrencyCode;
    const origConsol = roundOrderMoney(activeConsolidatedAlloc.consolidatedCommercialPrice, allocCur);
    consolidatedOriginalNettPrice = origConsol;
    consolidatedOriginalCurrency = allocCur;
    const convConsol = convertServiceAmountWithCentralFx(origConsol, allocCur, orderCurrency, {
      contextLabel: `DraftBookingOrder:${booking.bookingReference}:CONSOLIDATED`
    });
    if (!convConsol.valid) {
      return {
        ok: false,
        error: convConsol.error || `Approved FX rate unavailable for ${allocCur} -> ${orderCurrency}.`,
        warnings
      };
    }
    if (allocCur !== orderCurrency) {
      appliedRates[`${allocCur}->${orderCurrency}`] = convConsol.appliedFxRate;
      primaryFxSource = convConsol.fxSource;
      snapshotTimestamp = convConsol.fxRateTimestamp;
    }
    consolidatedNettPrice = roundOrderMoney(convConsol.convertedAmount, orderCurrency);
  }

  const useConsolidatedPrice = Boolean(consolidatedNettPrice && consolidatedNettPrice > 0 && !hasCommercialMismatch);
  const totalNettPrice = useConsolidatedPrice && consolidatedNettPrice ? consolidatedNettPrice : itemTotalNett;
  const isPendingSupplierCost = orderItems.every(it => it.isPendingSupplierCost) && !useConsolidatedPrice;

  if (orderItems.some(it => it.isPendingSupplierCost) && !useConsolidatedPrice) {
    warnings.push('One or more selected activities are marked "Pending Supplier Cost" because Nett Price has not yet been recorded.');
  }

  const fxSnapshot: OrderFxSnapshot = {
    targetCurrency: orderCurrency,
    fxSource: primaryFxSource,
    fxRateTimestamp: snapshotTimestamp,
    appliedRates,
    roundingPrecision: getCurrencyPrecision(orderCurrency)
  };

  // CRITICAL: Do NOT prefill Booking Order quotationNarrativeOverview from Journey-level
  // booking.itineraryOverview or booking.bookingNarrative. Each order item carries its own
  // authoritative individual Day-wise Narrative & Overview (dayNumber, dayId, dayNarrativeOverview).
  const quotationNarrativeOverview = '';

  const duplicateWarning = findExistingOrdersForItems(existingOrders, orderedServiceItemIds);
  if (duplicateWarning.hasDuplicates) {
    const refs = duplicateWarning.overlappingOrders.map(o => `${o.orderNumber} (v${o.version}, ${o.status})`).join(', ');
    warnings.push(`Duplicate Order Notice: Active Booking Order(s) already cover selected activities: ${refs}.`);
  }

  const now = new Date().toISOString();
  const actorId = user?.id || 'ops-admin';
  const actorName = user?.displayName || user?.name || user?.email || 'Operations Desk';

  const allocationType: BookingOrderAllocationLinkType = activeConsolidatedAlloc
    ? 'CONSOLIDATED'
    : supplierMeta.supplierId || (supplierMeta.supplierName && supplierMeta.supplierName !== 'Supplier Pending Allocation')
    ? 'INDIVIDUAL'
    : 'NONE';

  const adults = booking.customer?.totalAdults ?? 0;
  const children = booking.customer?.totalChildren ?? 0;
  const infants = booking.customer?.totalInfants ?? 0;
  const totalBookingPax =
    adults + children + infants ||
    orderItems.reduce((m, it) => Math.max(m, it.totalPax), 0);

  const seq = (existingOrders?.length || 0) + 1;
  const orderNumber = `BO-${(booking.bookingReference || 'BK').replace(/[^A-Z0-9-]/gi, '').slice(-10)}-${String(seq).padStart(2, '0')}`;
  const orderId = `bo-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

  const draft: BookingOrder = {
    id: orderId,
    orderNumber,
    version: 1,
    bookingId: booking.id,
    bookingReference: booking.bookingReference,
    status: 'DRAFT',
    allocationType,
    supplierAllocationId: activeConsolidatedAlloc?.id,
    supplierId: supplierMeta.supplierId,
    supplierName: supplierMeta.supplierName,
    supplierEmail: supplierMeta.supplierEmail,
    supplierPhone: supplierMeta.supplierPhone,
    supplierContactPerson: supplierMeta.supplierContactPerson,
    destination: booking.destination || booking.destinationName || orderItems[0]?.destination || '',
    travelStartDate: booking.travelStartDate || orderItems[0]?.serviceDate,
    travelEndDate: booking.travelEndDate || orderItems[orderItems.length - 1]?.serviceDate,
    leadTravelerName: booking.customer?.leadTravelerName || booking.customer?.name || booking.customer?.bookerName || '',
    totalBookingPax,
    quotationNarrativeOverview: quotationNarrativeOverview || undefined,
    serviceItemIds: orderedServiceItemIds,
    items: orderItems,
    currency: orderCurrency,
    totalNettPrice,
    ...(consolidatedNettPrice !== undefined
      ? {
          consolidatedNettPrice,
          consolidatedOriginalNettPrice,
          consolidatedOriginalCurrency
        }
      : {}),
    fxSnapshot,
    useConsolidatedPrice,
    isPendingSupplierCost,
    hasCommercialMismatch: hasCommercialMismatch || currencies.length > 1,
    specialOperationalNotes: booking.customer?.specialRequests || undefined,
    supplierTermsNotes: activeConsolidatedAlloc?.supplierNotes || undefined,
    versionHistory: [],
    documents: [],
    emailHistory: [],
    createdBy: actorId,
    createdByName: actorName,
    createdAt: now,
    updatedBy: actorId,
    updatedByName: actorName,
    updatedAt: now
  };

  return {
    ok: true,
    draft,
    duplicateWarning,
    warnings
  };
}

/**
 * Extracts normalized snapshot from a BookingOrder for deterministic diff comparison
 * and historical version storage.
 */
export function buildOrderVersionSnapshot(order: BookingOrder): BookingOrderVersionSnapshot {
  const orderedItems = sortItemsByQuotationSequence(order.items || []);
  return {
    supplierId: order.supplierId || undefined,
    supplierName: (order.supplierName || '').trim(),
    supplierEmail: order.supplierEmail?.trim() || undefined,
    supplierPhone: order.supplierPhone?.trim() || undefined,
    supplierContactPerson: order.supplierContactPerson?.trim() || undefined,
    allocationType: order.allocationType,
    supplierAllocationId: order.supplierAllocationId || undefined,
    currency: order.currency,
    totalNettPrice: roundOrderMoney(order.totalNettPrice, order.currency),
    consolidatedNettPrice:
      order.consolidatedNettPrice !== undefined
        ? roundOrderMoney(order.consolidatedNettPrice, order.currency)
        : undefined,
    ...(order.consolidatedOriginalNettPrice !== undefined
      ? { consolidatedOriginalNettPrice: order.consolidatedOriginalNettPrice }
      : {}),
    ...(order.consolidatedOriginalCurrency
      ? { consolidatedOriginalCurrency: order.consolidatedOriginalCurrency }
      : {}),
    ...(order.fxSnapshot ? { fxSnapshot: { ...order.fxSnapshot, appliedRates: { ...order.fxSnapshot.appliedRates } } } : {}),
    useConsolidatedPrice: Boolean(order.useConsolidatedPrice),
    isPendingSupplierCost: Boolean(order.isPendingSupplierCost),
    quotationNarrativeOverview: order.quotationNarrativeOverview?.trim() || undefined,
    specialOperationalNotes: order.specialOperationalNotes?.trim() || undefined,
    supplierTermsNotes: order.supplierTermsNotes?.trim() || undefined,
    amendmentNotice: order.amendmentNotice?.trim() || undefined,
    items: orderedItems.map(it => ({
      ...it,
      inclusions: it.inclusions ? [...it.inclusions] : undefined,
      exclusions: it.exclusions ? [...it.exclusions] : undefined
    }))
  };
}

/**
 * Computes human-readable field & item differences between two BookingOrder snapshots.
 * Used strictly to gate version bumps: preview, PDF download, Excel export, or no-op Save
 * NEVER increment the version number.
 */
export function diffBookingOrderSnapshots(
  prevSnap: BookingOrderVersionSnapshot,
  nextSnap: BookingOrderVersionSnapshot
): { hasChanges: boolean; changeSummary: string[] } {
  const changes: string[] = [];

  const checkStr = (label: string, a?: string | null, b?: string | null) => {
    const na = String(a ?? '').trim();
    const nb = String(b ?? '').trim();
    if (na !== nb) changes.push(label);
  };

  checkStr('Supplier Name', prevSnap.supplierName, nextSnap.supplierName);
  checkStr('Supplier Email', prevSnap.supplierEmail, nextSnap.supplierEmail);
  checkStr('Supplier Phone', prevSnap.supplierPhone, nextSnap.supplierPhone);
  checkStr('Supplier Contact', prevSnap.supplierContactPerson, nextSnap.supplierContactPerson);
  checkStr('Currency', prevSnap.currency, nextSnap.currency);
  checkStr('Quotation Narrative & Overview', prevSnap.quotationNarrativeOverview, nextSnap.quotationNarrativeOverview);
  checkStr('Special Operational Notes', prevSnap.specialOperationalNotes, nextSnap.specialOperationalNotes);
  checkStr('Supplier Terms / Notes', prevSnap.supplierTermsNotes, nextSnap.supplierTermsNotes);
  checkStr('Amendment Notice', prevSnap.amendmentNotice, nextSnap.amendmentNotice);

  if (Number(prevSnap.totalNettPrice || 0) !== Number(nextSnap.totalNettPrice || 0)) {
    changes.push(`Total Nett Cost (${prevSnap.totalNettPrice} -> ${nextSnap.totalNettPrice})`);
  }
  if (Boolean(prevSnap.useConsolidatedPrice) !== Boolean(nextSnap.useConsolidatedPrice)) {
    changes.push('Pricing View Mode (Individual vs Consolidated)');
  }

  const prevItemsMap = new Map(prevSnap.items.map(it => [it.serviceItemId, it]));
  const nextItemsMap = new Map(nextSnap.items.map(it => [it.serviceItemId, it]));

  if (prevSnap.items.length !== nextSnap.items.length) {
    changes.push(`Service Items Count (${prevSnap.items.length} -> ${nextSnap.items.length})`);
  }

  for (const [id, nextIt] of nextItemsMap.entries()) {
    const prevIt = prevItemsMap.get(id);
    if (!prevIt) {
      changes.push(`Added Activity (${nextIt.productName})`);
      continue;
    }
    const itemDiffs: string[] = [];
    if (prevIt.individualNettPrice !== nextIt.individualNettPrice) itemDiffs.push('Nett Price');
    if (prevIt.quantity !== nextIt.quantity) itemDiffs.push('Quantity');
    if (prevIt.totalNettPrice !== nextIt.totalNettPrice) itemDiffs.push('Total Nett');
    if ((prevIt.serviceDate || '') !== (nextIt.serviceDate || '')) itemDiffs.push('Service Date');
    if ((prevIt.serviceTime || '') !== (nextIt.serviceTime || '')) itemDiffs.push('Service Time');
    if ((prevIt.reportingTime || '') !== (nextIt.reportingTime || '')) itemDiffs.push('Reporting Time');
    if ((prevIt.meetingPoint || '') !== (nextIt.meetingPoint || '')) itemDiffs.push('Meeting Point');
    if ((prevIt.pickupLocation || '') !== (nextIt.pickupLocation || '')) itemDiffs.push('Pickup');
    if ((prevIt.dropoffLocation || '') !== (nextIt.dropoffLocation || '')) itemDiffs.push('Drop-off');
    if ((prevIt.vehicleType || '') !== (nextIt.vehicleType || '')) itemDiffs.push('Vehicle Type');
    if ((prevIt.ticketTierName || '') !== (nextIt.ticketTierName || '')) itemDiffs.push('Ticket Tier');
    if (prevIt.dayNumber !== nextIt.dayNumber || (prevIt.dayId || '') !== (nextIt.dayId || '')) itemDiffs.push('Itinerary Day');
    if ((prevIt.dayNarrativeOverview || '') !== (nextIt.dayNarrativeOverview || '')) itemDiffs.push('Day-wise Narrative & Overview');
    if ((prevIt.productDescription || '') !== (nextIt.productDescription || '')) itemDiffs.push('Description');
    if ((prevIt.narrativeOverview || '') !== (nextIt.narrativeOverview || '')) itemDiffs.push('Narrative');
    if ((prevIt.operationalOverview || '') !== (nextIt.operationalOverview || '')) itemDiffs.push('Overview');
    if ((prevIt.operationalInstructions || '') !== (nextIt.operationalInstructions || '')) itemDiffs.push('Instructions');
    if ((prevIt.orderItemNotes || '') !== (nextIt.orderItemNotes || '')) itemDiffs.push('Item Notes');
    if (prevIt.adults !== nextIt.adults || prevIt.children !== nextIt.children || prevIt.infants !== nextIt.infants) {
      itemDiffs.push('PAX');
    }
    if (JSON.stringify(prevIt.inclusions || []) !== JSON.stringify(nextIt.inclusions || [])) {
      itemDiffs.push('Inclusions');
    }
    if (JSON.stringify(prevIt.exclusions || []) !== JSON.stringify(nextIt.exclusions || [])) {
      itemDiffs.push('Exclusions');
    }
    if (itemDiffs.length > 0) {
      changes.push(`${nextIt.productName}: ${itemDiffs.join(', ')}`);
    }
  }

  return {
    hasChanges: changes.length > 0,
    changeSummary: changes
  };
}

/**
 * Normalizes line-item & consolidated totals cleanly whenever an Admin edits order items or nett costs.
 * All edits remain isolated to the BookingOrder document (never mutating master Booking or Quotation).
 */
export function recalculateBookingOrderCommercials(order: BookingOrder): BookingOrder {
  const currency = order.currency || 'USD';
  const orderedSourceItems = sortItemsByQuotationSequence(order.items || []);
  const normalizedItems = orderedSourceItems.map(it => {
    const qty = Math.max(1, Number(it.quantity || 1));
    const unitNett = Math.max(0, Number(it.individualNettPrice || 0));
    const lineTotal = roundOrderMoney(unitNett * qty, currency);
    return {
      ...it,
      quantity: qty,
      individualNettPrice: roundOrderMoney(unitNett, currency),
      totalNettPrice: lineTotal,
      currency,
      isPendingSupplierCost: lineTotal <= 0 && !order.useConsolidatedPrice
    };
  });

  const sumLineNett = roundOrderMoney(
    normalizedItems.reduce((sum, it) => sum + (it.totalNettPrice || 0), 0),
    currency
  );
  const consolidatedVal =
    order.consolidatedNettPrice !== undefined
      ? roundOrderMoney(Math.max(0, Number(order.consolidatedNettPrice)), currency)
      : undefined;

  const useConsolidated = Boolean(order.useConsolidatedPrice && consolidatedVal !== undefined && consolidatedVal > 0);
  const finalTotal = useConsolidated && consolidatedVal !== undefined ? consolidatedVal : sumLineNett;
  const isPending = finalTotal <= 0 && normalizedItems.every(it => it.totalNettPrice <= 0);

  return {
    ...order,
    items: normalizedItems,
    serviceItemIds: normalizedItems.map(it => it.serviceItemId),
    totalNettPrice: finalTotal,
    ...(consolidatedVal !== undefined ? { consolidatedNettPrice: consolidatedVal } : {}),
    useConsolidatedPrice: useConsolidated,
    isPendingSupplierCost: isPending
  };
}

/**
 * Commits a new or edited BookingOrder.
 * Versioning rule:
 *   - First save creates v1 (status 'GENERATED' unless already 'DRAFT' requested).
 *   - Subsequent saves compare snapshots deterministically:
 *     - Zero diffs -> NO version bump, returns `{ changed: false, versionIncremented: false, order: existingOrder }`.
 *     - Real changes -> version = existing.version + 1, appends immutable BookingOrderVersionEntry.
 */
export function saveBookingOrderVersion(params: {
  existingOrder: BookingOrder | null;
  candidateOrder: BookingOrder;
  actor: User | null;
  editReason?: string;
  targetStatus?: BookingOrderStatus;
}): {
  changed: boolean;
  versionIncremented: boolean;
  changeSummary: string[];
  order: BookingOrder;
} {
  const { existingOrder, candidateOrder, actor, editReason, targetStatus } = params;
  const now = new Date().toISOString();
  const actorId = actor?.id || 'ops-admin';
  const actorName = actor?.displayName || actor?.name || actor?.email || 'Operations Admin';

  const recalculated = recalculateBookingOrderCommercials(candidateOrder);

  // Initial creation (v1)
  if (!existingOrder || (existingOrder.versionHistory || []).length === 0 && !existingOrder.createdAt) {
    const initialSnap = buildOrderVersionSnapshot(recalculated);
    const initialStatus: BookingOrderStatus =
      targetStatus || (recalculated.status === 'DRAFT' ? 'GENERATED' : recalculated.status) || 'GENERATED';
    const v1Entry: BookingOrderVersionEntry = {
      version: 1,
      savedAt: now,
      savedBy: actorId,
      savedByName: actorName,
      editReason: editReason?.trim() || 'Initial Supplier Booking Order generated',
      changeSummary: [`Initial creation (${recalculated.items.length} activity item(s))`],
      snapshot: initialSnap
    };

    const created: BookingOrder = {
      ...recalculated,
      version: 1,
      status: initialStatus,
      createdBy: actorId,
      createdByName: actorName,
      createdAt: recalculated.createdAt || now,
      updatedBy: actorId,
      updatedByName: actorName,
      updatedAt: now,
      versionHistory: [v1Entry]
    };
    return { changed: true, versionIncremented: false, changeSummary: v1Entry.changeSummary, order: created };
  }

  // Persisted draft without v1 history entry yet
  if ((existingOrder.versionHistory || []).length === 0) {
    const snap = buildOrderVersionSnapshot(recalculated);
    const nextVer = existingOrder.version || 1;
    const entry: BookingOrderVersionEntry = {
      version: nextVer,
      savedAt: now,
      savedBy: actorId,
      savedByName: actorName,
      editReason: editReason?.trim() || 'Initial Supplier Booking Order saved',
      changeSummary: ['Initial Supplier Booking Order saved'],
      snapshot: snap
    };
    const nextOrder: BookingOrder = {
      ...recalculated,
      id: existingOrder.id,
      orderNumber: existingOrder.orderNumber,
      version: nextVer,
      status: targetStatus || (recalculated.status === 'DRAFT' ? 'GENERATED' : recalculated.status),
      versionHistory: [entry],
      documents: existingOrder.documents || recalculated.documents || [],
      emailHistory: existingOrder.emailHistory || recalculated.emailHistory || [],
      createdBy: existingOrder.createdBy || actorId,
      createdByName: existingOrder.createdByName || actorName,
      createdAt: existingOrder.createdAt || now,
      updatedBy: actorId,
      updatedByName: actorName,
      updatedAt: now
    };
    return { changed: true, versionIncremented: false, changeSummary: entry.changeSummary, order: nextOrder };
  }

  // Compare previous vs candidate snapshots
  const prevSnap = buildOrderVersionSnapshot(existingOrder);
  const nextSnap = buildOrderVersionSnapshot(recalculated);
  const diff = diffBookingOrderSnapshots(prevSnap, nextSnap);

  const requestedStatusChange = Boolean(targetStatus && targetStatus !== existingOrder.status);

  if (!diff.hasChanges && !requestedStatusChange) {
    // Strictly preserve existing version when no fields actually changed
    return {
      changed: false,
      versionIncremented: false,
      changeSummary: [],
      order: existingOrder
    };
  }

  if (!diff.hasChanges && requestedStatusChange && targetStatus) {
    const updatedStatusOnly: BookingOrder = {
      ...existingOrder,
      status: targetStatus,
      updatedBy: actorId,
      updatedByName: actorName,
      updatedAt: now
    };
    return {
      changed: true,
      versionIncremented: false,
      changeSummary: [`Status changed to ${targetStatus}`],
      order: updatedStatusOnly
    };
  }

  const nextVersion = (existingOrder.version || 1) + 1;
  const entry: BookingOrderVersionEntry = {
    version: nextVersion,
    savedAt: now,
    savedBy: actorId,
    savedByName: actorName,
    editReason: editReason?.trim() || undefined,
    changeSummary: diff.changeSummary,
    snapshot: nextSnap
  };

  let resolvedStatus: BookingOrderStatus = targetStatus || existingOrder.status;
  if (
    !targetStatus &&
    (existingOrder.status === 'SENT_TO_SUPPLIER' ||
      existingOrder.status === 'AWAITING_CONFIRMATION' ||
      existingOrder.status === 'CONFIRMED')
  ) {
    resolvedStatus = 'AMENDMENT_REQUIRED';
  } else if (!targetStatus && existingOrder.status === 'DRAFT') {
    resolvedStatus = 'GENERATED';
  }

  const nextOrder: BookingOrder = {
    ...recalculated,
    id: existingOrder.id,
    orderNumber: existingOrder.orderNumber,
    bookingId: existingOrder.bookingId,
    bookingReference: existingOrder.bookingReference,
    version: nextVersion,
    status: resolvedStatus,
    versionHistory: [...(existingOrder.versionHistory || []), entry],
    documents: existingOrder.documents || recalculated.documents || [],
    emailHistory: existingOrder.emailHistory || recalculated.emailHistory || [],
    createdBy: existingOrder.createdBy,
    createdByName: existingOrder.createdByName,
    createdAt: existingOrder.createdAt,
    updatedBy: actorId,
    updatedByName: actorName,
    updatedAt: now
  };

  return {
    changed: true,
    versionIncremented: true,
    changeSummary: diff.changeSummary,
    order: nextOrder
  };
}

/**
 * Transitions a BookingOrder status (Confirm, Awaiting Confirmation, Amendment Required, Cancel, etc.)
 */
export function updateBookingOrderStatus(
  order: BookingOrder,
  nextStatus: BookingOrderStatus,
  actor: User | null,
  meta?: { reason?: string; supplierConfirmationRef?: string }
): BookingOrder {
  const now = new Date().toISOString();
  const actorId = actor?.id || 'ops-admin';
  const actorName = actor?.displayName || actor?.name || actor?.email || 'Operations Admin';

  const updated: BookingOrder = {
    ...order,
    status: nextStatus,
    updatedBy: actorId,
    updatedByName: actorName,
    updatedAt: now
  };

  if (nextStatus === 'CONFIRMED') {
    updated.confirmedAt = now;
    updated.confirmedBy = actorName;
    if (meta?.supplierConfirmationRef?.trim()) {
      updated.supplierConfirmationRef = meta.supplierConfirmationRef.trim();
    }
  } else if (nextStatus === 'CANCELLED') {
    updated.cancelledAt = now;
    updated.cancelledBy = actorId;
    updated.cancelledByName = actorName;
    updated.cancellationReason = meta?.reason?.trim() || 'Cancelled by Operations';
  } else if (nextStatus === 'AMENDMENT_REQUIRED' && meta?.reason?.trim()) {
    updated.amendmentNotice = meta.reason.trim();
  }

  return updated;
}

/**
 * Applies an email dispatch outcome truthfully onto a BookingOrder.
 * Status becomes SENT_TO_SUPPLIER strictly ONLY if provider accepted the email.
 */
export function recordBookingOrderEmailOutcome(params: {
  order: BookingOrder;
  recipientEmail: string;
  ccEmails?: string[];
  subject: string;
  attachedFormats: Array<'PDF' | 'XLSX'>;
  actor: User | null;
  success: boolean;
  provider?: string;
  messageId?: string;
  error?: string;
  idempotencyKey?: string;
}): BookingOrder {
  const { order, recipientEmail, ccEmails, subject, attachedFormats, actor, success, provider, messageId, error, idempotencyKey } =
    params;
  const now = new Date().toISOString();
  const actorId = actor?.id || 'ops-admin';
  const actorName = actor?.displayName || actor?.name || actor?.email || 'Operations Admin';

  const emailEntry: BookingOrderEmailRecord = {
    id: `bo-email-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    version: order.version || 1,
    recipientEmail,
    ...(ccEmails?.length ? { ccEmails } : {}),
    subject,
    attachedFormats,
    sentAt: now,
    sentBy: actorId,
    sentByName: actorName,
    status: success ? (provider === 'TRANSACTIONAL_RELAY' ? 'ACCEPTED_RELAY' : 'SENT') : 'FAILED',
    provider,
    messageId,
    error,
    idempotencyKey
  };

  const nextStatus: BookingOrderStatus =
    success &&
    order.status !== 'CONFIRMED' &&
    order.status !== 'CANCELLED' &&
    order.status !== 'SUPERSEDED'
      ? 'SENT_TO_SUPPLIER'
      : order.status;

  return {
    ...order,
    status: nextStatus,
    emailHistory: [emailEntry, ...(order.emailHistory || [])],
    updatedBy: actorId,
    updatedByName: actorName,
    updatedAt: now
  };
}

function escapeHtml(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders the authoritative Supplier Booking Order Email (Subject, Excel-style HTML Table, Plain Text).
 * Strictly contains Supplier Nett Cost ONLY (ZERO customer selling prices or internal margins).
 */
export function buildBookingOrderEmailContent(
  order: BookingOrder,
  booking?: Booking | null,
  companyProfile?: CentralCompanyProfile | null
): {
  defaultSubject: string;
  htmlBody: string;
  textBody: string;
} {
  const destLabel = order.destination || booking?.destination || 'Destination';
  const travelDateLabel = order.travelStartDate || booking?.travelStartDate || 'TBD';
  const defaultSubject = `Booking Order | ${order.bookingReference} | ${destLabel} | ${travelDateLabel}`;

  const companyName = companyProfile?.companyName || 'TheUnbound';
  const opsEmail = companyProfile?.email || 'business@theunbound.in';
  const opsPhone = companyProfile?.phone || '';

  const paxSummary = booking?.customer
    ? formatPassengerBreakdown(
        booking.customer.totalAdults || 0,
        booking.customer.totalChildren || 0,
        booking.customer.totalInfants || 0
      )
    : `${order.totalBookingPax || 0} Guest(s)`;

  const commercialSummaryText = order.isPendingSupplierCost
    ? 'Pending Supplier Cost'
    : order.useConsolidatedPrice && order.consolidatedNettPrice !== undefined
    ? `${formatOrderMoney(order.consolidatedNettPrice, order.currency)} (Consolidated Nett Price)`
    : `${formatOrderMoney(order.totalNettPrice, order.currency)}`;

  const orderedItems = sortItemsByQuotationSequence(order.items || []);
  const dayGroups = groupItemsByItineraryDay(orderedItems, booking?.itineraryDays);
  const fxPairsSummary = order.fxSnapshot?.appliedRates
    ? Object.entries(order.fxSnapshot.appliedRates)
        .map(([pair, rate]) => `${pair} @ ${rate}`)
        .join(', ')
    : '';

  let runningEmailIdx = 0;
  const tableRowsHtml = dayGroups
    .map(group => {
      const groupMetaParts = [
        group.date || '',
        group.hubName || '',
        group.theme || '',
        `${group.items.length} Service${group.items.length === 1 ? '' : 's'}`
      ].filter(Boolean);
      const dayHeaderRow = `
        <tr style="background:${group.isUnassigned ? '#fffbeb' : '#e6f7f4'};">
          <td colspan="10" style="border:1px solid #cbd5e1;padding:7px 10px;font-weight:800;font-size:11px;letter-spacing:0.6px;text-transform:uppercase;color:${group.isUnassigned ? '#92400e' : '#0f766e'};">
            ${escapeHtml(group.label)}${groupMetaParts.length > 0 ? ` &nbsp;•&nbsp; <span style="font-weight:600;color:#334155;">${escapeHtml(groupMetaParts.join(' | '))}</span>` : ''}
          </td>
        </tr>
      `;

      // Resolve Day-Wise Narrative & Overview STRICTLY ONCE per itinerary day from this order version's items
      // (preserving frozen snapshots on previously issued Booking Orders; never duplicated per service row)
      const orderDayNarrativeItem = group.items.find(it => it.dayNarrativeOverview && it.dayNarrativeOverview.trim());
      const groupDayNarrativePlain = orderDayNarrativeItem?.dayNarrativeOverview?.trim() || '';
      const groupDayNarrativeHtml = orderDayNarrativeItem?.dayNarrativeOverviewHtml?.trim()
        ? sanitizeRichText(orderDayNarrativeItem.dayNarrativeOverviewHtml)
        : '';
      const dayNarrativeRow = !group.isUnassigned && (groupDayNarrativeHtml || groupDayNarrativePlain)
        ? `
        <tr data-order-day-narrative="${escapeHtml(group.itineraryDayId || group.groupKey)}" style="background:#f8fffe;">
          <td colspan="10" style="border:1px solid #cbd5e1;padding:9px 12px;border-left:4px solid #008972;font-size:12px;color:#0f172a;line-height:1.55;">
            <div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#0f766e;margin-bottom:4px;">
              ${escapeHtml(group.dayNumber ? `Day ${group.dayNumber} Narrative & Overview` : 'Day-Wise Narrative & Overview')}
            </div>
            <div>${groupDayNarrativeHtml || escapeHtml(groupDayNarrativePlain).replace(/\n/g, '<br/>')}</div>
          </td>
        </tr>
      `
        : '';

      const itemRows = group.items
        .map((it, withinIdx) => {
          runningEmailIdx += 1;
          const seqNum = runningEmailIdx;
          const specsParts: string[] = [];
          if (it.vehicleType) {
            specsParts.push(
              `Vehicle: ${escapeHtml(it.vehicleType)}${it.vehicleCount ? ` x${it.vehicleCount}` : ''}${it.vehicleSeaterCapacity ? ` (${it.vehicleSeaterCapacity} Seats)` : ''}`
            );
          }
          if (it.ticketTierName) {
            specsParts.push(`Ticket Tier: ${escapeHtml(it.ticketTierName)}`);
          }
          if (it.selectedOptionsSummary) {
            specsParts.push(escapeHtml(it.selectedOptionsSummary));
          }

          const locParts: string[] = [];
          if (it.meetingPoint) locParts.push(`Meeting: ${escapeHtml(it.meetingPoint)}`);
          if (it.pickupLocation) locParts.push(`Pickup: ${escapeHtml(it.pickupLocation)}`);
          if (it.dropoffLocation) locParts.push(`Drop-off: ${escapeHtml(it.dropoffLocation)}`);
          if (it.address) locParts.push(`Address: ${escapeHtml(it.address)}`);
          if (it.operationalInstructions) locParts.push(`Instructions: ${escapeHtml(it.operationalInstructions)}`);

          const incExcParts: string[] = [];
          if (it.inclusions?.length) incExcParts.push(`<strong>Included:</strong> ${escapeHtml(it.inclusions.join('; '))}`);
          if (it.exclusions?.length) incExcParts.push(`<strong>Excluded:</strong> ${escapeHtml(it.exclusions.join('; '))}`);

          const unitCell = it.isPendingSupplierCost
            ? 'Pending Supplier Cost'
            : formatOrderMoney(it.individualNettPrice, it.currency || order.currency);
          const totalCell = it.isPendingSupplierCost
            ? 'Pending Supplier Cost'
            : formatOrderMoney(it.totalNettPrice, it.currency || order.currency);
          const origNoteHtml =
            !it.isPendingSupplierCost &&
            it.originalCurrency &&
            it.originalCurrency !== (it.currency || order.currency) &&
            typeof it.originalNettPrice === 'number'
              ? `<div style="font-size:10px;color:#64748b;margin-top:2px;">Orig: ${escapeHtml(formatOrderMoney(it.originalNettPrice, it.originalCurrency))}${it.appliedFxRate ? ` @ ${it.appliedFxRate}` : ''}</div>`
              : '';

          const bg = withinIdx % 2 === 0 ? '#ffffff' : '#f8fafc';
          const dayLabel = it.dayNumber ? `Day ${it.dayNumber}` : '';

          return `
        <tr style="background:${bg};">
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;font-weight:700;text-align:center;">${seqNum}</td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;">
            ${dayLabel ? `<div style="display:inline-block;font-size:10px;font-weight:800;text-transform:uppercase;color:#0f766e;background:#f0fdfa;border:1px solid #99f6e4;padding:1px 6px;border-radius:4px;margin-bottom:4px;">${escapeHtml(dayLabel)}${it.dayTheme ? ` • ${escapeHtml(it.dayTheme)}` : ''}</div>` : ''}
            <div style="font-weight:700;color:#0f172a;">${escapeHtml(it.productName)}</div>
            <div style="font-size:11px;color:#475569;margin-top:2px;">${escapeHtml(it.categoryLabel)} • ${escapeHtml([it.destination, it.cityHub].filter(Boolean).join(' / '))}</div>
            <div style="font-size:10px;color:#64748b;font-family:monospace;">Item ID: ${escapeHtml(it.serviceItemId)}</div>
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;font-size:12px;color:#334155;">
            ${it.productDescription ? `<div style="margin-bottom:4px;">${escapeHtml(it.productDescription).replace(/\n/g, '<br/>')}</div>` : ''}
            ${it.narrativeOverview && it.narrativeOverview !== groupDayNarrativePlain ? `<div style="margin-bottom:4px;color:#0f172a;"><strong>Activity Narrative:</strong> ${escapeHtml(it.narrativeOverview).replace(/\n/g, '<br/>')}</div>` : ''}
            ${it.operationalOverview && it.operationalOverview !== groupDayNarrativePlain ? `<div style="color:#475569;"><strong>Overview:</strong> ${escapeHtml(it.operationalOverview).replace(/\n/g, '<br/>')}</div>` : ''}
            ${!it.productDescription && (!it.narrativeOverview || it.narrativeOverview === groupDayNarrativePlain) && (!it.operationalOverview || it.operationalOverview === groupDayNarrativePlain) ? '<span style="color:#94a3b8;">—</span>' : ''}
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;white-space:nowrap;font-size:12px;">
            ${dayLabel ? `<div style="font-size:10px;font-weight:800;color:#0f766e;">${escapeHtml(dayLabel)}</div>` : ''}
            <div><strong>${escapeHtml(it.serviceDate || 'Date TBD')}</strong></div>
            ${it.serviceTime ? `<div>Time: ${escapeHtml(it.serviceTime)}</div>` : ''}
            ${it.reportingTime ? `<div style="color:#0f766e;">Report: ${escapeHtml(it.reportingTime)}</div>` : ''}
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;font-size:12px;white-space:nowrap;">
            <strong>${it.totalPax} Pax</strong><br/>
            <span style="font-size:11px;color:#475569;">A:${it.adults} / C:${it.children} / I:${it.infants}</span>
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;font-size:11px;color:#334155;">
            ${specsParts.length > 0 ? specsParts.join('<br/>') : '<span style="color:#94a3b8;">—</span>'}
            ${locParts.length > 0 ? `<div style="margin-top:4px;padding-top:4px;border-top:1px dashed #e2e8f0;">${locParts.join('<br/>')}</div>` : ''}
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;font-size:11px;color:#334155;">
            ${incExcParts.length > 0 ? incExcParts.join('<br/>') : '<span style="color:#94a3b8;">—</span>'}
          </td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;text-align:right;font-family:monospace;white-space:nowrap;">${escapeHtml(unitCell)}</td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;text-align:center;font-family:monospace;">${it.quantity}</td>
          <td style="border:1px solid #cbd5e1;padding:8px;vertical-align:top;text-align:right;font-family:monospace;font-weight:700;white-space:nowrap;">${escapeHtml(totalCell)}${origNoteHtml}</td>
        </tr>
      `;
        })
        .join('');

      return `${dayHeaderRow}${dayNarrativeRow}${itemRows}`;
    })
    .join('');

  const htmlBody = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:960px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;color:#0f172a;">
      <div style="background:#0B1F2A;color:#ffffff;padding:20px 24px;border-bottom:4px solid #008972;">
        <table style="width:100%;border-collapse:collapse;">
          <tr>
            <td>
              <div style="font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#00C6A6;">${escapeHtml(companyName)} • Operations Dispatch</div>
              <h1 style="margin:4px 0 0 0;font-size:20px;font-weight:800;color:#ffffff;">SUPPLIER BOOKING ORDER</h1>
            </td>
            <td style="text-align:right;vertical-align:top;">
              <div style="font-size:13px;font-weight:800;font-family:monospace;color:#ffffff;">${escapeHtml(order.orderNumber)} (v${order.version || 1})</div>
              <div style="font-size:11px;color:#cbd5e1;margin-top:2px;">Status: ${escapeHtml(String(order.status).replace(/_/g, ' '))}</div>
              <div style="font-size:11px;color:#00C6A6;margin-top:2px;">Booking Ref: ${escapeHtml(order.bookingReference)}</div>
            </td>
          </tr>
        </table>
      </div>

      <div style="padding:20px 24px;">
        ${order.amendmentNotice ? `
          <div style="background:#fffbeb;border:1px solid #f59e0b;border-left:4px solid #d97706;padding:12px 14px;border-radius:6px;margin-bottom:16px;font-size:12px;">
            <strong style="color:#92400e;">AMENDMENT NOTICE (v${order.version || 1}):</strong>
            <span style="color:#78350f;">${escapeHtml(order.amendmentNotice)}</span>
          </div>
        ` : ''}

        <table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:12px;">
          <tr>
            <td style="border:1px solid #cbd5e1;background:#f8fafc;padding:8px 10px;width:50%;vertical-align:top;">
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#64748b;">Supplier Details</div>
              <div style="font-weight:700;font-size:13px;margin-top:2px;">${escapeHtml(order.supplierName)}</div>
              ${order.supplierContactPerson ? `<div>Contact: ${escapeHtml(order.supplierContactPerson)}</div>` : ''}
              ${order.supplierEmail ? `<div>Email: ${escapeHtml(order.supplierEmail)}</div>` : ''}
              ${order.supplierPhone ? `<div>Phone: ${escapeHtml(order.supplierPhone)}</div>` : ''}
              ${order.supplierAllocationId ? `<div style="font-size:11px;color:#0f766e;margin-top:3px;">Allocation: ${escapeHtml(order.supplierAllocationId)} (${escapeHtml(order.allocationType)})</div>` : ''}
            </td>
            <td style="border:1px solid #cbd5e1;background:#f8fafc;padding:8px 10px;width:50%;vertical-align:top;">
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#64748b;">Booking &amp; Traveller Summary</div>
              <div><strong>Booking Reference:</strong> ${escapeHtml(order.bookingReference)}</div>
              <div><strong>Lead Traveller:</strong> ${escapeHtml(order.leadTravelerName || 'As Per Manifest')}</div>
              <div><strong>Destination:</strong> ${escapeHtml(destLabel)}</div>
              <div><strong>Travel Dates:</strong> ${escapeHtml(order.travelStartDate || 'TBD')} to ${escapeHtml(order.travelEndDate || 'TBD')}</div>
              <div><strong>Passengers:</strong> ${escapeHtml(paxSummary)}</div>
            </td>
          </tr>
        </table>

        ${order.quotationNarrativeOverview ? `
          <div style="background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #008972;padding:12px 14px;border-radius:6px;margin-bottom:16px;">
            <div style="font-size:11px;font-weight:800;text-transform:uppercase;color:#0f766e;margin-bottom:4px;">Order Operational Summary</div>
            <div style="font-size:12px;line-height:1.55;color:#1e293b;">${escapeHtml(order.quotationNarrativeOverview).replace(/\n/g, '<br/>')}</div>
          </div>
        ` : ''}

        <div style="font-size:12px;font-weight:800;text-transform:uppercase;color:#0B1F2A;margin-bottom:8px;">
          Ordered Activities &amp; Supplier Nett Cost Schedule (${orderedItems.length} Service${orderedItems.length === 1 ? '' : 's'}) • Currency: ${escapeHtml(order.currency)}${fxPairsSummary ? ` <span style="font-size:11px;font-weight:600;color:#0f766e;">(FX: ${escapeHtml(fxPairsSummary)})</span>` : ''}
        </div>

        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:16px;">
          <thead>
            <tr style="background:#0B1F2A;color:#ffffff;text-align:left;font-size:11px;text-transform:uppercase;">
              <th style="border:1px solid #334155;padding:8px;text-align:center;">#</th>
              <th style="border:1px solid #334155;padding:8px;">Service Item</th>
              <th style="border:1px solid #334155;padding:8px;">Description &amp; Narrative</th>
              <th style="border:1px solid #334155;padding:8px;">Date &amp; Time</th>
              <th style="border:1px solid #334155;padding:8px;">PAX</th>
              <th style="border:1px solid #334155;padding:8px;">Specs &amp; Locations</th>
              <th style="border:1px solid #334155;padding:8px;">Inclusions / Exclusions</th>
              <th style="border:1px solid #334155;padding:8px;text-align:right;">Nett Price</th>
              <th style="border:1px solid #334155;padding:8px;text-align:center;">Qty</th>
              <th style="border:1px solid #334155;padding:8px;text-align:right;">Total Nett</th>
            </tr>
          </thead>
          <tbody>
            ${tableRowsHtml}
          </tbody>
          <tfoot>
            <tr style="background:#ecfdf5;font-weight:800;font-size:13px;">
              <td colspan="9" style="border:1px solid #cbd5e1;padding:10px;text-align:right;color:#065f46;">
                ${order.useConsolidatedPrice ? 'CONSOLIDATED SUPPLIER NETT TOTAL' : 'TOTAL SUPPLIER NETT COST'}
              </td>
              <td style="border:1px solid #cbd5e1;padding:10px;text-align:right;font-family:monospace;color:#065f46;white-space:nowrap;">
                ${escapeHtml(commercialSummaryText)}
              </td>
            </tr>
          </tfoot>
        </table>

        ${order.specialOperationalNotes || order.supplierTermsNotes ? `
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:12px 14px;font-size:12px;margin-bottom:14px;">
            ${order.specialOperationalNotes ? `<div><strong>Special Operational Notes:</strong> ${escapeHtml(order.specialOperationalNotes).replace(/\n/g, '<br/>')}</div>` : ''}
            ${order.supplierTermsNotes ? `<div style="margin-top:6px;"><strong>Supplier Notes &amp; Terms:</strong> ${escapeHtml(order.supplierTermsNotes).replace(/\n/g, '<br/>')}</div>` : ''}
          </div>
        ` : ''}

        <div style="font-size:11px;color:#475569;border-top:1px solid #e2e8f0;padding-top:10px;">
          Please reply to confirm availability, supplier confirmation reference number(s), and emergency ground contact.<br/>
          Issued by ${escapeHtml(companyName)} Operations Desk (${escapeHtml(opsEmail)}${opsPhone ? ` • ${escapeHtml(opsPhone)}` : ''})
        </div>
      </div>
    </div>
  `;

  const textLines: string[] = [
    `SUPPLIER BOOKING ORDER: ${order.orderNumber} (v${order.version || 1})`,
    `Status: ${order.status}`,
    `Booking Reference: ${order.bookingReference}`,
    `Supplier: ${order.supplierName}${order.supplierEmail ? ` <${order.supplierEmail}>` : ''}`,
    `Destination: ${destLabel} | Travel Dates: ${order.travelStartDate || 'TBD'} to ${order.travelEndDate || 'TBD'}`,
    `Lead Traveller: ${order.leadTravelerName || 'As Per Manifest'} | PAX: ${paxSummary}`,
    `Order Currency: ${order.currency}${fxPairsSummary ? ` | FX Basis: ${fxPairsSummary}` : ''}`,
    ''
  ];

  if (order.quotationNarrativeOverview) {
    textLines.push('ORDER OPERATIONAL SUMMARY:', order.quotationNarrativeOverview, '');
  }

  textLines.push('ORDERED SERVICES (DAY-WISE QUOTATION SEQUENCE):');
  dayGroups.forEach(group => {
    const metaStr = [group.date, group.hubName, group.theme].filter(Boolean).join(' | ');
    textLines.push('', `${group.label}${metaStr ? ` — ${metaStr}` : ''}`);
    const orderDayNarrative =
      !group.isUnassigned
        ? (group.items.find(it => it.dayNarrativeOverview && it.dayNarrativeOverview.trim())?.dayNarrativeOverview?.trim() || '')
        : '';
    if (orderDayNarrative) {
      textLines.push(
        `  ${group.dayNumber ? `Day ${group.dayNumber} Narrative & Overview` : 'Day-Wise Narrative & Overview'}: ${orderDayNarrative}`
      );
    }
    group.items.forEach((it, withinIdx) => {
      const dayPrefix = it.dayNumber ? `[Day ${it.dayNumber}] ` : '';
      const costStr = it.isPendingSupplierCost
        ? 'Pending Supplier Cost'
        : `${formatOrderMoney(it.individualNettPrice, it.currency)} x ${it.quantity} = ${formatOrderMoney(it.totalNettPrice, it.currency)}${
            it.originalCurrency && it.originalCurrency !== it.currency && typeof it.originalNettPrice === 'number'
              ? ` (Orig: ${formatOrderMoney(it.originalNettPrice, it.originalCurrency)}${it.appliedFxRate ? ` @ ${it.appliedFxRate}` : ''})`
              : ''
          }`;
      textLines.push(
        `  ${withinIdx + 1}. ${dayPrefix}${it.productName} [${it.categoryLabel}]`,
        `     Date: ${it.serviceDate || 'TBD'}${it.serviceTime ? ` | Time: ${it.serviceTime}` : ''}${it.reportingTime ? ` | Reporting: ${it.reportingTime}` : ''}`,
        `     PAX: ${it.totalPax} (A:${it.adults} C:${it.children} I:${it.infants}) | Nett Cost: ${costStr}`,
        ...(it.productDescription ? [`     Description: ${it.productDescription}`] : []),
        ...(it.narrativeOverview && it.narrativeOverview !== orderDayNarrative ? [`     Activity Narrative: ${it.narrativeOverview}`] : []),
        ...(it.operationalOverview && it.operationalOverview !== orderDayNarrative ? [`     Overview: ${it.operationalOverview}`] : []),
        ...(it.vehicleType ? [`     Vehicle: ${it.vehicleType}${it.vehicleCount ? ` x${it.vehicleCount}` : ''}`] : []),
        ...(it.ticketTierName ? [`     Ticket Tier: ${it.ticketTierName}`] : []),
        ...(it.meetingPoint ? [`     Meeting Point: ${it.meetingPoint}`] : []),
        ...(it.pickupLocation ? [`     Pickup: ${it.pickupLocation}`] : []),
        ...(it.dropoffLocation ? [`     Drop-off: ${it.dropoffLocation}`] : []),
        ...(it.operationalInstructions ? [`     Instructions: ${it.operationalInstructions}`] : [])
      );
    });
  });

  textLines.push('', `SUPPLIER NETT TOTAL: ${commercialSummaryText}`);
  if (order.specialOperationalNotes) textLines.push(`Operational Notes: ${order.specialOperationalNotes}`);
  if (order.supplierTermsNotes) textLines.push(`Supplier Terms: ${order.supplierTermsNotes}`);

  return {
    defaultSubject,
    htmlBody,
    textBody: textLines.join('\n')
  };
}
