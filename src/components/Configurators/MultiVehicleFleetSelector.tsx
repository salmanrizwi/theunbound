import React, { useState, useMemo } from 'react';
import {
  CurrencyCode,
  FleetConfiguratorCategory,
  FleetVehicleAllocationItem,
  FleetVehiclePricingLine
} from '../../types';
import {
  EligibleFleetResolutionResult,
  EligibleFleetVehicleOption,
  FleetCombinationCandidate,
  FleetRecommendationResult,
  FleetValidationResult
} from '../../services/fleetAllocationEngine';
import { formatCurrency } from '../../services/pricingEngine';
import {
  AlertCircle,
  AlertTriangle,
  Briefcase,
  Car,
  Check,
  CheckCircle2,
  Info,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users
} from 'lucide-react';

export interface MultiVehicleFleetSelectorProps {
  accentTheme: 'teal' | 'amber';
  category: FleetConfiguratorCategory;
  totalPassengers: number;
  eligibleResult: EligibleFleetResolutionResult;
  allocations: FleetVehicleAllocationItem[];
  allocationMode: 'AUTO_RECOMMENDED' | 'MANUAL_OVERRIDE';
  recommendation: FleetRecommendationResult;
  validation: FleetValidationResult;
  pricingBreakdown?: FleetVehiclePricingLine[];
  unitPriceByVehicleId: Record<string, number | undefined>;
  currency: CurrencyCode;
  onSelectCombination: (
    candidate: FleetCombinationCandidate,
    mode: 'AUTO_RECOMMENDED' | 'MANUAL_OVERRIDE'
  ) => void;
  onAddVehicle: (option: EligibleFleetVehicleOption) => void;
  onUpdateQuantity: (vehicleId: string, nextQuantity: number) => void;
  onRemoveVehicle: (vehicleId: string) => void;
  onUpdateAssignedPassengers: (vehicleId: string, nextAssigned: number) => void;
  onAutoDistributePassengers: () => void;
  onResetToRecommended: () => void;
}

export const MultiVehicleFleetSelector: React.FC<MultiVehicleFleetSelectorProps> = ({
  accentTheme,
  category,
  totalPassengers,
  eligibleResult,
  allocations,
  allocationMode,
  recommendation,
  validation,
  pricingBreakdown,
  unitPriceByVehicleId,
  currency,
  onSelectCombination,
  onAddVehicle,
  onUpdateQuantity,
  onRemoveVehicle,
  onUpdateAssignedPassengers,
  onAutoDistributePassengers,
  onResetToRecommended
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showPicker, setShowPicker] = useState(false);

  const isTeal = accentTheme === 'teal';
  const accentText = isTeal ? 'text-[#00C6A6]' : 'text-amber-600';
  const accentBadgeBg = isTeal
    ? 'bg-slate-900 text-[#00C6A6] border-slate-800'
    : 'bg-amber-50 text-amber-700 border-amber-200';
  const accentBtnPrimary = isTeal
    ? 'bg-[#00C6A6] text-slate-950 hover:bg-[#00a88c]'
    : 'bg-amber-400 text-slate-950 hover:bg-amber-300';
  const accentBorderActive = isTeal
    ? 'border-[#00C6A6] bg-[#00C6A6]/5'
    : 'border-amber-400 bg-amber-50/70';

  const breakdownByVehicleId = useMemo(() => {
    const map = new Map<string, FleetVehiclePricingLine>();
    (pricingBreakdown || []).forEach(line => map.set(line.vehicleId, line));
    return map;
  }, [pricingBreakdown]);

  const selectedQtyByVehicleId = useMemo(() => {
    const map = new Map<string, number>();
    allocations.forEach(a => map.set(a.vehicleId, a.quantity));
    return map;
  }, [allocations]);

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return eligibleResult.eligibleVehicles;
    return eligibleResult.eligibleVehicles.filter(opt => {
      const hay = [
        opt.vehicle.name,
        opt.vehicle.model,
        opt.vehicle.type,
        opt.vehicle.classification,
        opt.vehicle.destinationName,
        opt.vehicle.hubName
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [eligibleResult.eligibleVehicles, searchQuery]);

  const currentComboKey = useMemo(() => {
    return [...allocations]
      .filter(a => a.quantity > 0)
      .sort((a, b) => a.vehicleId.localeCompare(b.vehicleId))
      .map(a => `${a.vehicleId}:${a.quantity}`)
      .join('|');
  }, [allocations]);

  const isUsingRecommended =
    Boolean(recommendation.recommended) &&
    currentComboKey === recommendation.recommended?.id;

  return (
    <div className="space-y-3.5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Car className={`w-3.5 h-3.5 ${isTeal ? 'text-[#00C6A6]' : 'text-amber-500'}`} />
          <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
            Dynamic Multi-Vehicle Fleet Allocation
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`text-[10px] px-2 py-0.5 rounded-md border font-bold uppercase ${accentBadgeBg}`}>
            {category} Pricing • Master Fleet
          </span>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="bg-white p-2.5 rounded-xl border border-slate-200">
          <span className="text-[10px] text-slate-400 block uppercase font-bold">Passengers</span>
          <span className="text-slate-900 font-black block mt-0.5 flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-slate-400" />
            <span>{totalPassengers} Pax</span>
          </span>
        </div>
        <div className="bg-white p-2.5 rounded-xl border border-slate-200">
          <span className="text-[10px] text-slate-400 block uppercase font-bold">Vehicles</span>
          <span className={`font-black block mt-0.5 ${accentText}`}>
            {validation.totalVehicles} {validation.totalVehicles === 1 ? 'Vehicle' : 'Vehicles'}
          </span>
        </div>
        <div
          className={`p-2.5 rounded-xl border ${
            validation.shortagePax > 0
              ? 'bg-rose-50 border-rose-300'
              : 'bg-white border-slate-200'
          }`}
        >
          <span className="text-[10px] text-slate-400 block uppercase font-bold">Usable Capacity</span>
          <span
            className={`font-black block mt-0.5 ${
              validation.shortagePax > 0 ? 'text-rose-600' : 'text-emerald-700'
            }`}
          >
            {validation.totalFleetCapacity} Seats
          </span>
        </div>
        <div className="bg-white p-2.5 rounded-xl border border-slate-200">
          <span className="text-[10px] text-slate-400 block uppercase font-bold">Luggage Cap</span>
          <span className="text-slate-700 font-bold block mt-0.5 flex items-center gap-1">
            <Briefcase className="w-3 h-3 text-slate-400" />
            <span>{validation.totalLuggageCapacity} Bags</span>
          </span>
        </div>
      </div>

      {/* Recommended Combination Banner OR Explicit Pricing Unavailable Diagnostic */}
      {recommendation.recommended ? (
        <div className={`rounded-xl border p-3 space-y-2 ${accentBorderActive}`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Sparkles className={`w-3.5 h-3.5 shrink-0 ${isTeal ? 'text-[#00C6A6]' : 'text-amber-500'}`} />
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-700">
                  Recommended Best Fit ({totalPassengers} Pax)
                </span>
                {isUsingRecommended && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">
                    {allocationMode === 'AUTO_RECOMMENDED' ? 'Auto-Selected' : 'Active'}
                  </span>
                )}
              </div>
              <div className="text-xs font-bold text-slate-900 mt-0.5">
                {recommendation.recommended.label}
              </div>
              <div className="text-[11px] text-slate-500">
                {recommendation.recommended.totalVehicles}{' '}
                {recommendation.recommended.totalVehicles === 1 ? 'vehicle' : 'vehicles'} •{' '}
                {recommendation.recommended.totalCapacity} usable seats •{' '}
                {recommendation.recommended.totalLuggageCapacity} suitcases
                {typeof recommendation.recommended.totalSellingPrice === 'number' &&
                  recommendation.recommended.currency && (
                    <span className="font-bold text-slate-800">
                      {' '}
                      • {formatCurrency(recommendation.recommended.totalSellingPrice, recommendation.recommended.currency)}
                    </span>
                  )}
              </div>
            </div>

            {!isUsingRecommended && (
              <button
                type="button"
                onClick={onResetToRecommended}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer transition-colors ${accentBtnPrimary}`}
              >
                Apply Recommended
              </button>
            )}
          </div>

          {/* Alternative Valid Fleet Combinations */}
          {recommendation.alternatives.length > 0 && (
            <div className="pt-2 border-t border-slate-200/70">
              <span className="text-[10px] font-bold uppercase text-slate-500 block mb-1.5">
                Alternative Valid Combinations
              </span>
              <div className="flex flex-wrap gap-1.5">
                {recommendation.alternatives.map(alt => {
                  const isActiveAlt = currentComboKey === alt.id;
                  return (
                    <button
                      key={alt.id}
                      type="button"
                      onClick={() => onSelectCombination(alt, 'MANUAL_OVERRIDE')}
                      className={`text-[11px] px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer ${
                        isActiveAlt
                          ? `${accentBtnPrimary} border-transparent font-bold`
                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-400'
                      }`}
                    >
                      <span className="font-semibold">{alt.label}</span>
                      <span className={`ml-1.5 text-[10px] ${isActiveAlt ? 'text-slate-900/80' : 'text-slate-500'}`}>
                        ({alt.totalCapacity} seats
                        {typeof alt.totalSellingPrice === 'number' && alt.currency
                          ? ` • ${formatCurrency(alt.totalSellingPrice, alt.currency)}`
                          : ''}
                        )
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 space-y-1.5 text-xs text-rose-900">
          <div className="flex items-center gap-1.5 font-bold text-rose-800">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Pricing Unavailable — Product-Specific Capacity Pricing Required</span>
          </div>
          {recommendation.unavailableReasons.length > 0 ? (
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-rose-800">
              {recommendation.unavailableReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-rose-800">
              No active eligible Fleet Vehicle has a configured {category} Product-Specific Capacity Pricing Tier on this product for {totalPassengers} passengers. Please ask Admin to configure pricing tiers in Product Management.
            </p>
          )}
        </div>
      )}

      {/* Selected Fleet Vehicles List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-slate-700">
            Selected Fleet ({allocations.length}{' '}
            {allocations.length === 1 ? 'Vehicle Type' : 'Vehicle Types'})
          </span>
          <div className="flex items-center gap-2">
            {allocations.length > 1 && (
              <button
                type="button"
                onClick={onAutoDistributePassengers}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Auto-Distribute Pax</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowPicker(p => !p)}
              className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border inline-flex items-center gap-1 cursor-pointer transition-colors ${
                showPicker
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-800 border-slate-300 hover:border-slate-500'
              }`}
            >
              <Plus className="w-3 h-3" />
              <span>{showPicker ? 'Hide Fleet Picker' : 'Add / Mix Vehicle'}</span>
            </button>
          </div>
        </div>

        {allocations.length === 0 ? (
          <div className="bg-white rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
            No vehicles selected. Click <strong>Add / Mix Vehicle</strong> to select from Authoritative Master Inventory.
          </div>
        ) : (
          <div className="space-y-2">
            {allocations.map(alloc => {
              const lineCap = alloc.quantity * alloc.usablePassengerCapacity;
              const linePricing = breakdownByVehicleId.get(alloc.vehicleId);
              const unitSell = linePricing?.unitSellingPrice ?? unitPriceByVehicleId[alloc.vehicleId];
              const lineSell =
                linePricing?.lineSellingPrice ??
                (typeof unitSell === 'number' ? unitSell * alloc.quantity : undefined);
              const isOverAssigned = alloc.assignedPassengers > lineCap;

              return (
                <div
                  key={alloc.vehicleId}
                  className={`bg-white rounded-xl border p-3 space-y-2.5 ${
                    isOverAssigned ? 'border-rose-300 bg-rose-50/30' : 'border-slate-200'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900">
                          {alloc.vehicleNameSnapshot}
                        </span>
                        {alloc.vehicleTypeSnapshot && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold border border-slate-200">
                            {alloc.vehicleTypeSnapshot}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>
                          Usable: <strong className="text-slate-700">{alloc.usablePassengerCapacity} Pax/veh</strong>{' '}
                          <span className="text-slate-400">
                            ({alloc.advertisedSeatingCapacity}-Seater excl. driver)
                          </span>
                        </span>
                        <span>•</span>
                        <span>{alloc.luggageCapacity} Bags/veh</span>
                        {typeof unitSell === 'number' && (
                          <>
                            <span>•</span>
                            <span className="font-semibold text-slate-700">
                              {formatCurrency(unitSell, currency)} / veh
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                      {typeof lineSell === 'number' && (
                        <div className="text-right">
                          <span className="text-[10px] text-slate-400 block uppercase font-semibold">
                            Line Total
                          </span>
                          <span className="text-xs font-black text-slate-900">
                            {formatCurrency(lineSell, currency)}
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveVehicle(alloc.vehicleId)}
                        title="Remove vehicle type"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Quantity & Passenger Allocation Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100">
                    <div className="flex items-center justify-between bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200/80">
                      <span className="text-[11px] font-semibold text-slate-600">
                        Vehicle Quantity
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity(alloc.vehicleId, alloc.quantity - 1)}
                          className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-6 text-center text-xs font-black text-slate-900">
                          {alloc.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateQuantity(alloc.vehicleId, alloc.quantity + 1)}
                          className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200/80">
                      <span className="text-[11px] font-semibold text-slate-600">
                        Assigned Pax{' '}
                        <span className="text-[10px] text-slate-400 font-normal">
                          (max {lineCap})
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateAssignedPassengers(
                              alloc.vehicleId,
                              Math.max(0, alloc.assignedPassengers - 1)
                            )
                          }
                          className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span
                          className={`w-7 text-center text-xs font-black ${
                            isOverAssigned ? 'text-rose-600' : 'text-slate-900'
                          }`}
                        >
                          {alloc.assignedPassengers}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateAssignedPassengers(
                              alloc.vehicleId,
                              Math.min(lineCap, alloc.assignedPassengers + 1)
                            )
                          }
                          className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Searchable Multiselect Vehicle Catalog Picker */}
      {showPicker && (
        <div className="bg-white rounded-xl border border-slate-300 p-3 space-y-2.5 shadow-sm">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search active vehicles from Authoritative Master Inventory..."
              className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-slate-400"
            />
          </div>

          <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
            {filteredOptions.length === 0 ? (
              <div className="text-center py-4 text-xs text-slate-500">
                No matching active vehicles found in Authoritative Master Inventory.
              </div>
            ) : (
              filteredOptions.map(opt => {
                const selectedQty = selectedQtyByVehicleId.get(opt.vehicle.id) || 0;
                const unitPrice = unitPriceByVehicleId[opt.vehicle.id];
                const canSelect = opt.pricing.hasCategoryPricing && opt.vehicle.status === 'ACTIVE';

                return (
                  <div
                    key={opt.vehicle.id}
                    className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                      selectedQty > 0
                        ? accentBorderActive
                        : canSelect
                          ? 'bg-slate-50/70 border-slate-200 hover:border-slate-300'
                          : 'bg-slate-100 border-slate-200 opacity-70'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900">
                          {opt.vehicle.name}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                          {opt.capacity.usablePassengerCapacity} Usable Pax
                        </span>
                        <span className="text-[10px] text-slate-400">
                          ({opt.capacity.advertisedSeatingCapacity}-Seater)
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5 flex flex-wrap gap-x-2">
                        <span>{opt.vehicle.classification || opt.vehicle.type}</span>
                        <span>• {opt.capacity.luggageCapacity} Bags</span>
                        {opt.vehicle.destinationName && (
                          <span>• {opt.vehicle.destinationName}</span>
                        )}
                      </div>
                      {!opt.pricing.hasCategoryPricing && (
                        <div className="text-[10px] text-rose-600 font-semibold mt-0.5">
                          {opt.pricing.missingPricingReason ||
                            `No ${category} pricing configured`}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {canSelect && typeof unitPrice === 'number' && (
                        <span className="text-xs font-bold text-slate-800">
                          {formatCurrency(unitPrice, currency)}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={!canSelect}
                        onClick={() => onAddVehicle(opt)}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${
                          !canSelect
                            ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                            : selectedQty > 0
                              ? 'bg-slate-900 text-white hover:bg-slate-800 cursor-pointer'
                              : `${accentBtnPrimary} cursor-pointer`
                        }`}
                      >
                        {selectedQty > 0 ? `+1 (${selectedQty} sel)` : '+ Add'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Validation Status Banners */}
      {!validation.isValid ? (
        <div className="bg-rose-50 border border-rose-300 rounded-xl p-3 space-y-2 text-xs text-rose-900">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1">
              <span className="font-bold block">Fleet Allocation Requires Adjustment</span>
              {validation.blockingErrors.map((err, i) => (
                <p key={i} className="text-[11px] text-rose-800">
                  {err}
                </p>
              ))}
            </div>
          </div>

          {validation.shortagePax > 0 && validation.suggestedAdditions.length > 0 && (
            <div className="pt-1.5 border-t border-rose-200 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-rose-700">Quick fix:</span>
              {recommendation.recommended && (
                <button
                  type="button"
                  onClick={onResetToRecommended}
                  className="px-2.5 py-1 bg-rose-600 text-white rounded-lg text-[11px] font-bold hover:bg-rose-700 cursor-pointer"
                >
                  Use Recommended ({recommendation.recommended.label})
                </button>
              )}
              {validation.suggestedAdditions.slice(0, 2).map(sug => {
                const opt = eligibleResult.pricedVehicles.find(
                  o => o.vehicle.id === sug.vehicleId
                );
                if (!opt) return null;
                return (
                  <button
                    key={sug.vehicleId}
                    type="button"
                    onClick={() => onAddVehicle(opt)}
                    className="px-2 py-1 bg-white border border-rose-300 text-rose-800 rounded-lg text-[11px] font-bold hover:bg-rose-100 cursor-pointer"
                  >
                    + Add {sug.vehicleName} (+{sug.usablePassengerCapacity} seats)
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-2.5 flex items-center gap-2 text-xs text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            <strong>Fleet Validated:</strong> {validation.totalVehicles}{' '}
            {validation.totalVehicles === 1 ? 'vehicle' : 'vehicles'} providing{' '}
            <strong>{validation.totalFleetCapacity} usable seats</strong> for{' '}
            <strong>{validation.totalPassengers} passengers</strong>
            {validation.excessCapacity > 0
              ? ` (${validation.excessCapacity} spare seat${validation.excessCapacity > 1 ? 's' : ''})`
              : ' (exact fit)'}
            .
          </span>
        </div>
      )}

      {/* Non-blocking warnings (luggage advisory / orphan master data warnings) */}
      {validation.warnings.map((w, idx) => (
        <div
          key={`warn-${idx}`}
          className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 flex items-start gap-2 text-xs text-amber-800"
        >
          <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>{w}</span>
        </div>
      ))}

      {eligibleResult.orphanVehicleWarnings.length > 0 && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-2.5 flex items-start gap-2 text-[11px] text-amber-900">
          <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Unmapped Product Tier Reference: </span>
            <span>{eligibleResult.orphanVehicleWarnings[0]}</span>
          </div>
        </div>
      )}

      {eligibleResult.inactiveVehicleWarnings.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex items-start gap-2 text-[11px] text-slate-600">
          <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold text-slate-700">Excluded Fleet Record: </span>
            <span>{eligibleResult.inactiveVehicleWarnings[0]}</span>
          </div>
        </div>
      )}
    </div>
  );
};
