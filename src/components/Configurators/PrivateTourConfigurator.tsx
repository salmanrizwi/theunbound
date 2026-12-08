import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Product,
  QuoteItem,
  CurrencyCode,
  FleetVehicleAllocationItem,
  FleetVehiclePricingLine
} from '../../types';
import { useQuotation } from '../../context/QuotationContext';
import { useAuth } from '../../context/AuthContext';
import {
  formatCurrency,
  calculateProductPrice,
  calculateProductPriceForAgent
} from '../../services/pricingEngine';
import { currencyEngine } from '../../services/currencyEngine';
import {
  generateConfigurationIdentity,
  getActiveUpsellsForProduct,
  createUpsellSnapshot
} from '../../services/configuratorRegistry';
import { canUserViewInternalCostBreakdown } from '../../services/permissionEngine';
import { AppDatabase } from '../../services/db';
import {
  buildAllocationItemFromOption,
  buildMultiVehicleFleetSnapshot,
  distributePassengersAcrossFleet,
  EligibleFleetVehicleOption,
  FleetCombinationCandidate,
  formatFleetSummaryLabel,
  getEligibleFleetForConfigurator,
  recommendFleetCombinations,
  toFleetAllocationRequestItems,
  validateFleetAllocation
} from '../../services/fleetAllocationEngine';
import { MultiVehicleFleetSelector } from './MultiVehicleFleetSelector';
import {
  X,
  Crown,
  Calendar,
  Clock,
  MapPin,
  Sparkles,
  Check,
  Plus,
  Minus,
  AlertTriangle
} from 'lucide-react';

export interface PrivateTourConfiguratorProps {
  isOpen: boolean;
  itemOrProduct: Product | QuoteItem | any;
  portalOrigin?: 'BUYER' | 'B2B_AGENT' | 'B2B_QUOTE_BUILDER' | 'ADMIN_CMS' | 'CART';
  existingQuoteItemId?: string;
  initialTravelDate?: string;
  initialAdults?: number;
  initialChildren?: number;
  initialInfants?: number;
  initialServiceTime?: string;
  initialNotes?: string;
  onClose: () => void;
  onSuccess?: (configuredItem: any, details?: any) => void;
}

/**
 * ============================================================================
 * THEUNBOUND — PRIVATE TOUR CONFIGURATOR (Section 7)
 * Database-Driven Private Chauffeured Tour Configuration Engine with Dynamic
 * Multi-Vehicle Fleet Allocation & Strict Private Tours Category Pricing
 * ============================================================================
 */
export const PrivateTourConfigurator: React.FC<PrivateTourConfiguratorProps> = ({
  isOpen,
  itemOrProduct,
  portalOrigin = 'B2B_AGENT',
  existingQuoteItemId,
  initialTravelDate,
  initialAdults,
  initialChildren,
  initialInfants,
  initialServiceTime,
  initialNotes,
  onClose,
  onSuccess
}) => {
  const { currency, addProductToQuote, updateQuoteItem, agencyPricingOverride } = useQuotation();
  const { user } = useAuth();

  const propProduct: Product = itemOrProduct?.product || itemOrProduct;
  const isEditing = Boolean(existingQuoteItemId);

  // Real-time subscription to Updated Fleet Vehicle records & Product-Specific Capacity Pricing Tiers
  const [catalogRevision, setCatalogRevision] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const db = AppDatabase.getInstance();
    let mounted = true;
    const unsub = db.subscribeToCollections(
      [
        'products',
        'master_vehicles',
        'product_pricing_rates',
        'product_capacities',
        'product_margin_configs',
        'surcharge_masters',
        'surcharge_product_mappings',
        'companies'
      ],
      () => {
        if (mounted) setCatalogRevision(r => r + 1);
      }
    );
    void Promise.allSettled([
      db.ensureCollectionSynced('master_vehicles', 'master_vehicles'),
      db.ensureCollectionSynced('products', 'products')
    ]).then(() => {
      if (mounted) setCatalogRevision(r => r + 1);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [isOpen]);

  // Always resolve the latest published product record so Admin edits to Product-Specific Capacity Pricing Tiers
  // reflect immediately for new configurations without stale cached tiers.
  const product: Product = useMemo(() => {
    if (!propProduct?.id) return propProduct;
    const live = AppDatabase.getInstance()
      .getProducts()
      .find(p => p.id === propProduct.id);
    return live || propProduct;
  }, [propProduct, catalogRevision]);

  const existingConfig =
    (itemOrProduct as any)?.configuration_snapshot ||
    (itemOrProduct as any)?.configuration_payload ||
    (itemOrProduct as any)?.metadata?.configuration_payload ||
    {};

  // Form State: Travel & Transaction Context
  const [travelDate, setTravelDate] = useState<string>(
    existingConfig.travelDate ||
      initialTravelDate ||
      (itemOrProduct as QuoteItem)?.travelDate ||
      new Date().toISOString().split('T')[0]
  );
  const [serviceTime, setServiceTime] = useState<string>(
    existingConfig.serviceTime ||
      initialServiceTime ||
      (itemOrProduct as QuoteItem)?.serviceTime ||
      '09:00 AM'
  );
  const [adults, setAdults] = useState<number>(
    existingConfig.adults ?? initialAdults ?? (itemOrProduct as QuoteItem)?.pax?.adults ?? 2
  );
  const [children, setChildren] = useState<number>(
    existingConfig.children ?? initialChildren ?? (itemOrProduct as QuoteItem)?.pax?.children ?? 0
  );
  const [infants, setInfants] = useState<number>(
    existingConfig.infants ?? initialInfants ?? (itemOrProduct as QuoteItem)?.pax?.infants ?? 0
  );

  const [pickupLocation, setPickupLocation] = useState<string>(existingConfig.pickupLocation || '');
  const [specialRequirements, setSpecialRequirements] = useState<string>(
    existingConfig.specialRequirements || initialNotes || (itemOrProduct as QuoteItem)?.notes || ''
  );

  const [selectedAddons, setSelectedAddons] = useState<string[]>(
    existingConfig.selectedAddons || (itemOrProduct as QuoteItem)?.selectedAddonIds || []
  );

  const totalPax = Math.max(1, adults + children);

  // Authoritative Updated Fleet Vehicles + Strict Product-Specific Private Tours Capacity Pricing Tiers
  const eligibleResult = useMemo(() => {
    if (!product) {
      return {
        category: 'Private Tours' as const,
        eligibleVehicles: [],
        pricedVehicles: [],
        unpricedVehicles: [],
        orphanVehicleWarnings: [],
        inactiveVehicleWarnings: []
      };
    }
    return getEligibleFleetForConfigurator(product, 'Private Tours');
  }, [product, catalogRevision]);

  // Central Pricing Engine function (role-aware: strips nett for B2B Agents)
  const pricingFn = user?.role === 'B2B_AGENT' ? calculateProductPriceForAgent : calculateProductPrice;

  const agencyOverrideParams = useMemo(
    () => ({
      ...(agencyPricingOverride?.companyId ? { companyId: agencyPricingOverride.companyId } : {}),
      ...(agencyPricingOverride?.agencyName ? { agencyName: agencyPricingOverride.agencyName } : {}),
      ...(agencyPricingOverride?.productLevelMarginEnabled !== undefined
        ? { productLevelMarginEnabled: agencyPricingOverride.productLevelMarginEnabled }
        : {}),
      ...(agencyPricingOverride?.agentLevelMarginPercent !== undefined
        ? { customAgentMarginPercent: agencyPricingOverride.agentLevelMarginPercent }
        : {})
    }),
    [agencyPricingOverride]
  );

  // Per-vehicle unit selling price map (Private Tours category ONLY)
  const unitPriceByVehicleId = useMemo(() => {
    const map: Record<string, number | undefined> = {};
    if (!product) return map;
    for (const opt of eligibleResult.pricedVehicles) {
      try {
        const calc = pricingFn(product, {
          productId: product.id,
          pricingTier: user && user.role !== 'PUBLIC' ? 'B2B' : 'B2C',
          adults: Math.min(totalPax, opt.capacity.usablePassengerCapacity),
          children: 0,
          infants: 0,
          travelDate,
          targetCurrency: currency,
          user,
          fleetCategory: 'Private Tours',
          fleetAllocations: [
            {
              vehicleId: opt.vehicle.id,
              quantity: 1,
              assignedPassengers: Math.min(totalPax, opt.capacity.usablePassengerCapacity),
              productId: opt.pricing.productId,
              pricingTierId: opt.pricing.pricingTierId
            }
          ],
          ...agencyOverrideParams
        } as any);
        if ((calc as any)?.fxDetails?.isValid !== false) {
          map[opt.vehicle.id] = calc.finalTotalSellingPrice;
        }
      } catch {
        // Leave undefined if unpriceable
      }
    }
    return map;
  }, [product, eligibleResult.pricedVehicles, pricingFn, user, totalPax, travelDate, currency, agencyOverrideParams]);

  // Dynamic Recommendation Engine (automatically ranks single, multi-unit, and mixed fleets)
  const recommendation = useMemo(() => {
    return recommendFleetCombinations({
      totalPassengers: totalPax,
      eligibleResult,
      maxAlternatives: 4,
      evaluateCandidatePrice: candidateAllocations => {
        try {
          const calc = pricingFn(product, {
            productId: product.id,
            pricingTier: user && user.role !== 'PUBLIC' ? 'B2B' : 'B2C',
            adults,
            children,
            infants,
            travelDate,
            targetCurrency: currency,
            user,
            fleetCategory: 'Private Tours',
            fleetAllocations: toFleetAllocationRequestItems(candidateAllocations),
            ...agencyOverrideParams
          } as any);
          if ((calc as any)?.fxDetails?.isValid === false) {
            return {
              totalSellingPrice: 0,
              currency,
              fxValid: false,
              error:
                (calc as any).fxDetails.validationError ||
                (calc as any).fxDetails.error ||
                `FX conversion rate unavailable for ${product.currency || 'USD'} → ${currency}.`
            };
          }
          return {
            totalSellingPrice: calc.finalTotalSellingPrice || 0,
            currency: calc.currency || currency,
            fxValid: true
          };
        } catch (err: any) {
          return {
            totalSellingPrice: 0,
            currency,
            fxValid: false,
            error: err?.message || 'Unable to price candidate private tour fleet combination.'
          };
        }
      }
    });
  }, [
    totalPax,
    eligibleResult,
    pricingFn,
    product,
    user,
    adults,
    children,
    infants,
    travelDate,
    currency,
    agencyOverrideParams
  ]);

  // Multi-vehicle fleet state (restores saved fleet allocations when editing, or auto-recommends)
  const [allocationMode, setAllocationMode] = useState<'AUTO_RECOMMENDED' | 'MANUAL_OVERRIDE'>(() => {
    const savedFleet =
      (itemOrProduct as QuoteItem)?.fleetAllocations ||
      (itemOrProduct as QuoteItem)?.fleetSnapshot?.selectedVehicles ||
      existingConfig.fleetAllocations ||
      existingConfig.fleetSnapshot?.selectedVehicles;
    if (Array.isArray(savedFleet) && savedFleet.length > 0) return 'MANUAL_OVERRIDE';
    if (isEditing && (existingConfig.vehicleId || (itemOrProduct as QuoteItem)?.vehicleId)) {
      return 'MANUAL_OVERRIDE';
    }
    return 'AUTO_RECOMMENDED';
  });

  const [allocations, setAllocations] = useState<FleetVehicleAllocationItem[]>(() => {
    const savedFleet: FleetVehicleAllocationItem[] | undefined =
      (itemOrProduct as QuoteItem)?.fleetAllocations ||
      (itemOrProduct as QuoteItem)?.fleetSnapshot?.selectedVehicles ||
      existingConfig.fleetAllocations ||
      existingConfig.fleetSnapshot?.selectedVehicles;

    if (Array.isArray(savedFleet) && savedFleet.length > 0) {
      return savedFleet.map(a => {
        const opt = eligibleResult.eligibleVehicles.find(o => o.vehicle.id === a.vehicleId);
        if (opt) {
          return buildAllocationItemFromOption(opt, a.quantity || 1, a.assignedPassengers || 0);
        }
        return a;
      });
    }

    const legacyVehicleId =
      existingConfig.vehicleId ||
      existingConfig.assetId ||
      (itemOrProduct as QuoteItem)?.vehicleId;
    if (legacyVehicleId) {
      const opt = eligibleResult.eligibleVehicles.find(o => o.vehicle.id === legacyVehicleId);
      if (opt) {
        const neededQty = Math.max(1, Math.ceil(totalPax / opt.capacity.usablePassengerCapacity));
        return distributePassengersAcrossFleet(
          [buildAllocationItemFromOption(opt, neededQty, totalPax)],
          totalPax
        );
      }
    }

    if (recommendation.recommended) {
      return recommendation.recommended.allocations;
    }

    const firstPriced = eligibleResult.pricedVehicles[0];
    if (firstPriced) {
      const qty = Math.max(1, Math.ceil(totalPax / firstPriced.capacity.usablePassengerCapacity));
      return distributePassengersAcrossFleet(
        [buildAllocationItemFromOption(firstPriced, qty, totalPax)],
        totalPax
      );
    }

    return [];
  });

  // Automatic upward AND downward vehicle-tier / fleet-combination switching when pax or live fleet changes
  useEffect(() => {
    if (allocationMode === 'AUTO_RECOMMENDED') {
      if (recommendation.recommended) {
        setAllocations(recommendation.recommended.allocations);
      } else {
        setAllocations([]);
      }
    } else {
      setAllocations(prev => {
        if (prev.length === 0) return prev;
        // Refresh vehicle capacities, names, and pricing tier IDs from live Updated Fleet Vehicle records
        const refreshed = prev.map(a => {
          const liveOpt = eligibleResult.eligibleVehicles.find(o => o.vehicle.id === a.vehicleId);
          return liveOpt
            ? buildAllocationItemFromOption(liveOpt, a.quantity, a.assignedPassengers)
            : a;
        });
        return distributePassengersAcrossFleet(refreshed, totalPax);
      });
    }
  }, [totalPax, allocationMode, recommendation.recommended, eligibleResult.eligibleVehicles]);

  // Handlers for multi-vehicle management
  const handleSelectCombination = useCallback(
    (candidate: FleetCombinationCandidate, mode: 'AUTO_RECOMMENDED' | 'MANUAL_OVERRIDE') => {
      setAllocationMode(mode);
      setAllocations(distributePassengersAcrossFleet(candidate.allocations, totalPax));
    },
    [totalPax]
  );

  const handleResetToRecommended = useCallback(() => {
    setAllocationMode('AUTO_RECOMMENDED');
    if (recommendation.recommended) {
      setAllocations(recommendation.recommended.allocations);
    }
  }, [recommendation.recommended]);

  const handleAddVehicle = useCallback(
    (option: EligibleFleetVehicleOption) => {
      setAllocationMode('MANUAL_OVERRIDE');
      setAllocations(prev => {
        const existingIdx = prev.findIndex(a => a.vehicleId === option.vehicle.id);
        let next: FleetVehicleAllocationItem[];
        if (existingIdx >= 0) {
          next = prev.map((a, idx) =>
            idx === existingIdx ? { ...a, quantity: a.quantity + 1 } : a
          );
        } else {
          next = [...prev, buildAllocationItemFromOption(option, 1, 0)];
        }
        return distributePassengersAcrossFleet(next, totalPax);
      });
    },
    [totalPax]
  );

  const handleUpdateQuantity = useCallback(
    (vehicleId: string, nextQuantity: number) => {
      setAllocationMode('MANUAL_OVERRIDE');
      setAllocations(prev => {
        if (nextQuantity <= 0) {
          const filtered = prev.filter(a => a.vehicleId !== vehicleId);
          return distributePassengersAcrossFleet(filtered, totalPax);
        }
        const updated = prev.map(a =>
          a.vehicleId === vehicleId ? { ...a, quantity: nextQuantity } : a
        );
        return distributePassengersAcrossFleet(updated, totalPax);
      });
    },
    [totalPax]
  );

  const handleRemoveVehicle = useCallback(
    (vehicleId: string) => {
      setAllocationMode('MANUAL_OVERRIDE');
      setAllocations(prev => {
        const filtered = prev.filter(a => a.vehicleId !== vehicleId);
        return distributePassengersAcrossFleet(filtered, totalPax);
      });
    },
    [totalPax]
  );

  const handleUpdateAssignedPassengers = useCallback((vehicleId: string, nextAssigned: number) => {
    setAllocationMode('MANUAL_OVERRIDE');
    setAllocations(prev =>
      prev.map(a =>
        a.vehicleId === vehicleId
          ? {
              ...a,
              assignedPassengers: Math.max(
                0,
                Math.min(a.quantity * a.usablePassengerCapacity, nextAssigned)
              )
            }
          : a
      )
    );
  }, []);

  const handleAutoDistributePassengers = useCallback(() => {
    setAllocations(prev => distributePassengersAcrossFleet(prev, totalPax));
  }, [totalPax]);

  // Authoritative Product Upsells (Layer 4)
  const availableUpsells = useMemo(() => getActiveUpsellsForProduct(product), [product]);

  const toggleAddon = (id: string) => {
    setSelectedAddons(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  // Centralized Multi-Vehicle Pricing Calculation via Central Pricing Engine (Private Tours ONLY)
  const pricing = useMemo(() => {
    if (!product) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
        netCost: 0,
        currency,
        fleetPricingBreakdown: [] as FleetVehiclePricingLine[],
        calcResult: undefined as any,
        pricingError: 'Product record unavailable.' as string | null
      };
    }

    if (allocations.length === 0) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
        netCost: 0,
        currency,
        fleetPricingBreakdown: [] as FleetVehiclePricingLine[],
        calcResult: undefined as any,
        pricingError: 'Select at least one active vehicle from Authoritative Master Inventory.'
      };
    }

    try {
      const calc = pricingFn(product, {
        productId: product.id,
        pricingTier: user && user.role !== 'PUBLIC' ? 'B2B' : 'B2C',
        adults,
        children,
        infants,
        travelDate,
        targetCurrency: currency,
        user,
        selectedAddonIds: selectedAddons,
        selectedUpsellIds: selectedAddons,
        fleetCategory: 'Private Tours',
        fleetAllocations: toFleetAllocationRequestItems(allocations),
        vehicleId: allocations[0]?.vehicleId,
        ...agencyOverrideParams
      } as any);

      if ((calc as any)?.fxDetails?.isValid === false) {
        return {
          grossSellingPrice: 0,
          finalPrice: 0,
          baseSelling: 0,
          addonsCost: 0,
          netCost: 0,
          currency,
          fleetPricingBreakdown: [] as FleetVehiclePricingLine[],
          calcResult: calc,
          pricingError:
            (calc as any).fxDetails.validationError ||
            (calc as any).fxDetails.error ||
            `FX conversion rate unavailable for ${product.currency || 'USD'} → ${currency}.`
        };
      }

      const addonsCost = calc.addonsSubtotalSelling || 0;
      const grossSellingPrice = calc.finalTotalSellingPrice || 0;
      const baseSelling = Math.max(0, grossSellingPrice - addonsCost);

      return {
        grossSellingPrice,
        finalPrice: grossSellingPrice,
        baseSelling,
        addonsCost,
        netCost: (calc as any).totalNetCost || 0,
        currency: calc.currency || currency,
        fleetPricingBreakdown: (calc.fleetPricingBreakdown || []) as FleetVehiclePricingLine[],
        calcResult: calc,
        pricingError: null as string | null
      };
    } catch (err: any) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
        netCost: 0,
        currency,
        fleetPricingBreakdown: [] as FleetVehiclePricingLine[],
        calcResult: undefined as any,
        pricingError: err?.message || 'Unable to calculate private tour fleet price.'
      };
    }
  }, [
    product,
    allocations,
    pricingFn,
    user,
    adults,
    children,
    infants,
    travelDate,
    currency,
    selectedAddons,
    agencyOverrideParams
  ]);

  // Real-time multi-vehicle fleet validation
  const validation = useMemo(
    () =>
      validateFleetAllocation(allocations, totalPax, eligibleResult.eligibleVehicles, {
        fxError: pricing.pricingError || undefined
      }),
    [allocations, totalPax, eligibleResult.eligibleVehicles, pricing.pricingError]
  );

  const canViewInternalCosts = canUserViewInternalCostBreakdown(user);

  if (!isOpen || !product) return null;

  const isSubmitDisabled = !validation.isValid || Boolean(pricing.pricingError);

  const handleSave = () => {
    if (isSubmitDisabled) return;

    const configIdentity = generateConfigurationIdentity(
      'Private Tours',
      product.id,
      existingConfig.configuration_id
    );

    const selectedUpsellSnapshots = selectedAddons
      .map(id => {
        const found = availableUpsells.find(u => u.id === id);
        if (!found) return null;
        return createUpsellSnapshot(found, totalPax);
      })
      .filter(Boolean);

    const fleetSnapshot = buildMultiVehicleFleetSnapshot({
      configurationId: configIdentity.configuration_id,
      configuratorType: 'PRIVATE_TOUR',
      productCategoryId: 'Private Tours',
      primaryProduct: product,
      allocations,
      pricingBreakdown: pricing.fleetPricingBreakdown,
      totalPassengers: totalPax,
      combinedFinalSellingPrice: pricing.finalPrice,
      currency: pricing.currency,
      nativeCurrency: pricing.calcResult?.nativeCurrency || product.currency,
      fxDetails: pricing.calcResult?.fxDetails,
      marginMode: pricing.calcResult?.activeMarginMode,
      allocationMode,
      pricingConfigVersion: (product as any).marginConfigVersion || (product as any).version || 1
    });

    const fleetLabel = formatFleetSummaryLabel(fleetSnapshot.selectedVehicles);
    const primaryAlloc = fleetSnapshot.selectedVehicles[0];
    const primaryVehicleId = primaryAlloc?.vehicleId || '';
    const vehicleTypeSummary =
      fleetSnapshot.selectedVehicles.length > 1
        ? `Mixed Fleet (${fleetSnapshot.selectedVehicles.length} Vehicle Types)`
        : primaryAlloc?.vehicleTypeSnapshot || product.vehicleTypeSnapshot || 'Executive MPV';

    const configurationPayload = {
      ...configIdentity,
      assetType: 'VEHICLE',
      assetId: primaryVehicleId,
      assetName: fleetLabel,
      assetModel: fleetLabel,
      assetClassification: vehicleTypeSummary,
      supplierId: product.supplierId,
      supplierName: product.supplierName,
      vehicleId: primaryVehicleId,
      vehicleName: fleetLabel,
      vehicleType: vehicleTypeSummary,
      vehicleCount: fleetSnapshot.totalVehicles,
      masterCapacity: fleetSnapshot.totalFleetCapacity,
      vehicleSeaterCapacity: fleetSnapshot.totalFleetCapacity,
      luggageCapacity: `${fleetSnapshot.totalLuggageCapacity} Suitcases`,
      fleetAllocations: fleetSnapshot.selectedVehicles,
      fleetSnapshot,
      allocationMode,
      travelDate,
      serviceTime,
      duration: product.duration || 'Full Day (8 Hours)',
      adults,
      children,
      infants,
      pickupLocation: pickupLocation || 'Guest Hotel Lobby',
      selectedAddons,
      selectedUpsellSnapshots,
      specialRequirements,
      pricingSummary: pricing
    };

    const notesSummary = `${product.name} (${fleetLabel} • ${fleetSnapshot.totalVehicles} ${fleetSnapshot.totalVehicles === 1 ? 'Vehicle' : 'Vehicles'} / ${fleetSnapshot.totalFleetCapacity} Usable Seats) ${pickupLocation ? `| Pickup: ${pickupLocation}` : ''}. ${specialRequirements}`.trim();

    const commonPayload = {
      adults,
      children,
      infants,
      travelDate,
      serviceTime,
      notes: notesSummary,
      selectedAddonIds: selectedAddons,
      selectedUpsellIds: selectedAddons,
      selectedUpsellSnapshots: selectedUpsellSnapshots as any,
      configuration_id: configIdentity.configuration_id,
      configuration_snapshot: configurationPayload,
      pricing_snapshot: pricing,
      currency_snapshot: pricing.currency,
      category: 'Private Tours',
      service_type: 'PRIVATE_TOUR_CONFIGURATOR',
      vehicleId: primaryVehicleId,
      vehicleNameSnapshot: fleetLabel,
      vehicleTypeSnapshot: vehicleTypeSummary,
      vehicleCapacitySnapshot: fleetSnapshot.totalFleetCapacity,
      fleetAllocations: fleetSnapshot.selectedVehicles,
      fleetSnapshot,
      metadata: {
        configuration_payload: configurationPayload,
        configurator_type: 'PRIVATE_TOUR_CONFIGURATOR',
        vehicleId: primaryVehicleId,
        vehicleName: fleetLabel,
        fleetAllocations: fleetSnapshot.selectedVehicles,
        fleetSnapshot
      }
    };

    if (isEditing && existingQuoteItemId) {
      updateQuoteItem(existingQuoteItemId, product, commonPayload);
    } else {
      addProductToQuote(product, {
        ...commonPayload,
        openDrawer: portalOrigin !== 'B2B_QUOTE_BUILDER' && portalOrigin !== 'ADMIN_CMS'
      });
    }

    if (onSuccess) {
      onSuccess({ product, configurationPayload, fleetSnapshot, pricing });
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-150">
      <div className="bg-white rounded-3xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 flex flex-col max-h-[92vh] my-auto">
        {/* MODAL HEADER */}
        <div className="bg-slate-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0 border-b border-slate-800">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Crown className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center space-x-2">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-400 text-slate-950">
                  Private Tour Configurator
                </span>
                <span className="text-xs text-slate-400 font-medium truncate">
                  {product.destinationName || product.country || 'Japan'} • {product.city || 'Central'}
                </span>
              </div>
              <h2 className="text-base sm:text-lg font-bold text-white truncate mt-0.5">
                {product.name}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* MODAL BODY */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5">
          {/* LAYER 1: PRODUCT INFORMATION (READ-ONLY) */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                1. Product & Operational Specifications
              </span>
              <span className="text-[10px] text-slate-400 bg-white px-2 py-0.5 rounded-md border border-slate-200">
                Authoritative Master Data
              </span>
            </div>

            {product.shortDescription && (
              <p className="text-xs text-slate-600 leading-relaxed bg-white p-3 rounded-xl border border-slate-200">
                {product.shortDescription}
              </p>
            )}

            {product.inclusions && product.inclusions.length > 0 && (
              <div>
                <span className="text-[10px] text-slate-400 uppercase font-bold block mb-1.5">
                  Included in Service
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {product.inclusions.map((inc, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1 text-[11px] font-medium bg-white text-slate-700 px-2 py-0.5 rounded-md border border-slate-200"
                    >
                      <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                      <span>{inc}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* LAYER 2: DYNAMIC MULTI-VEHICLE FLEET ALLOCATION */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3.5">
            <MultiVehicleFleetSelector
              accentTheme="amber"
              category="Private Tours"
              totalPassengers={totalPax}
              eligibleResult={eligibleResult}
              allocations={allocations}
              allocationMode={allocationMode}
              recommendation={recommendation}
              validation={validation}
              pricingBreakdown={pricing.fleetPricingBreakdown}
              unitPriceByVehicleId={unitPriceByVehicleId}
              currency={pricing.currency}
              onSelectCombination={handleSelectCombination}
              onAddVehicle={handleAddVehicle}
              onUpdateQuantity={handleUpdateQuantity}
              onRemoveVehicle={handleRemoveVehicle}
              onUpdateAssignedPassengers={handleUpdateAssignedPassengers}
              onAutoDistributePassengers={handleAutoDistributePassengers}
              onResetToRecommended={handleResetToRecommended}
            />

            {canViewInternalCosts && pricing.netCost > 0 && (
              <div className="pt-2 border-t border-slate-200/70 flex justify-end">
                <div className="text-[11px] font-mono text-slate-500 bg-white px-2.5 py-1 rounded-lg border border-slate-200">
                  Internal Combined Fleet Nett:{' '}
                  <strong className="text-slate-700">
                    {formatCurrency(pricing.netCost, pricing.currency)}
                  </strong>
                </div>
              </div>
            )}
          </div>

          {/* LAYER 3: TRAVEL / BOOKING DETAILS */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-4">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              3. Booking & Travel Details
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-amber-500" />
                  <span>Tour Date *</span>
                </label>
                <input
                  type="date"
                  value={travelDate}
                  onChange={e => setTravelDate(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 cursor-pointer"
                  required
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-amber-500" />
                  <span>Departure Time *</span>
                </label>
                <input
                  type="time"
                  value={serviceTime}
                  onChange={e => setServiceTime(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 cursor-pointer"
                  required
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1 flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-slate-400" />
                <span>Hotel Pickup Location</span>
              </label>
              <input
                type="text"
                placeholder="e.g. Palace Hotel Tokyo Lobby / Concierge Desk"
                value={pickupLocation}
                onChange={e => setPickupLocation(e.target.value)}
                className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900"
              />
            </div>

            {/* Passenger Composition */}
            <div className="grid grid-cols-3 gap-3 pt-1">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Adults (12+)
                </label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAdults(Math.max(1, adults - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">
                    {adults}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAdults(adults + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Children (2–11)
                </label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setChildren(Math.max(0, children - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">
                    {children}
                  </span>
                  <button
                    type="button"
                    onClick={() => setChildren(children + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Infants (0–1)
                </label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setInfants(Math.max(0, infants - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">
                    {infants}
                  </span>
                  <button
                    type="button"
                    onClick={() => setInfants(infants + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* LAYER 4: OPTIONAL EXPERIENCE UPGRADES / UPSELLS */}
          {availableUpsells.length > 0 && (
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  <span>4. Optional Experience Upgrades</span>
                </span>
                <span className="text-[10px] text-slate-500 font-medium">
                  {selectedAddons.length} selected
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {availableUpsells.map(upsell => {
                  const isSelected = selectedAddons.includes(upsell.id);
                  return (
                    <button
                      key={upsell.id}
                      type="button"
                      onClick={() => toggleAddon(upsell.id)}
                      className={`p-3 rounded-xl border text-left flex items-start space-x-2.5 transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-amber-50 border-amber-400 text-slate-900 shadow-xs'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${
                          isSelected
                            ? 'bg-amber-500 border-amber-500 text-slate-950'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-xs leading-snug">{upsell.name}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {(() => {
                            const upMeta = currencyEngine.convertWithMetadata(
                              upsell.price,
                              ((upsell as any).currency || product.currency || 'USD') as CurrencyCode,
                              currency
                            );
                            if (!upMeta.isValid) {
                              return (
                                <span className="text-rose-600 font-semibold">FX Unavailable</span>
                              );
                            }
                            return `+${formatCurrency(upMeta.convertedAmount, currency)} ${
                              upsell.priceType === 'PER_BOOKING' ? '(Total)' : '/ person'
                            }`;
                          })()}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* SPECIAL REQUIREMENTS */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 block">
              Special Client Requests / Itinerary Customizations
            </label>
            <input
              type="text"
              placeholder="e.g. Guest wishes to spend extra time at Lake Kawaguchi view point"
              value={specialRequirements}
              onChange={e => setSpecialRequirements(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800"
            />
          </div>

          {pricing.pricingError && validation.isValid && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{pricing.pricingError}</span>
            </div>
          )}
        </div>

        {/* MODAL FOOTER */}
        <div className="bg-slate-900 text-white p-4 sm:p-5 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div>
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-semibold">
              Final Wholesale Fleet Price ({validation.totalVehicles}{' '}
              {validation.totalVehicles === 1 ? 'Vehicle' : 'Vehicles'})
            </span>
            <div className="text-xl sm:text-2xl font-black text-amber-400">
              {formatCurrency(pricing.grossSellingPrice, pricing.currency)}
            </div>
            <span className="text-[10px] text-slate-400 block">
              {formatFleetSummaryLabel(allocations)}
              {selectedAddons.length > 0
                ? ` • +${selectedAddons.length} upgrade${selectedAddons.length > 1 ? 's' : ''}`
                : ''}
            </span>
            {canViewInternalCosts && pricing.netCost > 0 && (
              <span className="text-[10px] text-slate-400 block mt-0.5 font-mono">
                DMC Net: {formatCurrency(pricing.netCost, pricing.currency)}
              </span>
            )}
          </div>

          <div className="flex items-center space-x-2.5 justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-xs font-bold transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSubmitDisabled}
              className={`px-6 py-2.5 rounded-xl text-xs font-black shadow-lg transition-all flex items-center space-x-1.5 ${
                isSubmitDisabled
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700'
                  : 'bg-amber-400 text-slate-950 hover:bg-amber-300 cursor-pointer'
              }`}
            >
              <Check className="w-4 h-4" />
              <span>{isEditing ? 'Update Configuration' : 'Add to Quote'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
