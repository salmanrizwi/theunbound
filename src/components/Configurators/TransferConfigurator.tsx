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
import { getInventoryDisplayName } from '../../utils/inventoryDisplayHelpers';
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
  Car,
  Calendar,
  Clock,
  MapPin,
  Plane,
  Check,
  Plus,
  Minus,
  AlertTriangle,
  ArrowRight,
  Sparkles
} from 'lucide-react';

export interface TransferConfiguratorProps {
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
 * THEUNBOUND — TRANSFER CONFIGURATOR (Section 10)
 * Database-Driven Ground Transfer Configuration Engine with Dynamic
 * Multi-Vehicle Fleet Allocation & Strict Transfers Category Pricing
 * ============================================================================
 */
export const TransferConfigurator: React.FC<TransferConfiguratorProps> = ({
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
        'transfer_routes',
        'transfer_rates',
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

  // Form State (Layer 3: Transaction-Level Context)
  const [travelDate, setTravelDate] = useState<string>(
    existingConfig.travelDate ||
      initialTravelDate ||
      (itemOrProduct as QuoteItem)?.travelDate ||
      new Date().toISOString().split('T')[0]
  );
  const [pickupTime, setPickupTime] = useState<string>(
    existingConfig.pickupTime ||
      existingConfig.transferTime ||
      initialServiceTime ||
      (itemOrProduct as QuoteItem)?.serviceTime ||
      '10:00 AM'
  );
  const [flightNumber, setFlightNumber] = useState<string>(existingConfig.flightNumber || '');
  const [pickupAddress, setPickupAddress] = useState<string>(
    existingConfig.pickupAddress || existingConfig.pickupLocation || ''
  );
  const [dropoffAddress, setDropoffAddress] = useState<string>(
    existingConfig.dropoffAddress || existingConfig.dropoffLocation || ''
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

  const [checkedLuggageCount, setCheckedLuggageCount] = useState<number>(
    existingConfig.checkedLuggageCount ?? 2
  );
  const [handLuggageCount, setHandLuggageCount] = useState<number>(
    existingConfig.handLuggageCount ?? 2
  );

  const [selectedAddons, setSelectedAddons] = useState<string[]>(
    existingConfig.selectedAddons || (itemOrProduct as QuoteItem)?.selectedAddonIds || []
  );
  const [specialInstructions, setSpecialInstructions] = useState<string>(
    existingConfig.specialInstructions || initialNotes || (itemOrProduct as QuoteItem)?.notes || ''
  );

  const totalPax = Math.max(1, adults + children);

  // Authoritative Product Information (Layer 1)
  const originHubName =
    product?.fromHubName ||
    (product?.fromHubId
      ? `Hub: ${product.fromHubId}`
      : `${product?.city || product?.destinationName || 'Origin Hub'}`);
  const destinationHubName =
    product?.toHubName || (product?.toHubId ? `Hub: ${product.toHubId}` : 'Destination Hub');

  // Authoritative Updated Fleet Vehicles + Strict Product-Specific Transfers Capacity Pricing Tiers
  const eligibleResult = useMemo(() => {
    if (!product) {
      return {
        category: 'Transfers' as const,
        eligibleVehicles: [],
        pricedVehicles: [],
        unpricedVehicles: [],
        orphanVehicleWarnings: [],
        inactiveVehicleWarnings: []
      };
    }
    return getEligibleFleetForConfigurator(product, 'Transfers');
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

  // Per-vehicle unit selling price map (Transfers category ONLY)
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
          fleetCategory: 'Transfers',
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
      totalLuggage: checkedLuggageCount,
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
            fleetCategory: 'Transfers',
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
            error: err?.message || 'Unable to price candidate fleet combination.'
          };
        }
      }
    });
  }, [
    totalPax,
    eligibleResult,
    checkedLuggageCount,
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
      // Preserve deliberate manual override while refreshing capacities/tiers from live Updated Fleet Vehicles
      setAllocations(prev => {
        if (prev.length === 0) return prev;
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

  // Authoritative Product Upsells (Layer 2)
  const availableUpsells = useMemo(() => getActiveUpsellsForProduct(product), [product]);

  const toggleAddon = (addonId: string) => {
    setSelectedAddons(prev =>
      prev.includes(addonId) ? prev.filter(id => id !== addonId) : [...prev, addonId]
    );
  };

  // Centralized Multi-Vehicle Pricing Calculation via Central Pricing Engine (Transfers ONLY)
  const pricing = useMemo(() => {
    if (!product) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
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
        fleetCategory: 'Transfers',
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
      const finalPrice = calc.finalTotalSellingPrice || 0;
      const baseSelling = Math.max(0, finalPrice - addonsCost);

      return {
        grossSellingPrice: finalPrice,
        finalPrice,
        baseSelling,
        addonsCost,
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
        currency,
        fleetPricingBreakdown: [] as FleetVehiclePricingLine[],
        calcResult: undefined as any,
        pricingError: err?.message || 'Unable to calculate transfer fleet price.'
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
        totalLuggage: checkedLuggageCount,
        fxError: pricing.pricingError || undefined
      }),
    [allocations, totalPax, eligibleResult.eligibleVehicles, checkedLuggageCount, pricing.pricingError]
  );

  if (!isOpen || !product) return null;

  const isSubmitDisabled = !validation.isValid || Boolean(pricing.pricingError);

  const handleSave = () => {
    if (isSubmitDisabled) return;

    const configIdentity = generateConfigurationIdentity(
      'Transfers',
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
      configuratorType: 'TRANSFER',
      productCategoryId: 'Transfers',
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
      fromHub: originHubName,
      toHub: destinationHubName,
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
      maxLuggage: fleetSnapshot.totalLuggageCapacity,
      luggageCapacity: `${fleetSnapshot.totalLuggageCapacity} Suitcases`,
      fleetAllocations: fleetSnapshot.selectedVehicles,
      fleetSnapshot,
      allocationMode,
      travelDate,
      pickupTime,
      flightNumber,
      pickupAddress: pickupAddress || originHubName,
      dropoffAddress: dropoffAddress || destinationHubName,
      adults,
      children,
      infants,
      checkedLuggageCount,
      handLuggageCount,
      selectedAddons,
      selectedUpsellSnapshots,
      specialInstructions,
      pricingSummary: pricing
    };

    const notesSummary = `${originHubName} ➔ ${destinationHubName} (${fleetLabel} • ${fleetSnapshot.totalVehicles} ${fleetSnapshot.totalVehicles === 1 ? 'Vehicle' : 'Vehicles'} / ${fleetSnapshot.totalFleetCapacity} Usable Seats) ${flightNumber ? `| Flight: ${flightNumber}` : ''}. ${specialInstructions}`.trim();

    const commonPayload = {
      adults,
      children,
      infants,
      travelDate,
      serviceTime: pickupTime,
      notes: notesSummary,
      selectedAddonIds: selectedAddons,
      selectedUpsellIds: selectedAddons,
      selectedUpsellSnapshots: selectedUpsellSnapshots as any,
      configuration_id: configIdentity.configuration_id,
      configuration_snapshot: configurationPayload,
      pricing_snapshot: pricing,
      currency_snapshot: pricing.currency,
      category: 'Transfers',
      service_type: 'TRANSFER_CONFIGURATOR',
      vehicleId: primaryVehicleId,
      vehicleNameSnapshot: fleetLabel,
      vehicleTypeSnapshot: vehicleTypeSummary,
      vehicleCapacitySnapshot: fleetSnapshot.totalFleetCapacity,
      fleetAllocations: fleetSnapshot.selectedVehicles,
      fleetSnapshot,
      metadata: {
        configuration_payload: configurationPayload,
        configurator_type: 'TRANSFER_CONFIGURATOR',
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
            <div className="w-10 h-10 rounded-2xl bg-[#00C6A6]/20 border border-[#00C6A6]/30 flex items-center justify-center text-[#00C6A6] shrink-0">
              <Car className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center space-x-2">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#00C6A6] text-slate-950">
                  Transfer Configurator
                </span>
                <span className="text-xs text-slate-400 font-medium truncate">
                  {product.destinationName || product.country || 'Japan'}
                </span>
              </div>
              <h2 className="text-base sm:text-lg font-bold text-white truncate mt-0.5">
                {getInventoryDisplayName(product)}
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

        {/* MODAL BODY (SCROLLABLE) */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5">
          {/* LAYER 1: ROUTE & DYNAMIC MULTI-VEHICLE FLEET SELECTION */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                1. Transfer Route & Fleet Allocation
              </span>
              <span className="text-[10px] text-[#00C6A6] bg-slate-900 px-2 py-0.5 rounded-md border border-slate-800 font-bold uppercase">
                Authoritative Master Inventory
              </span>
            </div>

            {/* Hub-to-Hub Route Banner (Read-Only) */}
            <div className="bg-white p-3 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center space-x-2 min-w-0">
                <MapPin className="w-4 h-4 text-[#00C6A6] shrink-0" />
                <div className="text-xs font-bold text-slate-800 truncate">
                  <span className="text-slate-500 font-normal">From: </span>
                  {originHubName}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-300 hidden sm:block shrink-0" />
              <div className="flex items-center space-x-2 min-w-0">
                <MapPin className="w-4 h-4 text-cyan-600 shrink-0" />
                <div className="text-xs font-bold text-slate-800 truncate">
                  <span className="text-slate-500 font-normal">To: </span>
                  {destinationHubName}
                </div>
              </div>
            </div>

            {/* Multi-Vehicle Fleet Allocator */}
            <MultiVehicleFleetSelector
              accentTheme="teal"
              category="Transfers"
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
          </div>

          {/* LAYER 2: TRAVEL & TRANSACTION DETAILS */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-4">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              2. Travel & Transaction Details
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-[#00C6A6]" />
                  <span>Transfer Date *</span>
                </label>
                <input
                  type="date"
                  value={travelDate}
                  onChange={e => setTravelDate(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-900"
                  required
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#00C6A6]" />
                  <span>Pickup Time *</span>
                </label>
                <input
                  type="time"
                  value={pickupTime}
                  onChange={e => setPickupTime(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-900"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1 flex items-center gap-1">
                  <Plane className="w-3.5 h-3.5 text-slate-400" />
                  <span>Flight / Train Number (Optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. NH 007 or Shinkansen Nozomi 42"
                  value={flightNumber}
                  onChange={e => setFlightNumber(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  <span>Specific Drop-off Location</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. Palace Hotel Tokyo Lobby"
                  value={dropoffAddress}
                  onChange={e => setDropoffAddress(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900"
                />
              </div>
            </div>

            {/* Passenger & Luggage Counts */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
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
                  Checked Luggage
                </label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setCheckedLuggageCount(Math.max(0, checkedLuggageCount - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">
                    {checkedLuggageCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCheckedLuggageCount(checkedLuggageCount + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Hand Luggage
                </label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setHandLuggageCount(Math.max(0, handLuggageCount - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">
                    {handLuggageCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setHandLuggageCount(handLuggageCount + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* LAYER 3: OPTIONAL EXPERIENCE UPGRADES / UPSELLS */}
          {availableUpsells.length > 0 && (
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#00C6A6]" />
                  <span>3. Optional Experience Upgrades</span>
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
                          ? 'bg-[#00C6A6]/10 border-[#00C6A6] text-slate-900 shadow-xs'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${
                          isSelected
                            ? 'bg-[#00C6A6] border-[#00C6A6] text-slate-950'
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

          {/* SPECIAL INSTRUCTIONS */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 block">
              Special Handling & Notes
            </label>
            <input
              type="text"
              placeholder="e.g. VIP guest, requires English speaking driver greeting with name sign"
              value={specialInstructions}
              onChange={e => setSpecialInstructions(e.target.value)}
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

        {/* MODAL FOOTER (STICKY PRICE SUMMARY & ACTIONS) */}
        <div className="bg-slate-900 text-white p-4 sm:p-5 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div>
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-semibold">
              Final Fleet Price ({validation.totalVehicles}{' '}
              {validation.totalVehicles === 1 ? 'Vehicle' : 'Vehicles'})
            </span>
            <div className="text-xl sm:text-2xl font-black text-[#00C6A6]">
              {formatCurrency(pricing.grossSellingPrice, pricing.currency)}
            </div>
            <span className="text-[10px] text-slate-400 block">
              {formatFleetSummaryLabel(allocations)}
              {selectedAddons.length > 0
                ? ` • +${selectedAddons.length} upgrade${selectedAddons.length > 1 ? 's' : ''}`
                : ''}
            </span>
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
                  : 'bg-[#00C6A6] text-slate-950 hover:bg-[#008972] cursor-pointer'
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
