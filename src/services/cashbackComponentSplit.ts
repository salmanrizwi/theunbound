import type {
  Booking,
  BookingCashbackComponentBreakdown,
  BookingCashbackLineItemSnapshot,
  BookingItem,
  CashbackPolicyConfig
} from '../types';

/**
 * Decimal-safe monetary rounding using 2-decimal precision.
 */
export function roundMoney(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || Number.isNaN(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

// =========================================================================
// AUTHORITATIVE ACCOMMODATION CLASSIFIER & LAND-PART-ONLY BREAKDOWN
// =========================================================================

const ACCOMMODATION_TYPE_PATTERN =
  /\b(hotel|hotels|accommodation|accommodations|resort|resorts|ryokan|ryokans|villa|villas|lodging|guesthouse|hostel|homestay|room|rooms|hotel_room|hotel_stay|accommodation_package|stay)\b/i;

export function getActiveBookingItemAmount(item: BookingItem | Record<string, any>): number {
  if (!item) return 0;
  if (
    item.isCancelled === true ||
    String(item.supplierStatus || '').toUpperCase() === 'CANCELLED' ||
    String(item.operationalStatus || '').toUpperCase() === 'CANCELLED' ||
    String(item.workflowStage || '').toUpperCase() === 'CANCELLED'
  ) {
    return 0;
  }
  return roundMoney(
    Math.max(
      0,
      Number(
        (item as any).subtotal ??
          item.totalPrice ??
          Number((item as any).price ?? item.unitSellingPrice ?? 0) * Number((item as any).quantity ?? item.totalPax ?? 1)
      )
    )
  );
}

/**
 * Classifies whether a booking line item represents Hotel / Accommodation.
 * CRITICAL RULE: Never classifies accommodation merely by product name.
 * Uses authoritative category/productType/service_type/hotelId/manual flags & PricingSnapshot metadata.
 */
export function isAccommodationBookingItem(
  item: BookingItem | Record<string, any>,
  snapshotLineItems: Array<Record<string, any>> = []
): { isAccommodation: boolean; isNoAccommodationPlaceholder: boolean; hasAuthoritativeType: boolean; reason?: string } {
  if (!item) {
    return { isAccommodation: false, isNoAccommodationPlaceholder: false, hasAuthoritativeType: false };
  }

  const accTypeRaw = String(item.accommodationType || (item as any).product?.accommodationType || '').trim();
  const accTypeUpper = accTypeRaw.toUpperCase();
  if (
    accTypeUpper === 'NO_ACCOMMODATION' ||
    accTypeUpper === 'NONE' ||
    item.productId === 'LAND_ONLY_HUB' ||
    (item as any).productSku === 'LAND_ONLY_HUB' ||
    (item as any).productSku === 'NO_ACCOMMODATION' ||
    (item as any).isNoAccommodation === true
  ) {
    return {
      isAccommodation: false,
      isNoAccommodationPlaceholder: true,
      hasAuthoritativeType: true,
      reason: 'No-accommodation placeholder'
    };
  }

  const snapMatch = snapshotLineItems.find(
    (s) => (s.itemId && item.id && s.itemId === item.id) || (s.productId && item.productId && s.productId === item.productId)
  );
  if (snapMatch && snapMatch.isHotel === true) {
    return {
      isAccommodation: true,
      isNoAccommodationPlaceholder: false,
      hasAuthoritativeType: true,
      reason: 'PricingSnapshot classified line item as hotel/accommodation'
    };
  }

  const typeFields = [
    item.category,
    item.productType,
    item.service_type,
    item.itemType,
    (item as any).supplierType,
    (item as any).product?.category,
    (item as any).product?.productType,
    snapMatch?.category
  ]
    .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
    .map((v) => String(v).trim());

  const hasAuthoritativeType = typeFields.length > 0 || Boolean(snapMatch);

  for (const tf of typeFields) {
    if (ACCOMMODATION_TYPE_PATTERN.test(tf)) {
      return {
        isAccommodation: true,
        isNoAccommodationPlaceholder: false,
        hasAuthoritativeType: true,
        reason: `Authoritative category/type (${tf}) classified as accommodation`
      };
    }
  }

  if (
    item.isHotel === true ||
    item.isManualHotel === true ||
    Boolean((item as any).product?.isManualHotel) ||
    Boolean(item.manualHotelDetails) ||
    Boolean(item.serviceHotelDetails) ||
    Boolean(item.hotelId) ||
    (accTypeRaw !== '' && accTypeUpper !== 'NO_ACCOMMODATION' && accTypeUpper !== 'NONE')
  ) {
    return {
      isAccommodation: true,
      isNoAccommodationPlaceholder: false,
      hasAuthoritativeType: true,
      reason: 'Authoritative hotel flag / hotelId / manualHotelDetails present'
    };
  }

  return {
    isAccommodation: false,
    isNoAccommodationPlaceholder: false,
    hasAuthoritativeType
  };
}

/**
 * Computes eligible booking amount strictly on the Land Part Total (Hotel Accommodation always excluded),
 * reusing central pricing engine breakdown fields when present and reconciling line items before approval.
 * NEVER falls back to totalBookingAmount when breakdown is missing or contradictory — marks UNVERIFIED_HOLD instead.
 */
export function calculateEligibleBookingComponents(
  booking: Partial<Booking>,
  policy?: CashbackPolicyConfig
): {
  totalBookingAmount: number;
  hotelAccommodationTotal: number;
  landPartTotal: number;
  eligibleAmount: number;
  verificationStatus: 'VERIFIED' | 'UNVERIFIED_HOLD';
  holdReason?: string;
  pricingSnapshotVersion?: number | string;
  breakdown: BookingCashbackComponentBreakdown;
} {
  const snapshot: any = (booking as any).pricingSnapshot || (booking as any).pricing_snapshot || null;
  const currencySnap: any = (booking as any).currencyConversionSnapshot || snapshot?.currencyConversionSnapshot || null;
  const snapshotLineItems: Array<Record<string, any>> = Array.isArray(currencySnap?.lineItems)
    ? currencySnap.lineItems
    : Array.isArray(snapshot?.lineItems)
      ? snapshot.lineItems
      : [];

  const pricingSnapshotVersion =
    booking.sourceSnapshotVersion ??
    booking.pricingVersion ??
    snapshot?.version ??
    snapshot?.snapshotVersion ??
    currencySnap?.quoteVersion;

  const totalBookingAmount = roundMoney(
    Math.max(0, Number(booking.finalCustomerSellingPrice ?? booking.final_customer_selling_price ?? booking.totalAmount ?? 0))
  );

  const items = Array.isArray(booking.items) ? booking.items : [];
  let itemTaxTotal = 0;
  let itemFeeTotal = 0;
  let itemHotelTotal = 0;
  let itemLandTotal = 0;
  let hasUnclassifiedPositiveItem = false;

  const landPartLineItems: BookingCashbackLineItemSnapshot[] = [];
  const excludedAccommodationItems: BookingCashbackLineItemSnapshot[] = [];

  for (const item of items) {
    const rawCat = String(item.category || item.productType || item.service_type || item.itemType || '').trim();
    const upperCat = rawCat.toUpperCase();
    const itemTitle = String(item.productName || item.title || 'Service Item').trim();
    const amt = getActiveBookingItemAmount(item);

    if (upperCat === 'TAX' || /\b(TAX|GST|VAT)\b/.test(upperCat)) {
      itemTaxTotal = roundMoney(itemTaxTotal + amt);
      continue;
    }
    if (upperCat === 'FEE' || upperCat === 'SERVICE_FEE' || /\b(SERVICE\s*FEE|BOOKING\s*FEE)\b/.test(upperCat)) {
      itemFeeTotal = roundMoney(itemFeeTotal + amt);
      continue;
    }

    const cls = isAccommodationBookingItem(item, snapshotLineItems);
    if (cls.isNoAccommodationPlaceholder) {
      continue;
    }

    if (cls.isAccommodation) {
      itemHotelTotal = roundMoney(itemHotelTotal + amt);
      excludedAccommodationItems.push({
        itemId: item.id,
        productId: item.productId,
        productName: itemTitle,
        category: rawCat || 'HOTEL',
        productType: item.productType || item.service_type,
        amount: amt,
        included: false,
        exclusionReason: cls.reason || 'Hotel accommodation excluded from cashback'
      });
    } else {
      if (!cls.hasAuthoritativeType && amt > 0) {
        hasUnclassifiedPositiveItem = true;
      }
      if (amt > 0) {
        itemLandTotal = roundMoney(itemLandTotal + amt);
        landPartLineItems.push({
          itemId: item.id,
          productId: item.productId,
          productName: itemTitle,
          category: rawCat || 'LAND_SERVICE',
          productType: item.productType || item.service_type,
          amount: amt,
          included: true
        });
      }
    }
  }

  const taxAmount = roundMoney(
    Math.max(
      itemTaxTotal,
      Number(snapshot?.totalTax ?? snapshot?.taxOnMargin ?? snapshot?.taxes ?? snapshot?.totals?.taxesTotal ?? (booking as any).taxAmount ?? 0)
    )
  );
  const serviceFeeAmount = roundMoney(
    Math.max(
      itemFeeTotal,
      Number(
        snapshot?.totalFees ??
          snapshot?.serviceFee ??
          snapshot?.serviceFeeAmount ??
          snapshot?.totals?.serviceFeesTotal ??
          (booking as any).serviceFeeAmount ??
          0
      )
    )
  );
  const surchargeAmount = roundMoney(
    Math.max(0, Number(booking.surchargesTotal ?? snapshot?.surchargesTotal ?? snapshot?.totalSurcharges ?? snapshot?.totals?.surchargesTotal ?? 0))
  );
  const discountAmount = roundMoney(
    Math.max(0, Number(snapshot?.totalDiscounts ?? snapshot?.discountsTotal ?? snapshot?.totals?.discountsTotal ?? snapshot?.discountAmount ?? (booking as any).discountAmount ?? 0))
  );

  // Extract authoritative pricing engine hotelAccommodationTotal & landPartTotal if present
  const rawExplicitHotel =
    booking.hotelAccommodationTotal ??
    snapshot?.hotelAccommodationTotal ??
    currencySnap?.hotelAccommodationTotal ??
    currencySnap?.totals?.hotelAccommodationTotal;
  const rawExplicitLand =
    booking.landPartTotal ??
    snapshot?.landPartTotal ??
    currencySnap?.landPartTotal ??
    currencySnap?.totals?.landPartTotal;

  const hasExplicitHotel = typeof rawExplicitHotel === 'number' && Number.isFinite(rawExplicitHotel);
  const hasExplicitLand = typeof rawExplicitLand === 'number' && Number.isFinite(rawExplicitLand);

  const rules = policy?.eligibleComponents;
  const deductDiscounts = rules?.deductDiscounts ?? true;
  const includeTaxes = rules?.includeTaxes ?? false;
  const includeFees = rules?.includeServiceFees ?? false;

  const makeHeldResult = (reason: string) => ({
    totalBookingAmount,
    hotelAccommodationTotal: 0,
    landPartTotal: 0,
    eligibleAmount: 0,
    verificationStatus: 'UNVERIFIED_HOLD' as const,
    holdReason: reason,
    pricingSnapshotVersion,
    breakdown: {
      baseSellAmount: 0,
      hotelAccommodationTotal: 0,
      landPartTotal: 0,
      taxExcludedAmount: taxAmount,
      feeExcludedAmount: serviceFeeAmount,
      surchargeAmount,
      discountDeductedAmount: discountAmount,
      landPartLineItems,
      excludedAccommodationItems
    }
  });

  if (totalBookingAmount <= 0 && itemHotelTotal === 0 && itemLandTotal === 0) {
    return {
      totalBookingAmount: 0,
      hotelAccommodationTotal: 0,
      landPartTotal: 0,
      eligibleAmount: 0,
      verificationStatus: 'VERIFIED',
      pricingSnapshotVersion,
      breakdown: {
        baseSellAmount: 0,
        hotelAccommodationTotal: 0,
        landPartTotal: 0,
        taxExcludedAmount: taxAmount,
        feeExcludedAmount: serviceFeeAmount,
        surchargeAmount,
        discountDeductedAmount: discountAmount,
        landPartLineItems,
        excludedAccommodationItems
      }
    };
  }

  let resolvedHotelTotal = 0;
  let resolvedLandTotal = 0;
  let verified = false;
  let holdReason: string | undefined;

  const tolerance = Math.max(5, roundMoney(totalBookingAmount * 0.02));

  // Case A: Explicit authoritative pricing engine totals are provided
  if (hasExplicitHotel || hasExplicitLand) {
    const expHotel = roundMoney(Math.max(0, Number(hasExplicitHotel ? rawExplicitHotel : 0)));
    const expLand = roundMoney(Math.max(0, Number(hasExplicitLand ? rawExplicitLand : 0)));
    const bothProvided = hasExplicitHotel && hasExplicitLand;
    const expSum = roundMoney(expHotel + expLand);

    const expTotalMatchesBooking = bothProvided
      ? Math.abs(expSum - totalBookingAmount) <= tolerance ||
        Math.abs(roundMoney(expSum + itemTaxTotal + itemFeeTotal - discountAmount) - totalBookingAmount) <= tolerance
      : Math.abs((hasExplicitHotel ? expHotel : expLand) - totalBookingAmount) <= tolerance || expSum <= totalBookingAmount;

    const contradictsItems =
      items.length > 0 &&
      ((itemHotelTotal > 0 && expHotel <= 0) ||
        (itemHotelTotal > 0 && itemLandTotal === 0 && expLand > 0) ||
        (itemHotelTotal === 0 && expHotel > 0 && itemLandTotal > 0));

    if (expTotalMatchesBooking && !contradictsItems && !hasUnclassifiedPositiveItem) {
      resolvedHotelTotal = hasExplicitHotel ? expHotel : Math.max(0, roundMoney(totalBookingAmount - expLand));
      resolvedLandTotal = hasExplicitLand ? expLand : Math.max(0, roundMoney(totalBookingAmount - resolvedHotelTotal));
      verified = true;
    } else if (items.length > 0 && !hasUnclassifiedPositiveItem) {
      const itemCombined = roundMoney(itemHotelTotal + itemLandTotal);
      const itemWithExtras = roundMoney(itemCombined + itemTaxTotal + itemFeeTotal - (deductDiscounts ? discountAmount : 0));
      const itemMatchesDirect = Math.abs(itemCombined - totalBookingAmount) <= tolerance;
      const itemMatchesWithExtras = Math.abs(itemWithExtras - totalBookingAmount) <= tolerance;

      if (itemMatchesDirect || itemMatchesWithExtras) {
        if (deductDiscounts && discountAmount > 0 && itemMatchesWithExtras) {
          const hotelShare = itemCombined > 0 ? itemHotelTotal / itemCombined : 0;
          const hotelDisc = roundMoney(discountAmount * hotelShare);
          const landDisc = roundMoney(discountAmount - hotelDisc);
          resolvedHotelTotal = Math.max(0, roundMoney(itemHotelTotal - hotelDisc));
          resolvedLandTotal = Math.max(0, roundMoney(itemLandTotal - landDisc));
        } else {
          resolvedHotelTotal = itemHotelTotal;
          resolvedLandTotal = itemLandTotal;
        }
        verified = true;
      } else {
        holdReason = `Booking total (${totalBookingAmount}) does not cleanly reconcile with authoritative Hotel (${expHotel}) + Land (${expLand}) or line items (${itemCombined}). Held for Admin review.`;
      }
    } else {
      holdReason = hasUnclassifiedPositiveItem
        ? 'Booking contains line item(s) missing authoritative category/productType classification. Held for Admin review.'
        : `Authoritative Hotel (${expHotel}) + Land (${expLand}) totals do not reconcile with booking total (${totalBookingAmount}). Held for Admin review.`;
    }
  } else if (items.length > 0) {
    if (hasUnclassifiedPositiveItem) {
      return makeHeldResult(
        'Booking contains line item(s) missing authoritative category/productType classification. Held for Admin review.'
      );
    }

    const itemCombined = roundMoney(itemHotelTotal + itemLandTotal);
    const itemWithTaxesFeesDiscount = roundMoney(itemCombined + itemTaxTotal + itemFeeTotal - discountAmount);
    const itemWithSnapshotTaxesFees = roundMoney(itemCombined + taxAmount + serviceFeeAmount - discountAmount);
    const matchesDirect = Math.abs(itemCombined - totalBookingAmount) <= tolerance;
    const matchesItemExtras = Math.abs(itemWithTaxesFeesDiscount - totalBookingAmount) <= tolerance;
    const matchesSnapshotExtras = Math.abs(itemWithSnapshotTaxesFees - totalBookingAmount) <= tolerance;

    if (matchesDirect || matchesItemExtras || matchesSnapshotExtras) {
      const shouldDeductFromItems =
        deductDiscounts &&
        discountAmount > 0 &&
        ((matchesItemExtras && (itemTaxTotal > 0 || itemFeeTotal > 0 || !matchesDirect)) ||
          (matchesSnapshotExtras && (taxAmount > 0 || serviceFeeAmount > 0 || !matchesDirect)));
      if (shouldDeductFromItems) {
        const hotelShare = itemCombined > 0 ? itemHotelTotal / itemCombined : 0;
        const hotelDisc = roundMoney(discountAmount * hotelShare);
        const landDisc = roundMoney(discountAmount - hotelDisc);
        resolvedHotelTotal = Math.max(0, roundMoney(itemHotelTotal - hotelDisc));
        resolvedLandTotal = Math.max(0, roundMoney(itemLandTotal - landDisc));
      } else {
        resolvedHotelTotal = itemHotelTotal;
        resolvedLandTotal = itemLandTotal;
      }
      verified = true;
    } else {
      holdReason = `Booking total (${totalBookingAmount}) could not be reconciled against categorized line items (Hotel=${itemHotelTotal}, Land=${itemLandTotal}). Held for Admin review.`;
    }
  } else {
    holdReason =
      'Missing verifiable Land Part vs Hotel Accommodation breakdown (no line items or pricing snapshot split). Held for Admin review.';
  }

  if (!verified) {
    return makeHeldResult(holdReason || 'Unverifiable Land Part breakdown. Held for Admin review.');
  }

  let eligible = resolvedLandTotal;
  const nonHotelShare = resolvedHotelTotal + resolvedLandTotal > 0 ? resolvedLandTotal / (resolvedHotelTotal + resolvedLandTotal) : 1;
  if (includeTaxes && itemTaxTotal > 0 && resolvedLandTotal > 0) {
    eligible = roundMoney(eligible + roundMoney(itemTaxTotal * nonHotelShare));
  }
  if (includeFees && itemFeeTotal > 0 && resolvedLandTotal > 0) {
    eligible = roundMoney(eligible + roundMoney(itemFeeTotal * nonHotelShare));
  }

  const eligibleAmount = roundMoney(Math.max(0, Math.min(totalBookingAmount > 0 ? totalBookingAmount : eligible, eligible)));

  return {
    totalBookingAmount,
    hotelAccommodationTotal: resolvedHotelTotal,
    landPartTotal: resolvedLandTotal,
    eligibleAmount,
    verificationStatus: 'VERIFIED',
    pricingSnapshotVersion,
    breakdown: {
      baseSellAmount: resolvedLandTotal,
      hotelAccommodationTotal: resolvedHotelTotal,
      landPartTotal: resolvedLandTotal,
      taxExcludedAmount: includeTaxes ? 0 : taxAmount,
      feeExcludedAmount: includeFees ? 0 : serviceFeeAmount,
      surchargeAmount,
      discountDeductedAmount: deductDiscounts ? discountAmount : 0,
      landPartLineItems,
      excludedAccommodationItems
    }
  };
}
