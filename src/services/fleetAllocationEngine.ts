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
 * Resolves strict category-specific pricing for a single vehicle master record against
 * the current configurator product (and optional matching same-category route products).
 *
 * NEVER crosses between Transfers and Private Tours.
 * NEVER fabricates or invents fallback prices.
 */
export function resolveVehicleCategoryPricingSource(
  vehicle: VehicleMaster,
  currentProduct: Product,
  requiredCategory: FleetConfiguratorCategory,
  options?: {
    quantity?: number;
    assignedPassengers?: number;
    allProducts?: Product[];
  }
): VehicleCategoryPricingMatch {
  const productCategory = normalizeFleetConfiguratorCategory(currentProduct.category);
  const nativeCurrency = currencyEngine.normalizeCurrencyCode(
    currentProduct.currency || currentProduct.vehicleConfig?.currency || 'USD',
    'USD'
  );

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
      missingPricingReason: `Category mismatch: product "${currentProduct.name}" belongs to "${currentProduct.category}", not "${requiredCategory}".`
    };
  }

  const requestedQty = Math.max(1, Math.floor(options?.quantity || 1));
  const assignedPax = Math.max(1, Math.floor(options?.assignedPassengers || 1));

  // 1. Inspect current product's active tieredPricing rows mapped explicitly to vehicle.id
  const activeTiers = (currentProduct.tieredPricing || []).filter(
    t => t && t.status !== 'INACTIVE'
  );

  const exactVehicleTiers = activeTiers.filter(t => {
    const tierCat = normalizeFleetConfiguratorCategory((t as any).category);
    if (tierCat && tierCat !== requiredCategory) {
      return false;
    }
    const tierFleetId = String(t.fleetId || (t as any).vehicleId || '').trim();
    const rawNett = t.supplierNett ?? t.nettPrice ?? t.netCostPerPax;
    return (
      tierFleetId === vehicle.id &&
      typeof rawNett === 'number' &&
      Number.isFinite(rawNett) &&
      rawNett > 0
    );
  });

  if (exactVehicleTiers.length > 0) {
    // Priority 1: exact vehicleCount match where assignedPax falls inside tier's pax range
    let chosenTier = exactVehicleTiers.find(t => {
      const vc = Math.max(1, Number(t.vehicleCount) || 1);
      return vc === requestedQty && assignedPax >= t.minPax && assignedPax <= t.maxPax;
    });

    // Priority 2: single-vehicle tier (vehicleCount === 1) — clean unit per-vehicle rate
    if (!chosenTier) {
      const singleVehTiers = exactVehicleTiers
        .filter(t => Math.max(1, Number(t.vehicleCount) || 1) === 1)
        .sort((a, b) => a.minPax - b.minPax);
      chosenTier =
        singleVehTiers.find(t => assignedPax >= t.minPax && assignedPax <= t.maxPax) ||
        singleVehTiers[0];
    }

    // Priority 3: exact vehicleCount match regardless of pax bracket
    if (!chosenTier) {
      chosenTier = exactVehicleTiers.find(
        t => Math.max(1, Number(t.vehicleCount) || 1) === requestedQty
      );
    }

    // Priority 4: lowest-vehicleCount configured tier normalized to per-vehicle unit nett
    if (!chosenTier) {
      chosenTier = [...exactVehicleTiers].sort(
        (a, b) => (Number(a.vehicleCount) || 1) - (Number(b.vehicleCount) || 1)
      )[0];
    }

    const rawTierNett = Number(
      chosenTier.supplierNett ?? chosenTier.nettPrice ?? chosenTier.netCostPerPax
    );
    const tierVehicleCount = Math.max(1, Number(chosenTier.vehicleCount) || 1);
    const unitNettNative = rawTierNett / tierVehicleCount;
    const tierCurrency = currencyEngine.normalizeCurrencyCode(
      (chosenTier as any).currency || nativeCurrency,
      nativeCurrency
    );

    return {
      hasCategoryPricing: true,
      productId: currentProduct.id,
      productName: currentProduct.name,
      productCategory: requiredCategory,
      matchedTier: chosenTier,
      pricingTierId:
        chosenTier.id ||
        `${currentProduct.id}:${vehicle.id}:${chosenTier.minPax}-${chosenTier.maxPax}`,
      pricingUnit: chosenTier.pricingUnit || 'Per Vehicle',
      unitNettNative,
      nativeCurrency: tierCurrency,
      sourceTierVehicleCount: tierVehicleCount
    };
  }

  // 2. Fallback strictly within the SAME current product if vehicleConfig.vehicleId === vehicle.id
  //    and a positive unitVehicleNetCost / totalTransferCost is configured (with no tiers).
  const vc = currentProduct.vehicleConfig;
  const directVehicleId = String(vc?.vehicleId || (currentProduct as any).vehicleId || '').trim();
  const directUnitNett = Number(vc?.unitVehicleNetCost ?? vc?.totalTransferCost ?? 0);
  if (
    activeTiers.length === 0 &&
    directVehicleId === vehicle.id &&
    Number.isFinite(directUnitNett) &&
    directUnitNett > 0
  ) {
    return {
      hasCategoryPricing: true,
      productId: currentProduct.id,
      productName: currentProduct.name,
      productCategory: requiredCategory,
      pricingTierId: `${currentProduct.id}:${vehicle.id}:vehicleConfig`,
      pricingUnit: 'Per Vehicle',
      unitNettNative: directUnitNett,
      nativeCurrency: currencyEngine.normalizeCurrencyCode(
        vc?.currency || nativeCurrency,
        nativeCurrency
      ),
      sourceTierVehicleCount: 1
    };
  }

  // 3. Optional strict same-category, same-route sibling lookup (only if explicitly matching route)
  if (options?.allProducts && options.allProducts.length > 0 && requiredCategory === 'Transfers') {
    const curFrom = String(currentProduct.fromHubId || currentProduct.fromHubName || '').trim().toLowerCase();
    const curTo = String(currentProduct.toHubId || currentProduct.toHubName || '').trim().toLowerCase();
    if (curFrom && curTo) {
      const sibling = options.allProducts.find(p => {
        if (p.id === currentProduct.id) return false;
        const normalizedStatus = String(p.status || '').toUpperCase();
        if (normalizedStatus === 'INACTIVE' || normalizedStatus === 'ARCHIVED') return false;
        if (normalizeFleetConfiguratorCategory(p.category) !== requiredCategory) return false;
        const pFrom = String(p.fromHubId || p.fromHubName || '').trim().toLowerCase();
        const pTo = String(p.toHubId || p.toHubName || '').trim().toLowerCase();
        if (pFrom !== curFrom || pTo !== curTo) return false;
        const pTiers = (p.tieredPricing || []).filter(t => t && t.status !== 'INACTIVE');
        return pTiers.some(t => {
          const fId = String(t.fleetId || (t as any).vehicleId || '').trim();
          const n = t.supplierNett ?? t.nettPrice ?? t.netCostPerPax;
          return fId === vehicle.id && typeof n === 'number' && Number.isFinite(n) && n > 0;
        });
      });

      if (sibling) {
        return resolveVehicleCategoryPricingSource(vehicle, sibling, requiredCategory, {
          quantity: requestedQty,
          assignedPassengers: assignedPax
        });
      }
    }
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
    missingPricingReason: `No ${requiredCategory} pricing tier is configured for ${vehicle.name} (${vehicle.id}) on "${currentProduct.name}".`
  };
}

/**
 * Retrieves ALL eligible active vehicles from Authoritative Operational Master Inventory
 * for a Transfer or Private Tour configurator (including smaller vehicles needed for
 * mixed-fleet combinations), strictly mapped to category-specific pricing.
 */
export function getEligibleFleetForConfigurator(
  currentProduct: Product,
  requiredCategory: FleetConfiguratorCategory,
  options?: {
    masterVehicles?: VehicleMaster[];
    allProducts?: Product[];
  }
): EligibleFleetResolutionResult {
  const allMasterVehicles = options?.masterVehicles || operationalMasterInventory.getVehicles();
  const masterMap = new Map<string, VehicleMaster>(allMasterVehicles.map(v => [v.id, v]));
  const activeMasterVehicles = allMasterVehicles.filter(v => v && v.status === 'ACTIVE');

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
        `Tier "${t.fleetName || `${t.minPax}-${t.maxPax} Pax`}" references unmapped vehicle ID "${fId}" not found in Authoritative Operational Master Inventory.`
      );
    } else if (master.status !== 'ACTIVE') {
      inactiveVehicleWarnings.push(
        `Vehicle "${master.name}" (${master.id}) is currently ${master.status} and excluded from fleet selection.`
      );
    }
  }

  // Destination-eligible active vehicles + any active vehicle explicitly referenced by product tiers
  const prodDestId = String(currentProduct.destinationId || '').trim().toLowerCase();
  const candidateVehicles = activeMasterVehicles.filter(v => {
    if (referencedIds.has(v.id)) return true;
    if (!prodDestId) return true;
    const vDest = String(v.destinationId || '').trim().toLowerCase();
    return !vDest || vDest === prodDestId;
  });

  // Sort ascending by usable passenger capacity, then by name
  const sortedCandidates = [...candidateVehicles].sort((a, b) => {
    const capA = resolveAuthoritativeVehicleCapacity(a).usablePassengerCapacity;
    const capB = resolveAuthoritativeVehicleCapacity(b).usablePassengerCapacity;
    if (capA !== capB) return capA - capB;
    return a.name.localeCompare(b.name);
  });

  const allProducts = options?.allProducts;
  const eligibleVehicles: EligibleFleetVehicleOption[] = sortedCandidates.map(vehicle => {
    const capacity = resolveAuthoritativeVehicleCapacity(vehicle);
    const pricing = resolveVehicleCategoryPricingSource(vehicle, currentProduct, requiredCategory, {
      quantity: 1,
      assignedPassengers: Math.min(capacity.usablePassengerCapacity, 2),
      allProducts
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

  return {
    configurationId:
      params.configurationId ||
      `fleet-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    configuratorType: params.configuratorType,
    productCategoryId: params.productCategoryId,
    primaryProductId: params.primaryProduct.id,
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
