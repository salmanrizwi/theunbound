import React, { useState, useMemo } from 'react';
import { Product, QuoteItem, CurrencyCode, VehicleMaster } from '../../types';
import { useQuotation } from '../../context/QuotationContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency, calculateProductPrice, calculateProductPriceForAgent } from '../../services/pricingEngine';
import { currencyEngine } from '../../services/currencyEngine';
import { generateConfigurationIdentity, getActiveUpsellsForProduct, createUpsellSnapshot } from '../../services/configuratorRegistry';
import { getInventoryDisplayName } from '../../utils/inventoryDisplayHelpers';
import { operationalMasterInventory } from '../../services/operationalMasterInventoryService';
import { operationalAssetEligibility } from '../../services/operationalAssetEligibilityService';
import { 
  X, 
  Car, 
  Calendar, 
  Clock, 
  Users, 
  MapPin, 
  Plane, 
  Briefcase, 
  ShieldCheck, 
  Check, 
  Plus, 
  Minus, 
  AlertTriangle,
  ArrowRight,
  Sparkles,
  Info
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
 * Database-Driven Ground Transfer Configuration Engine
 * ============================================================================
 * 
 * Rules:
 * - Route is defined by Product Management (from_hub_id ➔ to_hub_id) and is READ-ONLY.
 * - Vehicle & Capacity are loaded from authoritative Product configuration (snapshots).
 * - Agent configures transaction details: Date, Time, Pax, Luggage, and Product Upsells.
 * - Central Pricing Engine calculates final Agent selling price. Zero internal cost leakage.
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

  const product: Product = itemOrProduct?.product || itemOrProduct;
  const isEditing = Boolean(existingQuoteItemId);

  const existingConfig = (itemOrProduct as any)?.configuration_payload ||
    (itemOrProduct as any)?.metadata?.configuration_payload || {};

  // Form State (Layer 3: Transaction-Level Context)
  const [travelDate, setTravelDate] = useState<string>(
    existingConfig.travelDate || initialTravelDate || (itemOrProduct as QuoteItem)?.travelDate || new Date().toISOString().split('T')[0]
  );
  const [pickupTime, setPickupTime] = useState<string>(
    existingConfig.pickupTime || existingConfig.transferTime || initialServiceTime || (itemOrProduct as QuoteItem)?.serviceTime || '10:00 AM'
  );
  const [flightNumber, setFlightNumber] = useState<string>(
    existingConfig.flightNumber || ''
  );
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

  // Authoritative Product Information (Layer 1)
  const originHubName = product?.fromHubName || (product?.fromHubId ? `Hub: ${product.fromHubId}` : `${product?.city || product?.destinationName || 'Origin Hub'}`);
  const destinationHubName = product?.toHubName || (product?.toHubId ? `Hub: ${product.toHubId}` : 'Destination Hub');
  
  // Step 3 pricing tiers is single authoritative configuration
  const step3Tiers = useMemo(() => {
    return (product?.tieredPricing || []).filter(t => t.status !== 'INACTIVE');
  }, [product]);

  // Extract unique active Master Vehicles from Step 3 pricing tiers & central Master Inventory
  const availableVehicles = useMemo(() => {
    // 1. Get eligible active vehicles from central Master Inventory
    const eligibleMasterVehicles = operationalAssetEligibility.getEligibleVehiclesForTransfer(product, adults + children);

    // 2. Identify referenced vehicle IDs in product's Step 3 tiers
    const tierVehicleIds = new Set<string>();
    for (const t of step3Tiers) {
      if (t.fleetId) tierVehicleIds.add(t.fleetId);
      if (t.vehicleId) tierVehicleIds.add(t.vehicleId);
    }

    if (tierVehicleIds.size > 0) {
      const matched = eligibleMasterVehicles.filter(v => tierVehicleIds.has(v.id));
      if (matched.length > 0) {
        return matched.map(v => ({
          id: v.id,
          name: v.name,
          model: v.model,
          type: v.classification || v.type,
          maxCapacity: v.seatingCapacity,
          luggageCapacity: v.luggageCapacity || 4,
          supplierId: v.supplierId,
          supplierName: v.supplierName,
          masterRecord: v
        }));
      }
    }

    // If product specifies vehicleId directly
    if (product?.vehicleId) {
      const found = operationalMasterInventory.getVehicleById(product.vehicleId);
      if (found && found.status === 'ACTIVE') {
        return [{
          id: found.id,
          name: found.name,
          model: found.model,
          type: found.classification || found.type,
          maxCapacity: found.seatingCapacity,
          luggageCapacity: found.luggageCapacity || 4,
          supplierId: found.supplierId,
          supplierName: found.supplierName,
          masterRecord: found
        }];
      }
    }

    // Fall back to all active master vehicles for this destination / fleet
    return eligibleMasterVehicles.map(v => ({
      id: v.id,
      name: v.name,
      model: v.model,
      type: v.classification || v.type,
      maxCapacity: v.seatingCapacity,
      luggageCapacity: v.luggageCapacity || 4,
      supplierId: v.supplierId,
      supplierName: v.supplierName,
      masterRecord: v
    }));
  }, [step3Tiers, product, adults, children]);

  // State for selected vehicle
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(() => {
    if (existingConfig.vehicleId) return existingConfig.vehicleId;
    if (existingConfig.assetId) return existingConfig.assetId;
    return availableVehicles[0]?.id || '';
  });

  const selectedVehicle = useMemo(() => {
    return availableVehicles.find(v => v.id === selectedVehicleId) || availableVehicles[0];
  }, [availableVehicles, selectedVehicleId]);

  const vehicleName = selectedVehicle?.name || 'Selected Vehicle';
  const vehicleType = selectedVehicle?.type || product?.vehicleTypeSnapshot || 'Executive MPV';
  
  const totalPax = adults + children;

  // Match exact step 3 pricing tier
  const matchedTier = useMemo(() => {
    return step3Tiers.find(t => {
      const vId = t.fleetId || t.vehicleId;
      const idMatches = !vId || vId === selectedVehicleId || (selectedVehicle && vId === selectedVehicle.id);
      return idMatches &&
             totalPax >= t.minPax &&
             totalPax <= t.maxPax;
    });
  }, [step3Tiers, selectedVehicleId, selectedVehicle, totalPax]);

  // Capacity validation
  const hasMatchedTier = step3Tiers.length === 0 || Boolean(matchedTier);
  const masterCapacity = matchedTier ? (matchedTier.maxPax || matchedTier.maxPassengers || selectedVehicle?.maxCapacity || 5) : (selectedVehicle?.maxCapacity || 5);
  const isCapacityExceeded = !hasMatchedTier || totalPax > masterCapacity;
  const maxLuggage = Number(selectedVehicle?.luggageCapacity) || Number(product?.vehicleConfig?.maxLuggage) || 4;
  const isLuggageExceeded = checkedLuggageCount > maxLuggage;

  // Authoritative Product Upsells (Layer 2)
  const availableUpsells = useMemo(() => {
    return getActiveUpsellsForProduct(product);
  }, [product]);

  const toggleAddon = (addonId: string) => {
    setSelectedAddons(prev => 
      prev.includes(addonId) ? prev.filter(id => id !== addonId) : [...prev, addonId]
    );
  };

  // Centralized Authoritative Pricing Calculation via Central Pricing Engine
  const pricingFn = user?.role === 'B2B_AGENT' ? calculateProductPriceForAgent : calculateProductPrice;

  const pricing = useMemo(() => {
    if (!product) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
        currency,
        matchedTier: undefined,
        pricingError: 'Product record unavailable.' as string | null
      };
    }

    if (step3Tiers.length > 0 && !matchedTier) {
      return {
        grossSellingPrice: 0,
        finalPrice: 0,
        baseSelling: 0,
        addonsCost: 0,
        currency,
        matchedTier: undefined,
        pricingError: `No pricing configured for ${vehicleName} for ${totalPax} passengers.`
      };
    }

    try {
      const agencyOverrideParams = {
        ...(agencyPricingOverride?.companyId ? { companyId: agencyPricingOverride.companyId } : {}),
        ...(agencyPricingOverride?.agencyName ? { agencyName: agencyPricingOverride.agencyName } : {}),
        ...(agencyPricingOverride?.productLevelMarginEnabled !== undefined ? { productLevelMarginEnabled: agencyPricingOverride.productLevelMarginEnabled } : {}),
        ...(agencyPricingOverride?.agentLevelMarginPercent !== undefined ? { customAgentMarginPercent: agencyPricingOverride.agentLevelMarginPercent } : {})
      };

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
        vehicleId: selectedVehicle?.id || selectedVehicleId,
        ...agencyOverrideParams
      } as any);

      if ((calc as any)?.fxDetails?.isValid === false) {
        return {
          grossSellingPrice: 0,
          finalPrice: 0,
          baseSelling: 0,
          addonsCost: 0,
          currency,
          matchedTier,
          pricingError: (calc as any).fxDetails.validationError || `FX conversion rate unavailable for ${product.currency || 'USD'} → ${currency}.`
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
        currency: calc.currency,
        matchedTier,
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
        matchedTier,
        pricingError: err?.message || 'Unable to calculate transfer price.'
      };
    }
  }, [product, pricingFn, step3Tiers.length, matchedTier, vehicleName, totalPax, adults, children, infants, travelDate, selectedAddons, selectedVehicle?.id, selectedVehicleId, currency, user, agencyPricingOverride]);

  if (!isOpen || !product) return null;

  const handleSave = () => {
    if (isCapacityExceeded || pricing.pricingError) return;

    const configIdentity = generateConfigurationIdentity(
      'Transfers',
      product.id,
      existingConfig.configuration_id
    );

    const selectedUpsellSnapshots = selectedAddons.map(id => {
      const found = availableUpsells.find(u => u.id === id);
      if (!found) return null;
      return createUpsellSnapshot(found, adults + children);
    }).filter(Boolean);

    const configurationPayload = {
      ...configIdentity,
      fromHub: originHubName,
      toHub: destinationHubName,
      assetType: 'VEHICLE',
      assetId: selectedVehicle?.id || selectedVehicleId,
      assetName: selectedVehicle?.name || vehicleName,
      assetModel: selectedVehicle?.model || vehicleName,
      assetClassification: vehicleType,
      supplierId: selectedVehicle?.supplierId || product.supplierId,
      supplierName: selectedVehicle?.supplierName || product.supplierName,
      vehicleId: selectedVehicle?.id || selectedVehicleId,
      vehicleName: selectedVehicle?.name || vehicleName,
      vehicleType,
      masterCapacity,
      maxLuggage,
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
      pricingSummary: pricing,
      matchedTierId: matchedTier?.id || null
    };

    const activeVehicleId = selectedVehicle?.id || selectedVehicleId;
    const activeVehicleName = selectedVehicle?.name || vehicleName;

    if (isEditing && existingQuoteItemId) {
      updateQuoteItem(existingQuoteItemId, product, {
        adults,
        children,
        infants,
        travelDate,
        serviceTime: pickupTime,
        notes: `${originHubName} ➔ ${destinationHubName} (${activeVehicleName}) ${flightNumber ? `| Flight: ${flightNumber}` : ''}. ${specialInstructions}`,
        selectedAddonIds: selectedAddons,
        selectedUpsellIds: selectedAddons,
        selectedUpsellSnapshots: selectedUpsellSnapshots as any,
        configuration_id: configIdentity.configuration_id,
        configuration_snapshot: configurationPayload,
        pricing_snapshot: pricing,
        currency_snapshot: pricing.currency,
        category: 'Transfers',
        service_type: 'TRANSFER_CONFIGURATOR',
        vehicleId: activeVehicleId,
        vehicleNameSnapshot: activeVehicleName,
        vehicleTypeSnapshot: vehicleType,
        vehicleCapacitySnapshot: masterCapacity,
        metadata: {
          configuration_payload: configurationPayload,
          configurator_type: 'TRANSFER_CONFIGURATOR',
          vehicleId: activeVehicleId,
          vehicleName: activeVehicleName
        }
      });
    } else {
      addProductToQuote(product, {
        adults,
        children,
        infants,
        travelDate,
        serviceTime: pickupTime,
        notes: `${originHubName} ➔ ${destinationHubName} (${activeVehicleName}) ${flightNumber ? `| Flight: ${flightNumber}` : ''}. ${specialInstructions}`,
        selectedAddonIds: selectedAddons,
        selectedUpsellIds: selectedAddons,
        selectedUpsellSnapshots: selectedUpsellSnapshots as any,
        openDrawer: portalOrigin !== 'B2B_QUOTE_BUILDER' && portalOrigin !== 'ADMIN_CMS',
        configuration_id: configIdentity.configuration_id,
        configuration_snapshot: configurationPayload,
        pricing_snapshot: pricing,
        currency_snapshot: pricing.currency,
        category: 'Transfers',
        service_type: 'TRANSFER_CONFIGURATOR',
        vehicleId: activeVehicleId,
        vehicleNameSnapshot: activeVehicleName,
        vehicleTypeSnapshot: vehicleType,
        vehicleCapacitySnapshot: masterCapacity,
        metadata: {
          configuration_payload: configurationPayload,
          configurator_type: 'TRANSFER_CONFIGURATOR',
          vehicleId: activeVehicleId,
          vehicleName: activeVehicleName
        }
      });
    }

    if (onSuccess) {
      onSuccess({ product, configurationPayload, pricing });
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
          
          {/* LAYER 1: PRODUCT INFORMATION & VEHICLE SELECTION */}
          <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                1. Product Route & Vehicle Selection
              </span>
              <span className="text-[10px] text-[#00C6A6] bg-slate-900 px-2 py-0.5 rounded-md border border-slate-800 font-bold uppercase">
                Step 3 Dynamic Pricing Assets
              </span>
            </div>

            {/* Hub-to-Hub Route Banner (Read-Only) */}
            <div className="bg-white p-3 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center space-x-2 min-w-0">
                <MapPin className="w-4 h-4 text-[#00C6A6] shrink-0" />
                <div className="text-xs font-bold text-slate-800 truncate">
                  <span className="text-slate-500 font-normal">From: </span>{originHubName}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-300 hidden sm:block shrink-0" />
              <div className="flex items-center space-x-2 min-w-0">
                <MapPin className="w-4 h-4 text-cyan-600 shrink-0" />
                <div className="text-xs font-bold text-slate-800 truncate">
                  <span className="text-slate-500 font-normal">To: </span>{destinationHubName}
                </div>
              </div>
            </div>

            {/* Dynamic Vehicle Selection Dropdown */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Select Fleet Vehicle *
                </label>
                <select
                  value={selectedVehicleId}
                  onChange={e => setSelectedVehicleId(e.target.value)}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-[#00C6A6] focus:outline-none focus:border-[#00C6A6]"
                >
                  {availableVehicles.map(v => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Capacity Range</span>
                  <span className="text-[#00C6A6] font-bold block mt-0.5">
                    {matchedTier ? `${matchedTier.minPax}–${matchedTier.maxPax} Pax` : `${selectedVehicle?.maxCapacity || masterCapacity} Pax`}
                  </span>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Max Luggage</span>
                  <span className="text-slate-700 font-semibold block mt-0.5">{maxLuggage} Large Bags</span>
                </div>
              </div>
            </div>
          </div>

          {/* LAYER 3: TRAVEL / BOOKING DETAILS */}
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
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">Adults (12+)</label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAdults(Math.max(1, adults - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">{adults}</span>
                  <button
                    type="button"
                    onClick={() => setAdults(adults + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">Children (2–11)</label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setChildren(Math.max(0, children - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">{children}</span>
                  <button
                    type="button"
                    onClick={() => setChildren(children + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">Checked Luggage</label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setCheckedLuggageCount(Math.max(0, checkedLuggageCount - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">{checkedLuggageCount}</span>
                  <button
                    type="button"
                    onClick={() => setCheckedLuggageCount(checkedLuggageCount + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">Hand Luggage</label>
                <div className="flex items-center space-x-1.5 bg-white p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setHandLuggageCount(Math.max(0, handLuggageCount - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="flex-1 text-center font-bold text-xs text-slate-900">{handLuggageCount}</span>
                  <button
                    type="button"
                    onClick={() => setHandLuggageCount(handLuggageCount + 1)}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Capacity Warning Banner */}
            {isCapacityExceeded && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-start space-x-2.5 text-xs text-rose-800 animate-in fade-in">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold block">Vehicle Capacity Mismatch</span>
                  <span>
                    {!hasMatchedTier 
                      ? `No pricing configured for ${vehicleName} for ${totalPax} passengers.`
                      : `The total passenger count (${totalPax} Pax) exceeds the maximum capacity (${masterCapacity} Seats) for ${vehicleName}. Please adjust passengers or select an appropriate Transfer Product.`
                    }
                  </span>
                </div>
              </div>
            )}

            {isLuggageExceeded && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 flex items-center space-x-2 text-xs text-amber-800">
                <Info className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Checked luggage count ({checkedLuggageCount}) exceeds vehicle standard boot limit ({maxLuggage} bags).
                </span>
              </div>
            )}
          </div>

          {/* LAYER 2: OPTIONAL EXPERIENCE UPGRADES / UPSELLS */}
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
                      <div className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${
                        isSelected ? 'bg-[#00C6A6] border-[#00C6A6] text-slate-950' : 'border-slate-300 bg-white'
                      }`}>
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
                              return <span className="text-rose-600 font-semibold">FX Unavailable</span>;
                            }
                            return `+${formatCurrency(upMeta.convertedAmount, currency)} ${upsell.priceType === 'PER_BOOKING' ? '(Total)' : '/ person'}`;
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

          {pricing.pricingError && !isCapacityExceeded && (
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
              Final Price
            </span>
            <div className="text-xl sm:text-2xl font-black text-[#00C6A6]">
              {formatCurrency(pricing.grossSellingPrice, currency)}
            </div>
            {selectedAddons.length > 0 && (
              <span className="text-[10px] text-slate-400">
                Includes {selectedAddons.length} selected upgrade{selectedAddons.length > 1 ? 's' : ''}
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
              disabled={isCapacityExceeded || Boolean(pricing.pricingError)}
              className={`px-6 py-2.5 rounded-xl text-xs font-black shadow-lg transition-all cursor-pointer flex items-center space-x-1.5 ${
                isCapacityExceeded || Boolean(pricing.pricingError)
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700'
                  : 'bg-[#00C6A6] text-slate-950 hover:bg-[#008972]'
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
