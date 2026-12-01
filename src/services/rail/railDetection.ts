const NON_RAIL_CATEGORIES = new Set([
  'transfers',
  'transfer',
  'transport',
  'transports',
  'private tours',
  'private tour',
  'private_tours',
  'group tours',
  'group tour',
  'group_tours',
  'day trips',
  'day trip',
  'tours',
  'tour',
  'tickets',
  'ticket',
  'activities',
  'activity',
  'attractions',
  'attraction',
  'private yacht',
  'private_yacht',
  'yacht',
  'boat',
  'ferries',
  'ferry',
  'guides',
  'guide',
  'interpreter',
  'hotels',
  'hotel',
  'accommodation',
  'accommodations',
  'visa & ancillary services',
  'visa_ancillary',
  'visa',
  'visas',
  'ancillary',
  'travel services',
  'lunch / dinner restaurant',
  'lunch_dinner_restaurant',
  'restaurant',
  'restaurants',
  'dining'
]);

/**
 * Authoritative platform test to determine if any product is a Japan Rail / Shinkansen product.
 * Strictly excludes Transfers and all other non-Rail product categories.
 */
export function isRailProduct(product: any): boolean {
  if (!product) return false;

  // Hard exclusion for Transfers, Hotels, Visas, and non-Rail SKUs/flags
  if (
    product.isTransfer === true ||
    product.isManualHotel === true ||
    product.isVisa === true ||
    Boolean(product.vehicleConfig) ||
    Boolean(product.hotelDetails) ||
    Boolean(product.manualHotelDetails)
  ) {
    return false;
  }

  const rawCategory = String(
    product.category ||
    product.productCategory ||
    product.product_category ||
    product.category_id ||
    ''
  ).trim().toLowerCase();

  const productType = String(product.productType || '').trim().toLowerCase();
  const subcategory = String(product.subcategory || '').trim().toLowerCase();
  const id = String(product.id || '').trim().toUpperCase();
  const sku = String(product.sku || '').trim().toUpperCase();
  const code = String(product.supplierProductCode || product.productCode || '').trim().toUpperCase();

  if (
    NON_RAIL_CATEGORIES.has(rawCategory) ||
    rawCategory.includes('transfer') ||
    productType.includes('transfer') ||
    subcategory.includes('transfer') ||
    subcategory.includes('chauffeur') ||
    id.startsWith('TRF-') ||
    sku.startsWith('TRF-') ||
    id.includes('TRANSFER') ||
    sku.startsWith('HTL-') ||
    sku.startsWith('VSA-') ||
    sku.startsWith('VISA-') ||
    sku.startsWith('YCH-') ||
    sku.startsWith('FRY-') ||
    sku.startsWith('GDE-') ||
    sku.startsWith('RST-') ||
    sku.startsWith('TCK-')
  ) {
    return false;
  }

  return (
    rawCategory === 'rail' ||
    rawCategory === 'rail / shinkansen' ||
    rawCategory === 'rail_shinkansen' ||
    rawCategory === 'shinkansen' ||
    rawCategory === 'japan_rail' ||
    productType === 'rail' ||
    productType === 'shinkansen' ||
    id.startsWith('RAIL-JP') ||
    sku.startsWith('RAIL-JP') ||
    sku.startsWith('JP-SHINKANSEN') ||
    code.startsWith('RAIL-JP') ||
    code === 'ORDINARY_RESERVED' ||
    code === 'GREEN_RESERVED'
  );
}

/**
 * Authoritative platform test to determine if any quote or booking item is a Japan Rail / Shinkansen item.
 * Strictly excludes Transfers and all other non-Rail categories.
 */
export function isRailQuoteItem(item: any): boolean {
  if (!item) return false;

  const rawItemCategory = String(
    item.category ||
    item.productCategory ||
    item.product_category ||
    item.product?.category ||
    item.product?.productCategory ||
    ''
  ).trim().toLowerCase();

  if (
    item.isTransfer === true ||
    item.product?.isTransfer === true ||
    NON_RAIL_CATEGORIES.has(rawItemCategory) ||
    rawItemCategory.includes('transfer') ||
    String(item.product?.productType || '').toLowerCase().includes('transfer') ||
    String(item.id || '').toUpperCase().startsWith('TRF-') ||
    String(item.product?.sku || '').toUpperCase().startsWith('TRF-')
  ) {
    return false;
  }

  if (item.railJourneyDetails || item.japanRailJourneySnapshot || item.shinkansenJourneyPayload || item.isCustomRail) return true;
  if (rawItemCategory === 'rail' || rawItemCategory === 'rail / shinkansen' || rawItemCategory === 'shinkansen') return true;
  if (item.product && isRailProduct(item.product)) return true;
  if (typeof item.id === 'string' && (item.id.startsWith('quote-rail-') || item.id.startsWith('RAIL-JP'))) return true;
  if (typeof item.productId === 'string' && item.productId.startsWith('RAIL-JP')) return true;
  return false;
}
