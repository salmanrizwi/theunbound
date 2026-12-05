import type { BookingItem, Hotel, Product } from '../types';
import type { HydratedBookingServiceItem } from './bookingOperationsSyncService';
import {
  CATEGORY_ENUM_TO_DISPLAY,
  type ProductCategoryEnum,
  resolveProductCategoryEnum
} from './configuratorCore';
import { MISSING_PRODUCT_CATEGORY_LABEL } from './productCategorySyncService';

const CANONICAL_ID_TO_CATEGORY_ENUM: Record<string, ProductCategoryEnum> = {
  HOTEL: 'HOTELS',
  TRANSFER: 'TRANSFERS',
  GUIDE: 'GUIDES',
  FERRY: 'FERRIES',
  YACHT: 'PRIVATE_YACHT',
  RAIL: 'RAIL',
  RESTAURANT: 'RESTAURANT',
  VISA: 'VISA_ANCILLARY',
  ACTIVITY: 'TICKETS',
  TOUR: 'PRIVATE_TOURS'
};

export interface HydratedBookingConfiguratorTarget {
  itemOrProduct: any;
  resolvedCategoryEnum: ProductCategoryEnum | null;
  resolvedCategoryDisplay: string | null;
  initialTravelDate?: string;
  initialServiceTime?: string;
  initialAdults: number;
  initialChildren: number;
  initialInfants: number;
  initialNotes?: string;
}

/**
 * Hydrates a Booking Service Item with its live authoritative master Product / Hotel
 * and resolved Product Management category so GlobalConfiguratorRouter always launches
 * the exact category configurator with complete pricing, fleet/tier/room options, and
 * pre-filled operational configuration.
 *
 * Strictly never infers category from productName or free-text descriptions.
 */
export function buildConfiguratorPayloadForBookingItem(
  item: HydratedBookingServiceItem | BookingItem,
  productMap: Map<string, Product>,
  hotelMap: Map<string, Hotel>
): HydratedBookingConfiguratorTarget {
  const hydrated = item as Partial<HydratedBookingServiceItem> & BookingItem;
  const hydratedAny = hydrated as Record<string, any>;
  const cfg = (hydrated.configuration_snapshot || {}) as Record<string, any>;
  const existingMeta = (hydratedAny.metadata || {}) as Record<string, any>;

  // 1. Authoritative catalog lookup by exact ID / SKU (never name guessing)
  const directProductId = hydrated.productId || hydratedAny.master_product_id;
  let masterProduct: Product | null = directProductId ? productMap.get(directProductId) || null : null;
  if (!masterProduct && (directProductId || hydrated.sku)) {
    for (const p of productMap.values()) {
      if (
        (directProductId && (p.id === directProductId || p.product_id === directProductId)) ||
        (hydrated.sku && p.sku && p.sku === hydrated.sku)
      ) {
        masterProduct = p;
        break;
      }
    }
  }

  const candidateHotelId =
    hydrated.hotelId ||
    cfg.hotelId ||
    existingMeta.hotelId ||
    hydrated.productId;
  const masterHotel: Hotel | null = candidateHotelId ? hotelMap.get(candidateHotelId) || null : null;

  // 2. Resolve authoritative ProductCategoryEnum without letting generic wrappers ('SERVICE') shadow master category
  let resolvedEnum: ProductCategoryEnum | null = null;

  if (masterHotel) {
    resolvedEnum = 'HOTELS';
  } else if (masterProduct) {
    resolvedEnum = resolveProductCategoryEnum(masterProduct);
  }

  if (!resolvedEnum) {
    const cleanResolvedLabel =
      hydrated.resolvedCategoryLabel && hydrated.resolvedCategoryLabel !== MISSING_PRODUCT_CATEGORY_LABEL
        ? hydrated.resolvedCategoryLabel
        : undefined;

    resolvedEnum = resolveProductCategoryEnum({
      ...hydrated,
      resolvedCategoryLabel: cleanResolvedLabel,
      product: masterProduct || undefined
    });
  }

  // Fallback to unambiguous structured operational classification already computed on hydrated item
  if (!resolvedEnum) {
    if (hydrated.isAccommodationService || hydrated.hotelId || hydratedAny.hotelDetails) {
      resolvedEnum = 'HOTELS';
    } else if (hydratedAny.railJourneyDetails || hydratedAny.japanRailJourneySnapshot || hydratedAny.shinkansenJourneyPayload) {
      resolvedEnum = 'RAIL';
    } else if (hydratedAny.serviceVisaDetails || hydratedAny.visaSnapshot) {
      resolvedEnum = 'VISA_ANCILLARY';
    } else if (hydrated.isTransportService) {
      resolvedEnum = 'TRANSFERS';
    } else if (hydrated.isTicketedActivity || hydrated.ticketTierId || hydrated.resolvedTicketTierId) {
      resolvedEnum = 'TICKETS';
    } else if (hydrated.resolvedCategoryId && CANONICAL_ID_TO_CATEGORY_ENUM[hydrated.resolvedCategoryId]) {
      resolvedEnum = CANONICAL_ID_TO_CATEGORY_ENUM[hydrated.resolvedCategoryId];
    }
  }

  const resolvedCategoryDisplay = resolvedEnum ? CATEGORY_ENUM_TO_DISPLAY[resolvedEnum] : null;

  const initialTravelDate =
    hydrated.resolvedServiceDate ||
    hydrated.serviceDate ||
    hydrated.travelDate ||
    cfg.travelDate ||
    cfg.visitDate ||
    cfg.serviceDate ||
    cfg.departureDate ||
    cfg.reservationDate ||
    cfg.checkInDate ||
    undefined;

  const initialServiceTime =
    hydrated.resolvedStartTime ||
    hydrated.resolvedPickupTime ||
    hydrated.resolvedTicketEntryTime ||
    hydrated.serviceTime ||
    cfg.serviceTime ||
    cfg.pickupTime ||
    cfg.timeSlot ||
    cfg.startTime ||
    cfg.departureSlot ||
    cfg.seatingTime ||
    undefined;

  const initialAdults = Math.max(
    1,
    Number(
      typeof hydrated.adults === 'number' && hydrated.adults > 0
        ? hydrated.adults
        : hydrated.totalPax || cfg.adults || 2
    )
  );
  const initialChildren = Math.max(0, Number(hydrated.children ?? cfg.children ?? 0));
  const initialInfants = Math.max(0, Number(hydrated.infants ?? cfg.infants ?? 0));
  const initialNotes =
    hydrated.operationalInstructions ||
    hydrated.internalNotes ||
    cfg.specialRequirements ||
    cfg.specialInstructions ||
    cfg.notes ||
    undefined;

  const mergedConfigPayload = {
    ...cfg,
    ...(initialTravelDate ? { travelDate: cfg.travelDate || initialTravelDate } : {}),
    ...(initialServiceTime ? { serviceTime: cfg.serviceTime || initialServiceTime } : {}),
    adults: cfg.adults ?? initialAdults,
    children: cfg.children ?? initialChildren,
    infants: cfg.infants ?? initialInfants,
    ...(hydrated.ticketTierId || hydrated.resolvedTicketTierId
      ? { ticketTierId: cfg.ticketTierId || hydrated.ticketTierId || hydrated.resolvedTicketTierId }
      : {}),
    ...(hydrated.ticketTierName || hydrated.resolvedTicketTierName
      ? { ticketTier: cfg.ticketTier || hydrated.ticketTierName || hydrated.resolvedTicketTierName }
      : {}),
    ...(hydrated.resolvedPickupLocation || hydrated.pickupLocation
      ? { pickupLocation: cfg.pickupLocation || hydrated.resolvedPickupLocation || hydrated.pickupLocation }
      : {}),
    ...(hydrated.resolvedDropoffLocation || hydrated.dropoffLocation
      ? { dropoffLocation: cfg.dropoffLocation || hydrated.resolvedDropoffLocation || hydrated.dropoffLocation }
      : {})
  };

  // 3. Build configurator-ready payload for Hotel vs Master Product categories
  if (resolvedEnum === 'HOTELS') {
    const hotelId = masterHotel?.id || hydrated.hotelId || hydrated.productId || hydrated.id;
    const hotelConfigPayload = {
      ...(existingMeta.hotelConfigurationPayload || {}),
      ...(cfg.hotelConfigurationPayload || {}),
      checkInDate: cfg.checkInDate || existingMeta.hotelConfigurationPayload?.checkInDate || initialTravelDate,
      nights: cfg.nights || existingMeta.hotelConfigurationPayload?.nights || hydratedAny.nights || 1,
      roomsCount: cfg.roomsCount || existingMeta.hotelConfigurationPayload?.roomsCount || 1,
      adults: initialAdults,
      children: initialChildren,
      infants: initialInfants,
      roomId: cfg.selectedRoomId || cfg.roomId || existingMeta.hotelConfigurationPayload?.roomId,
      rateId: cfg.selectedRateId || cfg.rateId || existingMeta.hotelConfigurationPayload?.rateId,
      specialRequests: initialNotes
    };

    const hotelTarget = {
      ...(masterHotel || {}),
      ...hydrated,
      ...(masterHotel ? { roomTypes: masterHotel.roomTypes, starRating: masterHotel.starRating } : {}),
      id: hotelId,
      hotelId,
      name: masterHotel?.name || hydrated.productName,
      product_category: 'Hotels',
      category: 'Hotels',
      city: masterHotel?.city || hydrated.city || hydrated.hub,
      country: masterHotel?.country || hydrated.destinationName || hydrated.destination,
      destinationId: masterHotel?.destinationId || hydratedAny.destinationId,
      destinationName: hydrated.destinationName || hydrated.destination,
      currency: hydrated.currency || hydrated.supplierCurrency || 'USD',
      adultNetPrice: hydrated.supplierPrice ?? hydrated.sellingPrice ?? 0,
      sellingPriceStartingFrom: hydrated.sellingPrice ?? hydrated.supplierPrice ?? 0,
      travelDate: initialTravelDate,
      pax: { adults: initialAdults, children: initialChildren, infants: initialInfants },
      notes: initialNotes,
      configuration_snapshot: mergedConfigPayload,
      configuration_payload: mergedConfigPayload,
      metadata: {
        ...existingMeta,
        hotelId,
        hotelConfigurationPayload: hotelConfigPayload,
        configuration_payload: mergedConfigPayload
      }
    };

    return {
      itemOrProduct: hotelTarget,
      resolvedCategoryEnum: resolvedEnum,
      resolvedCategoryDisplay,
      initialTravelDate,
      initialServiceTime,
      initialAdults,
      initialChildren,
      initialInfants,
      initialNotes
    };
  }

  const masterProductAny = masterProduct as (Product & Record<string, any>) | null;
  const hydratedProduct: Record<string, any> = masterProduct
    ? {
        ...masterProduct,
        product_category: resolvedCategoryDisplay || masterProductAny?.product_category || masterProduct.category,
        category: resolvedCategoryDisplay || masterProduct.category
      }
    : {
        id: hydrated.productId || hydrated.id,
        product_id: hydrated.productId || hydrated.id,
        name: hydrated.productName,
        sku: hydrated.sku,
        product_category: resolvedCategoryDisplay || undefined,
        category: resolvedCategoryDisplay || hydrated.category,
        city: hydrated.city || hydrated.hub,
        destinationId: hydratedAny.destinationId,
        destinationName: hydrated.destinationName || hydrated.destination,
        currency: hydrated.currency || hydrated.supplierCurrency || 'USD',
        adultNetPrice: hydrated.supplierPrice ?? hydrated.sellingPrice ?? 0,
        sellingPriceStartingFrom: hydrated.sellingPrice ?? hydrated.supplierPrice ?? 0,
        duration: hydrated.duration,
        inclusions: hydrated.resolvedInclusions || hydrated.inclusions || [],
        exclusions: hydrated.resolvedExclusions || hydrated.exclusions || [],
        shortDescription: hydrated.resolvedOverview || hydrated.resolvedDescription || '',
        longDescription: hydrated.resolvedDescription || ''
      };

  const itemOrProduct = {
    ...hydratedProduct,
    ...hydrated,
    // Keep authoritative live product capabilities (vehicleConfig, ticketConfig, tiers, pricing, upsells, hubs, etc.)
    ...(masterProduct || {}),
    id: hydratedProduct.id,
    name: hydratedProduct.name || hydrated.productName,
    product: hydratedProduct,
    product_category: resolvedCategoryDisplay || hydratedProduct.product_category,
    category: resolvedCategoryDisplay || hydratedProduct.category,
    city: masterProduct?.city || hydrated.city || hydrated.hub,
    destinationName: masterProduct?.destinationName || hydrated.destinationName || hydrated.destination,
    travelDate: initialTravelDate,
    serviceTime: initialServiceTime,
    pax: {
      adults: initialAdults,
      children: initialChildren,
      infants: initialInfants
    },
    notes: initialNotes,
    ticketTierId: hydrated.ticketTierId || hydrated.resolvedTicketTierId,
    ticketTierName: hydrated.ticketTierName || hydrated.resolvedTicketTierName,
    configuration_snapshot: mergedConfigPayload,
    configuration_payload: mergedConfigPayload,
    metadata: {
      ...existingMeta,
      configuration_payload: mergedConfigPayload,
      journeySnapshot:
        existingMeta.journeySnapshot ||
        hydratedAny.japanRailJourneySnapshot ||
        hydratedAny.railJourneyDetails
    }
  };

  return {
    itemOrProduct,
    resolvedCategoryEnum: resolvedEnum,
    resolvedCategoryDisplay,
    initialTravelDate,
    initialServiceTime,
    initialAdults,
    initialChildren,
    initialInfants,
    initialNotes
  };
}

/**
 * Extracts BookingItem field updates from any of the 11 dedicated configurators'
 * onSuccess(result, details) callback payload so edits made inside the Booking Operations
 * Desk persist cleanly onto the BookingItem record.
 */
export function extractBookingItemUpdatesFromConfiguratorResult(
  existingItem: BookingItem,
  result: any,
  details?: any
): Partial<BookingItem> & { changeReason?: string } {
  const payload =
    result?.configurationPayload ||
    result?.configuration_snapshot ||
    result?.metadata?.configuration_payload ||
    details?.configurationPayload ||
    details ||
    {};

  const travelDate =
    payload.travelDate ||
    payload.visitDate ||
    payload.serviceDate ||
    payload.departureDate ||
    payload.reservationDate ||
    payload.checkInDate ||
    result?.travelDate ||
    existingItem.serviceDate ||
    existingItem.travelDate;

  const serviceTime =
    payload.serviceTime ||
    payload.pickupTime ||
    payload.transferTime ||
    payload.timeSlot ||
    payload.startTime ||
    payload.departureSlot ||
    payload.seatingTime ||
    payload.charterSlot ||
    result?.serviceTime ||
    existingItem.serviceTime;

  const adults =
    typeof payload.adults === 'number'
      ? payload.adults
      : typeof details?.adults === 'number'
      ? details.adults
      : typeof result?.pax?.adults === 'number'
      ? result.pax.adults
      : existingItem.adults;

  const children =
    typeof payload.children === 'number'
      ? payload.children
      : typeof details?.children === 'number'
      ? details.children
      : typeof result?.pax?.children === 'number'
      ? result.pax.children
      : existingItem.children;

  const infants =
    typeof payload.infants === 'number'
      ? payload.infants
      : typeof details?.infants === 'number'
      ? details.infants
      : typeof result?.pax?.infants === 'number'
      ? result.pax.infants
      : existingItem.infants;

  const computedTotalPax =
    (typeof adults === 'number' ? adults : 0) +
    (typeof children === 'number' ? children : 0) +
    (typeof infants === 'number' ? infants : 0);

  const notes =
    payload.specialRequirements ||
    payload.specialInstructions ||
    payload.specialRequests ||
    payload.focusAreasNotes ||
    payload.dietaryRequirements ||
    payload.cateringNotes ||
    payload.specialNotes ||
    payload.notes ||
    details?.specialRequests ||
    result?.notes;

  const updates: Partial<BookingItem> & { changeReason?: string } = {
    configuration_snapshot: {
      ...(existingItem.configuration_snapshot || {}),
      ...(typeof payload === 'object' && payload ? payload : {})
    },
    changeReason: 'Updated via Item-Level Category Configurator'
  };

  if (travelDate) {
    updates.serviceDate = travelDate;
    updates.travelDate = travelDate;
  }
  if (serviceTime) {
    updates.serviceTime = serviceTime;
  }
  if (typeof adults === 'number') updates.adults = adults;
  if (typeof children === 'number') updates.children = children;
  if (typeof infants === 'number') updates.infants = infants;
  if (computedTotalPax > 0) updates.totalPax = computedTotalPax;
  if (typeof notes === 'string' && notes.trim()) {
    updates.operationalInstructions = notes.trim();
  }

  const pickupLocation = payload.pickupLocation || payload.pickupAddress || payload.meetingLocation;
  const dropoffLocation = payload.dropoffLocation || payload.dropoffAddress;
  if (typeof pickupLocation === 'string' && pickupLocation.trim()) {
    updates.pickupLocation = pickupLocation.trim();
  }
  if (typeof dropoffLocation === 'string' && dropoffLocation.trim()) {
    updates.dropoffLocation = dropoffLocation.trim();
  }

  if (payload.ticketTierId) updates.ticketTierId = payload.ticketTierId;
  if (payload.ticketTier || payload.ticketTierName) {
    updates.ticketTierName = payload.ticketTier || payload.ticketTierName;
  }
  if (payload.vehicleName || payload.assetName) {
    updates.vehicleType = payload.vehicleName || payload.assetName;
  }
  if (result?.japanRailJourneySnapshot || payload.journeySnapshot) {
    (updates as Record<string, any>).japanRailJourneySnapshot = result?.japanRailJourneySnapshot || payload.journeySnapshot;
  }

  return updates;
}
