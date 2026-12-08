import {
  CurrencyCode,
  FleetAllocationRequestItem,
  FleetConfiguratorCategory,
  FleetVehicleAllocationItem,
  FleetVehiclePricingLine,
  FXRateDetails,
  MultiVehicleFleetSnapshot,
  Product,
  TieredPrice,
  VehicleMaster
} from '../types';
import { operationalMasterInventory } from './operationalMasterInventoryService';
import { AppDatabase } from './db';
import { currencyEngine } from './currencyEngine';

export interface AuthoritativeVehicleCapacity {
  advertisedSeatingCapacity: number;
  usablePassengerCapacity: number;
  luggageCapacity: number;
  driverSeatsExcluded: number;
}

export interface VehicleCategoryPricingMatch {
  hasCategoryPricing: boolean;
  productId: string;
  productName: string;
  productCategory: FleetConfiguratorCategory;
  matchedTier?: TieredPrice;
  pricingTierId?: string;
  matchedTierLabel?: string;
  pricingUnit: string;
  unitNettNative: number;
  nativeCurrency: CurrencyCode;
  sourceTierVehicleCount: number;
  missingPricingReason?: string;
}

export interface EligibleFleetVehicleOption {
  vehicle: VehicleMaster;
  capacity: AuthoritativeVehicleCapacity;
  pricing: VehicleCategoryPricingMatch;
  isReferencedByCurrentProduct: boolean;
}

export interface EligibleFleetResolutionResult {
  category: FleetConfiguratorCategory;
  eligibleVehicles: EligibleFleetVehicleOption[];
  pricedVehicles: EligibleFleetVehicleOption[];
  unpricedVehicles: EligibleFleetVehicleOption[];
  orphanVehicleWarnings: string[];
  inactiveVehicleWarnings: string[];
}

export interface FleetValidationResult {
  isValid: boolean;
  totalPassengers: number;
  totalVehicles: number;
  totalFleetCapacity: number;
  totalLuggageCapacity: number;
  assignedPassengersSum: number;
  shortagePax: number;
  excessCapacity: number;
  blockingErrors: string[];
  warnings: string[];
  suggestedAdditions: Array<{
    vehicleId: string;
    vehicleName: string;
    usablePassengerCapacity: number;
    quantityToAdd: number;
  }>;
}

export interface FleetCombinationCandidate {
  id: string;
  label: string;
  allocations: FleetVehicleAllocationItem[];
  totalVehicles: number;
  totalCapacity: number;
  totalLuggageCapacity: number;
  excessCapacity: number;
  isMixedFleet: boolean;
  totalSellingPrice?: number;
  currency?: CurrencyCode;
  fxValid?: boolean;
  reasonTag?: string;
}

export interface FleetRecommendationResult {
  recommended: FleetCombinationCandidate | null;
  alternatives: FleetCombinationCandidate[];
  unavailableReasons: string[];
}

/**
 * Canonical category normalizer strictly separating Transfers vs Private Tours.
 */
export function normalizeFleetConfiguratorCategory(
  rawCategory?: string | null
): FleetConfiguratorCategory | null {
  const c = String(rawCategory || '').trim().toLowerCase();
  if (c === 'transfers' || c === 'transfer' || c === 'private transfer' || c === 'airport transfer') {
    return 'Transfers';
  }
  if (c === 'private tours' || c === 'private tour') {
    return 'Private Tours';
  }
  return null;
}

/**
 * Parses advertised seat count from vehicle name/model (e.g. "Toyota Hiace (10 Seater)" -> 10).
 */
export function parseAdvertisedSeatsFromName(name?: string, model?: string): number | undefined {
  const combined = `${name || ''} ${model || ''}`;
  const match = combined.match(/(\d+)\s*[- ]*seater/i) || combined.match(/(\d+)\s*seats?\b/i);
  if (match && match[1]) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

/**
 * Resolves authoritative vehicle capacity strictly from Authoritative Operational Master Inventory.
 * Never hardcodes per-vehicle capacities.
 *
 * In Firestore `master_vehicles`, `seatingCapacity` already represents usable passenger capacity
 * excluding the driver (e.g. Toyota Alphard 7-Seater -> 6, Toyota Hiace 10-Seater -> 9,
 * Toyota Hiace 14-Seater -> 13). If `usablePassengerCapacity` is explicitly configured, it takes precedence.
 */
export function resolveAuthoritativeVehicleCapacity(
  vehicle: VehicleMaster
): AuthoritativeVehicleCapacity {
  const rawUsable =
    typeof vehicle.usablePassengerCapacity === 'number' && vehicle.usablePassengerCapacity > 0
      ? vehicle.usablePassengerCapacity
      : typeof vehicle.seatingCapacity === 'number' && vehicle.seatingCapacity > 0
        ? vehicle.seatingCapacity
        : 1;

  const usablePassengerCapacity = Math.max(1, Math.floor(rawUsable));
  const parsedAdvertised = parseAdvertisedSeatsFromName(vehicle.name, vehicle.model);
  const advertisedSeatingCapacity =
    typeof vehicle.advertisedSeatingCapacity === 'number' &&
    vehicle.advertisedSeatingCapacity >= usablePassengerCapacity
      ? Math.floor(vehicle.advertisedSeatingCapacity)
      : parsedAdvertised && parsedAdvertised >= usablePassengerCapacity
        ? parsedAdvertised
        : usablePassengerCapacity + 1;

  const luggageCapacity = Math.max(0, Math.floor(Number(vehicle.luggageCapacity) || 0));

  return {
    advertisedSeatingCapacity,
    usablePassengerCapacity,
    luggageCapacity,
    driverSeatsExcluded: Math.max(0, advertisedSeatingCapacity - usablePassengerCapacity)
  };
}

/**
 * Authoritative Fleet Vehicle eligibility check against a Private Tour or Transfer product.
 * Enforces:
 * - Active & non-deleted status in updated Fleet Vehicle records (`master_vehicles`)
 * - Valid positive usable passenger capacity (>= 1)
 * - Destination match (when both product and vehicle specify a destination)
 * - Hub match (when both product and vehicle specify a hub; vehicles without a hub serve the whole destination)
 */
export function evaluateVehicleEligibilityForProduct(
  vehicle: VehicleMaster | null | undefined,
  currentProduct: Product
): { eligible: boolean; reason?: string } {
  if (!vehicle || !vehicle.id) {
    return { eligible: false, reason: 'Fleet vehicle record not found in Updated Fleet Vehicle master inventory.' };
  }
  if ((vehicle as any).isDeleted === true || (vehicle.status as string) === 'DELETED') {
    return { eligible: false, reason: `Vehicle "${vehicle.name}" (${vehicle.id}) has been deleted/archived and cannot be selected.` };
  }
  if (vehicle.status !== 'ACTIVE') {
    return { eligible: false, reason: `Vehicle "${vehicle.name}" (${vehicle.id}) is currently ${vehicle.status} and excluded from selection.` };
  }

  const rawUsable =
    typeof vehicle.usablePassengerCapacity === 'number' && Number.isFinite(vehicle.usablePassengerCapacity)
      ? vehicle.usablePassengerCapacity
      : typeof vehicle.seatingCapacity === 'number' && Number.isFinite(vehicle.seatingCapacity)
        ? vehicle.seatingCapacity
        : 0;
  if (rawUsable < 1) {
    return { eligible: false, reason: `Vehicle "${vehicle.name}" (${vehicle.id}) has invalid usable passenger capacity (${rawUsable}).` };
  }

  const normalizeGeo = (val?: string) => {
    const s = String(val || '').trim().toLowerCase();
    if (!s || s === 'all' || s === 'global' || s === 'any') return '';
    return s;
  };

  const prodDest = normalizeGeo(currentProduct.destinationId);
  const vehDest = normalizeGeo(vehicle.destinationId);
  if (prodDest && vehDest && prodDest !== vehDest) {
    return {
      eligible: false,
      reason: `Vehicle "${vehicle.name}" (${vehicle.id}) is assigned to destination "${vehicle.destinationName || vehicle.destinationId}", not "${currentProduct.destinationName || currentProduct.destinationId}".`
    };
  }

  const prodHub = normalizeGeo(currentProduct.hubId || currentProduct.fromHubId);
  const vehHub = normalizeGeo(vehicle.hubId);
  if (prodHub && vehHub && prodHub !== vehHub) {
    return {
      eligible: false,
      reason: `Vehicle "${vehicle.name}" (${vehicle.id}) is restricted to hub "${vehicle.hubName || vehicle.hubId}", not "${currentProduct.fromHubName || currentProduct.hubId || currentProduct.fromHubId}".`
    };
  }

  return { eligible: true };
}

/**
 * Resolves STRICT Product-Specific Capacity Pricing Tiers for a single Fleet Vehicle
 * exclusively from the EXACT selected product's own configured `tieredPricing`.
 *
 * SINGLE SOURCE OF TRUTH RULES:
 * - SOLE pricing authority: `currentProduct.tieredPricing` (Product-Specific Capacity Pricing Tiers).
 * - NEVER reads prices from Fleet Vehicle records or legacy `vehicleConfig.unitVehicleNetCost / totalTransferCost`.
 * - NEVER crosses between Transfers and Private Tours.
 * - NEVER substitutes or copies another product's pricing tiers (even on the same route).
 * - NEVER fabricates or invents fallback prices.
 */
export function resolveVehicleCategoryPricingSource(
  vehicle: VehicleMaster,
  currentProduct: Product,
  requiredCategory: FleetConfiguratorCategory,
  options?: {
    quantity?: number;
    assignedPassengers?: number;
    /** @deprecated Ignored under Single Source of Truth — cross-product pricing is strictly prohibited. */
    allProducts?: Product[];
  }
): VehicleCategoryPricingMatch {
  const productCategory = normalizeFleetConfiguratorCategory(currentProduct.category);
  const nativeCurrency = currencyEngine.normalizeCurrencyCode(
    currentProduct.currency || currentProduct.nativeCurrency || 'USD',
    'USD'
  );
  const productRef = `${currentProduct.name} (${currentProduct.sku || currentProduct.id})`;
  const capacity = resolveAuthoritativeVehicleCapacity(vehicle);

  if (productCategory !== requiredCategory) {
    return {
      hasCategoryPricing: false,
      productId: currentProduct.id,
      productName: currentProduct.name,
      productCategory: requiredCategory,
      pricingUnit: 'Per Vehicle',
      unitNettNative: 0,
      nativeCurrency,
      sourceTierVehicleCount: 1,
      missingPricingReason: `Category mismatch: product "${productRef}" belongs to "${currentProduct.category}", not "${requiredCategory}".`
    };
  }

  const requestedQty = Math.max(1, Math.floor(options?.quantity || 1));
  const assignedPax = Math.max(1, Math.floor(options?.assignedPassengers || 1));

  // SOLE PRICING AUTHORITY: current product's own active Product-Specific Capacity Pricing Tiers
  const activeTiers = (currentProduct.tieredPricing || []).filter(t => {
    if (!t || t.status === 'INACTIVE') return false;
    const tierCat = normalizeFleetConfiguratorCategory((t as any).category);
    if (tierCat && tierCat !== requiredCategory) return false;
    const rawNett = t.supplierNett ?? t.nettPrice ?? t.netCostPerPax;
    return typeof rawNett === 'number' && Number.isFinite(rawNett) && rawNett > 0;
  });

  // 1. Primary exact vehicle ID match on THIS product's Product-Specific Capacity Pricing Tiers
  const exactVehicleTiers = activeTiers.filter(t => {
    const tierFleetId = String(t.fleetId || (t as any).vehicleId || '').trim();
    return tierFleetId === vehicle.id;
  });

  // 2. Secondary capacity-tier match STRICTLY within THIS same product's unlinked capacity tiers
  //    (ONLY tiers that do NOT bind a fleetId/vehicleId to another vehicle).
  const capacityMatchedUnlinkedTiers =
    exactVehicleTiers.length > 0
      ? []
      : activeTiers.filter(t => {
          const tierFleetId = String(t.fleetId || (t as any).vehicleId || '').trim();
          if (tierFleetId) return false; // Bound to a different vehicle — never cross-match
          const tierVc = Math.max(1, Number(t.vehicleCount) || 1);
          const tierName = String(t.fleetName || (t as any).vehicleName || '').trim().toLowerCase();
          const vehName = String(vehicle.name || '').trim().toLowerCase();
          const vehModel = String(vehicle.model || '').trim().toLowerCase();
          if (tierName && (tierName === vehName || tierName === vehModel)) {
            return true;
          }
          if (tierVc === 1 && typeof t.maxPax === 'number' && t.maxPax > 0) {
            return (
              t.maxPax === capacity.usablePassengerCapacity ||
              t.maxPax === capacity.advertisedSeatingCapacity
            );
          }
          return false;
        });

  const matchingTiers =
    exactVehicleTiers.length > 0 ? exactVehicleTiers : capacityMatchedUnlinkedTiers;

  if (matchingTiers.length > 0) {
    // Priority 1: exact vehicleCount match where assignedPax falls inside tier's pax range
    let chosenTier = matchingTiers.find(t => {
      const vc = Math.max(1, Number(t.vehicleCount) || 1);
      return vc === requestedQty && assignedPax >= t.minPax && assignedPax <= t.maxPax;
    });

    // Priority 2: single-vehicle tier (vehicleCount === 1) — clean unit per-vehicle rate
    if (!chosenTier) {
      const singleVehTiers = matchingTiers
        .filter(t => Math.max(1, Number(t.vehicleCount) || 1) === 1)
        .sort((a, b) => a.minPax - b.minPax);
      chosenTier =
        singleVehTiers.find(t => assignedPax >= t.minPax && assignedPax <= t.maxPax) ||
        singleVehTiers[0];
    }

    // Priority 3: exact vehicleCount match regardless of pax bracket
    if (!chosenTier) {
      chosenTier = matchingTiers.find(
        t => Math.max(1, Number(t.vehicleCount) || 1) === requestedQty
      );
    }

    // Priority 4: lowest-vehicleCount configured tier normalized to per-vehicle unit nett
    if (!chosenTier) {
      chosenTier = [...matchingTiers].sort(
        (a, b) => (Number(a.vehicleCount) || 1) - (Number(b.vehicleCount) || 1)
      )[0];
    }

    const rawTierNett = Number(
      chosenTier.supplierNett ?? chosenTier.nettPrice ?? chosenTier.netCostPerPax
    );
    const tierVehicleCount = Math.max(1, Number(chosenTier.vehicleCount) || 1);
    const unitNettNative = rawTierNett / tierVehicleCount;
    const tierCurrency = currencyEngine.normalizeCurrencyCode(
      (chosenTier as any).currency || (chosenTier as any).nativeCurrency || nativeCurrency,
      nativeCurrency
    );
    const matchedTierLabel = `${chosenTier.fleetName || vehicle.name} (${chosenTier.minPax}–${chosenTier.maxPax} Pax)`;

    return {
      hasCategoryPricing: true,
      productId: currentProduct.id,
      productName: currentProduct.name,
      productCategory: requiredCategory,
      matchedTier: chosenTier,
      pricingTierId:
        chosenTier.id ||
        `${currentProduct.id}:${vehicle.id}:${chosenTier.minPax}-${chosenTier.maxPax}`,
      matchedTierLabel,
      pricingUnit: chosenTier.pricingUnit || 'Per Vehicle',
      unitNettNative,
      nativeCurrency: tierCurrency,
      sourceTierVehicleCount: tierVehicleCount
    };
  }

  return {
    hasCategoryPricing: false,
    productId: currentProduct.id,
    productName: currentProduct.name,
    productCategory: requiredCategory,
    pricingUnit: 'Per Vehicle',
    unitNettNative: 0,
    nativeCurrency,
    sourceTierVehicleCount: 1,
    missingPricingReason: `Pricing unavailable: No Product-Specific Capacity Pricing Tier is configured on "${productRef}" [${requiredCategory}] for ${vehicle.name} (${vehicle.id}, ${capacity.advertisedSeatingCapacity}-Seater / ${capacity.usablePassengerCapacity} Usable Pax). Admin must configure this tier in Product Management.`
  };
}

/**
 * Retrieves ALL eligible active vehicles from Updated Fleet Vehicle records (`master_vehicles`)
 * for a Transfer or Private Tour configurator (including smaller vehicles needed for
 * mixed-fleet combinations), strictly mapped to THIS product's Product-Specific Capacity Pricing Tiers.
 */
export function getEligibleFleetForConfigurator(
  currentProduct: Product,
  requiredCategory: FleetConfiguratorCategory,
  options?: {
    masterVehicles?: VehicleMaster[];
    /** @deprecated Ignored under Single Source of Truth — cross-product pricing is strictly prohibited. */
    allProducts?: Product[];
  }
): EligibleFleetResolutionResult {
  const allMasterVehicles = options?.masterVehicles || operationalMasterInventory.getVehicles();
  const masterMap = new Map<string, VehicleMaster>(allMasterVehicles.map(v => [v.id, v]));

  const orphanVehicleWarnings: string[] = [];
  const inactiveVehicleWarnings: string[] = [];
  const referencedIds = new Set<string>();

  for (const t of currentProduct.tieredPricing || []) {
    if (!t || t.status === 'INACTIVE') continue;
    const fId = String(t.fleetId || (t as any).vehicleId || '').trim();
    if (!fId) continue;
    referencedIds.add(fId);
    const master = masterMap.get(fId);
    if (!master) {
      orphanVehicleWarnings.push(
        `Tier "${t.fleetName || `${t.minPax}-${t.maxPax} Pax`}" on "${currentProduct.name}" references unmapped vehicle ID "${fId}" not found in Updated Fleet Vehicle records.`
      );
    } else {
      const check = evaluateVehicleEligibilityForProduct(master, currentProduct);
      if (!check.eligible && check.reason) {
        inactiveVehicleWarnings.push(check.reason);
      }
    }
  }

  // Strictly active, non-deleted, valid-capacity, destination/hub eligible Fleet Vehicles ONLY
  const candidateVehicles = allMasterVehicles.filter(
    v => evaluateVehicleEligibilityForProduct(v, currentProduct).eligible
  );

  // Sort ascending by authoritative usable passenger capacity, then by name
  const sortedCandidates = [...candidateVehicles].sort((a, b) => {
    const capA = resolveAuthoritativeVehicleCapacity(a).usablePassengerCapacity;
    const capB = resolveAuthoritativeVehicleCapacity(b).usablePassengerCapacity;
    if (capA !== capB) return capA - capB;
    return a.name.localeCompare(b.name);
  });

  const eligibleVehicles: EligibleFleetVehicleOption[] = sortedCandidates.map(vehicle => {
    const capacity = resolveAuthoritativeVehicleCapacity(vehicle);
    const pricing = resolveVehicleCategoryPricingSource(vehicle, currentProduct, requiredCategory, {
      quantity: 1,
      assignedPassengers: Math.min(capacity.usablePassengerCapacity, 2)
    });
    return {
      vehicle,
      capacity,
      pricing,
      isReferencedByCurrentProduct: referencedIds.has(vehicle.id)
    };
  });

  return {
    category: requiredCategory,
    eligibleVehicles,
    pricedVehicles: eligibleVehicles.filter(o => o.pricing.hasCategoryPricing),
    unpricedVehicles: eligibleVehicles.filter(o => !o.pricing.hasCategoryPricing),
    orphanVehicleWarnings,
    inactiveVehicleWarnings
  };
}

/**
 * Automatically distributes `totalPassengers` across selected vehicles without
 * ever exceeding any vehicle's `quantity * usablePassengerCapacity`.
 */
export function distributePassengersAcrossFleet(
  allocations: FleetVehicleAllocationItem[],
  totalPassengers: number
): FleetVehicleAllocationItem[] {
  const safeTotal = Math.max(0, Math.floor(totalPassengers));
  if (allocations.length === 0) return [];

  // Fill vehicles in order of largest usable slot first or preserve user order evenly
  let remaining = safeTotal;
  return allocations.map((item, idx) => {
    const maxForItem = Math.max(0, item.quantity * item.usablePassengerCapacity);
    if (remaining <= 0) {
      return { ...item, assignedPassengers: 0 };
    }
    // Balance proportionally when multiple vehicle groups exist, bounded by maxForItem
    const remainingCapAfter = allocations
      .slice(idx + 1)
      .reduce((sum, next) => sum + Math.max(0, next.quantity * next.usablePassengerCapacity), 0);
    const minRequiredHere = Math.max(0, remaining - remainingCapAfter);
    const totalRemainingCap = maxForItem + remainingCapAfter;
    const proportionalTarget =
      totalRemainingCap > 0
        ? Math.round((remaining * maxForItem) / totalRemainingCap)
        : Math.min(remaining, maxForItem);
    const assigned = Math.min(
      maxForItem,
      remaining,
      Math.max(minRequiredHere, proportionalTarget)
    );
    remaining -= assigned;
    return {
      ...item,
      assignedPassengers: assigned
    };
  });
}

/**
 * Validates a multi-vehicle fleet allocation against:
 * - Authoritative Master Inventory active status & usable passenger capacity
 * - Strict category-specific pricing presence
 * - Total capacity >= totalPassengers
 * - Sum of assignedPassengers === totalPassengers & per-vehicle bounds
 * - Optional luggage advisory check
 */
export function validateFleetAllocation(
  allocations: FleetVehicleAllocationItem[],
  totalPassengers: number,
  eligibleOptions: EligibleFleetVehicleOption[],
  options?: {
    totalLuggage?: number;
    fxError?: string;
  }
): FleetValidationResult {
  const safeTotalPax = Math.max(1, Math.floor(totalPassengers));
  const optionMap = new Map(eligibleOptions.map(o => [o.vehicle.id, o]));
  const blockingErrors: string[] = [];
  const warnings: string[] = [];

  if (!allocations || allocations.length === 0) {
    blockingErrors.push('Select at least one active vehicle from Authoritative Operational Master Inventory.');
  }

  let totalVehicles = 0;
  let totalFleetCapacity = 0;
  let totalLuggageCapacity = 0;
  let assignedPassengersSum = 0;

  for (const alloc of allocations) {
    const qty = Math.floor(Number(alloc.quantity) || 0);
    const opt = optionMap.get(alloc.vehicleId);
    const usableCap = opt
      ? opt.capacity.usablePassengerCapacity
      : Math.max(1, Math.floor(alloc.usablePassengerCapacity || 1));
    const lugCap = opt
      ? opt.capacity.luggageCapacity
      : Math.max(0, Math.floor(alloc.luggageCapacity || 0));

    if (qty < 1) {
      blockingErrors.push(`Quantity for ${alloc.vehicleNameSnapshot} must be at least 1.`);
      continue;
    }

    if (!opt) {
      const masterVeh = operationalMasterInventory.getVehicleById(alloc.vehicleId);
      if (!masterVeh) {
        blockingErrors.push(
          `Vehicle "${alloc.vehicleNameSnapshot}" (${alloc.vehicleId}) does not exist in Authoritative Operational Master Inventory.`
        );
      } else if (masterVeh.status !== 'ACTIVE') {
        blockingErrors.push(
          `Vehicle "${masterVeh.name}" is ${masterVeh.status} and cannot be selected.`
        );
      } else {
        blockingErrors.push(
          `Vehicle "${masterVeh.name}" is not eligible for this service destination/category.`
        );
      }
    } else if (!opt.pricing.hasCategoryPricing) {
      blockingErrors.push(
        opt.pricing.missingPricingReason ||
          `Pricing not configured for ${opt.vehicle.name} under ${opt.pricing.productCategory}.`
      );
    }

    const lineCap = qty * usableCap;
    const assigned = Math.max(0, Math.floor(Number(alloc.assignedPassengers) || 0));

    if (assigned > lineCap) {
      blockingErrors.push(
        `Assigned passengers (${assigned}) for ${alloc.vehicleNameSnapshot} exceed its usable fleet capacity (${lineCap} across ${qty} vehicle${qty > 1 ? 's' : ''}).`
      );
    }

    totalVehicles += qty;
    totalFleetCapacity += lineCap;
    totalLuggageCapacity += qty * lugCap;
    assignedPassengersSum += assigned;
  }

  const shortagePax = Math.max(0, safeTotalPax - totalFleetCapacity);
  const excessCapacity = Math.max(0, totalFleetCapacity - safeTotalPax);

  if (shortagePax > 0) {
    blockingErrors.push(
      `Insufficient passenger capacity: ${safeTotalPax} passengers required, but selected fleet accommodates ${totalFleetCapacity} (short by ${shortagePax} passenger${shortagePax > 1 ? 's' : ''}).`
    );
  }

  if (allocations.length > 0 && shortagePax === 0 && assignedPassengersSum !== safeTotalPax) {
    blockingErrors.push(
      `Passenger distribution mismatch: ${assignedPassengersSum} assigned across vehicles, but ${safeTotalPax} passengers must be allocated.`
    );
  }

  if (options?.fxError) {
    blockingErrors.push(options.fxError);
  }

  if (
    typeof options?.totalLuggage === 'number' &&
    options.totalLuggage > 0 &&
    totalLuggageCapacity > 0 &&
    options.totalLuggage > totalLuggageCapacity
  ) {
    warnings.push(
      `Luggage advisory: ${options.totalLuggage} suitcases exceed combined luggage capacity (${totalLuggageCapacity}). Consider upgrading or adding a vehicle.`
    );
  }

  // Suggest additions if short on seats
  const suggestedAdditions: FleetValidationResult['suggestedAdditions'] = [];
  if (shortagePax > 0) {
    const pricedOpts = eligibleOptions.filter(o => o.pricing.hasCategoryPricing);
    for (const opt of pricedOpts) {
      const needed = Math.ceil(shortagePax / opt.capacity.usablePassengerCapacity);
      suggestedAdditions.push({
        vehicleId: opt.vehicle.id,
        vehicleName: opt.vehicle.name,
        usablePassengerCapacity: opt.capacity.usablePassengerCapacity,
        quantityToAdd: needed
      });
    }
    suggestedAdditions.sort((a, b) => {
      if (a.quantityToAdd !== b.quantityToAdd) return a.quantityToAdd - b.quantityToAdd;
      return (
        a.quantityToAdd * a.usablePassengerCapacity -
        b.quantityToAdd * b.usablePassengerCapacity
      );
    });
  }

  return {
    isValid: blockingErrors.length === 0,
    totalPassengers: safeTotalPax,
    totalVehicles,
    totalFleetCapacity,
    totalLuggageCapacity,
    assignedPassengersSum,
    shortagePax,
    excessCapacity,
    blockingErrors,
    warnings,
    suggestedAdditions
  };
}

/**
 * Helper to create a FleetVehicleAllocationItem from an EligibleFleetVehicleOption.
 */
export function buildAllocationItemFromOption(
  option: EligibleFleetVehicleOption,
  quantity: number,
  assignedPassengers = 0
): FleetVehicleAllocationItem {
  return {
    vehicleId: option.vehicle.id,
    vehicleNameSnapshot: option.vehicle.name,
    vehicleTypeSnapshot: option.vehicle.type || option.vehicle.classification,
    advertisedSeatingCapacity: option.capacity.advertisedSeatingCapacity,
    usablePassengerCapacity: option.capacity.usablePassengerCapacity,
    luggageCapacity: option.capacity.luggageCapacity,
    destinationId: option.vehicle.destinationId,
    hubId: option.vehicle.hubId,
    status: option.vehicle.status,
    quantity: Math.max(1, Math.floor(quantity)),
    assignedPassengers: Math.max(0, Math.floor(assignedPassengers)),
    productId: option.pricing.productId,
    productNameSnapshot: option.pricing.productName,
    productCategory: option.pricing.productCategory,
    pricingTierId: option.pricing.pricingTierId,
    matchedTierLabel: option.pricing.matchedTierLabel,
    pricingUnit: option.pricing.pricingUnit,
    nativeCurrency: option.pricing.nativeCurrency
  };
}

/**
 * Formats a clean human-readable fleet summary string, e.g.:
 * "1 × Toyota Alphard (7 Seater) + 1 × Toyota Hiace (10 Seater)"
 */
export function formatFleetSummaryLabel(
  allocations: Array<{ vehicleNameSnapshot?: string; vehicleName?: string; quantity: number }>
): string {
  if (!allocations || allocations.length === 0) return 'No vehicle selected';
  return allocations
    .filter(a => a.quantity > 0)
    .map(a => `${a.quantity} × ${a.vehicleNameSnapshot || a.vehicleName || 'Vehicle'}`)
    .join(' + ');
}

/**
 * Generates and ranks valid single-vehicle, multi-same-vehicle, and mixed-fleet
 * combinations using ONLY active eligible vehicles with valid category-specific pricing.
 *
 * Accepts an optional `evaluateCandidatePrice` callback (supplied by Central Pricing Engine)
 * so ranking reflects authoritative category-specific selling prices without any circular imports.
 */
export function recommendFleetCombinations(params: {
  totalPassengers: number;
  eligibleResult: EligibleFleetResolutionResult;
  totalLuggage?: number;
  maxAlternatives?: number;
  evaluateCandidatePrice?: (allocations: FleetVehicleAllocationItem[]) => {
    totalSellingPrice: number;
    currency: CurrencyCode;
    fxValid: boolean;
    error?: string;
  };
}): FleetRecommendationResult {
  const totalPax = Math.max(1, Math.floor(params.totalPassengers));
  const priced = params.eligibleResult.pricedVehicles;
  const unavailableReasons: string[] = [
    ...params.eligibleResult.inactiveVehicleWarnings,
    ...params.eligibleResult.orphanVehicleWarnings
  ];

  if (priced.length === 0) {
    unavailableReasons.push(
      `No active vehicles with valid ${params.eligibleResult.category} pricing are available.`
    );
    return { recommended: null, alternatives: [], unavailableReasons };
  }

  const candidateMap = new Map<string, FleetCombinationCandidate>();

  const registerCombo = (
    items: Array<{ option: EligibleFleetVehicleOption; quantity: number }>,
    reasonTag?: string
  ) => {
    const cleaned = items
      .filter(it => it.quantity > 0)
      .sort((a, b) => a.option.vehicle.id.localeCompare(b.option.vehicle.id));
    if (cleaned.length === 0) return;

    const totalCapacity = cleaned.reduce(
      (sum, it) => sum + it.quantity * it.option.capacity.usablePassengerCapacity,
      0
    );
    if (totalCapacity < totalPax) return;

    // Prune strictly redundant combos (where dropping 1 unit of any vehicle still covers totalPax)
    for (const it of cleaned) {
      if (totalCapacity - it.option.capacity.usablePassengerCapacity >= totalPax) {
        return;
      }
    }

    const key = cleaned.map(it => `${it.option.vehicle.id}:${it.quantity}`).join('|');
    if (candidateMap.has(key)) return;

    const rawAllocations = cleaned.map(it =>
      buildAllocationItemFromOption(it.option, it.quantity, 0)
    );
    const distributed = distributePassengersAcrossFleet(rawAllocations, totalPax);
    const totalVehicles = cleaned.reduce((sum, it) => sum + it.quantity, 0);
    const totalLuggageCapacity = cleaned.reduce(
      (sum, it) => sum + it.quantity * it.option.capacity.luggageCapacity,
      0
    );

    let totalSellingPrice: number | undefined;
    let currency: CurrencyCode | undefined;
    let fxValid = true;

    if (params.evaluateCandidatePrice) {
      const evaluated = params.evaluateCandidatePrice(distributed);
      if (!evaluated.fxValid) {
        fxValid = false;
        if (evaluated.error && !unavailableReasons.includes(evaluated.error)) {
          unavailableReasons.push(evaluated.error);
        }
        return;
      }
      totalSellingPrice = evaluated.totalSellingPrice;
      currency = evaluated.currency;
    }

    candidateMap.set(key, {
      id: key,
      label: formatFleetSummaryLabel(distributed),
      allocations: distributed,
      totalVehicles,
      totalCapacity,
      totalLuggageCapacity,
      excessCapacity: totalCapacity - totalPax,
      isMixedFleet: cleaned.length > 1,
      totalSellingPrice,
      currency,
      fxValid,
      reasonTag
    });
  };

  // 1. Homogeneous combinations (1 or more of the same vehicle type)
  let minVehiclesNeeded = Infinity;
  for (const opt of priced) {
    const qtyNeeded = Math.ceil(totalPax / opt.capacity.usablePassengerCapacity);
    minVehiclesNeeded = Math.min(minVehiclesNeeded, qtyNeeded);
    registerCombo(
      [{ option: opt, quantity: qtyNeeded }],
      qtyNeeded === 1 ? 'Single Vehicle Fit' : 'Multi-Unit Fleet'
    );
  }

  // 2. Mixed-fleet combinations (2 and 3 distinct vehicle types) bounded efficiently
  const maxVehiclesToSearch = Math.min(minVehiclesNeeded + 1, 12);
  if (priced.length >= 2 && totalPax > 1) {
    const search = (
      idx: number,
      currentQty: number,
      currentCap: number,
      chosen: Array<{ option: EligibleFleetVehicleOption; quantity: number }>
    ) => {
      if (currentCap >= totalPax) {
        if (chosen.length >= 2) {
          registerCombo(chosen, 'Optimized Mixed Fleet');
        }
        return;
      }
      if (idx >= priced.length || currentQty >= maxVehiclesToSearch) return;

      const opt = priced[idx];
      const maxForThis = Math.min(
        maxVehiclesToSearch - currentQty,
        Math.ceil((totalPax - currentCap) / opt.capacity.usablePassengerCapacity)
      );

      for (let q = 0; q <= maxForThis; q++) {
        if (q === 0) {
          search(idx + 1, currentQty, currentCap, chosen);
        } else {
          search(
            idx + 1,
            currentQty + q,
            currentCap + q * opt.capacity.usablePassengerCapacity,
            [...chosen, { option: opt, quantity: q }]
          );
        }
      }
    };

    search(0, 0, 0, []);
  }

  const allCandidates = Array.from(candidateMap.values());
  if (allCandidates.length === 0) {
    return { recommended: null, alternatives: [], unavailableReasons };
  }

  // Deterministic optimal ranking:
  // 1. Minimum vehicle count (avoids unnecessary multi-vehicle split when 1 vehicle fits)
  // 2. Lowest valid Central Pricing Engine selling price (when prices available)
  // 3. Minimal unnecessary excess passenger capacity
  // 4. Higher luggage capacity tie-breaker (when luggage requested)
  allCandidates.sort((a, b) => {
    if (a.totalVehicles !== b.totalVehicles) {
      return a.totalVehicles - b.totalVehicles;
    }
    if (
      typeof a.totalSellingPrice === 'number' &&
      typeof b.totalSellingPrice === 'number' &&
      Math.abs(a.totalSellingPrice - b.totalSellingPrice) > 0.01
    ) {
      return a.totalSellingPrice - b.totalSellingPrice;
    }
    if (a.excessCapacity !== b.excessCapacity) {
      return a.excessCapacity - b.excessCapacity;
    }
    return b.totalLuggageCapacity - a.totalLuggageCapacity;
  });

  const recommended = {
    ...allCandidates[0],
    reasonTag: 'Recommended Best Fit'
  };
  const maxAlt = params.maxAlternatives ?? 4;
  const alternatives = allCandidates.slice(1, 1 + maxAlt);

  return {
    recommended,
    alternatives,
    unavailableReasons
  };
}

/**
 * Builds the immutable MultiVehicleFleetSnapshot persisted with Cart / Quote Builder /
 * Saved Draft / Quotation Snapshot / Booking Service Items.
 */
export function buildMultiVehicleFleetSnapshot(params: {
  configurationId?: string;
  configuratorType: 'TRANSFER' | 'PRIVATE_TOUR';
  productCategoryId: FleetConfiguratorCategory;
  primaryProduct: Product;
  allocations: FleetVehicleAllocationItem[];
  pricingBreakdown?: FleetVehiclePricingLine[];
  totalPassengers: number;
  combinedFinalSellingPrice: number;
  currency: CurrencyCode;
  nativeCurrency?: CurrencyCode;
  fxDetails?: FXRateDetails;
  marginMode?: string;
  allocationMode: 'AUTO_RECOMMENDED' | 'MANUAL_OVERRIDE';
  pricingConfigVersion?: string | number;
}): MultiVehicleFleetSnapshot {
  const breakdownMap = new Map(
    (params.pricingBreakdown || []).map(b => [b.vehicleId, b])
  );

  const enrichedAllocations: FleetVehicleAllocationItem[] = params.allocations.map(alloc => {
    const line = breakdownMap.get(alloc.vehicleId);
    return {
      ...alloc,
      productId: params.primaryProduct.id,
      productNameSnapshot: params.primaryProduct.name,
      pricingTierId: line?.pricingTierId || alloc.pricingTierId,
      matchedTierLabel: line?.matchedTierLabel || alloc.matchedTierLabel,
      nativeCurrency: line?.nativeCurrency || alloc.nativeCurrency,
      unitSellingPrice: line?.unitSellingPrice ?? alloc.unitSellingPrice,
      lineSellingPrice: line?.lineSellingPrice ?? alloc.lineSellingPrice,
      fxDetails: line?.fxDetails || alloc.fxDetails,
      pricingConfigVersion: params.pricingConfigVersion ?? alloc.pricingConfigVersion
    };
  });

  const totalVehicles = enrichedAllocations.reduce((sum, a) => sum + a.quantity, 0);
  const totalFleetCapacity = enrichedAllocations.reduce(
    (sum, a) => sum + a.quantity * a.usablePassengerCapacity,
    0
  );
  const totalLuggageCapacity = enrichedAllocations.reduce(
    (sum, a) => sum + a.quantity * a.luggageCapacity,
    0
  );
  const pricingTierIds = Array.from(
    new Set(enrichedAllocations.map(a => a.pricingTierId).filter((id): id is string => Boolean(id)))
  );

  return {
    configurationId:
      params.configurationId ||
      `fleet-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    configuratorType: params.configuratorType,
    productCategoryId: params.productCategoryId,
    primaryProductId: params.primaryProduct.id,
    primaryProductName: params.primaryProduct.name,
    selectedVehicles: enrichedAllocations,
    totalVehicles,
    totalPassengers: params.totalPassengers,
    totalFleetCapacity,
    totalLuggageCapacity,
    excessCapacity: Math.max(0, totalFleetCapacity - params.totalPassengers),
    allocationMode: params.allocationMode,
    combinedFinalSellingPrice: params.combinedFinalSellingPrice,
    currency: params.currency,
    nativeCurrency: params.nativeCurrency,
    fxDetails: params.fxDetails,
    marginMode: params.marginMode,
    pricingTierIds,
    pricingConfigVersion: params.pricingConfigVersion,
    destinationId: params.primaryProduct.destinationId,
    hubId: params.primaryProduct.hubId || params.primaryProduct.fromHubId,
    capturedAt: new Date().toISOString()
  };
}

/**
 * Helper to look up a product by ID from AppDatabase with safe fallback.
 */
export function resolveProductForFleetAllocation(
  productId: string | undefined,
  fallbackProduct: Product
): Product {
  if (!productId || productId === fallbackProduct.id) {
    return fallbackProduct;
  }
  const db = AppDatabase.getInstance();
  const found = db.getProducts().find(p => p.id === productId);
  return found || fallbackProduct;
}

/**
 * Normalizes QuoteItem / Request fleet allocations to FleetAllocationRequestItem[].
 */
export function toFleetAllocationRequestItems(
  allocations?: FleetVehicleAllocationItem[] | FleetAllocationRequestItem[]
): FleetAllocationRequestItem[] | undefined {
  if (!Array.isArray(allocations) || allocations.length === 0) return undefined;
  return allocations
    .filter(a => a && a.vehicleId && Number(a.quantity) > 0)
    .map(a => ({
      vehicleId: a.vehicleId,
      quantity: Math.max(1, Math.floor(Number(a.quantity) || 1)),
      assignedPassengers:
        typeof a.assignedPassengers === 'number' ? Math.max(0, Math.floor(a.assignedPassengers)) : undefined,
      productId: a.productId,
      pricingTierId: a.pricingTierId
    }));
}
