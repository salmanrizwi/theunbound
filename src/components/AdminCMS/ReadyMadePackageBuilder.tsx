import React, { useState, useMemo, useEffect } from 'react';
import { 
  B2BPackage, 
  Destination, 
  Product, 
  Hotel, 
  CityHub, 
  TripRouteHub, 
  PackageItineraryDay, 
  ManualHotelDetails, 
  CurrencyCode, 
  SUPPORTED_CURRENCIES,
  PackageStatus,
  AccommodationType,
  MealPlanCode
} from '../../types';
import { formatCurrency, convertCurrency, calculatePackagePrice, PackagePricingComponent } from '../../services/pricingEngine';
import { hotelToProduct, manualHotelToProduct, isManualHotelPricingComplete } from '../../utils/hotelHelpers';
import { 
  Package, 
  Plus, 
  Trash2, 
  Edit3, 
  Eye, 
  Globe, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  AlertTriangle, 
  MapPin, 
  Building2, 
  Calendar, 
  DollarSign, 
  Layers, 
  ChevronRight, 
  ChevronDown, 
  ChevronUp, 
  Sparkles, 
  FileText, 
  Check, 
  X, 
  ArrowUp, 
  ArrowDown, 
  Tag, 
  Hotel as HotelIcon, 
  Car, 
  Compass, 
  Utensils, 
  Lock, 
  RefreshCw, 
  Save, 
  BedDouble, 
  Info, 
  Train, 
  Search, 
  Filter, 
  ShieldCheck,
  Luggage,
  Maximize2
} from 'lucide-react';
import { EntitySEOSettingsTab } from './EntitySEOSettingsTab';
import { EntitySEO } from '../../types/seo';
import { destinationTermsService } from '../../services/destinationTermsService';
import {
  parseStrictBoolean,
  resolvePackageLicensedGuideState,
  sanitizePackageGuideTextList
} from '../../services/packageToQuoteTransformer';
import { RichTextRenderer } from '../common/RichTextRenderer';

interface ReadyMadePackageBuilderProps {
  initialPackage: B2BPackage;
  destinations: Destination[];
  products: Product[];
  hotels: Hotel[];
  cityHubs: CityHub[];
  onSave: (pkg: B2BPackage, publishImmediately?: boolean) => void;
  onClose: () => void;
}

export const ReadyMadePackageBuilder: React.FC<ReadyMadePackageBuilderProps> = ({
  initialPackage,
  destinations,
  products,
  hotels,
  cityHubs,
  onSave,
  onClose
}) => {
  const initialGuideAudit = useMemo(
    () => resolvePackageLicensedGuideState(initialPackage),
    [initialPackage]
  );

  // Main Package State
  const [pkg, setPkg] = useState<B2BPackage>(() => {
    // Deep clone to avoid mutating parent before save
    const cloned: B2BPackage = JSON.parse(JSON.stringify(initialPackage));
    const guideState = resolvePackageLicensedGuideState(cloned);
    const resolvedLicensedGuide = guideState.enabled === true;

    // Ensure nested structures are present
    cloned.hubIds = Array.isArray(cloned.hubIds) ? cloned.hubIds : [];
    cloned.hubNames = Array.isArray(cloned.hubNames) ? cloned.hubNames : [];
    cloned.destinationIds = Array.isArray(cloned.destinationIds) && cloned.destinationIds.length > 0
      ? cloned.destinationIds
      : (cloned.destinationId ? [cloned.destinationId] : []);
    cloned.destinationNames = Array.isArray(cloned.destinationNames) && cloned.destinationNames.length > 0
      ? cloned.destinationNames
      : (cloned.destinationName ? [cloned.destinationName] : []);
    cloned.highlights = cloned.highlights || [];
    cloned.inclusions = cloned.inclusions || [];
    cloned.exclusions = cloned.exclusions || [];
    cloned.tags = cloned.tags || [];
    cloned.routeSummary = cloned.routeSummary || [];
    cloned.hotelsSummary = cloned.hotelsSummary || [];
    cloned.productIds = cloned.productIds || [];
    cloned.licensedGuideIncluded = resolvedLicensedGuide;
    cloned.licensedGuideAuditStatus = guideState.needsReview ? 'NEEDS_REVIEW' : 'EXPLICIT';
    cloned.itinerary = (cloned.itinerary || []).map((day) => ({
      ...day,
      guideIncluded: resolvedLicensedGuide ? parseStrictBoolean(day.guideIncluded) === true : false
    }));
    cloned.manualHotels = cloned.manualHotels || [];
    cloned.routeHubs = Array.isArray(cloned.routeHubs) ? cloned.routeHubs : [];
    cloned.isLandOnly = cloned.isLandOnly ?? false;
    cloned.currency = cloned.currency || 'USD';
    cloned.pricingConfiguration = cloned.pricingConfiguration || {
      pricingMode: 'LIVE',
      baseNetCostUSD: cloned.baseNetCostUSD || 2500,
      suggestedSellingPriceUSD: cloned.suggestedSellingPriceUSD || 3500,
      currency: cloned.currency || 'USD'
    };
    return cloned;
  });

  // Live Synchronised Destination-Level Commercial Quotation Terms
  const [termsSyncLoading, setTermsSyncLoading] = useState(false);
  const [termsSyncTick, setTermsSyncTick] = useState(0);

  const packageDestinationTermsSignature = useMemo(() => {
    const destIds = Array.isArray(pkg.destinationIds) ? pkg.destinationIds : [];
    const hubDestIds = (pkg.routeHubs || []).map((h) => h.destinationId || h.hubId || '');
    return `${pkg.destinationId || ''}|${destIds.join(',')}|${hubDestIds.join(',')}`;
  }, [pkg.destinationId, pkg.destinationIds, pkg.routeHubs]);

  useEffect(() => {
    let cancelled = false;
    setTermsSyncLoading(true);
    destinationTermsService
      .loadPackageDestinationTermsAsync(pkg, { forceRefresh: false })
      .then(() => {
        if (!cancelled) {
          setTermsSyncTick((n) => n + 1);
          setTermsSyncLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setTermsSyncLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [packageDestinationTermsSignature]);

  useEffect(() => {
    return destinationTermsService.subscribe(() => {
      setTermsSyncTick((n) => n + 1);
    });
  }, []);

  const livePackageTerms = useMemo(() => {
    return destinationTermsService.evaluatePackageDestinationTerms(pkg);
  }, [pkg.destinationId, pkg.destinationName, pkg.destinationIds, pkg.destinationNames, pkg.routeHubs, pkg.itinerary, termsSyncTick]);

  const handleRefreshDestinationTerms = async () => {
    setTermsSyncLoading(true);
    try {
      await destinationTermsService.loadPackageDestinationTermsAsync(pkg, { forceRefresh: true });
      setTermsSyncTick((n) => n + 1);
      showToast('Destination-level Commercial Quotation Terms refreshed.', 'success');
    } finally {
      setTermsSyncLoading(false);
    }
  };

  // Authoritative package-level Licensed Guide toggle (strict boolean; unchecking clears all day flags)
  const handleTogglePackageLicensedGuide = (enabled: boolean) => {
    setPkg((prev) => {
      const updatedItinerary = (prev.itinerary || []).map((day) => ({
        ...day,
        guideIncluded: enabled
      }));
      return {
        ...prev,
        licensedGuideIncluded: enabled,
        licensedGuideAuditStatus: 'EXPLICIT',
        itinerary: updatedItinerary,
        highlights: sanitizePackageGuideTextList(prev.highlights, enabled),
        inclusions: sanitizePackageGuideTextList(prev.inclusions, enabled)
      };
    });
  };

  // Active Workspace Tab
  const [activeTab, setActiveTab] = useState<
    'INFO' | 'ACCOMMODATION' | 'ITINERARY' | 'PRICING' | 'POLICIES' | 'SEO_PUBLISH' | 'PREVIEW'
  >('INFO');

  // Manual Hotel Modal State
  const [manualHotelModalOpen, setManualHotelModalOpen] = useState(false);
  const [editingManualHotelHubId, setEditingManualHotelHubId] = useState<string | null>(null);
  const [manualHotelForm, setManualHotelForm] = useState<ManualHotelDetails>({
    hotelName: '',
    city: '',
    roomType: 'Deluxe Room',
    mealPlan: 'BB',
    mealPlanName: 'Bed & Breakfast',
    numberOfNights: 2,
    numberOfRooms: 1,
    checkInDate: '2026-06-01',
    checkOutDate: '2026-06-03',
    ratePerNight: 280,
    rateCurrency: 'USD',
    rateBasis: 'PER_ROOM_PER_NIGHT',
    address: '',
    starRating: '5-Star Luxury'
  });

  // Add Product to Day Modal
  const [productSelectorDayIdx, setProductSelectorDayIdx] = useState<number | null>(null);
  const [productSearchQuery, setProductSearchQuery] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState('ALL');

  // Notification / Validation Banner State
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'error' | 'warning' } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' | 'warning' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // Available City Hubs for current package destination (authoritative DB records)
  // Loading available hubs never automatically updates selectedHubIds or routeHubs
  const destinationHubs = useMemo(() => {
    if (!pkg.destinationId) return [];
    return cityHubs.filter(h => 
      (h.destinationId === pkg.destinationId || 
      (h.destinationName && pkg.destinationName && h.destinationName.toLowerCase() === pkg.destinationName.toLowerCase())) &&
      !(h as any).isDeleted && (h as any).status !== 'ARCHIVED'
    );
  }, [cityHubs, pkg.destinationId, pkg.destinationName]);

  // Explicit Hub Selection Toggle Handler
  const handleToggleHub = (hub: CityHub) => {
    setPkg(prev => {
      const currentSelectedIds = prev.hubIds || [];
      const isSelected = currentSelectedIds.includes(hub.id);

      if (isSelected) {
        // Explicitly unselecting hub: remove from selected list and route
        const nextHubIds = currentSelectedIds.filter(id => id !== hub.id);
        const nextHubNames = (prev.hubNames || []).filter(name => name !== hub.name);
        const nextRouteHubs = (prev.routeHubs || []).filter(rh => rh.hubId !== hub.id);
        const totalNights = nextRouteHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
        return {
          ...prev,
          hubIds: nextHubIds,
          hubNames: nextHubNames,
          routeHubs: nextRouteHubs,
          durationNights: totalNights,
          durationDays: Math.max(1, totalNights + 1),
          routeSummary: nextRouteHubs.map(h => `${h.hubName} (${h.nights}N)`)
        };
      } else {
        // Explicitly selecting hub: add to selected list and route
        const nextHubIds = Array.from(new Set([...currentSelectedIds, hub.id]));
        const nextHubNames = Array.from(new Set([...(prev.hubNames || []), hub.name]));
        let nextRouteHubs = [...(prev.routeHubs || [])];
        if (!nextRouteHubs.some(rh => rh.hubId === hub.id)) {
          const newOrder = nextRouteHubs.length + 1;
          nextRouteHubs.push({
            id: `route-hub-${Date.now()}-${hub.id}`,
            hubId: hub.id,
            hubName: hub.name,
            destinationId: hub.destinationId || prev.destinationId,
            destinationName: hub.destinationName || prev.destinationName,
            nights: 2,
            order: newOrder,
            accommodationType: prev.isLandOnly ? 'NO_ACCOMMODATION' : 'none',
            roomsCount: 1
          });
        }
        const totalNights = nextRouteHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
        return {
          ...prev,
          hubIds: nextHubIds,
          hubNames: nextHubNames,
          routeHubs: nextRouteHubs,
          durationNights: totalNights,
          durationDays: Math.max(1, totalNights + 1),
          routeSummary: nextRouteHubs.map(h => `${h.hubName} (${h.nights}N)`)
        };
      }
    });
  };

  // Handle Land-Only Mode Toggle
  const handleToggleLandOnly = (enabled: boolean) => {
    setPkg(prev => {
      const updatedHubs = (prev.routeHubs || []).map(hub => {
        if (enabled) {
          // Switching to Land-Only: Save current accommodation to snapshot and set to NO_ACCOMMODATION
          return {
            ...hub,
            savedAccommodationConfig: {
              accommodationType: hub.accommodationType || 'none',
              hotelId: hub.hotelId,
              roomTypeId: hub.roomTypeId,
              mealPlan: hub.mealPlan,
              roomsCount: hub.roomsCount,
              isManualHotel: hub.isManualHotel,
              manualHotel: hub.manualHotel
            },
            accommodationType: 'NO_ACCOMMODATION' as AccommodationType
          };
        } else {
          // Switching Land-Only OFF: Restore previous snapshot if available without auto-charging
          const saved = hub.savedAccommodationConfig;
          if (saved) {
            return {
              ...hub,
              accommodationType: saved.accommodationType || 'none',
              hotelId: saved.hotelId,
              roomTypeId: saved.roomTypeId,
              mealPlan: saved.mealPlan,
              roomsCount: saved.roomsCount || 1,
              isManualHotel: saved.isManualHotel,
              manualHotel: saved.manualHotel
            };
          }
          return {
            ...hub,
            accommodationType: 'none' as AccommodationType
          };
        }
      });

      return {
        ...prev,
        isLandOnly: enabled,
        routeHubs: updatedHubs
      };
    });

    showToast(
      enabled 
        ? 'Land-Only Mode enabled: All accommodation marked as "Arranged by Client". Hotel costs excluded.' 
        : 'Land-Only Mode disabled: Accommodation options restored.',
      'warning'
    );
  };

  // Accommodation Section Updates
  const updateHubAccommodation = (hubId: string, updates: Partial<TripRouteHub>) => {
    setPkg(prev => {
      const updatedHubs = (prev.routeHubs || []).map(h => {
        if (h.id === hubId || h.hubId === hubId) {
          return { ...h, ...updates };
        }
        return h;
      });

      // Update hotelsSummary for public viewing
      const summary = updatedHubs
        .filter(h => h.accommodationType === 'HOTEL' || h.accommodationType === 'MANUAL')
        .map(h => {
          if (h.accommodationType === 'MANUAL' && h.manualHotel) {
            return {
              name: h.manualHotel.hotelName,
              cityName: h.manualHotel.city || h.hubName,
              nights: h.nights || 1,
              roomType: h.manualHotel.roomType,
              mealPlan: h.manualHotel.mealPlanName || 'Custom'
            };
          }
          const matchedHotel = hotels.find(ht => ht.id === h.hotelId);
          const matchedRoom = matchedHotel?.roomTypes?.find(rt => rt.id === h.roomTypeId);
          return {
            hotelId: h.hotelId,
            name: matchedHotel?.name || 'Selected Luxury Hotel',
            cityName: matchedHotel?.city || h.hubName,
            nights: h.nights || 1,
            roomType: matchedRoom?.name || 'Standard Luxury Room',
            mealPlan: h.mealPlan || 'Bed & Breakfast'
          };
        });

      return {
        ...prev,
        routeHubs: updatedHubs,
        hotelsSummary: summary
      };
    });
  };

  // Open Manual Hotel Modal for a Hub
  const handleOpenManualHotel = (hub: TripRouteHub) => {
    setEditingManualHotelHubId(hub.id);
    if (hub.manualHotel) {
      setManualHotelForm({ ...hub.manualHotel });
    } else {
      setManualHotelForm({
        hotelName: '',
        city: hub.hubName,
        hubId: hub.hubId,
        hubName: hub.hubName,
        roomType: 'Deluxe Room',
        mealPlan: 'BB',
        mealPlanName: 'Bed & Breakfast',
        numberOfNights: hub.nights || 2,
        numberOfRooms: hub.roomsCount || 1,
        checkInDate: '2026-06-01',
        checkOutDate: '2026-06-03',
        ratePerNight: 250,
        rateCurrency: pkg.currency || 'USD',
        rateBasis: 'PER_ROOM_PER_NIGHT',
        address: '',
        starRating: '5-Star Luxury'
      });
    }
    setManualHotelModalOpen(true);
  };

  // Save Manual Hotel from Modal
  const handleSaveManualHotel = () => {
    if (!editingManualHotelHubId) return;
    if (!manualHotelForm.hotelName.trim()) {
      showToast('Hotel Name is required for custom accommodation.', 'error');
      return;
    }

    const hub = (pkg.routeHubs || []).find(h => h.id === editingManualHotelHubId);
    if (!hub) return;

    const nights = Math.max(1, manualHotelForm.numberOfNights || hub.nights || 1);
    const rooms = Math.max(1, manualHotelForm.numberOfRooms || hub.roomsCount || 1);

    const safeManual: ManualHotelDetails = {
      ...manualHotelForm,
      hubId: hub.hubId,
      hubName: hub.hubName,
      city: manualHotelForm.city || hub.hubName,
      numberOfNights: nights,
      numberOfRooms: rooms
    };

    updateHubAccommodation(editingManualHotelHubId, {
      accommodationType: 'MANUAL',
      isManualHotel: true,
      manualHotel: safeManual
    });

    setManualHotelModalOpen(false);
    setEditingManualHotelHubId(null);
    showToast(`Added manual custom hotel: "${safeManual.hotelName}"`, 'success');
  };

  // Centralized Pricing Calculations using authoritative Centralized Pricing Engine
  const calculatedPricing = useMemo(() => {
    const targetCurrency = pkg.currency || 'USD';
    const pkgResult = calculatePackagePrice({
      packageItem: pkg,
      targetCurrency,
      userRole: 'ADMIN',
      pricingTier: 'B2B',
      adults: 2,
      children: 0,
      infants: 0
    });

    const incompleteWarnings: string[] = [];

    // Check for products with $0 net price
    (pkg.itinerary || []).forEach(day => {
      (day.productIds || []).forEach(prodId => {
        const prod = products.find(p => p.id === prodId);
        if (prod) {
          const rawPrice = prod.adultNetPrice || prod.basePrice || 0;
          if (rawPrice <= 0) {
            incompleteWarnings.push(`Day ${day.dayNumber}: "${prod.name}" has $0 net price.`);
          }
        }
      });
    });

    // Check manual hotel pricing completeness
    if (!pkg.isLandOnly) {
      (pkg.routeHubs || []).forEach(hub => {
        if (hub.accommodationType === 'MANUAL' && hub.manualHotel) {
          if (!isManualHotelPricingComplete(hub.manualHotel)) {
            incompleteWarnings.push(`Manual hotel "${hub.manualHotel.hotelName}" in ${hub.hubName} has incomplete pricing.`);
          }
        }
      });
    }

    const audit = pkgResult.internalAudit;
    const totalNetTarget = audit?.totalNetCostTarget || 0;
    const totalNetUSD = audit?.totalNetCostUSD || Math.round(convertCurrency(totalNetTarget, targetCurrency, 'USD'));
    const b2bPriceTarget = audit?.totalB2BSellingPrice || pkgResult.finalSellingPrice;
    const b2bPriceUSD = Math.round(convertCurrency(b2bPriceTarget, targetCurrency, 'USD'));
    const retailPriceTarget = audit?.totalRetailSellingPrice || Math.round(b2bPriceTarget * 1.15);
    const retailPriceUSD = Math.round(convertCurrency(retailPriceTarget, targetCurrency, 'USD'));

    return {
      servicesNetUSD: Math.round(convertCurrency(audit?.servicesNetCost || 0, targetCurrency, 'USD')),
      hotelsNetUSD: Math.round(convertCurrency(audit?.hotelsNetCost || 0, targetCurrency, 'USD')),
      servicesNetTarget: audit?.servicesNetCost || 0,
      hotelsNetTarget: audit?.hotelsNetCost || 0,
      servicesSellingTarget: audit?.servicesSellingPrice || 0,
      hotelsSellingTarget: audit?.hotelsSellingPrice || 0,
      totalNetUSD,
      totalNetTarget,
      b2bPriceUSD,
      b2bPriceTarget,
      retailPriceUSD,
      retailPriceTarget,
      markupAmountTarget: audit?.markupAmount || (b2bPriceTarget - totalNetTarget),
      effectiveMarkupPercent: audit?.effectiveMarkupPercent || 0,
      componentBreakdown: audit?.componentBreakdown || [],
      incompleteWarnings,
      isComplete: incompleteWarnings.length === 0 && totalNetUSD > 0
    };
  }, [pkg.itinerary, pkg.routeHubs, pkg.isLandOnly, pkg.currency, products, hotels]);

  // Sync calculated price to package if changed
  useEffect(() => {
    if (
      calculatedPricing.totalNetUSD !== pkg.baseNetCostUSD ||
      calculatedPricing.b2bPriceUSD !== pkg.finalSellingPriceUSD ||
      calculatedPricing.retailPriceUSD !== pkg.suggestedSellingPriceUSD
    ) {
      setPkg(prev => ({
        ...prev,
        baseNetCostUSD: calculatedPricing.totalNetUSD,
        suggestedSellingPriceUSD: calculatedPricing.retailPriceUSD,
        finalSellingPriceUSD: calculatedPricing.b2bPriceUSD,
        pricingConfiguration: {
          pricingMode: 'LIVE',
          currency: prev.currency || 'USD',
          baseNetCostUSD: calculatedPricing.totalNetUSD,
          suggestedSellingPriceUSD: calculatedPricing.retailPriceUSD,
          finalSellingPriceUSD: calculatedPricing.b2bPriceUSD
        }
      }));
    }
  }, [calculatedPricing.totalNetUSD, calculatedPricing.b2bPriceUSD, calculatedPricing.retailPriceUSD, pkg.baseNetCostUSD, pkg.finalSellingPriceUSD, pkg.suggestedSellingPriceUSD]);

  // Pre-Publish Validation
  const validationErrors = useMemo(() => {
    const errs: string[] = [];
    if (!pkg.title.trim()) errs.push('Package title is required.');
    if (!pkg.destinationId) errs.push('Destination selection is required.');
    if (!pkg.durationDays || pkg.durationDays < 1) errs.push('Duration must be at least 1 day.');
    if (!pkg.itinerary || pkg.itinerary.length === 0) errs.push('Itinerary must have at least one day.');
    
    // Check Accommodations if NOT Land-Only
    if (!pkg.isLandOnly && pkg.routeHubs && pkg.routeHubs.length > 0) {
      const unassignedHubs = pkg.routeHubs.filter(h => 
        h.accommodationType === 'none' || 
        (!h.accommodationType && !h.hotelId && !h.isManualHotel)
      );
      if (unassignedHubs.length > 0) {
        errs.push(`Accommodation not chosen for ${unassignedHubs.map(h => h.hubName).join(', ')}. (Select a hotel, add manual rate, or enable Land-Only Mode)`);
      }
    }

    if (calculatedPricing.incompleteWarnings.length > 0) {
      errs.push(...calculatedPricing.incompleteWarnings);
    }

    return errs;
  }, [pkg, calculatedPricing]);

  // Save Handler
  const handleSave = (publishImmediately: boolean = false) => {
    if (publishImmediately && validationErrors.length > 0) {
      showToast(`Cannot publish: ${validationErrors[0]}`, 'error');
      return;
    }

    if (!pkg.title.trim()) {
      showToast('Package Title is required.', 'error');
      return;
    }

    const durationDays = Math.max(1, pkg.durationDays || (pkg.itinerary || []).length || 1);
    const durationNights = Math.max(0, durationDays - 1);
    const slug = pkg.slug?.trim() || pkg.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    // Persist only explicitly selected hub IDs in their saved order
    const validDestinationHubIds = new Set(destinationHubs.map(h => h.id));
    const cleanHubIds = Array.from(new Set(pkg.hubIds || [])).filter(id => validDestinationHubIds.has(id) || (pkg.hubIds || []).includes(id));
    const cleanHubNames = cleanHubIds.map(id => {
      const matched = destinationHubs.find(h => h.id === id);
      return matched?.name || ( matched as any)?.hubName || id;
    });
    const cleanRouteHubs = (pkg.routeHubs || []).filter(h => h.hubId && cleanHubIds.includes(h.hubId));

    // Synchronize all productIds referenced in day-wise itinerary
    const allItineraryProductIds = new Set<string>(pkg.productIds || []);
    (pkg.itinerary || []).forEach(day => {
      (day.productIds || []).forEach(pid => {
        if (pid) allItineraryProductIds.add(pid);
      });
      if (day.transferId) allItineraryProductIds.add(day.transferId);
      if (day.railId) allItineraryProductIds.add(day.railId);
    });

    const computedRouteSummary = cleanRouteHubs.length > 0
      ? cleanRouteHubs.map(h => `${h.hubName} (${h.nights || 1}N)`)
      : (pkg.routeSummary && pkg.routeSummary.length > 0
          ? pkg.routeSummary
          : cleanHubNames.map(name => `${name} (${Math.max(1, Math.floor(durationNights / Math.max(1, cleanHubNames.length)))}N)`));

    const effectiveLicensedGuide = pkg.licensedGuideIncluded === true;
    const normalizedItinerary = (pkg.itinerary || []).map((day) => ({
      ...day,
      guideIncluded: effectiveLicensedGuide ? parseStrictBoolean(day.guideIncluded) === true : false
    }));

    const syncedDestIds = Array.from(
      new Set([
        ...(pkg.destinationId ? [pkg.destinationId] : []),
        ...(Array.isArray(pkg.destinationIds) ? pkg.destinationIds : []),
        ...cleanRouteHubs.map((h) => h.destinationId).filter(Boolean)
      ])
    ).filter(Boolean) as string[];

    const syncedDestNames = syncedDestIds.map((did) => {
      const matched = destinations.find((d) => d.id === did);
      if (matched?.name) return matched.name;
      if (did === pkg.destinationId && pkg.destinationName) return pkg.destinationName;
      const idx = (pkg.destinationIds || []).indexOf(did);
      if (idx >= 0 && pkg.destinationNames?.[idx]) return pkg.destinationNames[idx];
      return did;
    });

    const syncedTermsEval = destinationTermsService.evaluatePackageDestinationTerms({
      ...pkg,
      destinationIds: syncedDestIds,
      destinationNames: syncedDestNames,
      routeHubs: cleanRouteHubs,
      itinerary: normalizedItinerary
    });

    const finalPkg: B2BPackage = {
      ...pkg,
      name: pkg.title.trim(),
      title: pkg.title.trim(),
      destinationIds: syncedDestIds,
      destinationNames: syncedDestNames,
      hubIds: cleanHubIds,
      hubNames: cleanHubNames,
      routeHubs: cleanRouteHubs,
      routeSummary: computedRouteSummary,
      productIds: Array.from(allItineraryProductIds),
      licensedGuideIncluded: effectiveLicensedGuide,
      licensedGuideAuditStatus: 'EXPLICIT',
      itinerary: normalizedItinerary,
      highlights: sanitizePackageGuideTextList(pkg.highlights, effectiveLicensedGuide),
      inclusions: sanitizePackageGuideTextList(pkg.inclusions, effectiveLicensedGuide),
      termsAndConditions: syncedTermsEval.snapshot.combinedPlainText || '',
      destinationTermsSnapshot: syncedTermsEval.snapshot,
      destinationTermsStatus: syncedTermsEval.termsStatus,
      destinationTermsConfigRefs: syncedTermsEval.configRefs,
      slug,
      durationDays,
      durationNights,
      status: publishImmediately ? 'PUBLISHED' : (pkg.status || 'DRAFT'),
      isPublished: publishImmediately || pkg.status === 'PUBLISHED',
      updatedAt: new Date().toISOString()
    };

    onSave(finalPkg, publishImmediately);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex flex-col overflow-hidden animate-in fade-in duration-150">
      {/* Toast Feedback */}
      {toastMessage && (
        <div className={`fixed top-5 right-5 z-60 px-4 py-3 rounded-2xl shadow-2xl border flex items-center space-x-3 text-xs font-bold transition-all animate-in slide-in-from-top-3 ${
          toastMessage.type === 'success' 
            ? 'bg-emerald-950 text-emerald-100 border-emerald-700' 
            : toastMessage.type === 'error'
            ? 'bg-rose-950 text-rose-100 border-rose-700'
            : 'bg-amber-950 text-amber-100 border-amber-700'
        }`}>
          <Sparkles className="w-4 h-4 text-[#00C6A6]" />
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* WORKSPACE TOP BAR */}
      <header className="px-6 py-3.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-white shrink-0">
        <div className="flex items-center space-x-4 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-[#008972] text-white flex items-center justify-center font-black shrink-0 shadow-sm">
            <Package className="w-5 h-5" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center space-x-2">
              <span className="font-mono text-[10px] uppercase font-bold text-slate-400 bg-slate-800 px-2 py-0.5 rounded">
                {pkg.id.startsWith('pkg-') ? 'TEMPLATE DRAFT' : pkg.id}
              </span>
              <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                pkg.status === 'PUBLISHED' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
              }`}>
                {pkg.status || 'DRAFT'}
              </span>
              {pkg.isLandOnly && (
                <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 flex items-center space-x-1">
                  <span>Land-Only Circuit</span>
                </span>
              )}
            </div>
            <h1 className="text-base font-black truncate text-white">
              {pkg.title || 'Untitled Ready-Made Tour Package'}
            </h1>
          </div>
        </div>

        {/* Header Action Buttons */}
        <div className="flex items-center space-x-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('PREVIEW')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all cursor-pointer ${
              activeTab === 'PREVIEW' ? 'bg-[#00C6A6] text-slate-950 shadow-sm' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Package Preview</span>
          </button>

          <button
            type="button"
            onClick={() => handleSave(false)}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold flex items-center space-x-1.5 cursor-pointer border border-slate-700 transition-all"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Draft</span>
          </button>

          <button
            type="button"
            onClick={() => handleSave(true)}
            className="px-5 py-2 bg-[#008972] hover:bg-[#007460] text-white rounded-xl text-xs font-black flex items-center space-x-1.5 cursor-pointer shadow-md transition-all"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Publish Package</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
            title="Exit Package Builder"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* WORKSPACE NAVIGATION TABS */}
      <div className="bg-slate-900/95 border-b border-slate-800 px-6 flex items-center space-x-1 overflow-x-auto shrink-0 scrollbar-none">
        {[
          { id: 'INFO', label: '1. Package Details & Route', icon: FileText },
          { id: 'ACCOMMODATION', label: '2. Hotels & Accommodations', icon: HotelIcon, badge: pkg.isLandOnly ? 'Land-Only' : undefined },
          { id: 'ITINERARY', label: '3. Day-Wise Itinerary', icon: Calendar, badge: `${(pkg.itinerary || []).length} Days` },
          { id: 'PRICING', label: '4. Pricing Engine & Currency', icon: DollarSign, badge: formatCurrency(calculatedPricing.totalNetUSD, 'USD') },
          { id: 'POLICIES', label: '5. Inclusions & Policies', icon: Tag },
          { id: 'SEO_PUBLISH', label: '6. SEO & Publishing', icon: Globe },
          { id: 'PREVIEW', label: '7. Live Preview', icon: Eye }
        ].map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-4 py-3 text-xs font-bold flex items-center space-x-2 border-b-2 transition-all cursor-pointer whitespace-nowrap ${
                isActive 
                  ? 'border-[#00C6A6] text-[#00C6A6] bg-slate-800/40' 
                  : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/20'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
              {tab.badge && (
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                  isActive ? 'bg-[#00C6A6]/20 text-[#00C6A6]' : 'bg-slate-800 text-slate-400'
                }`}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* MAIN WORKSPACE BODY */}
      <div className="flex-1 bg-slate-100 overflow-y-auto p-4 sm:p-6 text-slate-900">
        <div className="max-w-6xl mx-auto space-y-6">

          {/* TAB 1: BASIC INFO & DESTINATION ROUTE */}
          {activeTab === 'INFO' && (
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6">
              <div>
                <h2 className="text-base font-black text-slate-900 flex items-center space-x-2">
                  <FileText className="w-4 h-4 text-[#008972]" />
                  <span>Package Identification & Regional Routing</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure package identity, destination geography, duration, and visual imagery.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Package Title *</label>
                  <input
                    type="text"
                    value={pkg.title}
                    onChange={(e) => setPkg({
                      ...pkg,
                      title: e.target.value,
                      slug: pkg.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-')
                    })}
                    placeholder="e.g. Japan Signature Golden Route: Tokyo, Hakone & Kyoto"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm text-slate-900 focus:border-[#008972] outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Package ID</label>
                  <input
                    type="text"
                    value={pkg.id}
                    onChange={(e) => setPkg({ ...pkg, id: e.target.value })}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs text-slate-700 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Destination *</label>
                  <select
                    value={pkg.destinationId}
                    onChange={(e) => {
                      const newDestId = e.target.value;
                      const dest = destinations.find(d => d.id === newDestId);
                      if (dest) {
                        setPkg(prev => ({
                          ...prev,
                          destinationId: dest.id,
                          destinationName: dest.name,
                          regionId: dest.region,
                          regionName: dest.region,
                          // Per requirement: Clear incompatible hub selections and require explicit selection!
                          // No hub is selected by default!
                          hubIds: [],
                          hubNames: [],
                          routeHubs: [],
                          routeSummary: []
                        }));
                      } else {
                        setPkg(prev => ({
                          ...prev,
                          destinationId: '',
                          destinationName: '',
                          hubIds: [],
                          hubNames: [],
                          routeHubs: [],
                          routeSummary: []
                        }));
                      }
                    }}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-xs text-slate-800 outline-none cursor-pointer"
                  >
                    <option value="">Select Destination</option>
                    {destinations.map(d => (
                      <option key={d.id} value={d.id}>{d.name} ({d.region || 'Asia'})</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Travel Style / Theme</label>
                  <select
                    value={pkg.tripType}
                    onChange={(e) => setPkg({ ...pkg, tripType: e.target.value as any })}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-xs text-slate-800 outline-none cursor-pointer"
                  >
                    <option value="LUXURY">Luxury 5★ VIP</option>
                    <option value="CULTURAL">Cultural & Heritage</option>
                    <option value="HONEYMOON">Honeymoon & Romantic</option>
                    <option value="ADVENTURE">Adventure & Nature</option>
                    <option value="FAMILY">Family Friendly</option>
                    <option value="CLASSIC">Classic Highlights</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Duration (Days / Nights)</label>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <input
                        type="number"
                        min="1"
                        value={pkg.durationDays}
                        onChange={(e) => {
                          const days = Math.max(1, parseInt(e.target.value) || 1);
                          setPkg({ ...pkg, durationDays: days, durationNights: Math.max(0, days - 1) });
                        }}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-xs text-slate-900 outline-none"
                      />
                      <span className="absolute right-2.5 top-2 text-[10px] text-slate-400 font-bold uppercase">Days</span>
                    </div>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        value={pkg.durationNights}
                        onChange={(e) => {
                          const nights = Math.max(0, parseInt(e.target.value) || 0);
                          setPkg({ ...pkg, durationNights: nights, durationDays: nights + 1 });
                        }}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-xs text-slate-900 outline-none"
                      />
                      <span className="absolute right-2.5 top-2 text-[10px] text-slate-400 font-bold uppercase">Nights</span>
                    </div>
                  </div>
                </div>

                <div className="md:col-span-3 space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Tagline / Subheading</label>
                  <input
                    type="text"
                    value={pkg.tagline}
                    onChange={(e) => setPkg({ ...pkg, tagline: e.target.value })}
                    placeholder="e.g. 7-Day Signature Circuit with 5★ Stays & Private Bullet Train Green Car Seats"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none"
                  />
                </div>

                <div className="md:col-span-3 space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Package Overview Description</label>
                  <textarea
                    rows={3}
                    value={pkg.description}
                    onChange={(e) => setPkg({ ...pkg, description: e.target.value })}
                    placeholder="Describe the overall journey, pace, target traveler, and ground support..."
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none"
                  />
                </div>

                {/* Hero Image & Gallery */}
                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Hero Cover Image URL</label>
                  <input
                    type="text"
                    value={pkg.heroImage}
                    onChange={(e) => setPkg({ ...pkg, heroImage: e.target.value })}
                    placeholder="https://images.unsplash.com/..."
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none font-mono text-[11px]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Hero Preview</label>
                  <div className="h-14 rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                    <img 
                      src={pkg.heroImage || 'https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?q=80&w=400'} 
                      alt="Hero Preview" 
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
              </div>

              {/* AUTHORITATIVE PACKAGE-LEVEL LICENSED GUIDE & MULTI-DESTINATION CONFIGURATION */}
              <div className="pt-4 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/80 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <label className="flex items-start space-x-3 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={pkg.licensedGuideIncluded === true}
                        onChange={(e) => handleTogglePackageLicensedGuide(e.target.checked)}
                        className="mt-0.5 w-4 h-4 rounded text-[#008972] focus:ring-[#008972] border-slate-300 cursor-pointer accent-[#008972]"
                      />
                      <div>
                        <span className="text-xs font-black text-slate-900 block">
                          Include Licensed Guide in Package
                        </span>
                        <span className="text-[11px] text-slate-500 block mt-0.5 leading-relaxed">
                          Single authoritative setting. When unchecked, Licensed Guide is disabled across all itinerary days, cards, Quote Builder, PDF, Email, and Booking outputs. Independently added Guide products remain unaffected.
                        </span>
                      </div>
                    </label>
                    <span
                      className={`shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ${
                        pkg.licensedGuideIncluded === true
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                          : 'bg-slate-200 text-slate-700 border border-slate-300'
                      }`}
                    >
                      {pkg.licensedGuideIncluded === true ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  {initialGuideAudit.needsReview && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start space-x-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Legacy package had no explicit Licensed Guide setting recorded — defaulted safely to <strong>Disabled</strong>. Save to record this explicit configuration.
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/80 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-black text-slate-900 block">
                        Associated Destinations (Multi-Destination Terms Sync)
                      </span>
                      <span className="text-[11px] text-slate-500 block">
                        Select any additional destinations included in this circuit so their destination-level Terms & Conditions synchronise automatically.
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] font-bold text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded-lg">
                      {livePackageTerms.destinationTargets.length} Destination{livePackageTerms.destinationTargets.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {destinations.map((destOption) => {
                      const isPrimary = destOption.id === pkg.destinationId;
                      const currentDestIds = Array.isArray(pkg.destinationIds) && pkg.destinationIds.length > 0
                        ? pkg.destinationIds
                        : (pkg.destinationId ? [pkg.destinationId] : []);
                      const isSelected = isPrimary || currentDestIds.includes(destOption.id);
                      return (
                        <button
                          key={destOption.id}
                          type="button"
                          disabled={isPrimary}
                          onClick={() => {
                            if (isPrimary) return;
                            const nextIds = isSelected
                              ? currentDestIds.filter((id) => id !== destOption.id)
                              : Array.from(new Set([...currentDestIds, destOption.id]));
                            const nextNames = nextIds.map(
                              (id) => destinations.find((d) => d.id === id)?.name || id
                            );
                            setPkg((prev) => ({
                              ...prev,
                              destinationIds: nextIds,
                              destinationNames: nextNames
                            }));
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                            isPrimary
                              ? 'bg-slate-900 text-white border-slate-900 cursor-default'
                              : isSelected
                              ? 'bg-[#00C6A6]/15 text-teal-900 border-[#00C6A6] cursor-pointer'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 cursor-pointer'
                          }`}
                          title={isPrimary ? 'Primary destination (change via Destination dropdown above)' : 'Toggle additional destination'}
                        >
                          {destOption.name}{isPrimary ? ' (Primary)' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* AVAILABLE HUBS SELECTOR */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <div>
                    <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center space-x-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#008972]" />
                      <span>Available Hubs</span>
                      {pkg.destinationName && (
                        <span className="text-[11px] font-semibold text-slate-500 normal-case">
                          — Destination: <strong className="text-slate-800">{pkg.destinationName}</strong>
                        </span>
                      )}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Explicitly select city hubs to include in this package. No hub is selected by default.
                    </p>
                  </div>
                  {pkg.destinationId && destinationHubs.length > 0 && (
                    <span className="self-start sm:self-auto text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-xl">
                      {(pkg.hubIds || []).length} of {destinationHubs.length} Selected
                    </span>
                  )}
                </div>

                {!pkg.destinationId ? (
                  <div className="p-4 bg-slate-50 border border-dashed border-slate-200 rounded-2xl text-xs text-slate-500 italic flex items-center space-x-2">
                    <Info className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>Select a destination to view its available hubs.</span>
                  </div>
                ) : destinationHubs.length === 0 ? (
                  <div className="p-4 bg-amber-50 border border-dashed border-amber-200 rounded-2xl text-xs text-amber-800 flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>No hubs are configured for this destination.</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 p-3.5 bg-slate-50/80 border border-slate-200 rounded-2xl">
                    {destinationHubs.map(hub => {
                      const isChecked = (pkg.hubIds || []).includes(hub.id);
                      return (
                        <label
                          key={hub.id}
                          className={`flex items-center space-x-2.5 p-2.5 rounded-xl border text-xs font-bold cursor-pointer transition-all select-none ${
                            isChecked
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-950 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleHub(hub)}
                            className="w-4 h-4 rounded text-[#008972] focus:ring-[#008972] border-slate-300 cursor-pointer accent-[#008972]"
                          />
                          <span className="truncate">{hub.name}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* ROUTE SUMMARY & HUBS */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">Multi-City Circuit Route</h3>
                    <p className="text-[11px] text-slate-500">Order and nights breakdown of selected cities in this circuit.</p>
                  </div>

                  <button
                    type="button"
                    disabled={!pkg.destinationId || destinationHubs.length === 0}
                    onClick={() => {
                      const availableHub = destinationHubs.find(h => !(pkg.routeHubs || []).some(rh => rh.hubId === h.id));
                      if (availableHub) {
                        handleToggleHub(availableHub);
                      } else if (destinationHubs.length > 0) {
                        const repeatHub = destinationHubs[0];
                        const newOrder = (pkg.routeHubs || []).length + 1;
                        const newHub: TripRouteHub = {
                          id: `route-hub-${Date.now()}`,
                          hubId: repeatHub.id,
                          hubName: repeatHub.name,
                          destinationId: repeatHub.destinationId || pkg.destinationId,
                          destinationName: repeatHub.destinationName || pkg.destinationName,
                          nights: 2,
                          order: newOrder,
                          accommodationType: pkg.isLandOnly ? 'NO_ACCOMMODATION' : 'none',
                          roomsCount: 1
                        };
                        const updatedHubs = [...(pkg.routeHubs || []), newHub];
                        const totalNights = updatedHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
                        const nextHubIds = Array.from(new Set([...(pkg.hubIds || []), repeatHub.id]));
                        const nextHubNames = Array.from(new Set([...(pkg.hubNames || []), repeatHub.name]));
                        setPkg(prev => ({
                          ...prev,
                          hubIds: nextHubIds,
                          hubNames: nextHubNames,
                          routeHubs: updatedHubs,
                          durationNights: totalNights,
                          durationDays: totalNights + 1,
                          routeSummary: updatedHubs.map(h => `${h.hubName} (${h.nights}N)`)
                        }));
                      }
                    }}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed text-slate-800 rounded-xl text-xs font-bold flex items-center space-x-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add City Hub</span>
                  </button>
                </div>

                {(pkg.routeHubs || []).length === 0 ? (
                  <div className="p-4 bg-slate-50 border border-dashed border-slate-200 rounded-2xl text-xs text-slate-500 italic flex items-center space-x-2">
                    <Info className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>No hubs currently added to circuit route. Check available hubs above to add them to this package.</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {(pkg.routeHubs || []).map((hub, hubIdx) => (
                      <div key={hub.id || hubIdx} className="p-3 bg-slate-50 rounded-2xl border border-slate-200 flex items-center justify-between">
                        <div className="flex items-center space-x-2.5">
                          <span className="w-6 h-6 rounded-lg bg-slate-200 text-slate-700 flex items-center justify-center font-black text-xs">
                            {hubIdx + 1}
                          </span>
                          <div>
                            <span className="font-bold text-xs text-slate-800 block">{hub.hubName}</span>
                            <span className="text-[11px] text-slate-500 font-semibold">{hub.nights} Nights</span>
                          </div>
                        </div>

                        <div className="flex items-center space-x-1">
                          <button
                            type="button"
                            onClick={() => {
                              const newNights = Math.max(1, (hub.nights || 1) + 1);
                              const updatedHubs = (pkg.routeHubs || []).map((h, i) => i === hubIdx ? { ...h, nights: newNights } : h);
                              const totalNights = updatedHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
                              setPkg(prev => ({
                                ...prev,
                                routeHubs: updatedHubs,
                                durationNights: totalNights,
                                durationDays: totalNights + 1,
                                routeSummary: updatedHubs.map(h => `${h.hubName} (${h.nights}N)`)
                              }));
                            }}
                            className="px-2 py-0.5 bg-white border border-slate-200 rounded text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            title="Increase nights"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const newNights = Math.max(1, (hub.nights || 1) - 1);
                              const updatedHubs = (pkg.routeHubs || []).map((h, i) => i === hubIdx ? { ...h, nights: newNights } : h);
                              const totalNights = updatedHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
                              setPkg(prev => ({
                                ...prev,
                                routeHubs: updatedHubs,
                                durationNights: totalNights,
                                durationDays: totalNights + 1,
                                routeSummary: updatedHubs.map(h => `${h.hubName} (${h.nights}N)`)
                              }));
                            }}
                            className="px-2 py-0.5 bg-white border border-slate-200 rounded text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            title="Decrease nights"
                          >
                            -
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const hubToRemove = pkg.routeHubs?.[hubIdx];
                              const updatedHubs = (pkg.routeHubs || []).filter((_, i) => i !== hubIdx);
                              const totalNights = updatedHubs.reduce((sum, h) => sum + (h.nights || 0), 0);
                              const stillPresent = updatedHubs.some(h => h.hubId === hubToRemove?.hubId);
                              const nextHubIds = stillPresent 
                                ? (pkg.hubIds || []) 
                                : (pkg.hubIds || []).filter(id => id !== hubToRemove?.hubId);
                              const nextHubNames = stillPresent
                                ? (pkg.hubNames || [])
                                : (pkg.hubNames || []).filter(name => name !== hubToRemove?.hubName);
                              setPkg(prev => ({
                                ...prev,
                                hubIds: nextHubIds,
                                hubNames: nextHubNames,
                                routeHubs: updatedHubs,
                                durationNights: totalNights,
                                durationDays: Math.max(1, totalNights + 1),
                                routeSummary: updatedHubs.map(h => `${h.hubName} (${h.nights}N)`)
                              }));
                            }}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                            title="Remove city hub"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: HOTELS & ACCOMMODATIONS (COMPLETE FLEXIBILITY & LAND-ONLY MODE) */}
          {activeTab === 'ACCOMMODATION' && (
            <div className="space-y-6">
              {/* LAND-ONLY MODE CARD */}
              <div className={`p-5 rounded-3xl border transition-all ${
                pkg.isLandOnly 
                  ? 'bg-purple-950 text-white border-purple-800 shadow-md' 
                  : 'bg-white text-slate-900 border-slate-200 shadow-sm'
              }`}>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start space-x-3.5">
                    <div className={`w-10 h-10 rounded-2xl flex items-center justify-center font-black shrink-0 ${
                      pkg.isLandOnly ? 'bg-purple-500 text-white' : 'bg-slate-100 text-slate-600'
                    }`}>
                      <Luggage className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center space-x-2">
                        <h3 className="text-sm font-black">
                          Land-Only Mode (Exclude Accommodations)
                        </h3>
                        {pkg.isLandOnly && (
                          <span className="px-2 py-0.5 rounded-full bg-purple-400 text-purple-950 text-[10px] font-black uppercase">
                            Active
                          </span>
                        )}
                      </div>
                      <p className={`text-xs mt-0.5 leading-relaxed ${pkg.isLandOnly ? 'text-purple-200' : 'text-slate-500'}`}>
                        {pkg.isLandOnly
                          ? 'Land-Only Mode is active: All accommodations are marked as "Arranged by Client". Hotel charges are completely excluded from the package price, while tours, activities, and transfers remain active.'
                          : 'Enable Land-Only Mode if this package is designed strictly for ground touring, transfers, and activities without bundled hotel stays.'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleLandOnly(!pkg.isLandOnly)}
                    className={`px-4 py-2.5 rounded-2xl text-xs font-black transition-all cursor-pointer shrink-0 flex items-center space-x-2 ${
                      pkg.isLandOnly
                        ? 'bg-white text-purple-950 hover:bg-purple-100 shadow-sm'
                        : 'bg-purple-600 text-white hover:bg-purple-700'
                    }`}
                  >
                    <span>{pkg.isLandOnly ? 'Disable Land-Only Mode' : 'Enable Land-Only Mode'}</span>
                  </button>
                </div>
              </div>

              {/* ACCOMMODATION SECTIONS PER HUB */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-black text-slate-900">
                      Stay Accommodations ({pkg.routeHubs?.length || 0} Circuit Stays)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Configure accommodation arrangements for each city stay. Choose between Managed Hotels, No Accommodation, or Custom Manual Rates.
                    </p>
                  </div>
                </div>

                {(pkg.routeHubs || []).map((hub, hubIdx) => {
                  const isLandOnlyMode = !!pkg.isLandOnly;
                  const isNoAcc = isLandOnlyMode || hub.accommodationType === 'NO_ACCOMMODATION' || hub.accommodationType === 'none';
                  const isManual = hub.accommodationType === 'MANUAL' && !!hub.manualHotel;
                  const isManaged = hub.accommodationType === 'HOTEL' && !!hub.hotelId;

                  // Find matched hotel
                  const matchedHotel = hotels.find(h => h.id === hub.hotelId);
                  const matchedRoom = matchedHotel?.roomTypes?.find(r => r.id === hub.roomTypeId) || matchedHotel?.roomTypes?.[0];

                  // Filter hotels for this hub/city
                  const destinationHotels = hotels.filter(h => 
                    h.destinationId === pkg.destinationId || 
                    (h.cityName || h.city || '').toLowerCase() === (hub.hubName || '').toLowerCase()
                  );

                  return (
                    <div 
                      key={hub.id || hubIdx}
                      className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-4"
                    >
                      {/* Section Header */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex items-center space-x-3">
                          <span className="w-8 h-8 rounded-xl bg-[#008972] text-white flex items-center justify-center font-black text-xs shrink-0">
                            Stay {hubIdx + 1}
                          </span>
                          <div>
                            <h4 className="font-black text-sm text-slate-900">
                              {hub.hubName} Accommodation
                            </h4>
                            <span className="text-[11px] text-slate-500 font-semibold">
                              {hub.nights} Nights • Double Occupancy ({hub.roomsCount || 1} Room)
                            </span>
                          </div>
                        </div>

                        {/* Current Status Pill */}
                        <div>
                          {isLandOnlyMode || hub.accommodationType === 'NO_ACCOMMODATION' ? (
                            <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                              No Accommodation (Arranged by Client)
                            </span>
                          ) : isManual ? (
                            <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-900 border border-amber-200">
                              Manual Custom Rate ({hub.manualHotel?.hotelName})
                            </span>
                          ) : isManaged ? (
                            <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-900 border border-emerald-200">
                              Managed Hotel: {matchedHotel?.name}
                            </span>
                          ) : (
                            <span className="px-3 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-800 border border-rose-200">
                              Pending Selection
                            </span>
                          )}
                        </div>
                      </div>

                      {/* ACCOMMODATION MODE SELECTION (Option A, B, C) */}
                      {!isLandOnlyMode ? (
                        <div className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            {/* OPTION A: MANAGED HOTEL */}
                            <button
                              type="button"
                              onClick={() => {
                                const firstHotel = destinationHotels[0] || hotels[0];
                                updateHubAccommodation(hub.id, {
                                  accommodationType: 'HOTEL',
                                  hotelId: firstHotel?.id,
                                  roomTypeId: firstHotel?.roomTypes?.[0]?.id,
                                  mealPlan: 'Bed & Breakfast'
                                });
                              }}
                              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                                hub.accommodationType === 'HOTEL' 
                                  ? 'bg-[#008972]/10 border-[#008972] text-[#008972] shadow-xs' 
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <div className="flex items-center space-x-2">
                                <Building2 className="w-4 h-4" />
                                <span className="font-black text-xs">Option A: Managed Hotel</span>
                              </div>
                              <span className="text-[10px] text-slate-500 mt-1 block">
                                Choose from contracted master hotel inventory
                              </span>
                            </button>

                            {/* OPTION B: NO ACCOMMODATION */}
                            <button
                              type="button"
                              onClick={() => {
                                updateHubAccommodation(hub.id, {
                                  accommodationType: 'NO_ACCOMMODATION',
                                  hotelId: undefined,
                                  roomTypeId: undefined,
                                  isManualHotel: false
                                });
                              }}
                              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                                hub.accommodationType === 'NO_ACCOMMODATION' 
                                  ? 'bg-slate-900 border-slate-900 text-white shadow-xs' 
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <div className="flex items-center space-x-2">
                                <X className="w-4 h-4" />
                                <span className="font-black text-xs">Option B: No Accommodation</span>
                              </div>
                              <span className="text-[10px] text-slate-400 mt-1 block">
                                Client arranges their own stay; $0 added
                              </span>
                            </button>

                            {/* OPTION C: MANUAL HOTEL / CUSTOM RATE */}
                            <button
                              type="button"
                              onClick={() => handleOpenManualHotel(hub)}
                              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                                hub.accommodationType === 'MANUAL' 
                                  ? 'bg-amber-50 border-amber-300 text-amber-900 shadow-xs' 
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <div className="flex items-center space-x-2">
                                <Edit3 className="w-4 h-4" />
                                <span className="font-black text-xs">Option C: Manual Hotel Rate</span>
                              </div>
                              <span className="text-[10px] text-slate-500 mt-1 block">
                                Custom off-master hotel or contracted quote rate
                              </span>
                            </button>
                          </div>

                          {/* OPTION A DETAILS: Managed Hotel Configuration Fields */}
                          {hub.accommodationType === 'HOTEL' && (
                            <div className="p-4 bg-emerald-50/50 rounded-2xl border border-emerald-200 space-y-3">
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold uppercase text-emerald-900">Select Hotel</label>
                                  <select
                                    value={hub.hotelId || ''}
                                    onChange={(e) => {
                                      const selHotel = hotels.find(h => h.id === e.target.value);
                                      updateHubAccommodation(hub.id, {
                                        hotelId: selHotel?.id,
                                        roomTypeId: selHotel?.roomTypes?.[0]?.id
                                      });
                                    }}
                                    className="w-full px-3 py-2 bg-white border border-emerald-200 rounded-xl text-xs font-bold text-slate-800 outline-none cursor-pointer"
                                  >
                                    <option value="">-- Choose Hotel in {hub.hubName} --</option>
                                    {destinationHotels.map(h => (
                                      <option key={h.id} value={h.id}>
                                        {h.name} ({h.starRating}★ in {h.cityName || h.city})
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold uppercase text-emerald-900">Room Category</label>
                                  <select
                                    value={hub.roomTypeId || ''}
                                    onChange={(e) => updateHubAccommodation(hub.id, { roomTypeId: e.target.value })}
                                    className="w-full px-3 py-2 bg-white border border-emerald-200 rounded-xl text-xs font-bold text-slate-800 outline-none cursor-pointer"
                                  >
                                    {(matchedHotel?.roomTypes || [
                                      { id: 'deluxe', name: 'Deluxe King Room' },
                                      { id: 'executive', name: 'Executive Suite' }
                                    ]).map(rt => (
                                      <option key={rt.id} value={rt.id}>{rt.name}</option>
                                    ))}
                                  </select>
                                </div>

                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold uppercase text-emerald-900">Meal Plan</label>
                                  <select
                                    value={hub.mealPlan || 'Bed & Breakfast'}
                                    onChange={(e) => updateHubAccommodation(hub.id, { mealPlan: e.target.value })}
                                    className="w-full px-3 py-2 bg-white border border-emerald-200 rounded-xl text-xs font-bold text-slate-800 outline-none cursor-pointer"
                                  >
                                    <option value="Room Only">Room Only (RO)</option>
                                    <option value="Bed & Breakfast">Bed & Breakfast (BB)</option>
                                    <option value="Half Board">Half Board (HB)</option>
                                    <option value="Full Board">Full Board (FB)</option>
                                  </select>
                                </div>
                              </div>

                              {matchedHotel && (
                                <div className="flex items-center justify-between text-xs text-emerald-900 pt-1">
                                  <span>{matchedHotel.name} • {matchedHotel.address}</span>
                                  <span className="font-mono font-bold">
                                    Contracted: {formatCurrency((matchedRoom?.rates?.[0]?.rate || 250) * (hub.nights || 1), pkg.currency || 'USD')} Total Stay
                                  </span>
                                </div>
                              )}
                            </div>
                          )}

                          {/* OPTION C DETAILS: Manual Hotel Summary */}
                          {hub.accommodationType === 'MANUAL' && hub.manualHotel && (
                            <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 flex items-center justify-between">
                              <div>
                                <span className="font-black text-xs text-amber-950 block">
                                  {hub.manualHotel.hotelName} ({hub.manualHotel.roomType})
                                </span>
                                <span className="text-[11px] text-amber-800">
                                  {hub.manualHotel.mealPlanName || 'Custom Meal Plan'} • {hub.nights} Nights Stay • Basis: {hub.manualHotel.rateBasis}
                                </span>
                              </div>

                              <div className="flex items-center space-x-2">
                                <span className="font-mono font-bold text-xs text-amber-900">
                                  {formatCurrency(manualHotelToProduct(hub.manualHotel).adultNetPrice, pkg.currency || 'USD')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleOpenManualHotel(hub)}
                                  className="px-2.5 py-1 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-lg text-xs font-bold cursor-pointer"
                                >
                                  Edit Rate
                                </button>
                              </div>
                            </div>
                          )}

                          {/* OPTION B DETAILS: Arranged by client banner */}
                          {hub.accommodationType === 'NO_ACCOMMODATION' && (
                            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 text-xs text-slate-600 flex items-center justify-between">
                              <span>Client will arrange accommodation independently in {hub.hubName}.</span>
                              <span className="font-mono font-bold text-slate-500">$0.00 (Excluded)</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        /* LAND-ONLY MODE VIEW FOR THIS SECTION */
                        <div className="p-4 bg-purple-50/70 rounded-2xl border border-purple-200 flex items-center justify-between text-xs">
                          <div className="space-y-0.5">
                            <span className="font-black text-purple-950 block">
                              No Accommodation (Arranged by Client)
                            </span>
                            <p className="text-[11px] text-purple-700">
                              Land-Only Mode is active. Hotel charges for {hub.hubName} are completely excluded from the package price.
                            </p>
                          </div>
                          <span className="font-mono font-bold text-purple-900 bg-purple-100 px-3 py-1 rounded-xl">
                            $0.00 (Excluded)
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: DAY-WISE ITINERARY BUILDER */}
          {activeTab === 'ITINERARY' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    Day-Wise Circuit Itinerary Builder ({(pkg.itinerary || []).length} Days)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Construct the day-by-day program. Attach real activities, tours, private transfers, and rail passes from inventory.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const days = pkg.itinerary || [];
                    const nextDayNum = days.length + 1;
                    const hub = (pkg.routeHubs || [])[Math.min(days.length, (pkg.routeHubs || []).length - 1)];
                    const isPkgGuideEnabled = pkg.licensedGuideIncluded === true;
                    const newDay: PackageItineraryDay = {
                      dayNumber: nextDayNum,
                      title: `Day ${nextDayNum} Excursions & Discovery`,
                      hubId: hub?.hubId,
                      hubName: hub?.hubName,
                      description: isPkgGuideEnabled
                        ? `Private guided experiences, cultural discovery, and leisure in ${hub?.hubName || 'the city'}.`
                        : `Scheduled excursions, cultural discovery, and leisure in ${hub?.hubName || 'the city'}.`,
                      productIds: [],
                      mealsIncluded: { breakfast: true, lunch: false, dinner: false },
                      guideIncluded: isPkgGuideEnabled,
                      freeTime: false
                    };
                    const updated = [...days, newDay];
                    setPkg({
                      ...pkg,
                      itinerary: updated,
                      durationDays: updated.length,
                      durationNights: Math.max(0, updated.length - 1)
                    });
                    showToast(`Added Day ${nextDayNum}`, 'success');
                  }}
                  className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-black flex items-center space-x-1.5 cursor-pointer shadow-sm hover:bg-slate-800"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Day {((pkg.itinerary || []).length) + 1}</span>
                </button>
              </div>

              {/* Day List */}
              <div className="space-y-4">
                {(pkg.itinerary || []).map((day, dayIdx) => {
                  const dayProducts = (day.productIds || [])
                    .map(pid => products.find(p => p.id === pid || p.product_id === pid || p.sku === pid))
                    .filter((p): p is Product => Boolean(p));

                  return (
                    <div 
                      key={dayIdx}
                      className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-4"
                    >
                      {/* Day Header Bar */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                        <div className="flex items-center space-x-3">
                          <span className="w-8 h-8 rounded-xl bg-[#008972] text-white flex items-center justify-center font-black text-xs shrink-0">
                            {day.dayNumber}
                          </span>
                          <input
                            type="text"
                            value={day.title}
                            onChange={(e) => {
                              const copy = [...(pkg.itinerary || [])];
                              copy[dayIdx] = { ...copy[dayIdx], title: e.target.value };
                              setPkg({ ...pkg, itinerary: copy });
                            }}
                            placeholder="Day Title (e.g. Arrival in Tokyo & Evening Shinjuku Walk)"
                            className="font-bold text-slate-900 text-xs px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl w-72 sm:w-96 focus:border-[#008972] outline-none"
                          />
                        </div>

                        <div className="flex items-center space-x-2">
                          {/* City Hub Dropdown */}
                          <select
                            value={day.hubId || ''}
                            onChange={(e) => {
                              const h = cityHubs.find(ch => ch.id === e.target.value);
                              const copy = [...(pkg.itinerary || [])];
                              copy[dayIdx] = { ...copy[dayIdx], hubId: h?.id, hubName: h?.name };
                              setPkg({ ...pkg, itinerary: copy });
                            }}
                            className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
                          >
                            <option value="">Select Hub</option>
                            {(pkg.routeHubs || []).map(rh => (
                              <option key={rh.hubId} value={rh.hubId}>{rh.hubName}</option>
                            ))}
                          </select>

                          {/* Reorder Up */}
                          {dayIdx > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const copy = [...(pkg.itinerary || [])];
                                const temp = copy[dayIdx - 1];
                                copy[dayIdx - 1] = copy[dayIdx];
                                copy[dayIdx] = temp;
                                // renumber
                                const renumbered = copy.map((d, i) => ({ ...d, dayNumber: i + 1 }));
                                setPkg({ ...pkg, itinerary: renumbered });
                              }}
                              className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg cursor-pointer"
                              title="Move Day Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Reorder Down */}
                          {dayIdx < (pkg.itinerary || []).length - 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const copy = [...(pkg.itinerary || [])];
                                const temp = copy[dayIdx + 1];
                                copy[dayIdx + 1] = copy[dayIdx];
                                copy[dayIdx] = temp;
                                // renumber
                                const renumbered = copy.map((d, i) => ({ ...d, dayNumber: i + 1 }));
                                setPkg({ ...pkg, itinerary: renumbered });
                              }}
                              className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg cursor-pointer"
                              title="Move Day Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Delete Day */}
                          <button
                            type="button"
                            onClick={() => {
                              const copy = (pkg.itinerary || []).filter((_, i) => i !== dayIdx);
                              const renumbered = copy.map((d, i) => ({ ...d, dayNumber: i + 1 }));
                              setPkg({
                                ...pkg,
                                itinerary: renumbered,
                                durationDays: Math.max(1, renumbered.length),
                                durationNights: Math.max(0, renumbered.length - 1)
                              });
                            }}
                            className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                            title="Remove Day"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Day Narrative Description */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase text-slate-400">Day Narrative / Itinerary Notes</label>
                        <textarea
                          rows={2}
                          value={day.description}
                          onChange={(e) => {
                            const copy = [...(pkg.itinerary || [])];
                            copy[dayIdx] = { ...copy[dayIdx], description: e.target.value };
                            setPkg({ ...pkg, itinerary: copy });
                          }}
                          placeholder="Describe the morning activities, transfers, guided sights, and evening program..."
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none focus:border-[#008972]"
                        />
                      </div>

                      {/* Attached Services & Activities */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] font-bold uppercase text-slate-400 flex items-center space-x-1">
                            <Sparkles className="w-3 h-3 text-[#008972]" />
                            <span>Included Services & Products (Tours, Transfers, Rail)</span>
                          </label>

                          <button
                            type="button"
                            onClick={() => {
                              setProductSelectorDayIdx(dayIdx);
                              setProductSearchQuery('');
                              setProductCategoryFilter('ALL');
                            }}
                            className="px-2.5 py-1 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 rounded-lg text-xs font-bold flex items-center space-x-1 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Add Product from Inventory</span>
                          </button>
                        </div>

                        {dayProducts.length === 0 ? (
                          <p className="text-[11px] text-slate-400 italic bg-slate-50 p-3 rounded-2xl border border-dashed border-slate-200">
                            No products attached yet for Day {day.dayNumber}. Click "+ Add Product from Inventory" to attach tours, private chauffeur transfers, or rail.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {dayProducts.map((prod, prodIdx) => (
                              <div 
                                key={prod.id}
                                className="p-2.5 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between"
                              >
                                <div className="min-w-0 pr-2">
                                  <div className="flex items-center space-x-1.5">
                                    <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-bold uppercase">
                                      #{prodIdx + 1} • {prod.category}
                                    </span>
                                    <span className="font-bold text-xs text-slate-800 truncate block">
                                      {prod.name}
                                    </span>
                                  </div>
                                  <span className="text-[10px] text-slate-500 font-mono">
                                    {formatCurrency(prod.adultNetPrice || 0, prod.currency || 'USD')} • {prod.duration || 'Flexible'}
                                  </span>
                                </div>

                                <div className="flex items-center space-x-1 shrink-0">
                                  {prodIdx > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const copy = [...(pkg.itinerary || [])];
                                        const ids = [...(copy[dayIdx].productIds || [])];
                                        const tmp = ids[prodIdx - 1];
                                        ids[prodIdx - 1] = ids[prodIdx];
                                        ids[prodIdx] = tmp;
                                        copy[dayIdx] = { ...copy[dayIdx], productIds: ids };
                                        setPkg({ ...pkg, itinerary: copy });
                                      }}
                                      className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                                      title="Move earlier in day"
                                    >
                                      <ArrowUp className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {prodIdx < dayProducts.length - 1 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const copy = [...(pkg.itinerary || [])];
                                        const ids = [...(copy[dayIdx].productIds || [])];
                                        const tmp = ids[prodIdx + 1];
                                        ids[prodIdx + 1] = ids[prodIdx];
                                        ids[prodIdx] = tmp;
                                        copy[dayIdx] = { ...copy[dayIdx], productIds: ids };
                                        setPkg({ ...pkg, itinerary: copy });
                                      }}
                                      className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                                      title="Move later in day"
                                    >
                                      <ArrowDown className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const copy = [...(pkg.itinerary || [])];
                                      copy[dayIdx] = {
                                        ...copy[dayIdx],
                                        productIds: (copy[dayIdx].productIds || []).filter(id => id !== prod.id)
                                      };
                                      // sync top-level productIds
                                      const allIds = Array.from(new Set(copy.flatMap(d => d.productIds || [])));
                                      setPkg({ ...pkg, itinerary: copy, productIds: allIds });
                                    }}
                                    className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                                    title="Remove product"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Meals & Guide Toggles */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
                        <div className="flex items-center space-x-4">
                          <span className="text-[10px] font-bold uppercase text-slate-400">Meals Included:</span>
                          <label className="flex items-center space-x-1.5 text-slate-700 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={day.mealsIncluded?.breakfast ?? true}
                              onChange={(e) => {
                                const copy = [...(pkg.itinerary || [])];
                                copy[dayIdx] = {
                                  ...copy[dayIdx],
                                  mealsIncluded: {
                                    breakfast: e.target.checked,
                                    lunch: !!copy[dayIdx].mealsIncluded?.lunch,
                                    dinner: !!copy[dayIdx].mealsIncluded?.dinner
                                  }
                                };
                                setPkg({ ...pkg, itinerary: copy });
                              }}
                              className="rounded text-[#008972]"
                            />
                            <span>Breakfast</span>
                          </label>

                          <label className="flex items-center space-x-1.5 text-slate-700 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={day.mealsIncluded?.lunch ?? false}
                              onChange={(e) => {
                                const copy = [...(pkg.itinerary || [])];
                                copy[dayIdx] = {
                                  ...copy[dayIdx],
                                  mealsIncluded: {
                                    breakfast: !!copy[dayIdx].mealsIncluded?.breakfast,
                                    lunch: e.target.checked,
                                    dinner: !!copy[dayIdx].mealsIncluded?.dinner
                                  }
                                };
                                setPkg({ ...pkg, itinerary: copy });
                              }}
                              className="rounded text-[#008972]"
                            />
                            <span>Lunch</span>
                          </label>

                          <label className="flex items-center space-x-1.5 text-slate-700 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={day.mealsIncluded?.dinner ?? false}
                              onChange={(e) => {
                                const copy = [...(pkg.itinerary || [])];
                                copy[dayIdx] = {
                                  ...copy[dayIdx],
                                  mealsIncluded: {
                                    breakfast: !!copy[dayIdx].mealsIncluded?.breakfast,
                                    lunch: !!copy[dayIdx].mealsIncluded?.lunch,
                                    dinner: e.target.checked
                                  }
                                };
                                setPkg({ ...pkg, itinerary: copy });
                              }}
                              className="rounded text-[#008972]"
                            />
                            <span>Dinner</span>
                          </label>
                        </div>

                        <div>
                          <label className="flex items-center space-x-1.5 text-slate-700 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={pkg.licensedGuideIncluded === true && day.guideIncluded === true}
                              onChange={(e) => {
                                const isChecked = e.target.checked;
                                const copy = [...(pkg.itinerary || [])];
                                copy[dayIdx] = { ...copy[dayIdx], guideIncluded: isChecked };
                                const anyDayNowEnabled = copy.some((d) => d.guideIncluded === true);
                                setPkg({
                                  ...pkg,
                                  licensedGuideIncluded: anyDayNowEnabled,
                                  licensedGuideAuditStatus: 'EXPLICIT',
                                  itinerary: copy,
                                  highlights: sanitizePackageGuideTextList(pkg.highlights, anyDayNowEnabled),
                                  inclusions: sanitizePackageGuideTextList(pkg.inclusions, anyDayNowEnabled)
                                });
                              }}
                              className="rounded text-[#008972]"
                            />
                            <span>Licensed Guide Service Included</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 4: PRICING ENGINE & CURRENCY INTEGRATION */}
          {activeTab === 'PRICING' && (
            <div className="space-y-6">
              {/* Centralized Engine Header */}
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h3 className="text-base font-black text-slate-900 flex items-center space-x-2">
                      <DollarSign className="w-5 h-5 text-[#008972]" />
                      <span>Centralized Pricing Engine & Margin Control</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Authoritative pricing calculated directly from configured itinerary services and accommodations using centralized commercial margin rules.
                    </p>
                  </div>

                  <div className="flex items-center space-x-3">
                    <div className="flex items-center space-x-2 bg-slate-50 border border-slate-200 rounded-2xl px-3 py-1.5">
                      <label className="text-xs font-bold text-slate-600">Display Currency:</label>
                      <select
                        value={pkg.currency || 'USD'}
                        onChange={(e) => setPkg({ ...pkg, currency: e.target.value as CurrencyCode })}
                        className="bg-transparent text-xs font-black text-slate-900 outline-none cursor-pointer"
                      >
                        {SUPPORTED_CURRENCIES.map(curr => (
                          <option key={curr.code} value={curr.code}>{curr.code} ({curr.name})</option>
                        ))}
                      </select>
                    </div>

                    <span className="px-3 py-1.5 rounded-2xl bg-emerald-50 text-[#008972] border border-emerald-200 text-xs font-extrabold flex items-center space-x-1.5 shadow-2xs">
                      <Sparkles className="w-3.5 h-3.5 text-[#00C6A6]" />
                      <span>Dynamic Centralized Margins</span>
                    </span>
                  </div>
                </div>

                {/* Centralized Architecture Notice */}
                <div className="p-4 bg-teal-50/70 rounded-2xl border border-teal-200/80 flex items-start space-x-3 text-xs text-teal-900">
                  <CheckCircle2 className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-teal-950">
                      Centralized Margin Control Enforced
                    </p>
                    <p className="text-teal-800 text-[11px] leading-relaxed">
                      All component margins are derived directly from underlying Product Master records and Centralized Margin rules. Manual package-level fixed margins, Replace Base Margin, and Add to Existing Margin are removed to prevent double-margin stacking.
                    </p>
                  </div>
                </div>

                {/* Warnings / Flags */}
                {calculatedPricing.incompleteWarnings.length > 0 && (
                  <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 space-y-1 text-xs text-amber-900">
                    <div className="flex items-center space-x-1.5 font-bold">
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                      <span>Pricing Warnings (Incomplete Line Items)</span>
                    </div>
                    <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-800">
                      {calculatedPricing.incompleteWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* ROLE-BASED PRICING PREVIEW BANNER (Admin Sees Both Nett & Selling Price) */}
              <div className="bg-slate-900 text-white rounded-3xl p-6 border border-slate-800 shadow-lg space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div className="flex items-center space-x-2">
                    <Sparkles className="w-4 h-4 text-[#00C6A6]" />
                    <span className="text-xs font-black uppercase tracking-wider text-slate-200">Package Pricing Summary</span>
                  </div>
                  <span className="text-[10px] font-mono text-emerald-400 bg-emerald-950/80 border border-emerald-800 px-2 py-0.5 rounded-full">
                    Engine: Live Centralized
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-6">
                  {/* Card 1: Nett Cost */}
                  <div className="bg-slate-800/60 p-4 rounded-2xl border border-slate-700/60">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block tracking-wider">
                      Wholesale Nett Cost (Internal Only)
                    </span>
                    <span className="text-2xl font-black font-mono text-white mt-1 block">
                      {formatCurrency(calculatedPricing.totalNetTarget, pkg.currency || 'USD')}
                    </span>
                    <span className="text-[10px] text-slate-400 mt-1 block">
                      Services: {formatCurrency(calculatedPricing.servicesNetTarget, pkg.currency || 'USD')} • Hotels: {formatCurrency(calculatedPricing.hotelsNetTarget, pkg.currency || 'USD')}
                    </span>
                  </div>

                  {/* Card 2: B2B Selling Price */}
                  <div className="bg-emerald-950/40 p-4 rounded-2xl border border-emerald-700/60">
                    <span className="text-[10px] font-bold uppercase text-emerald-300 block tracking-wider">
                      B2B Agent Selling Price
                    </span>
                    <span className="text-2xl font-black font-mono text-[#00C6A6] mt-1 block">
                      {formatCurrency(calculatedPricing.b2bPriceTarget, pkg.currency || 'USD')}
                    </span>
                    <span className="text-[10px] text-emerald-300/80 mt-1 block">
                      Sum of Component B2B Selling Prices
                    </span>
                  </div>

                  {/* Card 3: Retail Price */}
                  <div className="bg-amber-950/40 p-4 rounded-2xl border border-amber-700/60">
                    <span className="text-[10px] font-bold uppercase text-amber-300 block tracking-wider">
                      Published Retail Price
                    </span>
                    <span className="text-2xl font-black font-mono text-amber-300 mt-1 block">
                      {formatCurrency(calculatedPricing.retailPriceTarget, pkg.currency || 'USD')}
                    </span>
                    <span className="text-[10px] text-amber-300/80 mt-1 block">
                      Sum of Component Retail Selling Prices
                    </span>
                  </div>

                  {/* Card 4: Total Margin */}
                  <div className="bg-teal-950/40 p-4 rounded-2xl border border-teal-700/60">
                    <span className="text-[10px] font-bold uppercase text-teal-300 block tracking-wider">
                      Total Centralized Margin
                    </span>
                    <span className="text-2xl font-black font-mono text-teal-200 mt-1 block">
                      +{formatCurrency(calculatedPricing.markupAmountTarget, pkg.currency || 'USD')}
                    </span>
                    <span className="text-[10px] text-teal-300/80 mt-1 block">
                      Effective Margin: {calculatedPricing.effectiveMarkupPercent}%
                    </span>
                  </div>
                </div>
              </div>

              {/* COMPONENT-BY-COMPONENT PRICING & MARGIN BREAKDOWN TABLE */}
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
                      <Layers className="w-4 h-4 text-[#008972]" />
                      <span>Component-by-Component Pricing & Margin Breakdown</span>
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Admin view showing underlying supplier Nett Price and Centralized Selling Price for every component.
                    </p>
                  </div>
                  <span className="text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1 rounded-full">
                    {calculatedPricing.componentBreakdown.length} {calculatedPricing.componentBreakdown.length === 1 ? 'Component' : 'Components'}
                  </span>
                </div>

                {calculatedPricing.componentBreakdown.length === 0 ? (
                  <div className="py-12 text-center text-slate-400 text-xs">
                    <Package className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                    <p className="font-bold text-slate-600">No components added to this package yet</p>
                    <p className="mt-1">Add excursions, transfers, or hotels in the Itinerary and Route & Stays tabs to see live pricing.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] font-bold uppercase text-slate-400 bg-slate-50/70">
                          <th className="py-2.5 px-3">Component / Service</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3">Day / Hub</th>
                          <th className="py-2.5 px-3 text-right">Nett Price (Cost)</th>
                          <th className="py-2.5 px-3 text-right">Centralized Margin</th>
                          <th className="py-2.5 px-3 text-right text-emerald-800">B2B Selling Price</th>
                          <th className="py-2.5 px-3 text-right text-amber-800">Retail Price</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {calculatedPricing.componentBreakdown.map((item, idx) => (
                          <tr key={`${item.id}-${idx}`} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-3 px-3">
                              <div className="font-bold text-slate-900">{item.name}</div>
                              <div className="text-[11px] text-slate-400">{item.category}</div>
                            </td>
                            <td className="py-3 px-3">
                              <span className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                item.type === 'HOTEL' 
                                  ? 'bg-amber-100 text-amber-800' 
                                  : 'bg-teal-100 text-teal-800'
                              }`}>
                                {item.type === 'HOTEL' ? 'Accommodation' : 'Ground Service'}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-slate-600 text-[11px]">
                              {item.dayNumber ? `Day ${item.dayNumber}` : ''}
                              {item.dayNumber && item.hubName ? ' • ' : ''}
                              {item.hubName || '—'}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-slate-700">
                              {formatCurrency(item.netPrice, item.currency)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-600">
                              <span className="font-bold text-teal-700">+{formatCurrency(item.marginAmount, item.currency)}</span>
                              <span className="text-[10px] text-slate-400 block">({item.marginPercent}%)</span>
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-black text-[#008972]">
                              {formatCurrency(item.sellingPrice, item.currency)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-amber-700">
                              {formatCurrency(item.retailPrice, item.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-slate-300 bg-slate-50 font-black text-xs">
                          <td className="py-3.5 px-3 uppercase text-slate-900" colSpan={3}>
                            Total Package Commercials (Sum of Components)
                          </td>
                          <td className="py-3.5 px-3 text-right font-mono text-slate-900">
                            {formatCurrency(calculatedPricing.totalNetTarget, pkg.currency || 'USD')}
                          </td>
                          <td className="py-3.5 px-3 text-right font-mono text-teal-800">
                            +{formatCurrency(calculatedPricing.markupAmountTarget, pkg.currency || 'USD')}
                            <span className="text-[10px] font-normal text-slate-500 block">({calculatedPricing.effectiveMarkupPercent}%)</span>
                          </td>
                          <td className="py-3.5 px-3 text-right font-mono text-lg text-[#008972]">
                            {formatCurrency(calculatedPricing.b2bPriceTarget, pkg.currency || 'USD')}
                          </td>
                          <td className="py-3.5 px-3 text-right font-mono text-amber-700">
                            {formatCurrency(calculatedPricing.retailPriceTarget, pkg.currency || 'USD')}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: INCLUSIONS, EXCLUSIONS, NOTES & POLICIES */}
          {activeTab === 'POLICIES' && (
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center space-x-2">
                  <Tag className="w-4 h-4 text-[#008972]" />
                  <span>Highlights, Inclusions, Notes & Cancellation Policy</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Package terms, inclusions, exclusions, and duty management guidelines.
                </p>
              </div>

              {/* Highlights */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700">Package Highlights (Bullet Points)</label>
                  <button
                    type="button"
                    onClick={() => setPkg({
                      ...pkg,
                      highlights: [...(pkg.highlights || []), 'Exclusive luxury circuit feature']
                    })}
                    className="px-2.5 py-1 bg-slate-100 text-slate-800 rounded-lg text-xs font-bold cursor-pointer"
                  >
                    + Add Highlight
                  </button>
                </div>

                <div className="space-y-2">
                  {(pkg.highlights || []).map((hl, idx) => (
                    <div key={idx} className="flex items-center space-x-2">
                      <input
                        type="text"
                        value={hl}
                        onChange={(e) => {
                          const copy = [...(pkg.highlights || [])];
                          copy[idx] = e.target.value;
                          setPkg({ ...pkg, highlights: copy });
                        }}
                        className="flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const copy = (pkg.highlights || []).filter((_, i) => i !== idx);
                          setPkg({ ...pkg, highlights: copy });
                        }}
                        className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Inclusions & Exclusions */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-emerald-900">Included Services</label>
                    <button
                      type="button"
                      onClick={() => setPkg({
                        ...pkg,
                        inclusions: [...(pkg.inclusions || []), 'Included service item']
                      })}
                      className="px-2 py-0.5 bg-emerald-50 text-emerald-800 rounded text-[11px] font-bold cursor-pointer"
                    >
                      + Add Included
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {(pkg.inclusions || []).map((inc, idx) => (
                      <div key={idx} className="flex items-center space-x-1.5">
                        <input
                          type="text"
                          value={inc}
                          onChange={(e) => {
                            const copy = [...(pkg.inclusions || [])];
                            copy[idx] = e.target.value;
                            setPkg({ ...pkg, inclusions: copy });
                          }}
                          className="flex-1 px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const copy = (pkg.inclusions || []).filter((_, i) => i !== idx);
                            setPkg({ ...pkg, inclusions: copy });
                          }}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-rose-900">Excluded Services</label>
                    <button
                      type="button"
                      onClick={() => setPkg({
                        ...pkg,
                        exclusions: [...(pkg.exclusions || []), 'Excluded service item']
                      })}
                      className="px-2 py-0.5 bg-rose-50 text-rose-800 rounded text-[11px] font-bold cursor-pointer"
                    >
                      + Add Excluded
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {(pkg.exclusions || []).map((exc, idx) => (
                      <div key={idx} className="flex items-center space-x-1.5">
                        <input
                          type="text"
                          value={exc}
                          onChange={(e) => {
                            const copy = [...(pkg.exclusions || [])];
                            copy[idx] = e.target.value;
                            setPkg({ ...pkg, exclusions: copy });
                          }}
                          className="flex-1 px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const copy = (pkg.exclusions || []).filter((_, i) => i !== idx);
                            setPkg({ ...pkg, exclusions: copy });
                          }}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Cancellation Policy & Important Notes */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Cancellation Policy</label>
                  <textarea
                    rows={3}
                    value={pkg.cancellationPolicy || ''}
                    onChange={(e) => setPkg({ ...pkg, cancellationPolicy: e.target.value })}
                    placeholder="e.g. Free cancellation up to 30 days prior to arrival. 50% deposit fee within 15-29 days."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Important Information / Travel Advisory</label>
                  <textarea
                    rows={3}
                    value={pkg.importantInformation || ''}
                    onChange={(e) => setPkg({ ...pkg, importantInformation: e.target.value })}
                    placeholder="e.g. Passport validity must exceed 6 months. Visa requirements and local city taxes."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none"
                  />
                </div>
              </div>

              {/* SYNCHRONISED DESTINATION-LEVEL COMMERCIAL QUOTATION TERMS (SINGLE SOURCE OF TRUTH) */}
              <div className="pt-5 border-t border-slate-100 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center space-x-2">
                      <ShieldCheck className="w-4 h-4 text-[#008972]" />
                      <span>Synchronised Destination-Level Terms & Conditions</span>
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Automatically inherited from Admin CMS → Destinations → Commercial Quotation Terms (single source of truth). Read-only here; updates published at Destination level automatically sync to new quotations.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleRefreshDestinationTerms}
                    disabled={termsSyncLoading}
                    className="self-start sm:self-auto px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-[11px] font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${termsSyncLoading ? 'animate-spin' : ''}`} />
                    <span>{termsSyncLoading ? 'Syncing...' : 'Refresh Latest Terms'}</span>
                  </button>
                </div>

                {livePackageTerms.missingTargets.length > 0 && (
                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 space-y-1.5">
                    <div className="flex items-center space-x-2 text-xs font-black text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Destination Terms Missing — Action Required in Destination CMS</span>
                    </div>
                    <p className="text-[11px] text-amber-900 leading-relaxed">
                      No published Destination-level Commercial Quotation Terms are configured for:{' '}
                      <strong>{livePackageTerms.missingTargets.map((m) => m.targetName).join(', ')}</strong>.
                      Generic or unrelated destination terms will <strong>NOT</strong> be substituted. Configure and publish Terms & Conditions under Admin CMS → Destinations → Commercial Quotation Terms.
                    </p>
                  </div>
                )}

                {livePackageTerms.resolvedEntries.length > 0 && (
                  <div className="space-y-3">
                    {livePackageTerms.resolvedEntries.map((entry) => (
                      <div
                        key={entry.targetId}
                        className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                          <div className="flex items-center space-x-2">
                            <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                              Synced
                            </span>
                            <h4 className="text-xs font-black text-slate-900">
                              {entry.targetName} — Commercial Quotation Terms
                            </h4>
                          </div>
                          <span className="text-[10px] font-mono font-bold text-slate-500">
                            Version v{entry.version} • {entry.sections.length} Section{entry.sections.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="max-h-72 overflow-y-auto pr-1 text-xs text-slate-700">
                          <RichTextRenderer content={entry.htmlText} className="leading-relaxed" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 6: SEO & PUBLISHING */}
          {activeTab === 'SEO_PUBLISH' && (
            <div className="space-y-6">
              {/* Publication Status Selector */}
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
                <label className="text-xs font-bold text-slate-900 block">Publishing Status *</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { id: 'PUBLISHED', label: 'Published Live', color: 'emerald' },
                    { id: 'DRAFT', label: 'Draft Template', color: 'amber' },
                    { id: 'REVIEW', label: 'In Review', color: 'blue' },
                    { id: 'ARCHIVED', label: 'Archived', color: 'slate' }
                  ].map(st => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setPkg({
                        ...pkg,
                        status: st.id as PackageStatus,
                        isPublished: st.id === 'PUBLISHED'
                      })}
                      className={`p-3 rounded-2xl border text-xs font-bold transition-all cursor-pointer text-center ${
                        pkg.status === st.id
                          ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Pre-Publish Checklist */}
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-3">
                <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">
                  Pre-Publishing Validation Checklist
                </h3>
                <div className="space-y-2">
                  {[
                    { label: 'Package Title and URL slug configured', passed: !!pkg.title.trim() && !!pkg.slug },
                    { label: 'Destination assigned', passed: !!pkg.destinationId },
                    { label: 'Day-Wise Itinerary created', passed: (pkg.itinerary || []).length > 0 },
                    { 
                      label: pkg.isLandOnly ? 'Land-Only Mode enabled (No accommodation charges)' : 'Accommodations configured for all stays', 
                      passed: pkg.isLandOnly || !(pkg.routeHubs || []).some(h => h.accommodationType === 'none')
                    },
                    { label: 'Pricing Engine calculation complete', passed: calculatedPricing.isComplete }
                  ].map((check, i) => (
                    <div key={i} className="flex items-center space-x-2 text-xs">
                      {check.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                      )}
                      <span className={check.passed ? 'text-slate-800 font-semibold' : 'text-amber-800 font-semibold'}>
                        {check.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* SEO Tab */}
              <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
                <EntitySEOSettingsTab
                  entityType="PACKAGE"
                  entity={{
                    ...pkg,
                    name: pkg.title,
                    description: pkg.description || pkg.tagline
                  }}
                  seo={pkg.seo as EntitySEO}
                  onChange={(newSeo) => setPkg({
                    ...pkg,
                    seo: newSeo,
                    slug: newSeo.slug || pkg.slug
                  })}
                />
              </div>
            </div>
          )}

          {/* TAB 7: LIVE INTERACTIVE PREVIEW */}
          {activeTab === 'PREVIEW' && (
            <div className="bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden space-y-6">
              {/* Hero Banner */}
              <div className="relative h-64 sm:h-80 w-full overflow-hidden bg-slate-900">
                <img 
                  src={pkg.heroImage || 'https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?q=80&w=1200'} 
                  alt={pkg.title}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/40 to-transparent" />

                <div className="absolute top-4 left-4 flex flex-wrap gap-2">
                  <span className="px-3 py-1 rounded-full bg-[#008972] text-white text-xs font-black uppercase tracking-wider">
                    {pkg.destinationName}
                  </span>
                  <span className="px-3 py-1 rounded-full bg-white/20 backdrop-blur-md text-white text-xs font-bold uppercase">
                    {pkg.durationDays} Days / {pkg.durationNights} Nights Circuit
                  </span>
                  {pkg.isLandOnly && (
                    <span className="px-3 py-1 rounded-full bg-purple-500 text-white text-xs font-black uppercase">
                      Land-Only Package
                    </span>
                  )}
                </div>

                <div className="absolute bottom-4 left-4 right-4 text-white">
                  <h1 className="text-xl sm:text-2xl font-black">{pkg.title}</h1>
                  <p className="text-xs text-slate-200 mt-1 max-w-2xl">{pkg.tagline || pkg.description}</p>
                </div>
              </div>

              {/* Preview Body */}
              <div className="p-6 space-y-6">
                {/* Highlights */}
                {(pkg.highlights || []).length > 0 && (
                  <div className="space-y-3">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-400">Key Highlights</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {pkg.highlights.map((hl, i) => (
                        <div key={i} className="p-3 bg-emerald-50 rounded-2xl border border-emerald-100 flex items-start space-x-2 text-xs font-semibold text-slate-800">
                          <CheckCircle2 className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
                          <span>{hl}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Day-by-Day Preview */}
                <div className="space-y-4">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-400">Day-by-Day Itinerary</h4>
                  {(pkg.itinerary || []).map((day, i) => (
                    <div key={i} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-black text-xs text-slate-900">
                          Day {day.dayNumber}: {day.title}
                        </span>
                        {day.hubName && (
                          <span className="text-[10px] font-bold text-slate-500 uppercase bg-slate-200 px-2 py-0.5 rounded">
                            {day.hubName}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">{day.description}</p>
                      
                      {/* Products on this day */}
                      {(day.productIds || []).length > 0 && (
                        <div className="pt-2 border-t border-slate-200/80 flex flex-wrap gap-1.5">
                          {day.productIds.map(pid => {
                            const p = products.find(prod => prod.id === pid);
                            if (!p) return null;
                            return (
                              <span key={pid} className="px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-700">
                                {p.name} ({p.category})
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Accommodations Preview */}
                <div className="space-y-3">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-400">Featured Accommodations</h4>
                  {pkg.isLandOnly ? (
                    <div className="p-4 bg-purple-50 rounded-2xl border border-purple-200 text-xs text-purple-900 font-semibold">
                      Accommodation is arranged independently by the client. Land-Only circuit includes {pkg.licensedGuideIncluded === true ? 'licensed guide service, ' : ''}ground transfers, and scheduled itinerary services.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(pkg.routeHubs || []).map((hub, i) => (
                        <div key={i} className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs">
                          <span className="text-[10px] font-bold uppercase text-slate-400 block">{hub.hubName} ({hub.nights} Nights)</span>
                          {hub.accommodationType === 'NO_ACCOMMODATION' ? (
                            <span className="font-bold text-slate-700">Arranged by Client</span>
                          ) : hub.accommodationType === 'MANUAL' && hub.manualHotel ? (
                            <span className="font-bold text-slate-900">{hub.manualHotel.hotelName} ({hub.manualHotel.roomType})</span>
                          ) : (
                            <span className="font-bold text-slate-900">{hotels.find(h => h.id === hub.hotelId)?.name || 'Contracted Luxury Hotel'}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Synchronised Destination Terms Preview */}
                <div className="space-y-3">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-400">Destination Commercial Quotation Terms</h4>
                  {livePackageTerms.resolvedEntries.length > 0 ? (
                    <div className="space-y-2.5">
                      {livePackageTerms.resolvedEntries.map((entry) => (
                        <div key={entry.targetId} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                          <div className="flex items-center justify-between text-xs font-black text-slate-900">
                            <span>{entry.targetName} — Commercial Quotation Terms</span>
                            <span className="text-[10px] font-mono text-slate-500">v{entry.version}</span>
                          </div>
                          <RichTextRenderer content={entry.htmlText} className="text-xs text-slate-700 leading-relaxed" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 text-xs text-amber-900 font-semibold">
                      Destination-level Commercial Quotation Terms are not yet configured for {livePackageTerms.missingTargets.map((m) => m.targetName).join(', ') || pkg.destinationName}.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

        </div>
      </div>

      {/* PRODUCT INVENTORY SELECTOR MODAL */}
      {productSelectorDayIdx !== null && (
        <div className="fixed inset-0 z-60 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[85vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-black text-sm text-slate-900">
                  Add Service to Day {(productSelectorDayIdx ?? 0) + 1}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Select master products from contracted inventory for {pkg.destinationName}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProductSelectorDayIdx(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filter Bar */}
            <div className="p-4 border-b border-slate-100 flex items-center space-x-2 bg-slate-50">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 absolute left-3 top-3 text-slate-400" />
                <input
                  type="text"
                  value={productSearchQuery}
                  onChange={(e) => setProductSearchQuery(e.target.value)}
                  placeholder="Search products by name, sku, city..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 outline-none"
                />
              </div>

              <select
                value={productCategoryFilter}
                onChange={(e) => setProductCategoryFilter(e.target.value)}
                className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
              >
                <option value="ALL">All Categories</option>
                <option value="Tours & Experiences">Tours & Experiences</option>
                <option value="Transfers">Transfers</option>
                <option value="Rail">Rail / Shinkansen</option>
                <option value="Rail Passes & Tickets">Rail Passes & Tickets</option>
                <option value="Travel Services">Travel Services</option>
              </select>
            </div>

            {/* Product List */}
            <div className="p-4 overflow-y-auto flex-1 space-y-2">
              {products
                .filter(p => {
                  const matchesDest = p.destinationId === pkg.destinationId || (p.destinationName || '').toLowerCase() === (pkg.destinationName || '').toLowerCase();
                  const pCatLower = (p.category || '').toLowerCase();
                  const pTypeLower = (p.productType || '').toLowerCase();
                  const matchesCat =
                    productCategoryFilter === 'ALL' ||
                    p.category === productCategoryFilter ||
                    (
                      (productCategoryFilter === 'Rail' || productCategoryFilter === 'Rail Passes & Tickets') &&
                      (pCatLower.includes('rail') || pCatLower.includes('shinkansen') || pTypeLower.includes('rail') || pTypeLower.includes('shinkansen'))
                    );
                  const q = productSearchQuery.toLowerCase();
                  const matchesQ = !q || p.name.toLowerCase().includes(q) || (p.city || '').toLowerCase().includes(q);
                  return matchesDest && matchesCat && matchesQ;
                })
                .map(prod => {
                  const isAlreadyAdded = ((pkg.itinerary || [])[productSelectorDayIdx]?.productIds || []).includes(prod.id);
                  return (
                    <div 
                      key={prod.id}
                      className="p-3 bg-slate-50 hover:bg-slate-100 rounded-2xl border border-slate-200 flex items-center justify-between transition-colors"
                    >
                      <div className="min-w-0 pr-3">
                        <div className="flex items-center space-x-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-bold uppercase">
                            {prod.category}
                          </span>
                          <span className="font-bold text-xs text-slate-900 truncate block">
                            {prod.name}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500">
                          {prod.city || 'Citywide'} • {formatCurrency(prod.adultNetPrice || 0, prod.currency || 'USD')} • {prod.duration || 'Flexible'}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={isAlreadyAdded}
                        onClick={() => {
                          const copy = [...(pkg.itinerary || [])];
                          const curr = copy[productSelectorDayIdx].productIds || [];
                          copy[productSelectorDayIdx] = {
                            ...copy[productSelectorDayIdx],
                            productIds: [...curr, prod.id]
                          };
                          const allIds = Array.from(new Set(copy.flatMap(d => d.productIds || [])));
                          setPkg({ ...pkg, itinerary: copy, productIds: allIds });
                          setProductSelectorDayIdx(null);
                          showToast(`Attached "${prod.name}" to Day ${productSelectorDayIdx + 1}`, 'success');
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                          isAlreadyAdded
                            ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                            : 'bg-[#008972] text-white hover:bg-[#007460]'
                        }`}
                      >
                        {isAlreadyAdded ? 'Added' : 'Attach'}
                      </button>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* OPTION C: MANUAL HOTEL MODAL */}
      {manualHotelModalOpen && (
        <div className="fixed inset-0 z-60 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-black text-sm text-slate-900">
                  Option C: Manual Hotel / Custom Rate
                </h3>
                <p className="text-[11px] text-slate-500">
                  Configure custom accommodation rate specific to this package.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualHotelModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-700">Hotel Name *</label>
                <input
                  type="text"
                  value={manualHotelForm.hotelName}
                  onChange={(e) => setManualHotelForm({ ...manualHotelForm, hotelName: e.target.value })}
                  placeholder="e.g. Hoshinoya Kyoto Ryokan"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-900 outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-700">City / Destination</label>
                  <input
                    type="text"
                    value={manualHotelForm.city}
                    onChange={(e) => setManualHotelForm({ ...manualHotelForm, city: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700">Room Category</label>
                  <input
                    type="text"
                    value={manualHotelForm.roomType}
                    onChange={(e) => setManualHotelForm({ ...manualHotelForm, roomType: e.target.value })}
                    placeholder="e.g. Riverside Suite"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700">Native Rate ({manualHotelForm.rateCurrency || 'USD'})</label>
                  <input
                    type="number"
                    min="0"
                    value={manualHotelForm.ratePerNight}
                    onChange={(e) => setManualHotelForm({ ...manualHotelForm, ratePerNight: parseFloat(e.target.value) || 0 })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-slate-900 outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700">Rate Basis</label>
                  <select
                    value={manualHotelForm.rateBasis || 'PER_ROOM_PER_NIGHT'}
                    onChange={(e) => setManualHotelForm({ ...manualHotelForm, rateBasis: e.target.value as any })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 outline-none cursor-pointer"
                  >
                    <option value="PER_ROOM_PER_NIGHT">Per Room / Night</option>
                    <option value="TOTAL_STAY">Total Stay (Lump Sum)</option>
                    <option value="PER_PERSON_PER_NIGHT">Per Person / Night</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700">Meal Plan Description</label>
                <input
                  type="text"
                  value={manualHotelForm.mealPlanName || ''}
                  onChange={(e) => setManualHotelForm({ ...manualHotelForm, mealPlanName: e.target.value })}
                  placeholder="e.g. Kaiseki Multi-Course Dinner & Breakfast Included"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 outline-none"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-[11px] text-slate-500">
                Notice: Manual hotels are strictly tied to this package template and do not alter master hotel inventory.
              </div>
            </div>

            <div className="px-6 py-3.5 border-t border-slate-100 flex items-center justify-end space-x-2 bg-slate-50">
              <button
                type="button"
                onClick={() => setManualHotelModalOpen(false)}
                className="px-4 py-2 bg-white border border-slate-200 text-slate-700 font-bold rounded-xl text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveManualHotel}
                className="px-5 py-2 bg-[#008972] text-white font-bold rounded-xl text-xs cursor-pointer shadow-sm"
              >
                Apply Hotel Rate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
