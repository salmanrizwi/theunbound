import { Product, QuoteItem, Hotel, CurrencyCode, ProductUpsell, UpsellRelationship, SelectedUpsellSnapshot } from '../types';
import {
  AUTHORITATIVE_PRODUCT_CATEGORIES,
  AuthoritativeProductCategory,
  PRODUCT_CMS_CATEGORIES,
  ProductCMSCategory,
  ProductCategoryEnum,
  ALL_PRODUCT_CATEGORY_ENUMS,
  DedicatedConfiguratorType,
  CATEGORY_ENUM_TO_DISPLAY,
  DISPLAY_TO_CATEGORY_ENUM,
  CATEGORY_ENUM_TO_CONFIGURATOR,
  normalizeProductCategory,
  resolveProductCategoryEnum,
  isShinkansenProductOrItem,
  isHotelProductOrItem,
  isVisaProductOrItem,
  resolveAuthoritativeCategory,
  generateConfigurationIdentity,
  getDefaultConfigurationDataForCategory,
  buildMasterProductConfiguration,
  ensureMasterProductConfiguration
} from './configuratorCore';
export {
  AUTHORITATIVE_PRODUCT_CATEGORIES,
  type AuthoritativeProductCategory,
  PRODUCT_CMS_CATEGORIES,
  type ProductCMSCategory,
  type ProductCategoryEnum,
  ALL_PRODUCT_CATEGORY_ENUMS,
  type DedicatedConfiguratorType,
  CATEGORY_ENUM_TO_DISPLAY,
  DISPLAY_TO_CATEGORY_ENUM,
  CATEGORY_ENUM_TO_CONFIGURATOR,
  normalizeProductCategory,
  resolveProductCategoryEnum,
  isShinkansenProductOrItem,
  isHotelProductOrItem,
  isVisaProductOrItem,
  resolveAuthoritativeCategory,
  generateConfigurationIdentity,
  getDefaultConfigurationDataForCategory,
  buildMasterProductConfiguration,
  ensureMasterProductConfiguration
};

export interface ConfiguratorDescriptor {
  category: AuthoritativeProductCategory;
  categoryEnum: ProductCategoryEnum;
  configuratorType: DedicatedConfiguratorType;
  title: string;
  description: string;
  badgeColor: string;
}

export const CONFIGURATOR_REGISTRY_MAP: Record<AuthoritativeProductCategory, ConfiguratorDescriptor> = {
  'Private Tours': {
    category: 'Private Tours',
    categoryEnum: 'PRIVATE_TOURS',
    configuratorType: 'PRIVATE_TOUR_CONFIGURATOR',
    title: 'Private Tour Configurator',
    description: 'Configure private vehicle, duration, guide language, and pickup/drop-off points.',
    badgeColor: 'bg-indigo-50 text-indigo-700 border-indigo-200'
  },
  'Group Tours': {
    category: 'Group Tours',
    categoryEnum: 'GROUP_TOURS',
    configuratorType: 'GROUP_TOUR_CONFIGURATOR',
    title: 'Group Tour Configurator',
    description: 'Configure departure slots, meeting points, coach options, and pax breakdown.',
    badgeColor: 'bg-sky-50 text-sky-700 border-sky-200'
  },
  'Transfers': {
    category: 'Transfers',
    categoryEnum: 'TRANSFERS',
    configuratorType: 'TRANSFER_CONFIGURATOR',
    title: 'Transfer Configurator',
    description: 'Configure flight details, pickup/drop-off hubs, vehicle class, and luggage rules.',
    badgeColor: 'bg-emerald-50 text-emerald-700 border-emerald-200'
  },
  'Tickets': {
    category: 'Tickets',
    categoryEnum: 'TICKETS',
    configuratorType: 'TICKET_CONFIGURATOR',
    title: 'Ticket Configurator',
    description: 'Configure admission pass variant, entry time slot, and traveler counts.',
    badgeColor: 'bg-amber-50 text-amber-700 border-amber-200'
  },
  'Private Yacht': {
    category: 'Private Yacht',
    categoryEnum: 'PRIVATE_YACHT',
    configuratorType: 'PRIVATE_YACHT_CONFIGURATOR',
    title: 'Private Yacht Configurator',
    description: 'Configure charter duration, marina departure time, and onboard add-ons.',
    badgeColor: 'bg-cyan-50 text-cyan-700 border-cyan-200'
  },
  'Ferries': {
    category: 'Ferries',
    categoryEnum: 'FERRIES',
    configuratorType: 'FERRY_CONFIGURATOR',
    title: 'Ferry Configurator',
    description: 'Configure port crossing schedule, cabin class, and passenger/vehicle breakdown.',
    badgeColor: 'bg-blue-50 text-blue-700 border-blue-200'
  },
  'Ferry': {
    category: 'Ferry',
    categoryEnum: 'FERRIES',
    configuratorType: 'FERRY_CONFIGURATOR',
    title: 'Ferry Configurator',
    description: 'Configure port crossing schedule, cabin class, and passenger/vehicle breakdown.',
    badgeColor: 'bg-blue-50 text-blue-700 border-blue-200'
  },
  'Guides': {
    category: 'Guides',
    categoryEnum: 'GUIDES',
    configuratorType: 'GUIDE_CONFIGURATOR',
    title: 'Guide Configurator',
    description: 'Configure licensed guide language, charter hours, and meeting format.',
    badgeColor: 'bg-purple-50 text-purple-700 border-purple-200'
  },
  'Hotels': {
    category: 'Hotels',
    categoryEnum: 'HOTELS',
    configuratorType: 'HOTEL_CONFIGURATOR',
    title: 'Hotel Configurator',
    description: 'Configure check-in/out dates, room categories, meal plans, and room occupancy.',
    badgeColor: 'bg-rose-50 text-rose-700 border-rose-200'
  },
  'Visa & Ancillary Services': {
    category: 'Visa & Ancillary Services',
    categoryEnum: 'VISA_ANCILLARY',
    configuratorType: 'VISA_ANCILLARY_CONFIGURATOR',
    title: 'Visa & Ancillary Configurator',
    description: 'Configure applicant nationality, visa processing tier, and travel ancillaries.',
    badgeColor: 'bg-teal-50 text-teal-700 border-teal-200'
  },
  'Rail / Shinkansen': {
    category: 'Rail / Shinkansen',
    categoryEnum: 'RAIL',
    configuratorType: 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR',
    title: 'Shinkansen & Rail Configurator',
    description: 'Configure origin/destination stations, car class, train schedule, and seating.',
    badgeColor: 'bg-violet-50 text-violet-700 border-violet-200'
  },
  'Rail': {
    category: 'Rail',
    categoryEnum: 'RAIL',
    configuratorType: 'SHINKANSEN_DYNAMIC_JOURNEY_CONFIGURATOR',
    title: 'Shinkansen & Rail Configurator',
    description: 'Configure origin/destination stations, car class, train schedule, and seating.',
    badgeColor: 'bg-violet-50 text-violet-700 border-violet-200'
  },
  'Lunch / Dinner Restaurant': {
    category: 'Lunch / Dinner Restaurant',
    categoryEnum: 'RESTAURANT',
    configuratorType: 'RESTAURANT_CONFIGURATOR',
    title: 'Dining & Restaurant Configurator',
    description: 'Configure meal timing, tasting course menu, seating area, and dietary notes.',
    badgeColor: 'bg-orange-50 text-orange-700 border-orange-200'
  }
};

export interface ResolvedConfigurator {
  configuratorType: DedicatedConfiguratorType;
  configuratorComponent: string;
  category: AuthoritativeProductCategory;
  categoryEnum: ProductCategoryEnum;
  title: string;
  description: string;
  badgeColor: string;
}

/**
 * Authoritative Central Configurator Resolver compliant with Section 11:
 *
 * product
 *   ↓
 * product.product_category
 *   ↓
 * ConfiguratorRegistry
 *   ↓
 * correct configurator
 *
 * returns: { configuratorType, configuratorComponent, category, categoryEnum, title, description, badgeColor }
 * returns null if the product category cannot be resolved (Strict Rule 8: NO generic or Hotel fallback).
 */
export function getConfiguratorForProduct(product: any): ResolvedConfigurator | null {
  if (!product) return null;

  const categoryEnum = resolveProductCategoryEnum(product);
  if (!categoryEnum) {
    return null;
  }

  const category = CATEGORY_ENUM_TO_DISPLAY[categoryEnum];
  const configuratorType = CATEGORY_ENUM_TO_CONFIGURATOR[categoryEnum];
  const descriptor = CONFIGURATOR_REGISTRY_MAP[category];

  return {
    configuratorType,
    configuratorComponent: configuratorType,
    category,
    categoryEnum,
    title: descriptor?.title || `${category} Configurator`,
    description: descriptor?.description || '',
    badgeColor: descriptor?.badgeColor || 'bg-slate-100 text-slate-800 border-slate-200'
  };
}

/**
 * Authoritative Configurator Registry singleton object as mandated by Section 5.
 */
export const ConfiguratorRegistry = {
  categories: ALL_PRODUCT_CATEGORY_ENUMS,
  displayCategories: AUTHORITATIVE_PRODUCT_CATEGORIES,
  map: CONFIGURATOR_REGISTRY_MAP,
  enumToDisplay: CATEGORY_ENUM_TO_DISPLAY,
  displayToEnum: DISPLAY_TO_CATEGORY_ENUM,
  enumToConfigurator: CATEGORY_ENUM_TO_CONFIGURATOR,
  resolveCategoryEnum: resolveProductCategoryEnum,
  resolveCategory: resolveAuthoritativeCategory,
  getConfiguratorForProduct,
  resolveConfiguratorType
};

/**
 * Returns the exact dedicated configurator type for the item or product.
 */
export function resolveConfiguratorType(itemOrProduct: any): DedicatedConfiguratorType {
  const category = resolveAuthoritativeCategory(itemOrProduct);
  return CONFIGURATOR_REGISTRY_MAP[category]?.configuratorType || 'PRIVATE_TOUR_CONFIGURATOR';
}


/**
 * ============================================================================
 * FIELD CLASSIFICATION & CANONICAL GOVERNANCE MATRIX (Sections 3, 5, 25, 26)
 * ============================================================================
 */
export type FieldClassification = 
  | 'MASTER_ADMIN_MANAGED' // Admin controls it in Product Management
  | 'CONFIGURABLE'         // Agent selects/changes while building Quote / Cart
  | 'PRICING'              // Controlled by central pricing engine
  | 'SYSTEM'               // Internal technical metadata
  | 'REMOVE';              // Irregular / obsolete / prohibited in production

export interface CanonicalFieldDefinition {
  fieldName: string;
  classification: FieldClassification;
  description: string;
  source: 'PRODUCT_MANAGEMENT' | 'CENTRAL_PRICING_ENGINE' | 'CONFIGURATOR_SELECTION' | 'SYSTEM';
  affectsPricing: boolean;
  affectsBooking: boolean;
}

export interface CategoryFieldRegistryEntry {
  categoryEnum: ProductCategoryEnum;
  categoryDisplay: AuthoritativeProductCategory;
  pricingModel: 'capacity_based' | 'per_person' | 'hourly_based' | 'fixed_stay' | 'journey_graph';
  masterFields: string[];
  configurableFields: string[];
  pricingFields: string[];
  systemFields: string[];
  prohibitedFields: string[];
  fieldDefinitions: CanonicalFieldDefinition[];
  requiredFieldsForSave: (keyof Product | string)[];
}

/**
 * Authoritative Field Registry for all 11 Categories (Section 5 & 25)
 */
export const CATEGORY_FIELD_REGISTRY: Record<ProductCategoryEnum, CategoryFieldRegistryEntry> = {
  PRIVATE_TOURS: {
    categoryEnum: 'PRIVATE_TOURS',
    categoryDisplay: 'Private Tours',
    pricingModel: 'capacity_based',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'hubId', 'city', 'country',
      'shortDescription', 'longDescription', 'summary', 'description',
      'inclusions', 'exclusions', 'importantInformation',
      'vehicleConfig', 'tieredPricing', 'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'serviceTime', 'durationHours', 'vehicleOption',
      'guideLanguage', 'pickupLocation', 'dropoffLocation', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'adultNetPrice', 'currency', 'defaultMarkupPercent', 'buyerMarkupPercent',
      'b2bAgentMarkupPercent', 'tieredPricing', 'unitVehicleNetCost', 'maxSeats'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at', 'lastUpdated', 'version'],
    prohibitedFields: ['custom_vehicle_cost', 'unregistered_surcharge', 'hardcoded_addons'],
    fieldDefinitions: [
      { fieldName: 'name', classification: 'MASTER_ADMIN_MANAGED', description: 'Product title', source: 'PRODUCT_MANAGEMENT', affectsPricing: false, affectsBooking: true },
      { fieldName: 'vehicleConfig', classification: 'MASTER_ADMIN_MANAGED', description: 'Vehicle model, capacity & specs', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'upsells', classification: 'MASTER_ADMIN_MANAGED', description: 'Optional Experience Upgrades', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'vehicleOption', classification: 'CONFIGURABLE', description: 'Selected vehicle category', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'selectedUpsellIds', classification: 'CONFIGURABLE', description: 'Agent selected upsell experiences', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'tieredPricing', classification: 'PRICING', description: 'Capacity based pricing tiers', source: 'CENTRAL_PRICING_ENGINE', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency']
  },

  GROUP_TOURS: {
    categoryEnum: 'GROUP_TOURS',
    categoryDisplay: 'Group Tours',
    pricingModel: 'per_person',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'hubId', 'city', 'country',
      'pickupPoint', 'dropoffPoint', 'shortDescription', 'longDescription',
      'summary', 'description', 'inclusions', 'exclusions', 'maxPax',
      'operatingDays', 'operatingHours', 'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'departureSlot', 'pickupOption', 'adults', 'children',
      'infants', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'adultNetPrice', 'childNetPrice', 'infantNetPrice', 'currency',
      'defaultMarkupPercent', 'buyerMarkupPercent', 'b2bAgentMarkupPercent'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at', 'lastUpdated'],
    prohibitedFields: ['fake_booked_seats', 'arbitrary_group_surcharge'],
    fieldDefinitions: [
      { fieldName: 'name', classification: 'MASTER_ADMIN_MANAGED', description: 'Tour title', source: 'PRODUCT_MANAGEMENT', affectsPricing: false, affectsBooking: true },
      { fieldName: 'pickupPoint', classification: 'MASTER_ADMIN_MANAGED', description: 'Designated meeting point', source: 'PRODUCT_MANAGEMENT', affectsPricing: false, affectsBooking: true },
      { fieldName: 'adults', classification: 'CONFIGURABLE', description: 'Number of adult passengers', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'selectedUpsellIds', classification: 'CONFIGURABLE', description: 'Agent selected upsells', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'adultNetPrice', classification: 'PRICING', description: 'Per person adult net rate', source: 'CENTRAL_PRICING_ENGINE', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency', 'adultNetPrice']
  },

  TRANSFERS: {
    categoryEnum: 'TRANSFERS',
    categoryDisplay: 'Transfers',
    pricingModel: 'capacity_based',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'fromHubId', 'toHubId',
      'fromHubName', 'toHubName', 'vehicleConfig', 'shortDescription',
      'longDescription', 'inclusions', 'exclusions', 'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'pickupTime', 'flightNumber', 'vehicleClass',
      'adults', 'children', 'infants', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'adultNetPrice', 'currency', 'defaultMarkupPercent', 'unitVehicleNetCost', 'maxSeats'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['free_text_route_without_hubs', 'unverified_toll_fees'],
    fieldDefinitions: [
      { fieldName: 'fromHubId', classification: 'MASTER_ADMIN_MANAGED', description: 'Origin City Hub ID', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'toHubId', classification: 'MASTER_ADMIN_MANAGED', description: 'Destination City Hub ID', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'flightNumber', classification: 'CONFIGURABLE', description: 'Flight code for airport meet', source: 'CONFIGURATOR_SELECTION', affectsPricing: false, affectsBooking: true },
      { fieldName: 'selectedUpsellIds', classification: 'CONFIGURABLE', description: 'Selected transfer add-ons/upsells', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'fromHubId', 'toHubId', 'currency']
  },

  TICKETS: {
    categoryEnum: 'TICKETS',
    categoryDisplay: 'Tickets',
    pricingModel: 'per_person',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'hubId', 'ticketConfig',
      'shortDescription', 'longDescription', 'inclusions', 'exclusions',
      'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'ticketTierId', 'timeSlot', 'adults', 'children',
      'infants', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'adultNetPrice', 'childNetPrice', 'infantNetPrice', 'currency',
      'ticketTiers', 'defaultMarkupPercent'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['fake_pass_types', 'unsupported_qr_format'],
    fieldDefinitions: [
      { fieldName: 'ticketConfig', classification: 'MASTER_ADMIN_MANAGED', description: 'Ticket types, tiers & time slots', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'ticketTierId', classification: 'CONFIGURABLE', description: 'Selected ticket tier option', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'timeSlot', classification: 'CONFIGURABLE', description: 'Admission entry time slot', source: 'CONFIGURATOR_SELECTION', affectsPricing: false, affectsBooking: true },
      { fieldName: 'selectedUpsellIds', classification: 'CONFIGURABLE', description: 'Selected ticket upsells', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency']
  },

  GUIDES: {
    categoryEnum: 'GUIDES',
    categoryDisplay: 'Guides',
    pricingModel: 'hourly_based',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'hubId', 'guideConfig',
      'hourlyPrice', 'hourlyNettCost', 'minHours', 'shortDescription',
      'longDescription', 'inclusions', 'exclusions', 'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'startTime', 'durationHours', 'language',
      'meetingLocation', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'hourlyPrice', 'hourlyNettCost', 'minHours', 'currency', 'defaultMarkupPercent'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['unregistered_guide_languages', 'arbitrary_tips'],
    fieldDefinitions: [
      { fieldName: 'guideConfig', classification: 'MASTER_ADMIN_MANAGED', description: 'Languages, license & duration rates', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'language', classification: 'CONFIGURABLE', description: 'Selected guide language', source: 'CONFIGURATOR_SELECTION', affectsPricing: false, affectsBooking: true },
      { fieldName: 'durationHours', classification: 'CONFIGURABLE', description: 'Charter duration in hours', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency']
  },

  RESTAURANT: {
    categoryEnum: 'RESTAURANT',
    categoryDisplay: 'Lunch / Dinner Restaurant',
    pricingModel: 'per_person',
    masterFields: [
      'name', 'restaurantName', 'specialty', 'city', 'country',
      'mealSelect', 'restaurantConfig', 'shortDescription',
      'images', 'status'
    ],
    configurableFields: [
      'travelDate', 'serviceTime', 'mealType', 'courseMenuId',
      'adults', 'children', 'dietaryRequirements', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: ['adultNetPrice', 'currency', 'defaultMarkupPercent', 'courseMenus'],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['non_dining_options', 'vehicle_fields_in_dining'],
    fieldDefinitions: [
      { fieldName: 'mealSelect', classification: 'MASTER_ADMIN_MANAGED', description: 'Supported meal regimes (Breakfast/Lunch/Dinner)', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'mealType', classification: 'CONFIGURABLE', description: 'Selected meal category', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true },
      { fieldName: 'dietaryRequirements', classification: 'CONFIGURABLE', description: 'Special dietary restrictions', source: 'CONFIGURATOR_SELECTION', affectsPricing: false, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'city', 'currency']
  },

  PRIVATE_YACHT: {
    categoryEnum: 'PRIVATE_YACHT',
    categoryDisplay: 'Private Yacht',
    pricingModel: 'capacity_based',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'hubId', 'vehicleConfig',
      'shortDescription', 'longDescription', 'inclusions', 'exclusions',
      'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'departureTime', 'durationHours', 'adults', 'children',
      'selectedUpsellIds', 'notes'
    ],
    pricingFields: [
      'adultNetPrice', 'currency', 'defaultMarkupPercent', 'unitVehicleNetCost', 'maxSeats'
    ],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['separate_yacht_pricing_engine', 'unlicensed_vessel_options'],
    fieldDefinitions: [
      { fieldName: 'vehicleConfig', classification: 'MASTER_ADMIN_MANAGED', description: 'Yacht specs, capacity & crew', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true },
      { fieldName: 'durationHours', classification: 'CONFIGURABLE', description: 'Charter cruising duration', source: 'CONFIGURATOR_SELECTION', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency']
  },

  FERRIES: {
    categoryEnum: 'FERRIES',
    categoryDisplay: 'Ferries',
    pricingModel: 'per_person',
    masterFields: [
      'name', 'sku', 'regionId', 'destinationId', 'ferryConfig',
      'shortDescription', 'inclusions', 'exclusions', 'images', 'upsells', 'status'
    ],
    configurableFields: [
      'travelDate', 'departureSlot', 'cabinClass', 'adults', 'children',
      'vehicleCarriage', 'selectedUpsellIds', 'notes'
    ],
    pricingFields: ['adultNetPrice', 'childNetPrice', 'currency', 'defaultMarkupPercent'],
    systemFields: ['id', 'product_id', 'created_at', 'updated_at'],
    prohibitedFields: ['unsupported_port_codes'],
    fieldDefinitions: [
      { fieldName: 'ferryConfig', classification: 'MASTER_ADMIN_MANAGED', description: 'Port pairs, schedules & cabin classes', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'destinationId', 'currency']
  },

  HOTELS: {
    categoryEnum: 'HOTELS',
    categoryDisplay: 'Hotels',
    pricingModel: 'fixed_stay',
    masterFields: ['hotelName', 'roomTypes', 'rates', 'starRating', 'city', 'images', 'status'],
    configurableFields: ['checkInDate', 'checkOutDate', 'roomTypeId', 'mealPlanCode', 'roomsCount', 'guests'],
    pricingFields: ['doubleNetRate', 'singleNetRate', 'currency', 'markupPercent'],
    systemFields: ['id', 'hotelId', 'created_at'],
    prohibitedFields: ['product_fields_in_hotel_module'],
    fieldDefinitions: [
      { fieldName: 'roomTypes', classification: 'MASTER_ADMIN_MANAGED', description: 'Authoritative property room categories', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name', 'city']
  },

  SHINKANSEN: {
    categoryEnum: 'SHINKANSEN',
    categoryDisplay: 'Rail / Shinkansen',
    pricingModel: 'journey_graph',
    masterFields: ['routeId', 'originStationId', 'destinationStationId', 'rates', 'carClasses', 'status'],
    configurableFields: ['travelDate', 'originStation', 'destinationStation', 'carClass', 'trainName', 'passengers'],
    pricingFields: ['nettPrice', 'currency', 'markupPercent'],
    systemFields: ['id', 'route_code'],
    prohibitedFields: ['arbitrary_non_station_stops'],
    fieldDefinitions: [
      { fieldName: 'originStationId', classification: 'MASTER_ADMIN_MANAGED', description: 'Valid SmartEX origin station code', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name']
  },

  RAIL: {
    categoryEnum: 'RAIL',
    categoryDisplay: 'Rail',
    pricingModel: 'journey_graph',
    masterFields: ['routeId', 'originStationId', 'destinationStationId', 'rates', 'carClasses', 'status'],
    configurableFields: ['travelDate', 'originStation', 'destinationStation', 'carClass', 'trainName', 'passengers'],
    pricingFields: ['nettPrice', 'currency', 'markupPercent'],
    systemFields: ['id', 'route_code'],
    prohibitedFields: ['arbitrary_non_station_stops'],
    fieldDefinitions: [
      { fieldName: 'originStationId', classification: 'MASTER_ADMIN_MANAGED', description: 'Valid SmartEX origin station code', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name']
  },

  VISA_ANCILLARY: {
    categoryEnum: 'VISA_ANCILLARY',
    categoryDisplay: 'Visa & Ancillary Services',
    pricingModel: 'per_person',
    masterFields: ['serviceCategory', 'visaOptions', 'ancillaryPackages', 'supportedNationalities', 'requiredDocuments'],
    configurableFields: ['applicantNationality', 'visaType', 'processingSpeed', 'selectedAncillaryIds', 'applicants'],
    pricingFields: ['embassyFee', 'serviceFee', 'currency'],
    systemFields: ['id', 'service_id'],
    prohibitedFields: ['ai_hallucinated_visa_rules'],
    fieldDefinitions: [
      { fieldName: 'visaOptions', classification: 'MASTER_ADMIN_MANAGED', description: 'Authoritative government visa requirements', source: 'PRODUCT_MANAGEMENT', affectsPricing: true, affectsBooking: true }
    ],
    requiredFieldsForSave: ['name']
  }
};

/**
 * ============================================================================
 * PRODUCT-BASED UPSELL & CROSS-SELL ARCHITECTURE (Sections 1-35)
 * ============================================================================
 */

/**
 * Validates upsell relationship constraints:
 * 1. Self-upsell protection (Section 26)
 * 2. Duplicate relationship protection (Section 25)
 * 3. Circular upsell protection (Section 27)
 * 4. Active status validation (Section 5)
 */
export function validateUpsellRelationship(
  parentProductId: string,
  targetProduct: Product,
  existingUpsells: ProductUpsell[] = [],
  allProducts: Product[] = []
): { isValid: boolean; error?: string; warning?: string } {
  const targetId = targetProduct.id || targetProduct.product_id;
  if (!targetId || !parentProductId) {
    return { isValid: false, error: 'Both parent product and target product IDs are required.' };
  }

  // 1. Self-Upsell Protection (Section 26)
  if (parentProductId === targetId) {
    return {
      isValid: false,
      error: 'Self-Upsell Prohibited: A product cannot be configured as an upsell for itself.'
    };
  }

  // 2. Duplicate Protection (Section 25)
  const isDuplicate = existingUpsells.some(u => {
    const existingTargetId = u.upsellProductId || u.id;
    return (existingTargetId === targetId || u.name.toLowerCase() === targetProduct.name.toLowerCase()) && u.status !== 'ARCHIVED';
  });
  if (isDuplicate) {
    return {
      isValid: false,
      error: `Duplicate Relationship Prohibited: "${targetProduct.name}" is already linked as an upsell.`
    };
  }

  // 3. Status Validation (Section 5)
  if (targetProduct.status && targetProduct.status !== 'ACTIVE') {
    return {
      isValid: false,
      error: `Only active products can be added as upsells. "${targetProduct.name}" is currently ${targetProduct.status}.`
    };
  }

  // 4. Circular Upsell Protection (Section 27)
  if (Array.isArray(targetProduct.upsells) && targetProduct.upsells.length > 0) {
    const targetHasParentAsUpsell = targetProduct.upsells.some(u => 
      (u.upsellProductId === parentProductId || u.productId === parentProductId) && u.status === 'ACTIVE'
    );
    if (targetHasParentAsUpsell) {
      return {
        isValid: false,
        error: `Circular Upsell Detected: "${targetProduct.name}" already lists this product as an upsell. Circular dependencies are prohibited.`
      };
    }
  }

  return { isValid: true };
}

/**
 * Creates an authoritative Product-Based Upsell Relationship (Section 1-10)
 * Does NOT duplicate the product record; references the live master product ID.
 */
export function createProductUpsellRelationship(
  parent: Partial<Product>,
  targetProduct: Product,
  options?: {
    displayOrder?: number;
    customLabel?: string;
    internalNotes?: string;
    priceType?: 'PER_PERSON' | 'PER_BOOKING' | 'PER_VEHICLE' | 'PER_DAY' | 'HOURLY';
  }
): ProductUpsell {
  const parentId = parent.id || parent.product_id || '';
  const targetId = targetProduct.id || targetProduct.product_id || '';
  const relId = `rel-${parentId || 'prd'}-${targetId}`;

  // Starting selling price derived directly from master product
  const basePrice = targetProduct.sellingPriceStartingFrom || 
    (targetProduct.hourlyPrice || targetProduct.adultNetPrice || 0);

  const baseNet = targetProduct.adultNetPrice || targetProduct.hourlyNettCost || 
    Math.round(basePrice * 0.75);

  return {
    id: relId,
    relationshipId: relId,
    parentProductId: parentId,
    productId: parentId,
    upsellProductId: targetId,
    isExistingProduct: true,
    name: targetProduct.name,
    sku: targetProduct.sku || '',
    shortDescription: targetProduct.shortDescription || targetProduct.summary || '',
    description: targetProduct.longDescription || targetProduct.description || '',
    price: basePrice,
    netCost: baseNet,
    currency: targetProduct.currency || parent.currency || 'USD',
    status: 'ACTIVE',
    displayOrder: options?.displayOrder || ((parent.upsells?.length || 0) + 1),
    category: targetProduct.category,
    destinationId: targetProduct.destinationId,
    destinationName: targetProduct.destinationName,
    hubId: targetProduct.hubId || targetProduct.cityHubId,
    imageUrl: targetProduct.images?.[0] || targetProduct.heroImage,
    supplierId: targetProduct.supplierId,
    supplierName: targetProduct.supplierName,
    priceType: options?.priceType || (targetProduct.category === 'Guides' ? 'HOURLY' : 'PER_PERSON'),
    customLabel: options?.customLabel,
    internalNotes: options?.internalNotes,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

/**
 * Resolves live master product data for all upsells attached to a product (Section 8-10).
 * Preserves relationships while dynamically reflecting live master changes (title, image, price, category).
 */
export function resolveProductUpsells(
  product: Partial<Product> | null | undefined,
  allProducts: Product[] = []
): ProductUpsell[] {
  if (!product) return [];

  // 1. Primary: product.upsells with live resolution for explicit selections
  const rawUpsells = product.upsells || [];
  if (Array.isArray(rawUpsells) && rawUpsells.length > 0) {
    const productsMap = new Map<string, Product>();
    for (const p of allProducts) {
      if (p.id) productsMap.set(p.id, p);
      if (p.product_id) productsMap.set(p.product_id, p);
      if (p.sku) productsMap.set(p.sku, p);
    }

    return rawUpsells.map(upsell => {
      if (upsell.upsellProductId && productsMap.has(upsell.upsellProductId)) {
        const liveProduct = productsMap.get(upsell.upsellProductId)!;
        return {
          ...upsell,
          isExistingProduct: true,
          name: liveProduct.name,
          sku: liveProduct.sku,
          shortDescription: liveProduct.shortDescription || liveProduct.summary || upsell.shortDescription,
          description: liveProduct.longDescription || liveProduct.description || upsell.description,
          price: liveProduct.sellingPriceStartingFrom || upsell.price,
          netCost: liveProduct.adultNetPrice || upsell.netCost,
          currency: liveProduct.currency || upsell.currency,
          category: liveProduct.category || upsell.category,
          destinationId: liveProduct.destinationId || upsell.destinationId,
          destinationName: liveProduct.destinationName || upsell.destinationName,
          hubId: liveProduct.hubId || upsell.hubId,
          imageUrl: liveProduct.images?.[0] || liveProduct.heroImage || upsell.imageUrl,
          supplierId: liveProduct.supplierId || upsell.supplierId,
          supplierName: liveProduct.supplierName || upsell.supplierName
        };
      }
      return upsell;
    });
  }

  // 2. Explicit optionalUpgradeProductIds tagged in Product Management
  if (Array.isArray(product.optionalUpgradeProductIds) && product.optionalUpgradeProductIds.length > 0) {
    const productsMap = new Map<string, Product>();
    for (const p of allProducts) {
      if (p.id) productsMap.set(p.id, p);
    }

    const resolved: ProductUpsell[] = [];
    product.optionalUpgradeProductIds.forEach((id, idx) => {
      const liveProduct = productsMap.get(id);
      if (liveProduct) {
        resolved.push({
          id: `upsell-upgrade-${id}`,
          productId: product.id || '',
          upsellProductId: liveProduct.id,
          isExistingProduct: true,
          name: liveProduct.name,
          sku: liveProduct.sku,
          shortDescription: liveProduct.shortDescription || liveProduct.summary || '',
          description: liveProduct.longDescription || liveProduct.description || '',
          price: liveProduct.sellingPriceStartingFrom || liveProduct.adultNetPrice || 0,
          netCost: liveProduct.adultNetPrice || 0,
          currency: liveProduct.currency || 'USD',
          status: 'ACTIVE',
          displayOrder: idx + 1,
          priceType: 'PER_PERSON'
        });
      }
    });
    return resolved;
  }

  // Strictly no automatic or implicit upsells if none were explicitly selected
  return [];
}

/**
 * Returns active, selectable Upsells for any product (Section 16-22, 40)
 */
export function getActiveUpsellsForProduct(
  product: Partial<Product> | null | undefined,
  allProducts: Product[] = []
): ProductUpsell[] {
  if (!product) return [];
  
  const resolved = resolveProductUpsells(product, allProducts);
  return resolved
    .filter(u => u && u.status !== 'INACTIVE' && u.status !== 'ARCHIVED')
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
}

/**
 * Creates a frozen historical upsell snapshot when adding to Quote / Booking (Section 22, 34)
 */
export function createUpsellSnapshot(
  upsell: ProductUpsell,
  quantity: number = 1
): SelectedUpsellSnapshot {
  return {
    upsellId: upsell.id,
    upsellProductId: upsell.upsellProductId,
    isExistingProduct: upsell.isExistingProduct,
    parentProductId: upsell.parentProductId || upsell.productId,
    upsellNameSnapshot: upsell.name,
    categorySnapshot: upsell.category,
    skuSnapshot: upsell.sku,
    supplierIdSnapshot: upsell.supplierId,
    supplierNameSnapshot: upsell.supplierName,
    imageUrlSnapshot: upsell.imageUrl,
    priceSnapshot: upsell.price,
    netCostSnapshot: upsell.netCost,
    currencySnapshot: upsell.currency,
    selectedAt: new Date().toISOString(),
    quantity,
    priceType: upsell.priceType || 'PER_PERSON',
    customLabel: upsell.customLabel
  };
}

/**
 * Category Field Governance validator (Section 38, 44, 45)
 */
export function validateProductCategoryGovernance(product: Partial<Product>): {
  isValid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  const categoryEnum = resolveProductCategoryEnum(product);
  if (!categoryEnum) {
    errors.push('Cannot resolve authoritative product category.');
    return { isValid: false, errors, warnings };
  }

  const registry = CATEGORY_FIELD_REGISTRY[categoryEnum];
  if (!registry) {
    errors.push(`No field registry found for category: ${categoryEnum}`);
    return { isValid: false, errors, warnings };
  }

  // Check required fields
  for (const field of registry.requiredFieldsForSave) {
    const val = (product as any)[field];
    if (val === undefined || val === null || val === '') {
      errors.push(`Missing required field '${String(field)}' for category ${registry.categoryDisplay}.`);
    }
  }

  // Enforce Category Isolation (Section 30)
  if (categoryEnum !== 'TRANSFERS' && (product.fromHubId || product.toHubId)) {
    warnings.push(`Transfer route hubs found on non-transfer product (${categoryEnum}).`);
  }
  if (categoryEnum !== 'RESTAURANT' && product.mealSelect && product.mealSelect.length > 0) {
    warnings.push(`Meal selections found on non-restaurant product (${categoryEnum}).`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}


