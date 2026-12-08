import type { Product } from '../types';
import { isRailProduct, isRailQuoteItem } from './rail/railDetection';

export const AUTHORITATIVE_PRODUCT_CATEGORIES = [
  'Private Tours',
  'Group Tours',
  'Transfers',
  'Tickets',
  'Private Yacht',
  'Ferries',
  'Ferry',
  'Guides',
  'Hotels',
  'Visa & Ancillary Services',
  'Rail / Shinkansen',
  'Rail',
  'Lunch / Dinner Restaurant'
] as const;

export type AuthoritativeProductCategory = typeof AUTHORITATIVE_PRODUCT_CATEGORIES[number];

export const PRODUCT_CMS_CATEGORIES = [
  'Private Tours',
  'Group Tours',
  'Tickets',
  'Transfers',
  'Guides',
  'Lunch / Dinner Restaurant',
  'Private Yacht',
  'Ferry',
  'Rail'
] as const;

export type ProductCMSCategory = typeof PRODUCT_CMS_CATEGORIES[number];

export type ProductCategoryEnum =
  | 'PRIVATE_TOURS'
  | 'GROUP_TOURS'
  | 'TRANSFERS'
  | 'TICKETS'
  | 'PRIVATE_YACHT'
  | 'FERRIES'
  | 'GUIDES'
  | 'HOTELS'
  | 'VISA_ANCILLARY'
  | 'SHINKANSEN'
  | 'RAIL'
  | 'RESTAURANT';

export const ALL_PRODUCT_CATEGORY_ENUMS: readonly ProductCategoryEnum[] = [
  'PRIVATE_TOURS',
  'GROUP_TOURS',
  'TRANSFERS',
  'TICKETS',
  'PRIVATE_YACHT',
  'FERRIES',
  'GUIDES',
  'HOTELS',
  'VISA_ANCILLARY',
  'SHINKANSEN',
  'RAIL',
  'RESTAURANT'
] as const;

export type DedicatedConfiguratorType =
  | 'PRIVATE_TOUR_CONFIGURATOR'
  | 'GROUP_TOUR_CONFIGURATOR'
  | 'TRANSFER_CONFIGURATOR'
  | 'TICKET_CONFIGURATOR'
  | 'PRIVATE_YACHT_CONFIGURATOR'
  | 'FERRY_CONFIGURATOR'
  | 'GUIDE_CONFIGURATOR'
  | 'HOTEL_CONFIGURATOR'
  | 'VISA_ANCILLARY_CONFIGURATOR'
  | 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR'
  | 'RESTAURANT_CONFIGURATOR';

export const CATEGORY_ENUM_TO_DISPLAY: Record<ProductCategoryEnum, AuthoritativeProductCategory> = {
  PRIVATE_TOURS: 'Private Tours',
  GROUP_TOURS: 'Group Tours',
  TRANSFERS: 'Transfers',
  TICKETS: 'Tickets',
  PRIVATE_YACHT: 'Private Yacht',
  FERRIES: 'Ferries',
  GUIDES: 'Guides',
  HOTELS: 'Hotels',
  VISA_ANCILLARY: 'Visa & Ancillary Services',
  SHINKANSEN: 'Rail / Shinkansen',
  RAIL: 'Rail',
  RESTAURANT: 'Lunch / Dinner Restaurant'
};

export const DISPLAY_TO_CATEGORY_ENUM: Record<AuthoritativeProductCategory, ProductCategoryEnum> = {
  'Private Tours': 'PRIVATE_TOURS',
  'Group Tours': 'GROUP_TOURS',
  'Transfers': 'TRANSFERS',
  'Tickets': 'TICKETS',
  'Private Yacht': 'PRIVATE_YACHT',
  'Ferries': 'FERRIES',
  'Ferry': 'FERRIES',
  'Guides': 'GUIDES',
  'Hotels': 'HOTELS',
  'Visa & Ancillary Services': 'VISA_ANCILLARY',
  'Rail / Shinkansen': 'RAIL',
  'Rail': 'RAIL',
  'Lunch / Dinner Restaurant': 'RESTAURANT'
};

export const CATEGORY_ENUM_TO_CONFIGURATOR: Record<ProductCategoryEnum, DedicatedConfiguratorType> = {
  PRIVATE_TOURS: 'PRIVATE_TOUR_CONFIGURATOR',
  GROUP_TOURS: 'GROUP_TOUR_CONFIGURATOR',
  TRANSFERS: 'TRANSFER_CONFIGURATOR',
  TICKETS: 'TICKET_CONFIGURATOR',
  PRIVATE_YACHT: 'PRIVATE_YACHT_CONFIGURATOR',
  FERRIES: 'FERRY_CONFIGURATOR',
  GUIDES: 'GUIDE_CONFIGURATOR',
  HOTELS: 'HOTEL_CONFIGURATOR',
  VISA_ANCILLARY: 'VISA_ANCILLARY_CONFIGURATOR',
  SHINKANSEN: 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR',
  RAIL: 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR',
  RESTAURANT: 'RESTAURANT_CONFIGURATOR'
};

export function normalizeProductCategory(rawCategory: string | undefined | null): AuthoritativeProductCategory {
  if (!rawCategory) return 'Private Tours';
  const clean = rawCategory.trim();
  const lower = clean.toLowerCase();

  if (
    lower === 'private tours' ||
    lower === 'private tour' ||
    lower.includes('private tour') ||
    lower.includes('private sightseeing') ||
    lower.includes('bespoke tour')
  ) {
    return 'Private Tours';
  }
  if (
    lower === 'group tours' ||
    lower === 'group tour' ||
    lower === 'tours' ||
    lower === 'day trips' ||
    lower === 'day trip' ||
    lower.includes('group tour') ||
    lower.includes('scheduled tour')
  ) {
    return 'Group Tours';
  }
  if (
    lower === 'transfers' ||
    lower === 'transfer' ||
    lower === 'transport' ||
    lower.includes('transfer') ||
    lower.includes('airport pickup') ||
    lower.includes('chauffeur')
  ) {
    return 'Transfers';
  }
  if (
    lower === 'tickets' ||
    lower === 'ticket' ||
    lower === 'activities' ||
    lower === 'activity' ||
    lower === 'attractions' ||
    lower === 'attraction' ||
    lower === 'theme park' ||
    lower === 'museum' ||
    lower.includes('ticket') ||
    lower.includes('pass')
  ) {
    return 'Tickets';
  }
  if (
    lower === 'private yacht' ||
    lower === 'yacht' ||
    lower === 'boat' ||
    lower === 'charter' ||
    lower === 'cruise' ||
    lower.includes('yacht')
  ) {
    return 'Private Yacht';
  }
  if (
    lower === 'ferries' ||
    lower === 'ferry' ||
    lower.includes('ferry') ||
    lower.includes('jetfoil') ||
    lower.includes('sea pass')
  ) {
    return 'Ferries';
  }
  if (
    lower === 'guides' ||
    lower === 'guide' ||
    lower.includes('guide') ||
    lower.includes('interpreter')
  ) {
    return 'Guides';
  }
  if (
    lower === 'hotels' ||
    lower === 'hotel' ||
    lower === 'accommodation' ||
    lower === 'resort' ||
    lower === 'ryokan' ||
    lower.includes('hotel') ||
    lower.includes('stay')
  ) {
    return 'Hotels';
  }
  if (
    lower === 'visa & ancillary services' ||
    lower === 'visa' ||
    lower === 'visas' ||
    lower === 'travel services' ||
    lower === 'ancillary' ||
    lower === 'insurance' ||
    lower === 'connectivity' ||
    lower === 'esim' ||
    lower.includes('visa') ||
    lower.includes('ancillary')
  ) {
    return 'Visa & Ancillary Services';
  }
  if (
    lower === 'rail / shinkansen' ||
    lower === 'rail' ||
    lower === 'shinkansen' ||
    lower === 'bullet train' ||
    lower === 'train' ||
    lower.includes('shinkansen') ||
    lower.includes('rail')
  ) {
    return 'Rail / Shinkansen';
  }
  if (
    lower === 'lunch / dinner restaurant' ||
    lower === 'restaurant' ||
    lower === 'restaurants' ||
    lower === 'dining' ||
    lower === 'lunch' ||
    lower === 'dinner' ||
    lower.includes('restaurant') ||
    lower.includes('kaiseki') ||
    lower.includes('omakase') ||
    lower.includes('dining')
  ) {
    return 'Lunch / Dinner Restaurant';
  }
  return 'Private Tours';
}

function matchCategoryStringToEnum(rawCat: unknown): ProductCategoryEnum | null {
  if (!rawCat || typeof rawCat !== 'string') return null;
  const trimmed = rawCat.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase().replace(/[\s\-\/]+/g, '_');
  const lower = trimmed.toLowerCase();

  if (upper === 'PRIVATE_TOURS' || upper === 'PRIVATE_TOUR' || upper === 'PRIVATE_TOUR_CONFIGURATOR') return 'PRIVATE_TOURS';
  if (upper === 'GROUP_TOURS' || upper === 'GROUP_TOUR' || upper === 'GROUP_TOUR_CONFIGURATOR') return 'GROUP_TOURS';
  if (upper === 'TRANSFERS' || upper === 'TRANSFER' || upper === 'TRANSPORT' || upper === 'TRANSPORTS' || upper === 'TRANSFER_CONFIGURATOR') return 'TRANSFERS';
  if (upper === 'TICKETS' || upper === 'TICKET' || upper === 'ACTIVITY' || upper === 'ACTIVITIES' || upper === 'ATTRACTION' || upper === 'ATTRACTIONS' || upper === 'TICKET_CONFIGURATOR') return 'TICKETS';
  if (upper === 'PRIVATE_YACHT' || upper === 'YACHT' || upper === 'BOAT' || upper === 'PRIVATE_YACHT_CONFIGURATOR') return 'PRIVATE_YACHT';
  if (upper === 'FERRIES' || upper === 'FERRY' || upper === 'FERRY_CONFIGURATOR') return 'FERRIES';
  if (upper === 'GUIDES' || upper === 'GUIDE' || upper === 'INTERPRETER' || upper === 'GUIDE_CONFIGURATOR') return 'GUIDES';
  if (upper === 'HOTELS' || upper === 'HOTEL' || upper === 'ACCOMMODATION' || upper === 'ACCOMMODATIONS' || upper === 'HOTEL_ACCOMMODATION' || upper === 'HOTEL_CONFIGURATOR') return 'HOTELS';
  if (upper === 'VISA_ANCILLARY' || upper === 'VISA_ANCILLARY_SERVICES' || upper === 'VISA' || upper === 'VISAS' || upper === 'ANCILLARY' || upper === 'VISA_SERVICES' || upper === 'VISA_ANCILLARY_CONFIGURATOR') return 'VISA_ANCILLARY';
  if (upper === 'RAIL_SHINKANSEN' || upper === 'SHINKANSEN' || upper === 'RAIL' || upper === 'TRAIN' || upper === 'JAPAN_RAIL' || upper === 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR') return 'RAIL';
  if (upper === 'LUNCH_DINNER_RESTAURANT' || upper === 'RESTAURANT' || upper === 'RESTAURANTS' || upper === 'DINING' || upper === 'RESTAURANT_CONFIGURATOR') return 'RESTAURANT';

  if (lower === 'private tours' || lower === 'private tour') return 'PRIVATE_TOURS';
  if (lower === 'group tours' || lower === 'group tour' || lower === 'day trips' || lower === 'day trip' || lower === 'tours' || lower === 'tour') return 'GROUP_TOURS';
  if (lower === 'transfers' || lower === 'transfer' || lower === 'transport') return 'TRANSFERS';
  if (lower === 'tickets' || lower === 'ticket' || lower === 'activities' || lower === 'activity' || lower === 'attractions' || lower === 'attraction' || lower === 'museum' || lower === 'theme park') return 'TICKETS';
  if (lower === 'private yacht' || lower === 'yacht' || lower === 'boat' || lower === 'charter' || lower === 'cruise') return 'PRIVATE_YACHT';
  if (lower === 'ferries' || lower === 'ferry' || lower === 'sea lines') return 'FERRIES';
  if (lower === 'guides' || lower === 'guide' || lower === 'licensed guide' || lower === 'interpreter') return 'GUIDES';
  if (lower === 'hotels' || lower === 'hotel' || lower === 'accommodation' || lower === 'accommodations' || lower === 'resort' || lower === 'ryokan') return 'HOTELS';
  if (lower === 'visa & ancillary services' || lower === 'visa' || lower === 'visas' || lower === 'ancillary' || lower === 'visa & ancillary') return 'VISA_ANCILLARY';
  if (lower === 'rail / shinkansen' || lower === 'rail' || lower === 'shinkansen' || lower === 'bullet train') return 'RAIL';
  if (lower === 'lunch / dinner restaurant' || lower === 'restaurant' || lower === 'restaurants' || lower === 'dining' || lower === 'fine dining') return 'RESTAURANT';

  return null;
}

export function resolveProductCategoryEnum(itemOrProduct: any): ProductCategoryEnum | null {
  if (!itemOrProduct) return null;

  const candidateCategories = [
    itemOrProduct.product_category,
    itemOrProduct.productCategory,
    itemOrProduct.resolvedProductCategoryEnum,
    itemOrProduct.resolvedCategoryLabel,
    itemOrProduct.sourceCategoryLabel,
    itemOrProduct.category_id,
    itemOrProduct.category,
    itemOrProduct.product?.product_category,
    itemOrProduct.product?.productCategory,
    itemOrProduct.product?.category_id,
    itemOrProduct.product?.category,
    itemOrProduct.configuration?.product_category,
    itemOrProduct.configuration?.configurator_type,
    itemOrProduct.configuration_snapshot?.product_category,
    itemOrProduct.configuration_snapshot?.configurator_type,
    itemOrProduct.configuration_payload?.product_category,
    itemOrProduct.configuration_payload?.configurator_type,
    itemOrProduct.metadata?.configurator_type,
    itemOrProduct.service_type
  ];

  for (const candidate of candidateCategories) {
    const matched = matchCategoryStringToEnum(candidate);
    if (matched) return matched;
  }

  if (
    itemOrProduct.isTransfer === true ||
    itemOrProduct.product?.isTransfer === true ||
    String(itemOrProduct.productType || itemOrProduct.product?.productType || '').toLowerCase().includes('transfer')
  ) {
    return 'TRANSFERS';
  }

  if (isRailQuoteItem(itemOrProduct) || isRailProduct(itemOrProduct) || (itemOrProduct.product && isRailProduct(itemOrProduct.product))) {
    return 'RAIL';
  }
  if (itemOrProduct.serviceVisaDetails || itemOrProduct.visaSnapshot || itemOrProduct.visaConfigurationPayload) {
    return 'VISA_ANCILLARY';
  }
  if (itemOrProduct.isManualHotel || itemOrProduct.hotelDetails || (itemOrProduct.propertyType === 'HOTEL' && itemOrProduct.roomTypes)) {
    return 'HOTELS';
  }

  const sku = (itemOrProduct.sku || itemOrProduct.product?.sku || '').toUpperCase();
  const id = (itemOrProduct.id || itemOrProduct.product?.id || '').toUpperCase();

  if (sku.startsWith('HTL-') || id.startsWith('HTL-') || (itemOrProduct.supplierProductCode && String(itemOrProduct.supplierProductCode).toUpperCase().startsWith('SUP-HTL-'))) {
    return 'HOTELS';
  }
  if (sku.startsWith('TRF-') || id.startsWith('TRF-')) return 'TRANSFERS';
  if (sku.startsWith('VSA-') || sku.startsWith('VISA-') || id.startsWith('VISA-') || id.startsWith('VSA-')) return 'VISA_ANCILLARY';
  if (sku.startsWith('JP-SHINKANSEN') || id.startsWith('RAIL-JP')) return 'RAIL';
  if (sku.startsWith('YCH-') || id.startsWith('YCH-')) return 'PRIVATE_YACHT';
  if (sku.startsWith('FRY-') || id.startsWith('FRY-')) return 'FERRIES';
  if (sku.startsWith('GDE-') || id.startsWith('GDE-')) return 'GUIDES';
  if (sku.startsWith('RST-') || id.startsWith('RST-')) return 'RESTAURANT';
  if (sku.startsWith('TCK-') || id.startsWith('TCK-')) return 'TICKETS';

  return null;
}

export function isShinkansenProductOrItem(itemOrProduct: any): boolean {
  if (!itemOrProduct) return false;
  const cat = resolveProductCategoryEnum(itemOrProduct);
  return cat === 'RAIL' || cat === 'SHINKANSEN';
}

export function isHotelProductOrItem(itemOrProduct: any): boolean {
  if (!itemOrProduct) return false;
  return resolveProductCategoryEnum(itemOrProduct) === 'HOTELS';
}

export function isVisaProductOrItem(itemOrProduct: any): boolean {
  if (!itemOrProduct) return false;
  return resolveProductCategoryEnum(itemOrProduct) === 'VISA_ANCILLARY';
}

export function resolveAuthoritativeCategory(itemOrProduct: any): AuthoritativeProductCategory {
  if (!itemOrProduct) return 'Private Tours';
  const categoryEnum = resolveProductCategoryEnum(itemOrProduct);
  if (categoryEnum) {
    return CATEGORY_ENUM_TO_DISPLAY[categoryEnum];
  }
  const rawCat = itemOrProduct.category || itemOrProduct.product?.category || itemOrProduct.product_category;
  if (rawCat && typeof rawCat === 'string') {
    return normalizeProductCategory(rawCat);
  }
  return 'Private Tours';
}

export function generateConfigurationIdentity(
  category: AuthoritativeProductCategory,
  productId: string,
  existingConfigId?: string
) {
  const slug = category.toLowerCase().replace(/[^a-z0-9]/g, '-');
  const categoryEnum = DISPLAY_TO_CATEGORY_ENUM[category] || 'PRIVATE_TOURS';
  return {
    configuration_id: existingConfigId || `cfg-${slug}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    product_id: productId,
    product_category: category,
    configurator_type: CATEGORY_ENUM_TO_CONFIGURATOR[categoryEnum] || 'PRIVATE_TOUR_CONFIGURATOR',
    configuration_version: 1,
    configuration_schema_version: '2.0.0',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

export function getDefaultConfigurationDataForCategory(
  category: AuthoritativeProductCategory,
  product?: Partial<Product>
): Record<string, any> {
  const prodName = product?.name || 'Ground Experience';
  const cityName = product?.city || product?.destinationName || 'Tokyo';
  const defaultCurrency = product?.currency || 'USD';

  switch (category) {
    case 'Private Tours':
      return {
        tourName: prodName,
        destination: product?.destinationName || 'Japan',
        hub: cityName,
        durationHours: 8,
        allowedDurations: [4, 6, 8, 10, 12],
        operatingDays: product?.operatingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        defaultStartTime: '09:00 AM',
        defaultEndTime: '05:00 PM',
        pickupAvailable: true,
        dropoffAvailable: true,
        defaultPickupLocation: `Hotel Lobby (${cityName} Central)`,
        defaultDropoffLocation: 'Same as Pickup / City Center',
        allowedVehicles: [
          { id: 'alphard', name: 'Toyota Alphard Executive MPV (Up to 5 Pax)', surcharge: 0, capacity: 5 },
          { id: 'hiace', name: 'Toyota HiAce Grand Cabin (Up to 9 Pax)', surcharge: 120, capacity: 9 },
          { id: 'sedan', name: 'Luxury Mercedes S-Class / Crown (Up to 3 Pax)', surcharge: 180, capacity: 3 },
          { id: 'coaster', name: 'Toyota Coaster Executive Minibus (Up to 18 Pax)', surcharge: 350, capacity: 18 }
        ],
        guideIncluded: true,
        allowedGuideLanguages: ['English', 'Spanish', 'French', 'German', 'Italian', 'Japanese'],
        tourType: 'Private Chauffeur & Guided Sightseeing',
        includedServices: product?.inclusions || ['Private luxury vehicle', 'Licensed English speaking guide', 'Toll fees & parking', 'Hotel pickup & drop-off'],
        exclusions: product?.exclusions || ['Guest admission tickets', 'Guest meals and beverages'],
        addons: [
          { id: 'bento', name: 'Premium Traditional Seasonal Bento Lunch', price: 45 },
          { id: 'tea', name: 'Authentic Uji Matcha Tea Ceremony Reservation', price: 65 },
          { id: 'fastpass', name: 'VIP Priority Skip-the-Line Attraction Admissions', price: 90 },
          { id: 'photographer', name: 'Professional Photographer Accompany (2 Hours)', price: 240 }
        ],
        minPax: product?.minPax || 1,
        maxPax: product?.maxPax || 9,
        pricingModel: 'capacity_based',
        baseNetCost: product?.adultNetPrice || 450,
        currency: defaultCurrency
      };
    case 'Group Tours':
      return {
        tourName: prodName,
        destination: product?.destinationName || 'Japan',
        hub: cityName,
        duration: product?.duration || 'Full Day (8 Hours)',
        operatingDays: product?.operatingDays || ['Mon', 'Wed', 'Fri', 'Sun'],
        departureTimes: ['08:30 AM', '09:30 AM', '01:30 PM'],
        meetingPoints: [
          { id: 'mp1', name: `Central Station West Exit Concourse, ${cityName}` },
          { id: 'mp2', name: `City Terminal Bus Bay 3, ${cityName}` }
        ],
        pickupOptionAvailable: true,
        groupCapacity: product?.maxPax || 25,
        adultCapacity: 25,
        childRules: 'Children 4–11 years eligible for child fare. Under 4 years free on lap.',
        languages: ['English', 'Bilingual English/Japanese'],
        tourVariants: ['Standard Coach Tour', 'Small Group Semi-Private (Max 12)'],
        inclusions: product?.inclusions || ['Air-conditioned luxury coach', 'Professional English tour docent', 'Standard entry admissions'],
        exclusions: product?.exclusions || ['Hotel transfers', 'Personal lunch'],
        addons: [
          { id: 'lunch_box', name: 'Deluxe Japanese Bento Lunch Box', price: 30 },
          { id: 'headset', name: 'Individual Audio Headset Upgrade', price: 10 }
        ],
        adultNetPrice: product?.adultNetPrice || 120,
        childNetPrice: product?.childNetPrice || 75,
        currency: defaultCurrency
      };
    case 'Transfers':
      return {
        routeTitle: prodName,
        fromHubId: product?.hubId || 'hub-tyo',
        fromLocation: `${cityName} Haneda / Narita Airport (Arrival)`,
        toLocation: `${cityName} City Center Hotel / Station`,
        transferType: 'Airport Arrival & Chauffeur Meet-and-Greet',
        operatingTimes: '24 Hours / 7 Days Available',
        allowedVehicles: [
          { id: 'alphard', name: 'Toyota Alphard Executive MPV (Up to 5 Pax, 4 Bags)', capacity: 5, luggageCapacity: 4, surcharge: 0 },
          { id: 'hiace', name: 'Toyota HiAce Commuter Van (Up to 9 Pax, 8 Bags)', capacity: 9, luggageCapacity: 8, surcharge: 60 },
          { id: 'sedan', name: 'Premium Sedan Mercedes E-Class (Up to 3 Pax, 2 Bags)', capacity: 3, luggageCapacity: 2, surcharge: 40 },
          { id: 'coaster', name: 'Toyota Coaster Coach (Up to 18 Pax, 18 Bags)', capacity: 18, luggageCapacity: 18, surcharge: 250 }
        ],
        passengerRules: 'Infants count toward vehicle seating under local road transport law.',
        luggageRules: '1 standard suitcase (28") + 1 carry-on piece per passenger.',
        flightTrackingIncluded: true,
        freeWaitingTimeMinutes: 90,
        nightSurchargePercent: 20,
        baseNetCost: product?.adultNetPrice || 220,
        currency: defaultCurrency
      };
    case 'Tickets':
      return {
        attractionName: prodName,
        destination: product?.destinationName || 'Japan',
        city: cityName,
        ticketPassType: 'Timed Entry Admission Pass',
        availableTimeSlots: ['09:00 - 11:00', '11:00 - 13:00', '13:00 - 15:00', '15:00 - 17:00', '17:00 - 19:00'],
        validityDays: 1,
        entryRules: 'Direct QR Code digital scanning at electronic turnstiles.',
        instantConfirmation: true,
        adultNetPrice: product?.adultNetPrice || 45,
        childNetPrice: product?.childNetPrice || 25,
        infantPolicy: 'Children under 3 free admission without ticket.',
        passVariants: [
          { id: 'std', name: 'General Admission Standard Pass', surcharge: 0 },
          { id: 'vip', name: 'VIP Skip-the-Line Express Entry Pass', surcharge: 35 },
          { id: 'all_access', name: 'All-Inclusive Pass (Admission + Exhibits + Souvenir)', surcharge: 55 }
        ],
        addons: [
          { id: 'audio_guide', name: 'Multilingual Digital Audio Guide Wand', price: 12 },
          { id: 'lounge', name: 'VIP Visitors Lounge Access & Drink Voucher', price: 25 }
        ],
        cancellationPolicy: 'Non-refundable once digital QR is generated.',
        currency: defaultCurrency
      };
    case 'Private Yacht':
      return {
        yachtName: prodName,
        yachtType: 'Luxury Motor Cruiser Flybridge',
        length: '65 ft / 20 meters',
        capacity: product?.maxPax || 12,
        cruisingHub: `${cityName} International Marina`,
        allowedDurationsHours: [2, 3, 4, 6, 8],
        defaultDurationHours: 3,
        operatingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        startTimes: ['10:00 AM', '02:00 PM', '05:30 PM (Sunset Cruise)'],
        crewDetails: 'Certified Yacht Master Captain + 2 First Mates / Stewards',
        includedServices: ['Fuel for standard cruising circuit', 'Soft drinks, bottled mineral water & ice', 'Safety gear & towels', 'Sound system Bluetooth'],
        addons: [
          { id: 'champagne', name: 'French Champagne & Caviar Canapé Board', price: 350 },
          { id: 'bbq', name: 'Teppanyaki Seafood & Wagyu BBQ Grill Onboard', price: 180 },
          { id: 'seaseeker', name: 'Underwater Seabob Water Jet Rental (1 Unit)', price: 250 }
        ],
        baseNetCharterCost: product?.adultNetPrice || 1600,
        currency: defaultCurrency
      };
    case 'Ferries':
      return {
        lineName: prodName,
        departurePort: `${cityName} Port Terminal 1`,
        arrivalPort: 'Island South Harbor',
        crossingTime: product?.duration || '1 Hour 45 Mins',
        schedules: ['08:00 AM', '11:30 AM', '03:00 PM', '06:15 PM'],
        availableClasses: [
          { id: 'std', name: 'Economy Ocean View Seating', surcharge: 0 },
          { id: 'first', name: 'First Class Upper Deck Panoramic Lounge', surcharge: 40 },
          { id: 'private_cabin', name: 'VIP Private Stateroom (Up to 4 Pax)', surcharge: 160 }
        ],
        vehicleAllowed: true,
        vehicleCategories: [
          { id: 'none', name: 'Passenger Only (No Vehicle)', price: 0 },
          { id: 'sedan', name: 'Standard Passenger Car (< 5m)', price: 110 },
          { id: 'van', name: 'Van / MPV (< 6m)', price: 160 }
        ],
        adultNetPrice: product?.adultNetPrice || 65,
        childNetPrice: product?.childNetPrice || 35,
        currency: defaultCurrency
      };
    case 'Guides':
      return {
        guideServiceTitle: prodName,
        destination: product?.destinationName || 'Japan',
        serviceHub: cityName,
        licenseType: 'National Government Licensed Interpreter Guide (JNTO Certified)',
        languagesOffered: ['English', 'French', 'Spanish', 'German', 'Italian', 'Japanese'],
        defaultLanguage: 'English',
        durationsAvailable: ['Half Day (4 Hours)', 'Full Day (8 Hours)', 'Extended Evening (10 Hours)'],
        defaultDuration: 'Full Day (8 Hours)',
        operatingHours: '09:00 - 17:00',
        specialties: ['Art, Architecture & Modern History', 'Culinary & Sake Culture', 'Buddhist & Shinto Heritage', 'Luxury Shopping & Lifestyle'],
        meetingFormat: 'Hotel Lobby Meet & Accompany',
        expensesPolicy: 'Guide public transport within city center included. Client pays museum entry if guide enters.',
        baseDailyNetRate: product?.adultNetPrice || 280,
        overtimeHourlyNetRate: 40,
        currency: defaultCurrency
      };
    case 'Hotels':
      return {
        hotelName: prodName,
        destination: product?.destinationName || 'Japan',
        city: cityName,
        starRating: 5,
        propertyType: '5-Star Luxury City Hotel & Spa',
        roomCategories: [
          { id: 'room-dlx', name: 'Deluxe City View Room', maxOccupancy: 3, sizeSqm: 42, bedding: 'King or Twin', baseNetNightlyRate: product?.adultNetPrice || 320 },
          { id: 'room-exec', name: 'Executive Horizon Suite with Lounge Access', maxOccupancy: 3, sizeSqm: 68, bedding: 'King Bed', baseNetNightlyRate: (product?.adultNetPrice || 320) * 1.5 }
        ],
        mealPlans: [
          { code: 'RO', name: 'Room Only (No Meals)', surcharge: 0 },
          { code: 'BB', name: 'Daily International Buffet Breakfast Included', surcharge: 35 },
          { code: 'HB', name: 'Half Board (Breakfast + 4-Course Kaiseki Dinner)', surcharge: 110 }
        ],
        checkInTime: '15:00',
        checkOutTime: '12:00',
        cancellationPolicy: 'Free cancellation up to 7 days prior to arrival.',
        currency: defaultCurrency
      };
    case 'Visa & Ancillary Services':
      return {
        serviceCategory: 'Government Visa Facilitation & Traveler Ancillaries',
        visaOptions: [
          { id: 'evisa', name: 'Standard Tourist Electronic eVisa (Single Entry, 90 Days)', embassyFee: 25, serviceFee: 45, processingTime: '3-5 Business Days' },
          { id: 'multiple', name: 'Multiple-Entry 3-Year Tourism Visa', embassyFee: 65, serviceFee: 75, processingTime: '5-7 Business Days' },
          { id: 'urgent', name: 'Urgent Expedited eVisa (24-48 Hours Express)', embassyFee: 40, serviceFee: 95, processingTime: '24-48 Hours' }
        ],
        ancillaryPackages: [
          { id: 'vip_airport', name: 'VIP Tarmac Meet & Assist + Fast Track Immigration', price: 160 },
          { id: 'travel_insurance', name: 'Comprehensive Medical & Travel Protection Plan ($100k Coverage)', price: 45 },
          { id: '5g_esim', name: 'Unlimited 5G High-Speed Data eSIM (15 Days)', price: 32 }
        ],
        supportedNationalities: ['India', 'USA', 'UK', 'Australia', 'UAE', 'Singapore', 'Canada'],
        requiredDocuments: ['Valid Passport (6+ Months)', 'Confirmed Flight Reservation', 'Hotel Accommodation Itinerary', 'Recent Passport Sized Photo'],
        currency: defaultCurrency
      };
    case 'Rail / Shinkansen':
      return {
        systemName: 'SmartEX Shinkansen Bullet Train High-Speed Network',
        routeNetwork: 'Tokaido, Sanyo, Kyushu & Hokuriku Lines',
        defaultStationPair: {
          originStationId: 'JP-ST-TOKYO',
          originStationName: 'Tokyo Central',
          destinationStationId: 'JP-ST-KYOTO',
          destinationStationName: 'Kyoto Central'
        },
        carClassesAvailable: [
          { id: 'ORD_RESERVED', name: 'Ordinary Car (Reserved Seat)', speed: 'Nozomi Express', baseNet: 140 },
          { id: 'GREEN_RESERVED', name: 'Green Car (First Class Luxury Executive Seating)', speed: 'Nozomi Express', baseNet: 195 },
          { id: 'GRAN_CLASS', name: 'Gran Class (Ultra-Luxury Premium with Attendant)', speed: 'Hayabusa / Kagayaki', baseNet: 280 }
        ],
        seatPreferences: ['Window Seat (Mount Fuji View)', 'Aisle Seat', 'Seats Together', 'Rear Row Oversized Baggage Seat'],
        luggagePolicy: 'Oversized baggage area reservation included for cases over 160cm total dimensions.',
        ticketDeliveryMode: 'Digital QR Code on Smartphone / Physical Station Ticket Machine Exchange',
        currency: defaultCurrency
      };
    case 'Lunch / Dinner Restaurant':
      return {
        restaurantName: prodName,
        destination: product?.destinationName || 'Japan',
        city: cityName,
        cuisineType: 'Authentic Kaiseki & Michelin-Star Fine Dining',
        availableMeals: ['Lunch', 'Dinner'],
        lunchHours: '11:30 - 14:30',
        dinnerHours: '17:30 - 22:00',
        seatingOptions: ['Main Dining Hall', 'Traditional Tatami Private Room', 'Chef Counter Seating'],
        courseMenus: [
          { id: 'seasonal', name: 'Seasonal Chef Tasting Course (7 Courses)', price: 95 },
          { id: 'kaiseki', name: 'Premium Kyoto Wagyu & Seasonal Seafood Kaiseki (9 Courses)', price: 165 },
          { id: 'omakase', name: 'Grand Master Omakase with Sommelier Sake Pairing', price: 250 }
        ],
        dietaryAccommodations: ['Vegetarian Friendly', 'Gluten Free Option', 'No Shellfish', 'No Pork / Halal Certified Ingredients Available', 'No Raw Fish'],
        cancellationPolicy: 'Full refund up to 48 hours prior. 100% cancellation fee within 24 hours due to fresh market procurement.',
        currency: defaultCurrency
      };
    default:
      return {
        productName: prodName,
        category,
        minPax: product?.minPax || 1,
        maxPax: product?.maxPax || 10,
        currency: defaultCurrency
      };
  }
}

/**
 * Authoritative configuration identity synchronizer.
 * Ensures a product's nested `configuration_data` ALWAYS reflects the product's
 * own current identity (name, hub/city, destination, inclusions, exclusions)
 * rather than stale cloned values from an original product after duplication.
 */
export function syncConfigurationIdentityFields(
  category: AuthoritativeProductCategory,
  product: Partial<Product>,
  configData: Record<string, any>
): Record<string, any> {
  const next = { ...(configData || {}) };
  const canonicalName = String(product?.name || '').trim();
  const canonicalCity = String(product?.city || '').trim();
  const canonicalDest = String(product?.destinationName || '').trim();
  const canonicalHubId = String(product?.fromHubId || product?.hubId || '').trim();
  const canonicalCurrency = String(product?.nativeCurrency || product?.currency || '').trim();

  if (canonicalName) {
    if ('tourName' in next || category === 'Private Tours' || category === 'Group Tours') {
      next.tourName = canonicalName;
    }
    if ('routeTitle' in next || category === 'Transfers') {
      next.routeTitle = canonicalName;
    }
    if ('restaurantName' in next || category === 'Lunch / Dinner Restaurant') {
      next.restaurantName = canonicalName;
    }
    if ('attractionName' in next || category === 'Tickets') {
      next.attractionName = canonicalName;
    }
    if ('yachtName' in next || category === 'Private Yacht') {
      next.yachtName = canonicalName;
    }
    if ('lineName' in next || category === 'Ferries') {
      next.lineName = canonicalName;
    }
    if ('guideServiceTitle' in next || category === 'Guides') {
      next.guideServiceTitle = canonicalName;
    }
    if ('hotelName' in next || category === 'Hotels') {
      next.hotelName = canonicalName;
    }
    if ('productName' in next) {
      next.productName = canonicalName;
    }
  }

  if (canonicalCity) {
    if ('hub' in next) next.hub = canonicalCity;
    if ('city' in next) next.city = canonicalCity;
    if ('serviceHub' in next) next.serviceHub = canonicalCity;
  }
  if (canonicalDest && 'destination' in next) {
    next.destination = canonicalDest;
  }
  if (canonicalHubId && ('fromHubId' in next || category === 'Transfers')) {
    next.fromHubId = canonicalHubId;
  }
  if (canonicalCurrency) {
    next.currency = canonicalCurrency;
  }
  if (Array.isArray(product?.inclusions)) {
    if ('includedServices' in next) next.includedServices = [...product.inclusions];
    if ('inclusions' in next) next.inclusions = [...product.inclusions];
  }
  if (Array.isArray(product?.exclusions) && 'exclusions' in next) {
    next.exclusions = [...product.exclusions];
  }

  return next;
}

export function buildMasterProductConfiguration(
  category: AuthoritativeProductCategory,
  product: Partial<Product>,
  customConfigurationData?: Record<string, any>,
  user?: any,
  existingConfig?: any
) {
  const effectiveProductId = product.id || `prod-${Date.now()}`;
  const isOwnershipMismatch = Boolean(
    existingConfig?.product_id &&
    product.id &&
    existingConfig.product_id !== product.id
  );
  const identity = generateConfigurationIdentity(
    category,
    effectiveProductId,
    isOwnershipMismatch ? undefined : existingConfig?.configuration_id
  );

  const defaultData = getDefaultConfigurationDataForCategory(category, product);
  const mergedData = syncConfigurationIdentityFields(category, product, {
    ...defaultData,
    ...(existingConfig?.configuration_data || {}),
    ...(customConfigurationData || {})
  });

  return {
    configuration_id: identity.configuration_id,
    product_id: effectiveProductId,
    product_category: category,
    configurator_type: identity.configurator_type,
    configuration_version: (existingConfig?.configuration_version || 0) + 1,
    configuration_schema_version: '2.0.0',
    configuration_data: mergedData,
    status: (product.status || 'ACTIVE') as 'ACTIVE' | 'DRAFT' | 'ARCHIVED',
    created_at: isOwnershipMismatch ? identity.created_at : (existingConfig?.created_at || identity.created_at),
    updated_at: new Date().toISOString(),
    created_by: existingConfig?.created_by || user?.email || 'admin@theunbound.in',
    updated_by: user?.email || 'admin@theunbound.in'
  };
}

export function ensureMasterProductConfiguration(product: Product, user?: any): Product {
  const authoritativeCat = resolveAuthoritativeCategory(product);
  const preservedCategory =
    product.category === 'Ferry' || product.category === 'Rail'
      ? product.category
      : (authoritativeCat as any);

  const syncedValidity = product.validity || {
    validFrom: product.validityFrom || '',
    validTo: product.validityTo || ''
  };
  const syncedSurcharges = Array.isArray(product.surcharges) ? product.surcharges : [];

  const ownershipMismatch = Boolean(
    product.configuration?.product_id &&
    product.id &&
    product.configuration.product_id !== product.id
  );

  if (!product.configuration || product.configuration.product_category !== authoritativeCat || ownershipMismatch) {
    const masterConfig = buildMasterProductConfiguration(
      authoritativeCat,
      product,
      {
        ...(product.configuration?.configuration_data || product.metadata?.configuration_payload || {}),
        validity: syncedValidity,
        surcharges: syncedSurcharges
      },
      user,
      product.configuration
    );
    return {
      ...product,
      category: preservedCategory,
      validity: syncedValidity,
      validityFrom: syncedValidity.validFrom,
      validityTo: syncedValidity.validTo,
      surcharges: syncedSurcharges,
      configuration: masterConfig
    };
  }

  const syncedConfigData = syncConfigurationIdentityFields(authoritativeCat, product, {
    ...(product.configuration.configuration_data || {}),
    validity: syncedValidity,
    surcharges: syncedSurcharges
  });

  return {
    ...product,
    category: preservedCategory,
    validity: syncedValidity,
    validityFrom: syncedValidity.validFrom,
    validityTo: syncedValidity.validTo,
    surcharges: syncedSurcharges,
    configuration: {
      ...product.configuration,
      product_id: product.id || product.configuration.product_id,
      configuration_data: syncedConfigData,
      updated_at: new Date().toISOString()
    }
  };
}
