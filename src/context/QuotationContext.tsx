import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { CurrencyCode, Product, QuoteItem, Quotation, TravelLead, B2BPackage, TripRouteHub, QuoteBuilderHandoffPayload, QuoteItemSource, FleetVehicleAllocationItem, MultiVehicleFleetSnapshot } from '../types';
import { calculateProductPrice, calculateProductPriceForAgent, resolveInventoryValidity, evaluateInventoryValidity, roundCurrencyAmount, buildQuotationCurrencySnapshot } from '../services/pricingEngine';
import { toFleetAllocationRequestItems } from '../services/fleetAllocationEngine';
import { currencyEngine } from '../services/currencyEngine';
import { displayCurrencyService } from '../services/displayCurrencyService';
import { sanitizeProductForAgent } from '../utils/customerQuoteSanitizer';
import { AppDatabase } from '../services/db';
import { campaignAnalytics } from '../services/campaignAnalyticsService';
import { useAuth } from './AuthContext';
import { createQuoteItemContentSnapshot } from '../utils/quoteContentSnapshot';
import { canUserViewInternalCostBreakdown } from '../services/permissionEngine';
import { COMMERCIAL_QUOTATION_TERMS_PLAIN_TEXT } from '../constants/commercialQuotationTerms';
import { shouldExcludeHotelItemByNoAccommodation } from '../utils/hubStayMatching';
import { parseDayNumberFromDayId } from '../utils/quoteDayResolution';
import {
  reorderQuoteItemInList,
  type QuoteItemMoveDirection,
  type QuoteOrderCalendarDay
} from '../services/quotationItemOrderService';
import {
  buildDestinationVisibilityIndex,
  resolveDestinationIdToken,
  resolveHubParentDestinationId,
  analyzeQuotationDestinationEligibility,
  QuotationDestinationReviewResult
} from '../services/destinationVisibility';
import { inventoryVisibilityService } from '../services/inventoryVisibilityService';
import { auth } from '../services/firebase';
import {
  resolveAuthenticatedCartUid,
  resolveSecondaryAgencyId,
  isAuthorisedCartAdmin,
  cartDocumentToVerifiedQuoteItem,
  readUidNamespacedCartCache,
  clearUidNamespacedCartCache,
  clearAllUidCartCachesFromDevice,
  extractReadableCartErrorMessage
} from '../services/userCartCore';
import type { UserCartService } from '../services/userCartService';

let cachedUserCartService: UserCartService | null = null;
let userCartServiceLoadPromise: Promise<UserCartService> | null = null;
function loadUserCartService(): Promise<UserCartService> {
  if (cachedUserCartService) return Promise.resolve(cachedUserCartService);
  if (!userCartServiceLoadPromise) {
    userCartServiceLoadPromise = import('../services/userCartService')
      .then((mod) => {
        cachedUserCartService = mod.userCartService;
        return mod.userCartService;
      })
      .catch((err) => {
        userCartServiceLoadPromise = null;
        throw err;
      });
  }
  return userCartServiceLoadPromise;
}

interface QuotationContextType {
  items: QuoteItem[];
  setItems: React.Dispatch<React.SetStateAction<QuoteItem[]>>;
  loadQuoteItems: (
    items: QuoteItem[],
    options?: { preserveSavedCalculations?: boolean; savedCurrency?: CurrencyCode; isLocked?: boolean }
  ) => void;
  agencyPricingOverride: {
    companyId?: string;
    agencyName?: string;
    productLevelMarginEnabled?: boolean;
    agentLevelMarginPercent?: number;
  } | null;
  setAgencyPricingOverride: React.Dispatch<
    React.SetStateAction<{
      companyId?: string;
      agencyName?: string;
      productLevelMarginEnabled?: boolean;
      agentLevelMarginPercent?: number;
    } | null>
  >;
  // Strict UID-isolated persistent user cart state
  cartItems: QuoteItem[];
  cartOwnerUid: string | null;
  isCartVerified: boolean;
  isCartMutating: boolean;
  isClearingCart: boolean;
  cartError: string | null;
  clearCartError: () => void;
  retryLastCartAction: () => Promise<boolean>;
  cartTotalSellingPrice: number;
  removeFromCart: (itemId: string) => Promise<boolean>;
  clearCart: () => Promise<boolean>;
  currency: CurrencyCode;
  setCurrency: (curr: CurrencyCode) => void;
  isQuoteDrawerOpen: boolean;
  setIsQuoteDrawerOpen: (open: boolean, options?: { explicitFromQuoteBuilder?: boolean }) => void;
  addProductToQuote: (
    product: Product, 
    options?: { 
      adults?: number; 
      children?: number; 
      infants?: number; 
      travelDate?: string; 
      serviceTime?: string;
      notes?: string;
      selectedAddonIds?: string[];
      selectedUpsellIds?: string[];
      selectedUpsellSnapshots?: any;
      openDrawer?: boolean;
      source?: QuoteItemSource;
      aiSuggested?: boolean;
      master_product_id?: string;
      service_id?: string;
      category?: string;
      service_type?: string;
      configuration_id?: string;
      configuration_snapshot?: any;
      pricing_snapshot?: any;
      currency_snapshot?: CurrencyCode | string;
      visaSnapshot?: any;
      metadata?: Record<string, any>;
      hubId?: string;
      itineraryHubOccurrenceId?: string;
      accommodationStayId?: string;
      hotelId?: string;
      roomTypeId?: string;
      mealPlanCode?: any;
      roomsCount?: number;
      nights?: number;
      checkInDate?: string;
      checkOutDate?: string;
      isManualHotel?: boolean;
      manualHotelDetails?: any;
      accommodationType?: any;
      vehicleId?: string;
      vehicleNameSnapshot?: string;
      vehicleTypeSnapshot?: string;
      vehicleCapacitySnapshot?: number;
      fleetAllocations?: FleetVehicleAllocationItem[];
      fleetSnapshot?: MultiVehicleFleetSnapshot;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      serviceDurationHours?: number;
      meal?: string;
      tripType?: 'ONE_WAY' | 'ROUND_TRIP';
      quantity?: number;
      dayNumber?: number;
      dayId?: string;
      itineraryDayId?: string;
      dayTheme?: string;
      dayNarrativeOverview?: string;
    }
  ) => void;
  removeProductFromQuote: (itemId: string) => void;
  removeProductsByIds: (itemIds: string[]) => void;
  reorderQuoteItem: (
    itemId: string,
    direction: QuoteItemMoveDirection,
    options?: {
      scopeItemIds?: string[];
      calendarDays?: QuoteOrderCalendarDay[];
      enforceSameDay?: boolean;
    }
  ) => void;
  updateItemPax: (itemId: string, pax: { adults: number; children: number; infants: number }) => void;
  updateItemTravelDate: (itemId: string, date: string) => void;
  updateItemServiceTime: (itemId: string, time: string) => void;
  updateItemFull: (
    itemId: string, 
    updates: { 
      travelDate?: string; 
      serviceTime?: string; 
      pax?: { adults: number; children: number; infants: number }; 
      selectedAddonIds?: string[]; 
      notes?: string;
      source?: QuoteItemSource;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      dayNumber?: number;
      dayId?: string;
      itineraryDayId?: string;
    }
  ) => void;
  updateQuoteItem: (
    itemId: string,
    updatedProduct: Product,
    options: {
      adults?: number;
      children?: number;
      infants?: number;
      travelDate?: string;
      serviceTime?: string;
      notes?: string;
      selectedAddonIds?: string[];
      selectedUpsellIds?: string[];
      selectedUpsellSnapshots?: any;
      master_product_id?: string;
      service_id?: string;
      category?: string;
      service_type?: string;
      configuration_id?: string;
      configuration_snapshot?: any;
      pricing_snapshot?: any;
      currency_snapshot?: CurrencyCode | string;
      visaSnapshot?: any;
      vehicleId?: string;
      vehicleNameSnapshot?: string;
      vehicleTypeSnapshot?: string;
      vehicleCapacitySnapshot?: number;
      fleetAllocations?: FleetVehicleAllocationItem[];
      fleetSnapshot?: MultiVehicleFleetSnapshot;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      serviceDurationHours?: number;
      meal?: string;
      tripType?: 'ONE_WAY' | 'ROUND_TRIP';
      quantity?: number;
      metadata?: Record<string, any>;
    }
  ) => void;
  toggleItemAddon: (itemId: string, addonId: string) => void;
  updateItemNotes: (itemId: string, notes: string) => void;
  clearQuote: () => void;
  
  // Quotation metadata
  clientName: string;
  setClientName: (name: string) => void;
  clientEmail: string;
  setClientEmail: (email: string) => void;
  clientCompany: string;
  setClientCompany: (company: string) => void;
  clientPhone: string;
  setClientPhone: (phone: string) => void;
  destination: string;
  setDestination: (dest: string) => void;
  travelStartDate: string;
  travelEndDate: string;
  setQuotationDates: (startDate: string, endDate: string) => void;
  setClientDetails: (name: string, email: string, phone?: string, company?: string) => void;
  leadId: string;
  setLeadId: (leadId: string) => void;
  agentNotes: string;
  setAgentNotes: (notes: string) => void;
  overallDiscountPercent: number;
  setOverallDiscountPercent: (percent: number) => void;
  activeQuoteId: string | null;
  currentVersion: number;
  isLocked: boolean;

  // Route Hubs, Pax Configuration, Day Themes & Package Itinerary Fields
  quoteTitle: string;
  setQuoteTitle: (title: string) => void;
  sourcePackageId: string | null;
  setSourcePackageId: (id: string | null) => void;
  sourcePackageName: string;
  setSourcePackageName: (name: string) => void;
  quotationScope: 'HOTEL_LAND' | 'LAND_ONLY';
  setQuotationScope: (scope: 'HOTEL_LAND' | 'LAND_ONLY') => void;
  routeHubs: TripRouteHub[];
  setRouteHubs: React.Dispatch<React.SetStateAction<TripRouteHub[]>>;
  paxConfig: { adults: number; children: number; childAges: number[]; infants: number };
  setPaxConfig: React.Dispatch<React.SetStateAction<{ adults: number; children: number; childAges: number[]; infants: number }>>;
  dayThemes: Record<number, string>;
  setDayThemes: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  dayDescriptions: Record<number, string>;
  setDayDescriptions: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  dayOverviews: Record<number, string>;
  setDayOverviews: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  dayNotes: Record<number, string>;
  setDayNotes: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  itineraryOverview: string;
  setItineraryOverview: (overview: string) => void;
  inclusions: string[];
  setInclusions: React.Dispatch<React.SetStateAction<string[]>>;
  exclusions: string[];
  setExclusions: React.Dispatch<React.SetStateAction<string[]>>;
  importantInformation: string;
  setImportantInformation: (info: string) => void;
  cancellationPolicy: string;
  setCancellationPolicy: (policy: string) => void;

  // AI Planner Integration & State Tracking
  handoffPayload: QuoteBuilderHandoffPayload | null;
  setHandoffPayload: (payload: QuoteBuilderHandoffPayload | null) => void;
  quoteSource: 'AI_PLANNER' | 'USER' | 'HYBRID' | 'PACKAGE';
  setQuoteSource: (source: 'AI_PLANNER' | 'USER' | 'HYBRID' | 'PACKAGE') => void;
  priceRefreshNotice: string | null;
  clearPriceRefreshNotice: () => void;
  loadAiPlannerPayload: (payload: QuoteBuilderHandoffPayload) => { priceVariance: boolean; oldPrice: number; newPrice: number };
  
  // Computed summary
  totalNetCost: number;
  totalGrossBeforeTax: number;
  totalTaxes: number;
  totalServiceFees: number;
  totalSellingPrice: number;
  totalMarginAmount: number;
  totalPaxAcrossItems: number;
  
  // Saved Quotes & Package Customization
  savedQuotes: Quotation[];
  saveCurrentQuote: () => Quotation | null;
  loadSavedQuote: (quote: Quotation) => void;
  loadPackageIntoQuote: (pkg: B2BPackage) => boolean | void;
  deleteSavedQuote: (quoteId: string) => void;

  // Destination Visibility & Historical Draft Review
  draftDestinationReview: QuotationDestinationReviewResult;
  destinationVisibilityError: string | null;
  clearDestinationVisibilityError: () => void;
}

export type QuotationActionsContextType = Pick<
  QuotationContextType,
  | 'setItems'
  | 'loadQuoteItems'
  | 'setAgencyPricingOverride'
  | 'setCurrency'
  | 'setIsQuoteDrawerOpen'
  | 'addProductToQuote'
  | 'removeProductFromQuote'
  | 'removeProductsByIds'
  | 'reorderQuoteItem'
  | 'updateItemPax'
  | 'updateItemTravelDate'
  | 'updateItemServiceTime'
  | 'updateItemFull'
  | 'updateQuoteItem'
  | 'toggleItemAddon'
  | 'updateItemNotes'
  | 'clearQuote'
  | 'removeFromCart'
  | 'clearCart'
  | 'clearCartError'
  | 'retryLastCartAction'
  | 'setClientName'
  | 'setClientEmail'
  | 'setClientCompany'
  | 'setClientPhone'
  | 'setDestination'
  | 'setQuotationDates'
  | 'setClientDetails'
  | 'setLeadId'
  | 'setAgentNotes'
  | 'setOverallDiscountPercent'
  | 'setQuoteTitle'
  | 'setSourcePackageId'
  | 'setSourcePackageName'
  | 'setQuotationScope'
  | 'setRouteHubs'
  | 'setPaxConfig'
  | 'setDayThemes'
  | 'setDayDescriptions'
  | 'setDayOverviews'
  | 'setDayNotes'
  | 'setItineraryOverview'
  | 'setInclusions'
  | 'setExclusions'
  | 'setImportantInformation'
  | 'setCancellationPolicy'
  | 'setHandoffPayload'
  | 'setQuoteSource'
  | 'clearPriceRefreshNotice'
  | 'loadAiPlannerPayload'
  | 'saveCurrentQuote'
  | 'loadSavedQuote'
  | 'loadPackageIntoQuote'
  | 'deleteSavedQuote'
  | 'clearDestinationVisibilityError'
>;

const STORAGE_KEY_SAVED_QUOTES = 'theunbound_saved_quotes';

const NON_RAIL_CATEGORIES_LITE = new Set([
  'transfers', 'transfer', 'transport', 'transports',
  'private tours', 'private tour', 'private_tours',
  'group tours', 'group tour', 'group_tours',
  'day trips', 'day trip', 'tours', 'tour',
  'tickets', 'ticket', 'activities', 'activity',
  'attractions', 'attraction', 'private yacht', 'private_yacht',
  'yacht', 'boat', 'ferries', 'ferry', 'guides', 'guide',
  'interpreter', 'hotels', 'hotel', 'accommodation', 'accommodations',
  'visa & ancillary services', 'visa_ancillary', 'visa', 'visas',
  'ancillary', 'travel services', 'lunch / dinner restaurant',
  'lunch_dinner_restaurant', 'restaurant', 'restaurants', 'dining'
]);

const isRailProductLite = (product: any): boolean => {
  if (!product) return false;
  if (
    product.isTransfer === true ||
    product.isManualHotel === true ||
    product.isVisa === true ||
    Boolean(product.vehicleConfig) ||
    Boolean(product.hotelDetails) ||
    Boolean(product.manualHotelDetails)
  ) {
    return false;
  }
  const rawCategory = String(
    product.category || product.productCategory || product.product_category || product.category_id || ''
  ).trim().toLowerCase();
  const productType = String(product.productType || '').trim().toLowerCase();
  const subcategory = String(product.subcategory || '').trim().toLowerCase();
  const id = String(product.id || '').trim().toUpperCase();
  const sku = String(product.sku || '').trim().toUpperCase();
  const code = String(product.supplierProductCode || product.productCode || '').trim().toUpperCase();
  if (
    NON_RAIL_CATEGORIES_LITE.has(rawCategory) ||
    rawCategory.includes('transfer') ||
    productType.includes('transfer') ||
    subcategory.includes('transfer') ||
    subcategory.includes('chauffeur') ||
    id.startsWith('TRF-') ||
    sku.startsWith('TRF-') ||
    id.includes('TRANSFER') ||
    sku.startsWith('HTL-') ||
    sku.startsWith('VSA-') ||
    sku.startsWith('VISA-') ||
    sku.startsWith('YCH-') ||
    sku.startsWith('FRY-') ||
    sku.startsWith('GDE-') ||
    sku.startsWith('RST-') ||
    sku.startsWith('TCK-')
  ) {
    return false;
  }
  return (
    rawCategory === 'rail' ||
    rawCategory === 'rail / shinkansen' ||
    rawCategory === 'rail_shinkansen' ||
    rawCategory === 'shinkansen' ||
    rawCategory === 'japan_rail' ||
    productType === 'rail' ||
    productType === 'shinkansen' ||
    id.startsWith('RAIL-JP') ||
    sku.startsWith('RAIL-JP') ||
    sku.startsWith('JP-SHINKANSEN') ||
    code.startsWith('RAIL-JP') ||
    code === 'ORDINARY_RESERVED' ||
    code === 'GREEN_RESERVED'
  );
};

const isRailQuoteItemLite = (item: any): boolean => {
  if (!item) return false;
  const rawItemCategory = String(
    item.category || item.productCategory || item.product_category || item.product?.category || item.product?.productCategory || ''
  ).trim().toLowerCase();
  if (
    item.isTransfer === true ||
    item.product?.isTransfer === true ||
    NON_RAIL_CATEGORIES_LITE.has(rawItemCategory) ||
    rawItemCategory.includes('transfer') ||
    String(item.product?.productType || '').toLowerCase().includes('transfer') ||
    String(item.id || '').toUpperCase().startsWith('TRF-') ||
    String(item.product?.sku || '').toUpperCase().startsWith('TRF-')
  ) {
    return false;
  }
  if (item.railJourneyDetails || item.japanRailJourneySnapshot || item.shinkansenJourneyPayload || item.isCustomRail) return true;
  if (rawItemCategory === 'rail' || rawItemCategory === 'rail / shinkansen' || rawItemCategory === 'shinkansen') return true;
  if (item.product && isRailProductLite(item.product)) return true;
  if (typeof item.id === 'string' && (item.id.startsWith('quote-rail-') || item.id.startsWith('RAIL-JP'))) return true;
  if (typeof item.productId === 'string' && item.productId.startsWith('RAIL-JP')) return true;
  return false;
};

const QuotationContext = createContext<QuotationContextType | undefined>(undefined);
const QuotationActionsContext = createContext<QuotationActionsContextType | undefined>(undefined);

export const QuotationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, authState } = useAuth();
  const [destinationVisibilityError, setDestinationVisibilityError] = useState<string | null>(null);
  const clearDestinationVisibilityError = useCallback(() => setDestinationVisibilityError(null), []);
  const [visRevision, setVisRevision] = useState(0);

  useEffect(() => {
    const unsub = inventoryVisibilityService.subscribe(() => {
      setVisRevision(v => v + 1);
    });
    return unsub;
  }, []);

  // NEVER initialize cart items from any shared global localStorage/sessionStorage key.
  // Items remain strictly empty until Firebase Auth UID ownership is verified.
  const [items, setItems] = useState<QuoteItem[]>([]);
  const [cartItems, setCartItems] = useState<QuoteItem[]>([]);
  const [cartOwnerUid, setCartOwnerUid] = useState<string | null>(null);
  const [isCartVerified, setIsCartVerified] = useState<boolean>(false);
  const [isCartMutating, setIsCartMutating] = useState<boolean>(false);
  const [isClearingCart, setIsClearingCart] = useState<boolean>(false);
  const [cartError, setCartError] = useState<string | null>(null);

  const activeCartUidRef = useRef<string | null>(null);
  const prevAuthenticatedUidRef = useRef<string | null>(null);
  const cartUnsubscribeRef = useRef<(() => void) | null>(null);
  const isEditingSavedQuoteRef = useRef<boolean>(false);
  const preservedSnapshotCurrencyRef = useRef<CurrencyCode | string | null>(null);
  const isClearingCartRef = useRef<boolean>(false);
  const activeClearPromiseRef = useRef<Promise<boolean> | null>(null);
  const latestUserRef = useRef(user);
  latestUserRef.current = user;
  const cartItemsRef = useRef<QuoteItem[]>([]);
  cartItemsRef.current = cartItems;
  const lastFailedCartActionRef = useRef<(() => Promise<boolean>) | null>(null);

  const clearCartError = useCallback(() => {
    setCartError(null);
  }, []);

  const retryLastCartAction = useCallback(async (): Promise<boolean> => {
    const retryFn = lastFailedCartActionRef.current;
    if (!retryFn) {
      setCartError(null);
      return true;
    }
    return retryFn();
  }, []);

  const firebaseAuthUid = auth?.currentUser?.uid ?? null;
  const authenticatedCartUid = useMemo(() => {
    if (authState !== 'AUTHENTICATED_READY' || !user) return null;
    return resolveAuthenticatedCartUid(user, auth?.currentUser || null);
  }, [authState, user, firebaseAuthUid]);

  const isInsideB2BQuoteBuilder = useCallback((): boolean => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    if (document.getElementById('quote-builder-shell')) return true;
    const path = (window.location?.pathname || '').toLowerCase();
    return path.includes('b2b-quote-builder') || path.includes('quote-builder');
  }, []);

  const [currency, setCurrencyState] = useState<CurrencyCode>(() => {
    try {
      const globalCurr = displayCurrencyService.getDisplayCurrency();
      if (globalCurr) return globalCurr;
      if (typeof window !== 'undefined') {
        const savedCurr = localStorage.getItem('theunbound_selected_currency');
        const validCurrencies: CurrencyCode[] = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'AUD', 'CAD', 'SGD', 'AED', 'CHF', 'THB'];
        if (savedCurr && validCurrencies.includes(savedCurr as CurrencyCode)) {
          return savedCurr as CurrencyCode;
        }
      }
    } catch {}
    return 'USD';
  });
  const setCurrency = useCallback((curr: CurrencyCode) => {
    setCurrencyState(prev => {
      if (prev !== curr) {
        preservedSnapshotCurrencyRef.current = null;
      }
      return curr;
    });
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('theunbound_selected_currency', curr);
      }
    } catch {}
  }, []);
  const [fxRateTick, setFxRateTick] = useState(0);
  useEffect(() => {
    const unsubEngine = currencyEngine.subscribe(() => {
      setFxRateTick(t => t + 1);
    });
    const lastGlobalRef = { current: displayCurrencyService.getDisplayCurrency() };
    const unsubGlobal = displayCurrencyService.subscribe(() => {
      const nextGlobal = displayCurrencyService.getDisplayCurrency();
      if (nextGlobal !== lastGlobalRef.current) {
        lastGlobalRef.current = nextGlobal;
        if (!isInsideB2BQuoteBuilder()) {
          setCurrencyState(nextGlobal);
        }
      }
      setFxRateTick(t => t + 1);
    });
    return () => {
      unsubEngine();
      unsubGlobal();
    };
  }, [isInsideB2BQuoteBuilder]);
  const [isQuoteDrawerOpenState, setIsQuoteDrawerOpenState] = useState(false);

  const setIsQuoteDrawerOpen = useCallback((open: boolean, options?: { explicitFromQuoteBuilder?: boolean }) => {
    if (open && isInsideB2BQuoteBuilder() && !options?.explicitFromQuoteBuilder) {
      setIsQuoteDrawerOpenState(false);
      return;
    }
    setIsQuoteDrawerOpenState(open);
  }, [isInsideB2BQuoteBuilder]);

  const isQuoteDrawerOpen = isQuoteDrawerOpenState;

  // =========================================================================
  // STRICT UID-SCOPED CART SUBSCRIPTION, ACCOUNT-SWITCH & LOGOUT HYGIENE
  // Completely decoupled from Quote Builder workspace (`items`)
  // =========================================================================
  useEffect(() => {
    // 1. Always unsubscribe any previous Firestore cart listener immediately
    if (cartUnsubscribeRef.current) {
      try {
        cartUnsubscribeRef.current();
      } catch {}
      cartUnsubscribeRef.current = null;
    }

    const currentUser = latestUserRef.current;
    const previousUid = prevAuthenticatedUidRef.current;

    // 2. Unauthenticated, initializing, or profile loading:
    //    Immediately purge in-memory cart state so ZERO items ever flash or leak across users.
    if (!authenticatedCartUid || authState !== 'AUTHENTICATED_READY' || !currentUser) {
      activeCartUidRef.current = null;
      isEditingSavedQuoteRef.current = false;
      lastFailedCartActionRef.current = null;
      setCartItems([]);
      setCartOwnerUid(null);
      setIsCartVerified(false);
      setIsCartMutating(false);
      isClearingCartRef.current = false;
      activeClearPromiseRef.current = null;
      setIsClearingCart(false);
      setCartError(null);
      setItems([]);
      setIsQuoteDrawerOpenState(false);

      if (authState === 'UNAUTHENTICATED') {
        if (previousUid) {
          clearUidNamespacedCartCache(previousUid);
        }
        clearAllUidCartCachesFromDevice();
        prevAuthenticatedUidRef.current = null;
      }
      return;
    }

    // 3. Account switch detected: purge previous user's in-memory state and temporary cache BEFORE loading next user
    if (previousUid && previousUid !== authenticatedCartUid) {
      clearUidNamespacedCartCache(previousUid);
      lastFailedCartActionRef.current = null;
      setCartItems([]);
      setItems([]);
      setCartOwnerUid(null);
      setIsCartVerified(false);
      setIsCartMutating(false);
      isClearingCartRef.current = false;
      activeClearPromiseRef.current = null;
      setIsClearingCart(false);
      setCartError(null);
      setIsQuoteDrawerOpenState(false);
      isEditingSavedQuoteRef.current = false;
    }

    prevAuthenticatedUidRef.current = authenticatedCartUid;
    activeCartUidRef.current = authenticatedCartUid;

    let isEffectCancelled = false;

    // 4. Safe idempotent quarantine/migration of any legacy shared legacy records on this browser
    //    Ensures unowned legacy shared items NEVER leak into this authenticated agent's cart.
    void loadUserCartService()
      .then((cartSvc) =>
        cartSvc.migrateOrQuarantineLegacyCartRecords({
          actor: currentUser,
          actorFirebaseUid: authenticatedCartUid,
          verifiedKnownUids: new Set([authenticatedCartUid])
        })
      )
      .catch((err) => {
        console.warn('[QuotationContext] Legacy cart quarantine check note:', err);
      });

    // 5. Optional fast hydrate strictly from UID-namespaced cache (verified ownerUid === authenticatedCartUid ONLY)
    //    Never overwrite Quote Builder workspace `items`.
    const cachedDocs = readUidNamespacedCartCache(authenticatedCartUid);
    if (cachedDocs.length > 0 && activeCartUidRef.current === authenticatedCartUid) {
      const verifiedCached = cachedDocs
        .map((d) => cartDocumentToVerifiedQuoteItem(d, authenticatedCartUid))
        .filter((it): it is QuoteItem => Boolean(it));
      setCartItems(verifiedCached);
      setCartOwnerUid(authenticatedCartUid);
      setIsCartVerified(true);
    } else {
      setCartItems([]);
    }

    // 6. Attach authoritative real-time Firestore listener scoped strictly to users/{authenticatedCartUid}/cart
    let activeUnsub: (() => void) | null = null;
    void loadUserCartService()
      .then((cartSvc) => {
        if (isEffectCancelled || activeCartUidRef.current !== authenticatedCartUid) return;
        const unsub = cartSvc.subscribeToOwnCart(
          currentUser,
          authenticatedCartUid,
          (docs) => {
            if (isEffectCancelled || activeCartUidRef.current !== authenticatedCartUid) return;
            const verifiedItems = docs
              .map((d) => cartDocumentToVerifiedQuoteItem(d, authenticatedCartUid))
              .filter((it): it is QuoteItem => Boolean(it));
            setCartItems(verifiedItems);
            setCartOwnerUid(authenticatedCartUid);
            setIsCartVerified(true);
          },
          (errInfo) => {
            if (isEffectCancelled || activeCartUidRef.current !== authenticatedCartUid) return;
            console.error('[QuotationContext] Real-time cart listener error:', errInfo);
            setCartError(
              extractReadableCartErrorMessage(
                errInfo?.error,
                'Unable to sync your cart from Firebase. Please refresh or retry.'
              )
            );
            setCartOwnerUid(authenticatedCartUid);
            setIsCartVerified(true);
          }
        );
        if (isEffectCancelled) {
          try {
            unsub();
          } catch {}
          return;
        }
        activeUnsub = unsub;
        cartUnsubscribeRef.current = unsub;
      })
      .catch((err) => {
        if (!isEffectCancelled) {
          console.warn('[QuotationContext] Deferred userCartService load failed:', err);
        }
      });

    return () => {
      isEffectCancelled = true;
      if (activeUnsub) {
        try {
          activeUnsub();
        } catch {}
        if (cartUnsubscribeRef.current === activeUnsub) {
          cartUnsubscribeRef.current = null;
        }
      }
    };
  }, [authenticatedCartUid, authState]);
  
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientCompany, setClientCompany] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  // No hardcoded default destination or dates: Quote Builder starts empty unless AI or user provides values
  const [quoteTitle, setQuoteTitle] = useState('');
  const [sourcePackageId, setSourcePackageId] = useState<string | null>(null);
  const [sourcePackageName, setSourcePackageName] = useState('');
  const [quotationScope, setQuotationScope] = useState<'HOTEL_LAND' | 'LAND_ONLY'>('HOTEL_LAND');
  const [destination, setDestination] = useState('');
  const [travelStartDate, setTravelStartDate] = useState('');
  const [travelEndDate, setTravelEndDate] = useState('');
  const [routeHubs, setRouteHubs] = useState<TripRouteHub[]>([]);
  const [paxConfig, setPaxConfig] = useState({ adults: 2, children: 0, childAges: [] as number[], infants: 0 });
  const [dayThemes, setDayThemes] = useState<Record<number, string>>({});
  const [dayDescriptions, setDayDescriptions] = useState<Record<number, string>>({});
  const [dayOverviews, setDayOverviews] = useState<Record<number, string>>({});
  const [dayNotes, setDayNotes] = useState<Record<number, string>>({});
  const [itineraryOverview, setItineraryOverview] = useState<string>('');
  const [inclusions, setInclusions] = useState<string[]>([]);
  const [exclusions, setExclusions] = useState<string[]>([]);
  const [importantInformation, setImportantInformation] = useState('');
  const [cancellationPolicy, setCancellationPolicy] = useState('');
  const [handoffPayload, setHandoffPayload] = useState<QuoteBuilderHandoffPayload | null>(null);
  const [quoteSource, setQuoteSource] = useState<'AI_PLANNER' | 'USER' | 'HYBRID' | 'PACKAGE'>('USER');
  const [priceRefreshNotice, setPriceRefreshNotice] = useState<string | null>(null);
  const [leadId, setLeadId] = useState('');
  const [agentNotes, setAgentNotes] = useState('');
  const [overallDiscountPercent, setOverallDiscountPercent] = useState(0);
  const [activeQuoteId, setActiveQuoteId] = useState<string | null>(null);
  const [currentVersion, setCurrentVersion] = useState(1);
  const [isLocked, setIsLocked] = useState(false);

  const clearPriceRefreshNotice = useCallback(() => setPriceRefreshNotice(null), []);

  const setQuotationDates = useCallback((startDate: string, endDate: string) => {
    setTravelStartDate(startDate);
    setTravelEndDate(endDate);
  }, []);

  const setClientDetails = useCallback((name: string, email: string, phone?: string, company?: string) => {
    setClientName(name);
    setClientEmail(email);
    if (phone) setClientPhone(phone);
    if (company) setClientCompany(company);
  }, []);

  const [agencyPricingOverride, setAgencyPricingOverride] = useState<{
    companyId?: string;
    agencyName?: string;
    productLevelMarginEnabled?: boolean;
    agentLevelMarginPercent?: number;
  } | null>(null);

  const canViewInternalCosts = canUserViewInternalCostBreakdown(user);
  const isAgent = user?.role === 'B2B_AGENT' || !canViewInternalCosts;
  const pricingTier = user && user.role !== 'PUBLIC' ? 'B2B' : 'B2C';

  const calculateItemPrice = useCallback((prod: Product, params: any) => {
    const enrichedParams = {
      ...(params || {}),
      user: params?.user !== undefined ? params.user : user,
      userRole: params?.userRole || user?.role || 'B2B_AGENT',
      companyId: params?.companyId ?? agencyPricingOverride?.companyId ?? user?.companyId,
      agencyName: params?.agencyName ?? agencyPricingOverride?.agencyName ?? user?.agencyName ?? user?.companyName,
      ...(params?.productLevelMarginEnabled !== undefined
        ? { productLevelMarginEnabled: params.productLevelMarginEnabled }
        : agencyPricingOverride?.productLevelMarginEnabled !== undefined
          ? { productLevelMarginEnabled: agencyPricingOverride.productLevelMarginEnabled }
          : {}),
      ...(params?.customAgentMarginPercent !== undefined
        ? { customAgentMarginPercent: params.customAgentMarginPercent }
        : agencyPricingOverride?.agentLevelMarginPercent !== undefined
          ? { customAgentMarginPercent: agencyPricingOverride.agentLevelMarginPercent }
          : {})
    };
    if (!canViewInternalCosts) {
      return calculateProductPriceForAgent(prod, enrichedParams) as any;
    }
    return calculateProductPrice(prod, enrichedParams);
  }, [agencyPricingOverride, canViewInternalCosts, user]);

  const buildCommercialPricingSnapshot = (
    prod: Product,
    calc: any,
    serviceDate: string,
    curr: CurrencyCode | string,
    customSnapshot?: any
  ) => {
    const applied = calc?.appliedSurcharges || [];
    const validity = resolveInventoryValidity(prod);
    const snapshot: any = {
      ...(customSnapshot || {}),
      ...calc,
      inventoryId: prod.id,
      selectedServiceDate: serviceDate,
      basePriceSnapshot: calc?.baseSellingPriceBeforeSurcharges ?? calc?.finalTotalSellingPrice ?? 0,
      applicableSurchargeIds: applied.map((s: any) => s.surchargeId),
      appliedSurcharges: applied,
      surchargeTotal: calc?.surchargeTotal ?? 0,
      currency: curr,
      finalCalculatedPrice: calc?.finalTotalSellingPrice ?? calc?.sellingPriceFinal ?? 0,
      pricingRuleVersion: calc?.rateVersion || 'v2.1-validity-surcharge',
      pricingAuditReference: calc?.pricingRequestId || calc?.rateId || `AUD-${Date.now()}`,
      validitySnapshot: (validity.validFrom || validity.validTo) ? validity : undefined,
      capturedAt: new Date().toISOString()
    };
    if (!canViewInternalCosts) {
      delete snapshot.totalNetCost;
      delete snapshot.totalStayNetCost;
      delete snapshot.roomsTotalNetCost;
      delete snapshot.extraBedsTotalNetCost;
      delete snapshot.childrenTotalNetCost;
      delete snapshot.nightlyBaseNetRate;
      delete snapshot.nightlyExtraBedNetRate;
      delete snapshot.nightlyChildNetRate;
      delete snapshot.b2bWholesaleMarkupRate;
      delete snapshot.markupAmount;
      delete snapshot.markupPercent;
      delete snapshot.internalMarginAmount;
      delete snapshot.internalAppliedMarkupPercent;
      delete snapshot.embassyFee;
      delete snapshot.serviceFee;
      delete snapshot.commercialSnapshot;
    }
    return snapshot;
  };

  const [savedQuotes, setSavedQuotes] = useState<Quotation[]>(() => {
    const db = AppDatabase.getInstance();
    return db.getQuotesForUser(user);
  });

  // Sync savedQuotes ONLY when quotation collections or user change (never on unrelated audit_logs/CMS updates)
  useEffect(() => {
    const db = AppDatabase.getInstance();
    const buildQuoteListSig = (list: Quotation[]) =>
      list
        .map((q) => `${q.id}:${q.version || 1}:${q.latestVersion || q.version || 1}:${q.status || ''}:${q.snapshotHash || ''}:${q.updatedAt || ''}`)
        .join('|');

    const refreshQuotes = () => {
      const next = db.getQuotesForUser(user);
      setSavedQuotes((prev) => {
        if (prev.length === next.length && buildQuoteListSig(prev) === buildQuoteListSig(next)) {
          return prev;
        }
        return next;
      });
    };
    refreshQuotes();
    const unsub = db.subscribeToCollections(['saved_quotes', 'quotations'], refreshQuotes);
    return () => {
      unsub();
    };
  }, [user]);

  const resolveItemTierFields = useCallback((item: QuoteItem) => {
    const snap = (item as any).configuration_snapshot || {};
    const sel = (item as any).selected_options || {};
    const calc = (item.calculation as any) || {};
    const meta = (item.metadata as any) || {};
    return {
      ticketTierId:
        item.ticketTierId ||
        sel.ticketTierId ||
        snap.ticketTierId ||
        meta.ticketTierId ||
        calc.selectedTicketTierId ||
        undefined,
      ticketTierName:
        item.ticketTierName ||
        sel.ticketTierName ||
        snap.ticketTierName ||
        meta.ticketTierName ||
        calc.selectedTicketTierName ||
        undefined,
      ticketTierDescription:
        item.ticketTierDescription ||
        sel.ticketTierDescription ||
        snap.ticketTierDescription ||
        meta.ticketTierDescription ||
        calc.selectedTicketTierDescription ||
        undefined
    };
  }, []);

  const extractItemCalcConfig = useCallback((item: QuoteItem) => {
    const snap = (item as any).configuration_snapshot || {};
    const meta = (item.metadata as any) || {};
    const metaPayload = meta.configuration_payload || {};
    const sel = (item as any).selected_options || {};
    const tripType = item.tripType || snap.tripType || metaPayload.tripType || sel.tripType;
    const serviceDurationHours =
      item.serviceDurationHours ??
      snap.durationHours ??
      snap.serviceDurationHours ??
      metaPayload.durationHours ??
      metaPayload.serviceDurationHours ??
      sel.durationHours ??
      sel.serviceDurationHours;
    const meal =
      item.meal ||
      snap.selectedMeal ||
      snap.meal ||
      metaPayload.selectedMeal ||
      metaPayload.meal ||
      sel.selectedMeal ||
      sel.meal;
    const rawQuantity =
      item.quantity ??
      snap.quantity ??
      metaPayload.quantity ??
      sel.quantity;
    const quantity =
      rawQuantity !== undefined
        ? Math.max(1, Number(rawQuantity) || 1)
        : tripType === 'ROUND_TRIP'
          ? 2
          : 1;
    const vehicleId =
      item.vehicleId ||
      snap.vehicleId ||
      meta.vehicleId ||
      metaPayload.vehicleId ||
      sel.vehicleId;
    const fleetAllocations = toFleetAllocationRequestItems(
      item.fleetAllocations ||
        item.fleetSnapshot?.selectedVehicles ||
        snap.fleetAllocations ||
        snap.fleetSnapshot?.selectedVehicles ||
        meta.fleetAllocations ||
        sel.fleetAllocations
    );
    const selectedUpsellIds =
      item.selectedUpsellIds && item.selectedUpsellIds.length > 0
        ? item.selectedUpsellIds
        : (item.selectedAddonIds || []);
    return {
      ...(rawQuantity !== undefined || tripType === 'ROUND_TRIP' ? { quantity } : {}),
      ...(serviceDurationHours !== undefined ? { serviceDurationHours: Number(serviceDurationHours) } : {}),
      ...(meal ? { meal } : {}),
      ...(vehicleId ? { vehicleId } : {}),
      ...(fleetAllocations ? { fleetAllocations } : {}),
      selectedUpsellIds
    };
  }, []);

  const railJourneyServiceRef = useRef<any>(null);
  const [railServiceTick, setRailServiceTick] = useState(0);

  // Recalculate all items whenever currency or user pricingTier changes (preserve locked/saved snapshots if currency unchanged)
  useEffect(() => {
    let needsRailModuleLoad = false;

    const recalcList = (prevItems: QuoteItem[], respectLock: boolean): QuoteItem[] => {
      if (prevItems.length === 0) return prevItems;
      let anyChanged = false;
      const shouldPreserveSavedSnapshot = Boolean(
        respectLock &&
          (isLocked || (preservedSnapshotCurrencyRef.current && preservedSnapshotCurrencyRef.current === currency))
      );
      const nextItems = prevItems.map(item => {
        if (
          shouldPreserveSavedSnapshot &&
          item.calculation &&
          (item.calculation.currency || item.currency_snapshot || currency) === currency
        ) {
          return item;
        }

        // Authoritative Rail Journey Snapshot Recalculation (lazy-loaded only when rail snapshot exists)
        if (isRailQuoteItemLite(item) && (item.japanRailJourneySnapshot || (item as any).metadata?.journeySnapshot)) {
          const loadedRailService = railJourneyServiceRef.current;
          if (!loadedRailService) {
            needsRailModuleLoad = true;
            return item;
          }
          const snapshot = item.japanRailJourneySnapshot || (item as any).metadata?.journeySnapshot;
          const restored = loadedRailService.restoreJourneyFromSnapshot(snapshot, user?.role, currency);
          if (restored && restored.pricing.isPriceAvailable) {
            const preservedDayNum =
              (typeof item.dayNumber === 'number' && Number.isInteger(item.dayNumber) && item.dayNumber >= 1
                ? item.dayNumber
                : undefined) ??
              (typeof (item as any).metadata?.dayNumber === 'number' && (item as any).metadata.dayNumber >= 1
                ? (item as any).metadata.dayNumber
                : undefined) ??
              parseDayNumberFromDayId(item.itineraryDayId || item.dayId) ??
              1;
            const refreshedItem = loadedRailService.convertToQuoteItem(
              restored,
              preservedDayNum,
              {
                existingId: item.id,
                quotationItemId: item.quotationItemId,
                dayId: item.dayId,
                itineraryDayId: item.itineraryDayId,
                travelDate: item.travelDate || restored.startDate,
                daySequence: item.daySequence,
                dayItemSequence: item.dayItemSequence,
                quotationSequence: item.quotationSequence
              }
            );
            anyChanged = true;
            return {
              ...refreshedItem,
              id: item.id,
              ...(item.dayTheme ? { dayTheme: item.dayTheme } : {}),
              ...(item.dayNarrativeOverview ? { dayNarrativeOverview: item.dayNarrativeOverview } : {}),
              notes: item.notes || refreshedItem.notes
            };
          }
        }

        const productWithContext: Product = {
          ...item.product,
          ...(item.hotelId ? { hotelId: item.hotelId } : {}),
          ...(item.roomTypeId ? { roomTypeId: item.roomTypeId } : {}),
          ...(item.nights ? { nights: item.nights } : {}),
          ...(item.roomsCount ? { roomsCount: item.roomsCount } : {}),
          ...(item.isManualHotel ? { isManualHotel: item.isManualHotel } : {}),
          ...(item.manualHotelDetails ? { manualHotelDetails: item.manualHotelDetails } : {}),
          ...(item.master_product_id ? { master_product_id: item.master_product_id } : {})
        } as Product;

        const tierFields = resolveItemTierFields(item);
        const itemCfg = extractItemCalcConfig(item);

        try {
          const calculation = calculateItemPrice(productWithContext, {
            productId: item.product.id,
            productName: item.product.name,
            itemId: item.id,
            pricingTier,
            adults: item.pax.adults,
            children: item.pax.children,
            infants: item.pax.infants,
            travelDate: item.travelDate,
            serviceEndDate: item.checkOutDate || item.manualHotelDetails?.checkOutDate,
            nights: item.nights || item.manualHotelDetails?.numberOfNights || (item.product as any)?.nights,
            roomsCount: item.roomsCount || item.manualHotelDetails?.numberOfRooms || (item.product as any)?.roomsCount,
            targetCurrency: currency,
            selectedAddonIds: item.selectedAddonIds,
            selectedUpsellIds: itemCfg.selectedUpsellIds,
            ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
            ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
            ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
            ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
            ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
            ...(tierFields.ticketTierId ? { ticketTierId: tierFields.ticketTierId } : {}),
            ...(tierFields.ticketTierName ? { ticketTierName: tierFields.ticketTierName } : {})
          });
          anyChanged = true;
          const resolvedCurr = calculation?.currency || currency;
          return {
            ...item,
            ...(tierFields.ticketTierId || calculation?.selectedTicketTierId
              ? { ticketTierId: tierFields.ticketTierId || calculation?.selectedTicketTierId }
              : {}),
            ...(tierFields.ticketTierName || calculation?.selectedTicketTierName
              ? { ticketTierName: tierFields.ticketTierName || calculation?.selectedTicketTierName }
              : {}),
            ...(tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription
              ? { ticketTierDescription: tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription }
              : {}),
            calculation,
            pricing_snapshot: buildCommercialPricingSnapshot(
              productWithContext,
              calculation,
              item.travelDate,
              resolvedCurr,
              item.pricing_snapshot
            ),
            currency_snapshot: resolvedCurr
          };
        } catch (err) {
          console.warn('[QuotationContext] Skipping recalculation on invalid item tier:', item.id, err);
          return item;
        }
      });
      return anyChanged ? nextItems : prevItems;
    };

    setItems(prev => recalcList(prev, true));
    setCartItems(prev => recalcList(prev, false));

    if (needsRailModuleLoad && !railJourneyServiceRef.current) {
      let active = true;
      void import('../services/rail/JapanRailJourneyService')
        .then((mod) => {
          if (!active) return;
          railJourneyServiceRef.current = mod.japanRailJourneyService;
          setRailServiceTick(t => t + 1);
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }
  }, [currency, pricingTier, isAgent, isLocked, fxRateTick, railServiceTick, calculateItemPrice, extractItemCalcConfig, resolveItemTierFields, user?.role]);

  const addProductToQuote = useCallback((
    product: Product,
    options?: {
      adults?: number;
      children?: number;
      infants?: number;
      travelDate?: string;
      serviceTime?: string;
      notes?: string;
      selectedAddonIds?: string[];
      selectedUpsellIds?: string[];
      selectedUpsellSnapshots?: any;
      openDrawer?: boolean;
      source?: QuoteItemSource;
      aiSuggested?: boolean;
      master_product_id?: string;
      service_id?: string;
      category?: string;
      service_type?: string;
      configuration_id?: string;
      configuration_snapshot?: any;
      pricing_snapshot?: any;
      currency_snapshot?: CurrencyCode | string;
      visaSnapshot?: any;
      metadata?: Record<string, any>;
      hubId?: string;
      itineraryHubOccurrenceId?: string;
      accommodationStayId?: string;
      hotelId?: string;
      roomTypeId?: string;
      mealPlanCode?: any;
      roomsCount?: number;
      nights?: number;
      checkInDate?: string;
      checkOutDate?: string;
      isManualHotel?: boolean;
      manualHotelDetails?: any;
      accommodationType?: any;
      vehicleId?: string;
      vehicleNameSnapshot?: string;
      vehicleTypeSnapshot?: string;
      vehicleCapacitySnapshot?: number;
      fleetAllocations?: FleetVehicleAllocationItem[];
      fleetSnapshot?: MultiVehicleFleetSnapshot;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      serviceDurationHours?: number;
      meal?: string;
      tripType?: 'ONE_WAY' | 'ROUND_TRIP';
      quantity?: number;
      dayNumber?: number;
      dayId?: string;
      itineraryDayId?: string;
      dayTheme?: string;
      dayNarrativeOverview?: string;
    }
  ) => {
    preservedSnapshotCurrencyRef.current = null;
    // Enforce active destination check when adding new products in B2B Quote / Cart
    const db = AppDatabase.getInstance();
    // Always resolve the latest authoritative saved Product record by its own exact product.id
    // for catalog products (preserving synthetic manual hotels / custom hotel or visa objects).
    const isSyntheticOrManualPayload =
      Boolean(options?.isManualHotel) ||
      product.accommodationType === 'manual' ||
      Boolean((product as any).manualHotelDetails) ||
      product.productType === 'HOTEL' ||
      Boolean(options?.visaSnapshot);
    const liveCatalogProduct =
      !isSyntheticOrManualPayload && product?.id
        ? db.getProductById(product.id)
        : undefined;
    const resolvedInputProduct: Product =
      liveCatalogProduct && liveCatalogProduct.id === product.id
        ? {
            ...product,
            ...liveCatalogProduct,
            id: liveCatalogProduct.id,
            name: liveCatalogProduct.name,
            title: liveCatalogProduct.name
          }
        : product;
    const deletedSet = db.getDeletedEntityIds();
    const visIndex = buildDestinationVisibilityIndex(db.getDestinations(), db.getCityHubs(), deletedSet);
    const prodDestId =
      resolveDestinationIdToken(resolvedInputProduct.destinationId, visIndex) ||
      resolveDestinationIdToken(resolvedInputProduct.destinationName, visIndex) ||
      resolveDestinationIdToken((resolvedInputProduct as any).destination, visIndex) ||
      resolveDestinationIdToken(resolvedInputProduct.country, visIndex) ||
      resolveHubParentDestinationId((resolvedInputProduct as any).hubId || resolvedInputProduct.city || options?.hubId, visIndex);

    if (!prodDestId || !visIndex.activeDestinationIds.has(prodDestId)) {
      const msg = `"${resolvedInputProduct.name || 'This service'}" cannot be added because its destination is not currently Active.`;
      setDestinationVisibilityError(msg);
      console.warn('[QuotationContext] Blocked adding item from non-active destination:', resolvedInputProduct.name, prodDestId);
      return;
    }
    setDestinationVisibilityError(null);
    product = resolvedInputProduct;

    const adults = options?.adults ?? Math.max(1, product.minPax);
    const children = options?.children ?? 0;
    const infants = options?.infants ?? 0;
    const travelDate = options?.travelDate ?? travelStartDate ?? '';
    const selectedAddonIds = options?.selectedAddonIds ?? [];
    const selectedUpsellIds = options?.selectedUpsellIds ?? selectedAddonIds;
    const serviceTime = options?.serviceTime;
    const notes = options?.notes;

    const requestedTicketTierId =
      options?.ticketTierId ||
      options?.configuration_snapshot?.ticketTierId ||
      options?.metadata?.ticketTierId;
    const requestedTicketTierName =
      options?.ticketTierName ||
      options?.configuration_snapshot?.ticketTierName ||
      options?.configuration_snapshot?.ticketTier ||
      options?.metadata?.ticketTierName;
    const requestedTicketTierDescription =
      options?.ticketTierDescription ||
      options?.configuration_snapshot?.ticketTierDescription ||
      options?.metadata?.ticketTierDescription;

    const newItemId = `item-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const serviceEndDate = options?.checkOutDate || options?.manualHotelDetails?.checkOutDate || (product as any).manualHotelDetails?.checkOutDate;
    const itemNights = options?.nights || options?.manualHotelDetails?.numberOfNights || (product as any).manualHotelDetails?.numberOfNights || (product as any).nights;
    const itemRooms = options?.roomsCount || options?.manualHotelDetails?.numberOfRooms || (product as any).manualHotelDetails?.numberOfRooms || (product as any).roomsCount;

    const serviceDurationHours =
      options?.serviceDurationHours ??
      options?.configuration_snapshot?.durationHours ??
      options?.configuration_snapshot?.serviceDurationHours ??
      options?.metadata?.configuration_payload?.durationHours;
    const meal =
      options?.meal ??
      options?.configuration_snapshot?.selectedMeal ??
      options?.metadata?.configuration_payload?.selectedMeal;
    const tripType =
      options?.tripType ??
      options?.configuration_snapshot?.tripType ??
      options?.metadata?.configuration_payload?.tripType;
    const quantity =
      options?.quantity !== undefined
        ? Math.max(1, Number(options.quantity) || 1)
        : options?.configuration_snapshot?.quantity !== undefined
          ? Math.max(1, Number(options.configuration_snapshot.quantity) || 1)
          : tripType === 'ROUND_TRIP'
            ? 2
            : undefined;
    const vehicleId =
      options?.vehicleId ||
      options?.configuration_snapshot?.vehicleId ||
      options?.metadata?.vehicleId ||
      (product as any).vehicleId;
    const rawFleetAllocations: FleetVehicleAllocationItem[] | undefined =
      options?.fleetAllocations ||
      options?.fleetSnapshot?.selectedVehicles ||
      options?.configuration_snapshot?.fleetAllocations ||
      options?.configuration_snapshot?.fleetSnapshot?.selectedVehicles ||
      options?.metadata?.fleetAllocations;
    const fleetSnapshot: MultiVehicleFleetSnapshot | undefined =
      options?.fleetSnapshot ||
      options?.configuration_snapshot?.fleetSnapshot ||
      options?.metadata?.fleetSnapshot;
    const reqFleetAllocations = toFleetAllocationRequestItems(rawFleetAllocations);

    const calculation = calculateItemPrice(product, {
      productId: product.id,
      productName: product.name,
      itemId: newItemId,
      pricingTier,
      adults,
      children,
      infants,
      travelDate,
      serviceEndDate,
      nights: itemNights,
      roomsCount: itemRooms,
      targetCurrency: currency,
      selectedAddonIds,
      selectedUpsellIds,
      ...(quantity !== undefined ? { quantity } : {}),
      ...(serviceDurationHours !== undefined ? { serviceDurationHours: Number(serviceDurationHours) } : {}),
      ...(meal ? { meal } : {}),
      ...(vehicleId ? { vehicleId } : {}),
      ...(reqFleetAllocations ? { fleetAllocations: reqFleetAllocations } : {}),
      ...(requestedTicketTierId ? { ticketTierId: requestedTicketTierId } : {}),
      ...(requestedTicketTierName ? { ticketTierName: requestedTicketTierName } : {})
    });
    const effectiveProduct = isAgent ? sanitizeProductForAgent(product) : product;

    const resolvedTierId = requestedTicketTierId || calculation?.selectedTicketTierId;
    const resolvedTierName = requestedTicketTierName || calculation?.selectedTicketTierName;
    const resolvedTierDesc = requestedTicketTierDescription || calculation?.selectedTicketTierDescription;

    const nowIso = new Date().toISOString();
    const ownerUid = authenticatedCartUid || undefined;
    const secondaryAgencyId = resolveSecondaryAgencyId(user);
    const addedByRole = isAuthorisedCartAdmin(user) ? 'ADMIN' : 'B2B_AGENT';

    const newItem: QuoteItem = {
      id: newItemId,
      product: effectiveProduct,
      pax: { adults, children, infants },
      travelDate,
      serviceTime,
      ...(serviceDurationHours !== undefined ? { serviceDurationHours: Number(serviceDurationHours) } : {}),
      ...(meal ? { meal } : {}),
      ...(tripType ? { tripType } : {}),
      ...(quantity !== undefined ? { quantity } : {}),
      ...(options?.dayNumber !== undefined ? { dayNumber: options.dayNumber } : options?.metadata?.dayNumber !== undefined ? { dayNumber: Number(options.metadata.dayNumber) } : {}),
      ...(options?.dayId || options?.itineraryDayId || options?.metadata?.dayId || options?.metadata?.itineraryDayId || (options?.dayNumber !== undefined ? `day-${options.dayNumber}` : undefined)
        ? {
            dayId: options?.dayId || options?.itineraryDayId || options?.metadata?.dayId || options?.metadata?.itineraryDayId || `day-${options?.dayNumber}`,
            itineraryDayId: options?.itineraryDayId || options?.dayId || options?.metadata?.itineraryDayId || options?.metadata?.dayId || `day-${options?.dayNumber}`
          }
        : {}),
      ...(options?.dayTheme ? { dayTheme: options.dayTheme } : {}),
      ...(options?.dayNarrativeOverview ? { dayNarrativeOverview: options.dayNarrativeOverview } : {}),
      notes,
      selectedAddonIds,
      selectedUpsellIds,
      selectedUpsellSnapshots: options?.selectedUpsellSnapshots,
      calculation,
      hubId: options?.hubId || options?.itineraryHubOccurrenceId || options?.manualHotelDetails?.hubId || (effectiveProduct as any).manualHotelDetails?.hubId,
      itineraryHubOccurrenceId: options?.itineraryHubOccurrenceId || options?.hubId || options?.manualHotelDetails?.itineraryHubOccurrenceId || options?.manualHotelDetails?.hubId,
      accommodationStayId: options?.accommodationStayId || options?.manualHotelDetails?.accommodationStayId,
      hotelId: options?.hotelId || (effectiveProduct.productType === 'HOTEL' && !options?.isManualHotel && effectiveProduct.accommodationType !== 'manual' ? effectiveProduct.id : undefined),
      roomTypeId: options?.roomTypeId,
      mealPlanCode: options?.mealPlanCode,
      roomsCount: options?.roomsCount || options?.manualHotelDetails?.numberOfRooms || (effectiveProduct as any).manualHotelDetails?.numberOfRooms,
      nights: options?.nights || options?.manualHotelDetails?.numberOfNights || (effectiveProduct as any).manualHotelDetails?.numberOfNights,
      checkInDate: options?.checkInDate || options?.manualHotelDetails?.checkInDate || (effectiveProduct as any).manualHotelDetails?.checkInDate,
      checkOutDate: options?.checkOutDate || options?.manualHotelDetails?.checkOutDate || (effectiveProduct as any).manualHotelDetails?.checkOutDate,
      isManualHotel: options?.isManualHotel ?? (effectiveProduct.accommodationType === 'manual' || Boolean((effectiveProduct as any).manualHotelDetails)),
      manualHotelDetails: options?.manualHotelDetails || (effectiveProduct as any).manualHotelDetails,
      accommodationType: options?.accommodationType || effectiveProduct.accommodationType,
      source: options?.source || 'USER',
      aiSuggested: options?.aiSuggested ?? false,
      master_product_id: options?.master_product_id || (effectiveProduct as any).master_product_id || effectiveProduct.id,
      service_id: options?.service_id || (effectiveProduct as any).service_id || effectiveProduct.id,
      category: options?.category || effectiveProduct.category,
      categoryLabel: options?.category || effectiveProduct.category,
      subcategory: (effectiveProduct as any).subcategory,
      service_type: options?.service_type || (effectiveProduct as any).service_type,
      configuration_id: options?.configuration_id,
      configuration_snapshot: options?.configuration_snapshot
        ? {
            ...options.configuration_snapshot,
            ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
            ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
            ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {})
          }
        : undefined,
      selected_options: {
        ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
        ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
        ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {}),
        ...(serviceDurationHours !== undefined ? { serviceDurationHours: Number(serviceDurationHours) } : {}),
        ...(meal ? { selectedMeal: meal } : {}),
        ...(tripType ? { tripType } : {}),
        ...(quantity !== undefined ? { quantity } : {})
      },
      pricing_snapshot: buildCommercialPricingSnapshot(
        effectiveProduct,
        calculation,
        travelDate,
        options?.currency_snapshot || calculation?.currency || currency,
        options?.pricing_snapshot
      ),
      currency_snapshot: options?.currency_snapshot || calculation?.currency || currency,
      visaSnapshot: options?.visaSnapshot,
      vehicleId,
      vehicleNameSnapshot: options?.vehicleNameSnapshot || options?.configuration_snapshot?.vehicleName || options?.metadata?.vehicleName || (effectiveProduct as any).vehicleNameSnapshot,
      vehicleTypeSnapshot: options?.vehicleTypeSnapshot || options?.configuration_snapshot?.vehicleType || options?.metadata?.vehicleType || (effectiveProduct as any).vehicleTypeSnapshot,
      vehicleCapacitySnapshot: options?.vehicleCapacitySnapshot || options?.configuration_snapshot?.masterCapacity || options?.configuration_snapshot?.maxCapacity || (effectiveProduct as any).vehicleCapacitySnapshot,
      ...(rawFleetAllocations && rawFleetAllocations.length > 0 ? { fleetAllocations: rawFleetAllocations } : {}),
      ...(fleetSnapshot ? { fleetSnapshot } : {}),
      ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
      ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
      ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {}),
      ownerUid,
      agencyId: secondaryAgencyId,
      addedByUid: ownerUid,
      addedByRole,
      addedByName: user?.name,
      addedByEmail: user?.email,
      addedAt: nowIso,
      updatedAt: nowIso,
      cartSchemaVersion: 2,
      metadata: {
        ...(options?.metadata || {}),
        itineraryHubOccurrenceId: options?.itineraryHubOccurrenceId || options?.hubId || options?.metadata?.itineraryHubOccurrenceId,
        accommodationStayId: options?.accommodationStayId || options?.metadata?.accommodationStayId,
        master_product_id: options?.master_product_id || (effectiveProduct as any).master_product_id || effectiveProduct.id,
        service_id: options?.service_id || (effectiveProduct as any).service_id || effectiveProduct.id,
        vehicleId,
        vehicleName: options?.vehicleNameSnapshot || options?.configuration_snapshot?.vehicleName || options?.metadata?.vehicleName,
        ...(serviceDurationHours !== undefined ? { serviceDurationHours: Number(serviceDurationHours) } : {}),
        ...(meal ? { selectedMeal: meal } : {}),
        ...(tripType ? { tripType } : {}),
        ...(quantity !== undefined ? { quantity } : {}),
        ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
        ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {})
      }
    };

    newItem.contentSnapshot = createQuoteItemContentSnapshot(effectiveProduct, newItem);

    const inQuoteBuilder = isInsideB2BQuoteBuilder();

    if (inQuoteBuilder) {
      // Strictly Quote Builder workspace: never mutate or overwrite persistent UID cart
      setItems(prev => [...prev, newItem]);
    } else if (authenticatedCartUid && user) {
      if (isClearingCartRef.current || cachedUserCartService?.isClearingCart(authenticatedCartUid)) {
        setCartError('Please wait for cart clearing to finish before adding items.');
        return;
      }
      // Strictly standalone UID-owned Cart: never mutate Quote Builder draft workspace
      const prevCartSnapshot = cartItemsRef.current;
      setCartError(null);
      setIsCartMutating(true);
      setCartItems(prev => [...prev, newItem]);
      setCartOwnerUid(authenticatedCartUid);
      setIsCartVerified(true);

      const persistAdd = async (): Promise<boolean> => {
        try {
          const cartSvc = await loadUserCartService();
          await cartSvc.upsertOwnCartItem({
            actor: user,
            actorFirebaseUid: authenticatedCartUid,
            quoteItem: newItem
          });
          lastFailedCartActionRef.current = null;
          setCartError(null);
          return true;
        } catch (err: any) {
          console.warn('[QuotationContext] Failed to persist cart item to Firestore:', err);
          if (activeCartUidRef.current === authenticatedCartUid) {
            setCartItems(prevCartSnapshot);
            setCartError(
              extractReadableCartErrorMessage(err, 'Unable to save item to your cart. Please retry.')
            );
          }
          return false;
        } finally {
          setIsCartMutating(false);
        }
      };
      lastFailedCartActionRef.current = persistAdd;
      void persistAdd();
    } else {
      // Fallback for unauthenticated temporary quote drawer session
      setItems(prev => [...prev, newItem]);
    }

    if (options?.openDrawer !== false && !inQuoteBuilder) {
      setIsQuoteDrawerOpen(true);
    }
  }, [authenticatedCartUid, calculateItemPrice, currency, isAgent, isInsideB2BQuoteBuilder, pricingTier, setIsQuoteDrawerOpen, travelStartDate, user]);

  /**
   * Fail-closed async removal of a single item strictly from the user's own UID cart.
   * Never modifies Quote Builder workspace items or other users' carts.
   */
  const removeFromCart = useCallback(async (itemId: string): Promise<boolean> => {
    if (!authenticatedCartUid || !user) {
      setCartError('Please sign in to remove items from your cart.');
      return false;
    }
    if (isClearingCartRef.current || cachedUserCartService?.isClearingCart(authenticatedCartUid)) {
      setCartError('Your cart is currently being cleared. Please wait for it to finish.');
      return false;
    }

    const prevCartSnapshot = cartItemsRef.current;
    setCartError(null);
    setIsCartMutating(true);
    setCartItems(prev => prev.filter(i => i.id !== itemId));

    const executeRemove = async (): Promise<boolean> => {
      try {
        const cartSvc = await loadUserCartService();
        await cartSvc.removeCartItem({
          actor: user,
          actorFirebaseUid: authenticatedCartUid,
          cartItemId: itemId
        });
        lastFailedCartActionRef.current = null;
        setCartError(null);
        return true;
      } catch (err: any) {
        console.warn('[QuotationContext] Failed to remove item from user cart:', err);
        if (activeCartUidRef.current === authenticatedCartUid) {
          setCartItems(prevCartSnapshot);
          setCartError(
            extractReadableCartErrorMessage(err, 'Could not remove item from your cart. Please retry.')
          );
          lastFailedCartActionRef.current = () => removeFromCart(itemId);
        }
        return false;
      } finally {
        setIsCartMutating(false);
      }
    };

    return executeRemove();
  }, [authenticatedCartUid, user]);

  /**
   * Removes an item strictly from the Quote Builder workspace (`items`).
   * Never mutates or deletes items from the persistent UID cart.
   */
  const removeProductFromQuote = useCallback((itemId: string) => {
    setItems(prev => prev.filter(i => i.id !== itemId));
  }, []);

  /**
   * Batch removes items strictly from the Quote Builder workspace (`items`).
   * Never mutates or deletes items from the persistent UID cart.
   */
  const removeProductsByIds = useCallback((itemIds: string[]) => {
    if (!itemIds || itemIds.length === 0) return;
    const removeSet = new Set(itemIds);
    setItems(prev => {
      const next = prev.filter(i => !removeSet.has(i.id));
      return next.length === prev.length ? prev : next;
    });
  }, []);

  /**
   * Moves an added product/service one position up or down strictly inside the Quote Builder
   * working state (`items`). Never mutates the persistent UID cart and never autosaves.
   */
  const reorderQuoteItem = useCallback(
    (
      itemId: string,
      direction: QuoteItemMoveDirection,
      options?: {
        scopeItemIds?: string[];
        calendarDays?: QuoteOrderCalendarDay[];
        enforceSameDay?: boolean;
      }
    ) => {
      setItems(prev => {
        const result = reorderQuoteItemInList(prev, itemId, direction, options);
        return result.changed ? result.items : prev;
      });
    },
    []
  );

  const persistUpdatedStandaloneCartItem = useCallback((updatedItem: QuoteItem, prevItemSnapshot?: QuoteItem) => {
    if (!authenticatedCartUid || !user) return;
    if (isClearingCartRef.current || cachedUserCartService?.isClearingCart(authenticatedCartUid)) {
      setCartError('Please wait for cart clearing to finish before updating items.');
      return;
    }
    setCartError(null);
    setIsCartMutating(true);
    setCartItems(prev => prev.map(i => (i.id === updatedItem.id ? updatedItem : i)));

    const executePersist = async (): Promise<boolean> => {
      try {
        const cartSvc = await loadUserCartService();
        await cartSvc.upsertOwnCartItem({
          actor: user,
          actorFirebaseUid: authenticatedCartUid,
          quoteItem: updatedItem
        });
        lastFailedCartActionRef.current = null;
        setCartError(null);
        return true;
      } catch (err: any) {
        console.warn('[QuotationContext] Failed to sync updated cart item:', err);
        if (activeCartUidRef.current === authenticatedCartUid) {
          if (prevItemSnapshot) {
            setCartItems(prev => prev.map(i => (i.id === updatedItem.id ? prevItemSnapshot : i)));
          }
          setCartError(
            extractReadableCartErrorMessage(err, 'Failed to save cart changes. Please retry.')
          );
          lastFailedCartActionRef.current = executePersist;
        }
        return false;
      } finally {
        setIsCartMutating(false);
      }
    };

    void executePersist();
  }, [authenticatedCartUid, user]);

  const updateItemPax = useCallback((itemId: string, pax: { adults: number; children: number; infants: number }) => {
    preservedSnapshotCurrencyRef.current = null;
    const applyPaxUpdate = (item: QuoteItem): QuoteItem => {
      const tierFields = resolveItemTierFields(item);
      const itemCfg = extractItemCalcConfig(item);
      const calculation = calculateItemPrice(item.product, {
        productId: item.product.id,
        productName: item.product.name,
        itemId: item.id,
        pricingTier,
        adults: pax.adults,
        children: pax.children,
        infants: pax.infants,
        travelDate: item.travelDate,
        serviceEndDate: item.checkOutDate || item.manualHotelDetails?.checkOutDate,
        nights: item.nights || item.manualHotelDetails?.numberOfNights || (item.product as any)?.nights,
        roomsCount: item.roomsCount || item.manualHotelDetails?.numberOfRooms || (item.product as any)?.roomsCount,
        targetCurrency: currency,
        selectedAddonIds: item.selectedAddonIds,
        selectedUpsellIds: itemCfg.selectedUpsellIds,
        ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
        ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
        ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
        ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
        ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
        ...(tierFields.ticketTierId ? { ticketTierId: tierFields.ticketTierId } : {}),
        ...(tierFields.ticketTierName ? { ticketTierName: tierFields.ticketTierName } : {})
      });
      const resolvedCurr = calculation?.currency || currency;
      const updated: QuoteItem = {
        ...item,
        pax,
        ...(tierFields.ticketTierId || calculation?.selectedTicketTierId
          ? { ticketTierId: tierFields.ticketTierId || calculation?.selectedTicketTierId }
          : {}),
        ...(tierFields.ticketTierName || calculation?.selectedTicketTierName
          ? { ticketTierName: tierFields.ticketTierName || calculation?.selectedTicketTierName }
          : {}),
        ...(tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription
          ? { ticketTierDescription: tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription }
          : {}),
        calculation,
        pricing_snapshot: buildCommercialPricingSnapshot(
          item.product,
          calculation,
          item.travelDate,
          resolvedCurr,
          item.pricing_snapshot
        ),
        currency_snapshot: resolvedCurr,
        source: 'USER',
        aiSuggested: false
      };
      updated.contentSnapshot = createQuoteItemContentSnapshot(item.product, updated);
      return updated;
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyPaxUpdate(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyPaxUpdate(item) : item)));
  }, [calculateItemPrice, currency, extractItemCalcConfig, isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem, pricingTier, resolveItemTierFields]);

  const updateItemTravelDate = useCallback((itemId: string, date: string) => {
    preservedSnapshotCurrencyRef.current = null;
    const applyDateUpdate = (item: QuoteItem): QuoteItem => {
      const tierFields = resolveItemTierFields(item);
      const itemCfg = extractItemCalcConfig(item);
      const calculation = calculateItemPrice(item.product, {
        productId: item.product.id,
        productName: item.product.name,
        itemId: item.id,
        pricingTier,
        adults: item.pax.adults,
        children: item.pax.children,
        infants: item.pax.infants,
        travelDate: date,
        serviceEndDate: item.checkOutDate || item.manualHotelDetails?.checkOutDate,
        nights: item.nights || item.manualHotelDetails?.numberOfNights || (item.product as any)?.nights,
        roomsCount: item.roomsCount || item.manualHotelDetails?.numberOfRooms || (item.product as any)?.roomsCount,
        targetCurrency: currency,
        selectedAddonIds: item.selectedAddonIds,
        selectedUpsellIds: itemCfg.selectedUpsellIds,
        ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
        ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
        ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
        ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
        ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
        ...(tierFields.ticketTierId ? { ticketTierId: tierFields.ticketTierId } : {}),
        ...(tierFields.ticketTierName ? { ticketTierName: tierFields.ticketTierName } : {})
      });
      const dateChanged = Boolean(date && date !== item.travelDate);
      const { dayNumber: _oldDayNum, daySequence: _oldDaySeq, dayItemSequence: _oldItemSeq, dayId: _oldDayId, itineraryDayId: _oldItinDayId, ...itemRest } = item as any;
      const updatedMeta = item.metadata ? { ...item.metadata } : undefined;
      if (dateChanged && updatedMeta) {
        delete updatedMeta.dayNumber;
        delete updatedMeta.dayId;
        delete updatedMeta.itineraryDayId;
      }
      const resolvedCurr = calculation?.currency || currency;
      const updated: QuoteItem = {
        ...(dateChanged ? itemRest : item),
        ...(updatedMeta ? { metadata: updatedMeta } : {}),
        travelDate: date,
        ...(tierFields.ticketTierId || calculation?.selectedTicketTierId
          ? { ticketTierId: tierFields.ticketTierId || calculation?.selectedTicketTierId }
          : {}),
        ...(tierFields.ticketTierName || calculation?.selectedTicketTierName
          ? { ticketTierName: tierFields.ticketTierName || calculation?.selectedTicketTierName }
          : {}),
        ...(tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription
          ? { ticketTierDescription: tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription }
          : {}),
        calculation,
        pricing_snapshot: buildCommercialPricingSnapshot(
          item.product,
          calculation,
          date,
          resolvedCurr,
          item.pricing_snapshot
        ),
        currency_snapshot: resolvedCurr,
        source: 'USER',
        aiSuggested: false
      };
      updated.contentSnapshot = createQuoteItemContentSnapshot(item.product, updated);
      return updated;
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyDateUpdate(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyDateUpdate(item) : item)));
  }, [calculateItemPrice, currency, extractItemCalcConfig, isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem, pricingTier, resolveItemTierFields]);

  const updateItemServiceTime = useCallback((itemId: string, time: string) => {
    const applyTimeUpdate = (item: QuoteItem): QuoteItem => {
      const updated: QuoteItem = { ...item, serviceTime: time, source: 'USER', aiSuggested: false };
      updated.contentSnapshot = createQuoteItemContentSnapshot(item.product, updated);
      return updated;
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyTimeUpdate(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyTimeUpdate(item) : item)));
  }, [isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem]);

  const updateItemFull = useCallback((
    itemId: string,
    updates: {
      travelDate?: string;
      serviceTime?: string;
      pax?: { adults: number; children: number; infants: number };
      selectedAddonIds?: string[];
      notes?: string;
      source?: QuoteItemSource;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      dayNumber?: number;
      dayId?: string;
      itineraryDayId?: string;
    }
  ) => {
    const applyFullUpdate = (item: QuoteItem): QuoteItem => {
      preservedSnapshotCurrencyRef.current = null;
      const nextDate = updates.travelDate ?? item.travelDate;
      const nextPax = updates.pax ?? item.pax;
      const nextAddons = updates.selectedAddonIds ?? item.selectedAddonIds;
      const nextServiceTime = updates.serviceTime !== undefined ? updates.serviceTime : item.serviceTime;
      const nextNotes = updates.notes !== undefined ? updates.notes : item.notes;
      const prevTier = resolveItemTierFields(item);
      const nextTierId = updates.ticketTierId ?? prevTier.ticketTierId;
      const nextTierName = updates.ticketTierName ?? prevTier.ticketTierName;
      const nextTierDesc = updates.ticketTierDescription ?? prevTier.ticketTierDescription;
      const itemCfg = extractItemCalcConfig(item);

      const calculation = calculateItemPrice(item.product, {
        productId: item.product.id,
        pricingTier,
        adults: nextPax.adults,
        children: nextPax.children,
        infants: nextPax.infants,
        travelDate: nextDate,
        targetCurrency: currency,
        selectedAddonIds: nextAddons,
        selectedUpsellIds: nextAddons ?? itemCfg.selectedUpsellIds,
        ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
        ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
        ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
        ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
        ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
        ...(nextTierId ? { ticketTierId: nextTierId } : {}),
        ...(nextTierName ? { ticketTierName: nextTierName } : {})
      });

      const resolvedTierId = nextTierId || calculation?.selectedTicketTierId;
      const resolvedTierName = nextTierName || calculation?.selectedTicketTierName;
      const resolvedTierDesc = nextTierDesc || calculation?.selectedTicketTierDescription;
      const resolvedCurr = calculation?.currency || currency;

      const updated: QuoteItem = {
        ...item,
        travelDate: nextDate,
        serviceTime: nextServiceTime,
        ...(updates.dayNumber !== undefined ? { dayNumber: updates.dayNumber } : {}),
        ...(updates.dayId || updates.itineraryDayId || (updates.dayNumber !== undefined ? `day-${updates.dayNumber}` : undefined)
          ? {
              dayId: updates.dayId || updates.itineraryDayId || `day-${updates.dayNumber}`,
              itineraryDayId: updates.itineraryDayId || updates.dayId || `day-${updates.dayNumber}`
            }
          : {}),
        pax: nextPax,
        selectedAddonIds: nextAddons,
        selectedUpsellIds: nextAddons,
        notes: nextNotes,
        ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
        ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
        ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {}),
        selected_options: {
          ...(item.selected_options || {}),
          ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
          ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
          ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {})
        },
        calculation,
        pricing_snapshot: buildCommercialPricingSnapshot(
          item.product,
          calculation,
          nextDate,
          resolvedCurr,
          item.pricing_snapshot
        ),
        currency_snapshot: resolvedCurr,
        source: updates.source ?? 'USER',
        aiSuggested: updates.source === 'AI_PLANNER'
      };
      updated.contentSnapshot = createQuoteItemContentSnapshot(item.product, updated);
      return updated;
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyFullUpdate(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyFullUpdate(item) : item)));
  }, [calculateItemPrice, currency, extractItemCalcConfig, isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem, pricingTier, resolveItemTierFields]);

  const updateQuoteItem = useCallback((
    itemId: string,
    updatedProduct: Product,
    options: {
      adults?: number;
      children?: number;
      infants?: number;
      travelDate?: string;
      serviceTime?: string;
      notes?: string;
      selectedAddonIds?: string[];
      selectedUpsellIds?: string[];
      selectedUpsellSnapshots?: any;
      master_product_id?: string;
      service_id?: string;
      category?: string;
      service_type?: string;
      configuration_id?: string;
      configuration_snapshot?: any;
      pricing_snapshot?: any;
      currency_snapshot?: CurrencyCode | string;
      visaSnapshot?: any;
      vehicleId?: string;
      vehicleNameSnapshot?: string;
      vehicleTypeSnapshot?: string;
      vehicleCapacitySnapshot?: number;
      fleetAllocations?: FleetVehicleAllocationItem[];
      fleetSnapshot?: MultiVehicleFleetSnapshot;
      ticketTierId?: string;
      ticketTierName?: string;
      ticketTierDescription?: string;
      serviceDurationHours?: number;
      meal?: string;
      tripType?: 'ONE_WAY' | 'ROUND_TRIP';
      quantity?: number;
      metadata?: Record<string, any>;
    }
  ) => {
    preservedSnapshotCurrencyRef.current = null;
    const effectiveProduct = isAgent ? sanitizeProductForAgent(updatedProduct) : updatedProduct;
    const applyQuoteItemUpdate = (item: QuoteItem): QuoteItem => {
      const adults = options.adults ?? item.pax.adults;
      const children = options.children ?? item.pax.children;
      const infants = options.infants ?? item.pax.infants;
      const travelDate = options.travelDate ?? item.travelDate;
      const serviceTime = options.serviceTime !== undefined ? options.serviceTime : item.serviceTime;
      const notes = options.notes !== undefined ? options.notes : item.notes;
      const selectedAddonIds = options.selectedAddonIds ?? item.selectedAddonIds;
      const selectedUpsellIds = options.selectedUpsellIds ?? item.selectedUpsellIds ?? selectedAddonIds;

      const prevTier = resolveItemTierFields(item);
      const prevCfg = extractItemCalcConfig(item);
      const requestedTierId =
        options.ticketTierId ||
        options.configuration_snapshot?.ticketTierId ||
        options.metadata?.ticketTierId ||
        prevTier.ticketTierId;
      const requestedTierName =
        options.ticketTierName ||
        options.configuration_snapshot?.ticketTierName ||
        options.configuration_snapshot?.ticketTier ||
        options.metadata?.ticketTierName ||
        prevTier.ticketTierName;
      const requestedTierDesc =
        options.ticketTierDescription ||
        options.configuration_snapshot?.ticketTierDescription ||
        options.metadata?.ticketTierDescription ||
        prevTier.ticketTierDescription;

      const nextDurationHours =
        options.serviceDurationHours ??
        options.configuration_snapshot?.durationHours ??
        options.configuration_snapshot?.serviceDurationHours ??
        options.metadata?.configuration_payload?.durationHours ??
        prevCfg.serviceDurationHours;
      const nextMeal =
        options.meal ??
        options.configuration_snapshot?.selectedMeal ??
        options.metadata?.configuration_payload?.selectedMeal ??
        prevCfg.meal;
      const nextTripType =
        options.tripType ??
        options.configuration_snapshot?.tripType ??
        options.metadata?.configuration_payload?.tripType ??
        item.tripType;
      const nextQuantity =
        options.quantity !== undefined
          ? Math.max(1, Number(options.quantity) || 1)
          : options.configuration_snapshot?.quantity !== undefined
            ? Math.max(1, Number(options.configuration_snapshot.quantity) || 1)
            : nextTripType === 'ROUND_TRIP'
              ? 2
              : nextTripType === 'ONE_WAY'
                ? 1
                : prevCfg.quantity;
      const nextVehicleId =
        options.vehicleId ||
        options.configuration_snapshot?.vehicleId ||
        options.metadata?.vehicleId ||
        prevCfg.vehicleId;
      const nextRawFleetAllocations: FleetVehicleAllocationItem[] | undefined =
        options.fleetAllocations ||
        options.fleetSnapshot?.selectedVehicles ||
        options.configuration_snapshot?.fleetAllocations ||
        options.configuration_snapshot?.fleetSnapshot?.selectedVehicles ||
        options.metadata?.fleetAllocations ||
        item.fleetAllocations;
      const nextFleetSnapshot: MultiVehicleFleetSnapshot | undefined =
        options.fleetSnapshot ||
        options.configuration_snapshot?.fleetSnapshot ||
        options.metadata?.fleetSnapshot ||
        item.fleetSnapshot;
      const nextReqFleetAllocations = toFleetAllocationRequestItems(nextRawFleetAllocations) || prevCfg.fleetAllocations;

      const calculation = calculateItemPrice(effectiveProduct, {
        productId: effectiveProduct.id,
        pricingTier,
        adults,
        children,
        infants,
        travelDate,
        targetCurrency: currency,
        selectedAddonIds,
        selectedUpsellIds,
        ...(nextQuantity !== undefined ? { quantity: nextQuantity } : {}),
        ...(nextDurationHours !== undefined ? { serviceDurationHours: Number(nextDurationHours) } : {}),
        ...(nextMeal ? { meal: nextMeal } : {}),
        ...(nextVehicleId ? { vehicleId: nextVehicleId } : {}),
        ...(nextReqFleetAllocations ? { fleetAllocations: nextReqFleetAllocations } : {}),
        ...(requestedTierId ? { ticketTierId: requestedTierId } : {}),
        ...(requestedTierName ? { ticketTierName: requestedTierName } : {})
      });

      const resolvedTierId = requestedTierId || calculation?.selectedTicketTierId;
      const resolvedTierName = requestedTierName || calculation?.selectedTicketTierName;
      const resolvedTierDesc = requestedTierDesc || calculation?.selectedTicketTierDescription;
      const resolvedCurr = options.currency_snapshot || calculation?.currency || currency;

      const dateChangedWithoutExplicitDay = Boolean(
        options.travelDate &&
          options.travelDate !== item.travelDate &&
          options.metadata?.dayNumber === undefined &&
          options.metadata?.dayId === undefined &&
          options.metadata?.itineraryDayId === undefined
      );
      const { dayNumber: _oldDayNum, daySequence: _oldDaySeq, dayItemSequence: _oldItemSeq, dayId: _oldDayId, itineraryDayId: _oldItinDayId, ...itemWithoutDay } = item as any;
      const mergedMeta: Record<string, any> = {
        ...(item.metadata || {}),
        ...(options.metadata || {}),
        master_product_id: options.master_product_id || item.master_product_id || effectiveProduct.id,
        service_id: options.service_id || item.service_id || effectiveProduct.id,
        vehicleId: nextVehicleId,
        vehicleName: options.vehicleNameSnapshot || options.configuration_snapshot?.vehicleName || options.metadata?.vehicleName || item.vehicleNameSnapshot,
        ...(nextDurationHours !== undefined ? { serviceDurationHours: Number(nextDurationHours) } : {}),
        ...(nextMeal ? { selectedMeal: nextMeal } : {}),
        ...(nextTripType ? { tripType: nextTripType } : {}),
        ...(nextQuantity !== undefined ? { quantity: nextQuantity } : {}),
        ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
        ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
        ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {})
      };
      if (dateChangedWithoutExplicitDay) {
        delete mergedMeta.dayNumber;
        delete mergedMeta.dayId;
        delete mergedMeta.itineraryDayId;
      }

      const updated: QuoteItem = {
        ...(dateChangedWithoutExplicitDay ? itemWithoutDay : item),
        product: effectiveProduct,
        pax: { adults, children, infants },
        travelDate,
        serviceTime,
        ...(nextDurationHours !== undefined ? { serviceDurationHours: Number(nextDurationHours) } : {}),
        ...(nextMeal ? { meal: nextMeal } : {}),
        ...(nextTripType ? { tripType: nextTripType } : {}),
        ...(nextQuantity !== undefined ? { quantity: nextQuantity } : {}),
        notes,
        selectedAddonIds,
        selectedUpsellIds,
        selectedUpsellSnapshots: options.selectedUpsellSnapshots ?? item.selectedUpsellSnapshots,
        calculation,
        source: 'USER',
        aiSuggested: false,
        master_product_id: options.master_product_id || item.master_product_id || (effectiveProduct as any).master_product_id || effectiveProduct.id,
        service_id: options.service_id || item.service_id || (effectiveProduct as any).service_id || effectiveProduct.id,
        category: options.category || item.category || effectiveProduct.category,
        service_type: options.service_type || item.service_type || (effectiveProduct as any).service_type,
        configuration_id: options.configuration_id || item.configuration_id,
        configuration_snapshot: (options.configuration_snapshot || item.configuration_snapshot)
          ? {
              ...(item.configuration_snapshot || {}),
              ...(options.configuration_snapshot || {}),
              ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
              ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
              ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {})
            }
          : undefined,
        selected_options: {
          ...(item.selected_options || {}),
          ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
          ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
          ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {}),
          ...(nextDurationHours !== undefined ? { serviceDurationHours: Number(nextDurationHours) } : {}),
          ...(nextMeal ? { selectedMeal: nextMeal } : {}),
          ...(nextTripType ? { tripType: nextTripType } : {}),
          ...(nextQuantity !== undefined ? { quantity: nextQuantity } : {})
        },
        pricing_snapshot: buildCommercialPricingSnapshot(
          effectiveProduct,
          calculation,
          travelDate,
          resolvedCurr,
          options.pricing_snapshot
        ),
        currency_snapshot: resolvedCurr,
        visaSnapshot: options.visaSnapshot || item.visaSnapshot,
        vehicleId: nextVehicleId,
        vehicleNameSnapshot: options.vehicleNameSnapshot || options.configuration_snapshot?.vehicleName || options.metadata?.vehicleName || item.vehicleNameSnapshot,
        vehicleTypeSnapshot: options.vehicleTypeSnapshot || options.configuration_snapshot?.vehicleType || options.metadata?.vehicleType || item.vehicleTypeSnapshot,
        vehicleCapacitySnapshot: options.vehicleCapacitySnapshot || options.configuration_snapshot?.masterCapacity || options.configuration_snapshot?.maxCapacity || item.vehicleCapacitySnapshot,
        ...(nextRawFleetAllocations && nextRawFleetAllocations.length > 0 ? { fleetAllocations: nextRawFleetAllocations } : {}),
        ...(nextFleetSnapshot ? { fleetSnapshot: nextFleetSnapshot } : {}),
        ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
        ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
        ...(resolvedTierDesc ? { ticketTierDescription: resolvedTierDesc } : {}),
        metadata: mergedMeta
      };
      updated.contentSnapshot = createQuoteItemContentSnapshot(effectiveProduct, updated);
      return updated;
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyQuoteItemUpdate(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyQuoteItemUpdate(item) : item)));
  }, [calculateItemPrice, currency, extractItemCalcConfig, isAgent, isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem, pricingTier, resolveItemTierFields]);

  const toggleItemAddon = useCallback((itemId: string, addonId: string) => {
    preservedSnapshotCurrencyRef.current = null;
    const applyToggle = (item: QuoteItem): QuoteItem => {
      const currentAddons = item.selectedAddonIds || [];
      const nextAddons = currentAddons.includes(addonId)
        ? currentAddons.filter(id => id !== addonId)
        : [...currentAddons, addonId];
      const tierFields = resolveItemTierFields(item);
      const itemCfg = extractItemCalcConfig(item);

      const calculation = calculateItemPrice(item.product, {
        productId: item.product.id,
        pricingTier,
        adults: item.pax.adults,
        children: item.pax.children,
        infants: item.pax.infants,
        travelDate: item.travelDate,
        targetCurrency: currency,
        selectedAddonIds: nextAddons,
        selectedUpsellIds: nextAddons,
        ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
        ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
        ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
        ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
        ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
        ...(tierFields.ticketTierId ? { ticketTierId: tierFields.ticketTierId } : {}),
        ...(tierFields.ticketTierName ? { ticketTierName: tierFields.ticketTierName } : {})
      });
      const resolvedCurr = calculation?.currency || currency;

      return {
        ...item,
        selectedAddonIds: nextAddons,
        selectedUpsellIds: nextAddons,
        ...(tierFields.ticketTierId || calculation?.selectedTicketTierId
          ? { ticketTierId: tierFields.ticketTierId || calculation?.selectedTicketTierId }
          : {}),
        ...(tierFields.ticketTierName || calculation?.selectedTicketTierName
          ? { ticketTierName: tierFields.ticketTierName || calculation?.selectedTicketTierName }
          : {}),
        ...(tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription
          ? { ticketTierDescription: tierFields.ticketTierDescription || calculation?.selectedTicketTierDescription }
          : {}),
        calculation,
        pricing_snapshot: buildCommercialPricingSnapshot(
          item.product,
          calculation,
          item.travelDate,
          resolvedCurr,
          item.pricing_snapshot
        ),
        currency_snapshot: resolvedCurr,
        source: 'USER' as const,
        aiSuggested: false
      };
    };

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyToggle(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyToggle(item) : item)));
  }, [calculateItemPrice, currency, extractItemCalcConfig, isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem, pricingTier, resolveItemTierFields]);

  const updateItemNotes = useCallback((itemId: string, notes: string) => {
    const applyNotes = (item: QuoteItem): QuoteItem => ({
      ...item,
      notes,
      source: 'USER' as const,
      aiSuggested: false
    });

    const inCart = cartItemsRef.current.find(i => i.id === itemId);
    if (inCart && !isInsideB2BQuoteBuilder()) {
      const updated = applyNotes(inCart);
      persistUpdatedStandaloneCartItem(updated, inCart);
    }

    setItems(prev => prev.map(item => (item.id === itemId ? applyNotes(item) : item)));
  }, [isInsideB2BQuoteBuilder, persistUpdatedStandaloneCartItem]);

  /**
   * Fail-closed async clear of ONLY the authenticated user's own persistent cart (`users/{uid}/cart`).
   * Never optimistically clears cart items or reports success before Firebase confirms deletion.
   * Deduplicates concurrent clear requests, reconciles remaining Firebase items on failure,
   * and never touches Quote Builder drafts, saved quotations, other users' carts, or agency-wide data.
   */
  const clearCart = useCallback(async (): Promise<boolean> => {
    if (!authenticatedCartUid || !user) {
      setCartError('Please sign in to clear your cart.');
      return false;
    }

    if (activeClearPromiseRef.current) {
      return activeClearPromiseRef.current;
    }

    const prevCartSnapshot = cartItemsRef.current;
    isClearingCartRef.current = true;
    setIsClearingCart(true);
    setIsCartMutating(true);
    setCartError(null);

    const executeClear = async (): Promise<boolean> => {
      const cartSvc = await loadUserCartService();
      try {
        await cartSvc.clearOwnCart({
          actor: user,
          actorFirebaseUid: authenticatedCartUid
        });
        if (activeCartUidRef.current === authenticatedCartUid) {
          clearUidNamespacedCartCache(authenticatedCartUid);
          setCartItems([]);
          setCartOwnerUid(authenticatedCartUid);
          setIsCartVerified(true);
          lastFailedCartActionRef.current = null;
          setCartError(null);
        }
        return true;
      } catch (err: any) {
        console.error('[QuotationContext] Failed to clear user cart in Firebase:', err);
        if (activeCartUidRef.current === authenticatedCartUid) {
          // Reconcile actual remaining items in Firebase (critical after partial batch failures)
          const remainingDocs = await cartSvc
            .listCartForUser({
              actor: user,
              actorFirebaseUid: authenticatedCartUid,
              targetUid: authenticatedCartUid
            })
            .catch(() => null);

          if (Array.isArray(remainingDocs)) {
            const reconciled = remainingDocs
              .map((d) => cartDocumentToVerifiedQuoteItem(d, authenticatedCartUid))
              .filter((it): it is QuoteItem => Boolean(it));
            setCartItems(reconciled);
          } else {
            setCartItems(prevCartSnapshot);
          }

          setCartError(
            extractReadableCartErrorMessage(
              err,
              'Failed to clear your cart in Firebase. Please retry.'
            )
          );
          lastFailedCartActionRef.current = () => clearCart();
        }
        return false;
      } finally {
        activeClearPromiseRef.current = null;
        isClearingCartRef.current = false;
        setIsClearingCart(false);
        setIsCartMutating(false);
      }
    };

    const pendingClear = executeClear();
    activeClearPromiseRef.current = pendingClear;
    return pendingClear;
  }, [authenticatedCartUid, user]);

  /**
   * Resets the Quote Builder draft workspace WITHOUT wiping another user's cart
   * or silently mutating saved quotations.
   */
  const clearQuote = useCallback(() => {
    isEditingSavedQuoteRef.current = false;
    preservedSnapshotCurrencyRef.current = null;
    setAgencyPricingOverride(null);
    setItems([]);
    setQuoteTitle('');
    setSourcePackageId(null);
    setSourcePackageName('');
    setQuotationScope('HOTEL_LAND');
    setClientName('');
    setClientEmail('');
    setClientCompany('');
    setClientPhone('');
    setDestination('');
    setTravelStartDate('');
    setTravelEndDate('');
    setRouteHubs([]);
    setPaxConfig({ adults: 2, children: 0, childAges: [], infants: 0 });
    setDayThemes({});
    setDayDescriptions({});
    setDayOverviews({});
    setDayNotes({});
    setInclusions([]);
    setExclusions([]);
    setImportantInformation('');
    setCancellationPolicy('');
    setHandoffPayload(null);
    setQuoteSource('USER');
    setPriceRefreshNotice(null);
    setLeadId('');
    setAgentNotes('');
    setOverallDiscountPercent(0);
    setActiveQuoteId(null);
    setCurrentVersion(1);
    setIsLocked(false);
  }, []);

  const loadAiPlannerPayload = useCallback((payload: QuoteBuilderHandoffPayload) => {
    const db = AppDatabase.getInstance();
    const allDestinations = db.getDestinations();
    const allProducts = db.getProducts();

    // 1. Verify destination against DB and require ACTIVE status for new AI Planner quotes
    const deletedSet = db.getDeletedEntityIds();
    const visIndex = buildDestinationVisibilityIndex(allDestinations, db.getCityHubs(), deletedSet);
    const matchedDest = allDestinations.find(
      d => d.id === payload.destination.id ||
           (d.name || '').toLowerCase() === (payload.destination?.name || '').toLowerCase() ||
           d.slug === payload.destination.slug
    );
    const resolvedDestId = matchedDest?.id || resolveDestinationIdToken(payload.destination?.id || payload.destination?.name || payload.destination?.slug, visIndex);
    if (!resolvedDestId || !visIndex.activeDestinationIds.has(resolvedDestId)) {
      setDestinationVisibilityError(`Cannot load itinerary: "${payload.destination?.name || 'Destination'}" is not currently Active.`);
      return { priceVariance: false, oldPrice: 0, newPrice: 0 };
    }
    setDestinationVisibilityError(null);
    const destName = matchedDest ? matchedDest.name : payload.destination.name;

    // 2. Validate route hubs with AI metadata
    const validatedHubs: TripRouteHub[] = (payload.routeHubs || []).map((hub, idx) => ({
      ...hub,
      id: hub.id || `ai-hub-${idx + 1}-${Date.now()}`,
      order: hub.order || idx + 1,
      nights: Math.max(1, hub.nights || 1),
      source: 'AI_PLANNER' as QuoteItemSource,
      aiSuggested: true
    }));

    // 3. Recalculate each item via authoritative PricingEngine
    let recalculatedItems: QuoteItem[] = [];
    let sumRecalculatedPrice = 0;

    if (payload.items && payload.items.length > 0) {
      recalculatedItems = payload.items.map(item => {
        const dbProduct = allProducts.find(p => p.id === item.product.id) || item.product;
        const adults = item.pax?.adults || payload.pax.adults || 2;
        const children = item.pax?.children || payload.pax.children || 0;
        const infants = item.pax?.infants || payload.pax.infants || 0;
        const travelDate = item.travelDate || payload.travelDates.startDate || '';
        const tierFields = resolveItemTierFields(item);
        const itemCfg = extractItemCalcConfig(item);

        const calc = calculateItemPrice(dbProduct, {
          productId: dbProduct.id,
          pricingTier,
          adults,
          children,
          infants,
          travelDate,
          targetCurrency: currency,
          selectedAddonIds: item.selectedAddonIds || [],
          selectedUpsellIds: itemCfg.selectedUpsellIds,
          ...(itemCfg.quantity !== undefined ? { quantity: itemCfg.quantity } : {}),
          ...(itemCfg.serviceDurationHours !== undefined ? { serviceDurationHours: itemCfg.serviceDurationHours } : {}),
          ...(itemCfg.meal ? { meal: itemCfg.meal } : {}),
          ...(itemCfg.vehicleId ? { vehicleId: itemCfg.vehicleId } : {}),
          ...(itemCfg.fleetAllocations ? { fleetAllocations: itemCfg.fleetAllocations } : {}),
          ...(tierFields.ticketTierId ? { ticketTierId: tierFields.ticketTierId } : {}),
          ...(tierFields.ticketTierName ? { ticketTierName: tierFields.ticketTierName } : {})
        });

        sumRecalculatedPrice += calc.finalTotalSellingPrice;

        const itemSource = (item.source || 'AI_PLANNER') as QuoteItemSource;
        return {
          ...item,
          product: dbProduct,
          pax: { adults, children, infants },
          travelDate,
          ...(tierFields.ticketTierId || calc?.selectedTicketTierId
            ? { ticketTierId: tierFields.ticketTierId || calc?.selectedTicketTierId }
            : {}),
          ...(tierFields.ticketTierName || calc?.selectedTicketTierName
            ? { ticketTierName: tierFields.ticketTierName || calc?.selectedTicketTierName }
            : {}),
          ...(tierFields.ticketTierDescription || calc?.selectedTicketTierDescription
            ? { ticketTierDescription: tierFields.ticketTierDescription || calc?.selectedTicketTierDescription }
            : {}),
          calculation: calc,
          source: itemSource,
          aiSuggested: itemSource === 'AI_PLANNER'
        };
      });
    }

    // 4. Check for price variance between AI plan and live pricing engine
    const aiExpectedPrice = payload.calculatedSellingPrice || 0;
    const priceDiff = Math.abs(sumRecalculatedPrice - aiExpectedPrice);
    const hasVariance = priceDiff > 1;

    if (hasVariance) {
      setPriceRefreshNotice('Pricing has been refreshed using the latest available rates.');
    } else {
      setPriceRefreshNotice(null);
    }

    // 5. Apply state to Quote Builder
    setDestination(destName);
    setTravelStartDate(payload.travelDates.startDate);
    setTravelEndDate(payload.travelDates.endDate);
    setRouteHubs(validatedHubs);
    setPaxConfig({
      adults: payload.pax.adults,
      children: payload.pax.children,
      childAges: payload.pax.childAges || [],
      infants: payload.pax.infants
    });
    setDayThemes(payload.dayThemes || {});
    setItems(recalculatedItems);
    setHandoffPayload(payload);
    setQuoteSource('AI_PLANNER');
    setActiveQuoteId(null);
    setCurrentVersion(1);
    setIsLocked(false);

    return {
      priceVariance: hasVariance,
      oldPrice: aiExpectedPrice,
      newPrice: sumRecalculatedPrice
    };
  }, [calculateItemPrice, currency, extractItemCalcConfig, pricingTier, resolveItemTierFields]);

  // Aggregated financials
  const totals = useMemo(() => {
    let net = 0;
    let gross = 0;
    let taxes = 0;
    let fees = 0;
    let selling = 0;
    let margin = 0;
    let totalPax = 0;

    const noAccHubIds = new Set(
      routeHubs
        .filter(h => h.accommodationType === 'NO_ACCOMMODATION' || h.accommodationType === 'none')
        .map(h => h.id)
    );

    for (const item of items) {
      const isHotel =
        item.product.productType === 'Hotel' ||
        item.product.productType === 'Hotel & Resort' ||
        item.isManualHotel === true ||
        item.product.accommodationType === 'manual' ||
        (item.product as any).category === 'Hotels';
      if (quotationScope === 'LAND_ONLY' && isHotel) continue;
      if (shouldExcludeHotelItemByNoAccommodation(item, routeHubs, quotationScope === 'LAND_ONLY')) continue;

      if (canViewInternalCosts) {
        net += (item.calculation as any)?.totalNetCost || 0;
        gross += (item.calculation as any)?.grossBeforeTax || 0;
        margin += (item.calculation as any)?.dmcMarginAmount || 0;
      }
      taxes += item.calculation?.taxAmount || 0;
      fees += item.calculation?.serviceFee || 0;
      selling += item.calculation?.finalTotalSellingPrice || 0;
      totalPax += (item.pax?.adults || 0) + (item.pax?.children || 0);
    }

    if (overallDiscountPercent > 0) {
      const discountVal = roundCurrencyAmount(selling * (overallDiscountPercent / 100), currency);
      selling = roundCurrencyAmount(selling - discountVal, currency);
      if (canViewInternalCosts) {
        margin = roundCurrencyAmount(margin - discountVal, currency);
      }
    }

    return {
      totalNetCost: canViewInternalCosts ? roundCurrencyAmount(net, currency) : 0,
      totalGrossBeforeTax: canViewInternalCosts ? roundCurrencyAmount(gross, currency) : roundCurrencyAmount(selling, currency),
      totalTaxes: roundCurrencyAmount(taxes, currency),
      totalServiceFees: roundCurrencyAmount(fees, currency),
      totalSellingPrice: roundCurrencyAmount(selling, currency),
      totalMarginAmount: canViewInternalCosts ? roundCurrencyAmount(margin, currency) : 0,
      totalPaxAcrossItems: totalPax
    };
  }, [items, overallDiscountPercent, canViewInternalCosts, quotationScope, routeHubs, currency]);

  const saveCurrentQuote = useCallback((): Quotation | null => {
    if (items.length === 0) return null;

    const db = AppDatabase.getInstance();
    const existingQuote = activeQuoteId ? db.getQuoteByIdAuthorized(activeQuoteId, user) : null;

    // For NEW quotes (no existingQuote), enforce strict ACTIVE destination check
    if (!existingQuote) {
      const deletedSet = db.getDeletedEntityIds();
      const visIndex = buildDestinationVisibilityIndex(db.getDestinations(), db.getCityHubs(), deletedSet);
      const review = analyzeQuotationDestinationEligibility(
        { status: 'DRAFT', destination, routeHubs, items },
        visIndex
      );
      if (review.requiresReview) {
        setDestinationVisibilityError(review.summaryMessage);
        return null;
      }
    }

    const quoteIdToUse = activeQuoteId || `quote-${Date.now()}`;
    const quoteNumberToUse = existingQuote?.quoteNumber || `UBQ-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const groundItems = items.filter(it => {
      const cat = (it.product?.category || '').toLowerCase();
      const pType = (it.product?.productType || '').toLowerCase();
      const sub = (it.product?.subcategory || '').toLowerCase();
      const isTrf = Boolean((it.product as any).isTransfer) ||
                    cat.includes('transfer') ||
                    pType.includes('transfer') ||
                    sub.includes('transfer') ||
                    sub.includes('chauffeur') ||
                    cat.includes('transport');
      const isRail = isRailQuoteItemLite(it) || 
                     cat === 'rail' || 
                     Boolean(it.railJourneyDetails) ||
                     it.product?.id === 'RAIL-JP-ORD-RESERVED' ||
                     it.product?.id === 'RAIL-JP-GREEN-RESERVED';
      return isTrf || isRail;
    });
    const totalGroundPrice = roundCurrencyAmount(
      groundItems.reduce((sum, it) => sum + (it.calculation?.finalTotalSellingPrice || 0), 0),
      currency
    );

    const currencySnapshot = buildQuotationCurrencySnapshot({
      quoteId: quoteIdToUse,
      quoteVersion: currentVersion || 1,
      items,
      targetCurrency: currency,
      scope: quotationScope,
      routeHubs,
      userRole: user?.role,
      overallDiscountPercent
    });

    const newQuote: Quotation = {
      id: quoteIdToUse,
      quoteNumber: quoteNumberToUse,
      title: quoteTitle || (clientName ? `Quotation for ${clientName}` : `Bespoke Itinerary Quote #${items.length} Products`),
      clientName: clientName || 'Client Name Pending',
      clientEmail,
      clientCompany,
      leadId: leadId || undefined,
      agentId: user?.id || 'usr-anonymous',
      agentName: user?.name || 'Travel Consultant',
      agentAgency: user?.agencyName || user?.companyName,
      agentLogoUrl: user?.brandLogoUrl || user?.logoUrl,
      destination: destination || items[0]?.product.destinationName || 'Multi-Destination',
      travelStartDate: travelStartDate || undefined,
      travelEndDate: travelEndDate || undefined,
      quotationScope,
      routeHubs,
      dayThemes,
      dayDescriptions,
      dayOverviews,
      dayNotes,
      itineraryOverview: itineraryOverview || undefined,
      narrative: itineraryOverview || undefined,
      sourcePackageId: sourcePackageId || undefined,
      sourcePackageName: sourcePackageName || undefined,
      inclusions: inclusions.length > 0 ? inclusions : undefined,
      exclusions: exclusions.length > 0 ? exclusions : undefined,
      importantInformation: importantInformation || undefined,
      cancellationPolicy: cancellationPolicy || undefined,
      currency,
      items,
      version: currentVersion,
      isLocked: isLocked,
      overallDiscountPercent,
      agentNotes,
      termsAndConditions: COMMERCIAL_QUOTATION_TERMS_PLAIN_TEXT,
      status: existingQuote?.status || 'DRAFT',
      createdAt: existingQuote?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      totalNetCost: isAgent ? 0 : totals.totalNetCost,
      totalSellingPrice: totals.totalSellingPrice,
      baseFinalSellingPrice: totals.totalSellingPrice,
      finalCustomerSellingPrice: totals.totalSellingPrice,
      totalTaxes: totals.totalTaxes,
      totalMargin: isAgent ? 0 : totals.totalMarginAmount,
      totalGroundLogisticsSnapshot: totalGroundPrice,
      transactionCurrencySnapshot: currency,
      pricingVersionSnapshot: currentVersion || 1,
      currencyConversionSnapshot: currencySnapshot,
      pricingSnapshot: {
        baseFinalSellingPrice: totals.totalSellingPrice,
        currency,
        agentMarginType: 'PERCENTAGE',
        agentMarginValue: 0,
        agentMarginAmount: 0,
        finalCustomerSellingPrice: totals.totalSellingPrice,
        hotelAccommodationTotal: currencySnapshot.hotelAccommodationTotal,
        landPartTotal: currencySnapshot.landPartTotal,
        calculatedAt: new Date().toISOString(),
        pricingVersion: currentVersion || 1,
        itemsCount: items.length,
        totalPax: totals.totalPaxAcrossItems,
        currencyConversionSnapshot: currencySnapshot
      }
    };

    // Save to AppDatabase (which persists and notifies subscribers)
    db.saveQuote(newQuote, user);
    setActiveQuoteId(newQuote.id);

    // Track Campaign Conversion Attribution if active
    campaignAnalytics.trackQuoteCreated(
      newQuote.id, 
      Number(totals.totalSellingPrice) || 0, 
      currency, 
      items[0]?.product.destinationId
    );

    setSavedQuotes(prev => {
      const filtered = prev.filter(q => q.id !== newQuote.id);
      return [newQuote, ...filtered];
    });

    // Auto-capture or update as a CRM Travel Lead for ground operations
    try {
      const leadIdStr = leadId || `lead-quote-${newQuote.id}`;
      const newLead: TravelLead = {
        id: leadIdStr,
        leadNumber: leadId || `LED-${(newQuote.quoteNumber || newQuote.id || Date.now().toString()).replace('UBQ-', '')}`,
        contactName: clientName || user?.name || 'Inquiring Traveler / Agency',
        email: clientEmail || user?.email || 'sales@theunbound.in',
        phone: '',
        agencyName: clientCompany || user?.agencyName,
        source: 'QUOTATION_SAVED',
        status: 'QUOTED',
        assignedStaffId: db.isEligibleInternalTeamMember(user) ? user?.id : undefined,
        assignedStaffName: db.isEligibleInternalTeamMember(user) ? user?.name : undefined,
        destinationId: items[0]?.product.destinationId || 'japan',
        destinationName: destination || items[0]?.product.destinationName || 'Multi-Destination',
        travelDates: travelStartDate || items[0]?.travelDate || 'Upcoming 2026',
        paxAdults: items.reduce((sum, it) => sum + it.pax.adults, 0) || 2,
        paxChildren: items.reduce((sum, it) => sum + it.pax.children, 0) || 0,
        estimatedBudget: totals.totalSellingPrice,
        currency,
        quoteId: newQuote.id,
        quoteNumber: newQuote.quoteNumber,
        travelRequirements: `Generated itinerary with ${items.length} items: ${items.map(i => i.product.name).join(', ')}`,
        notes: [
          {
            id: `note-${Date.now()}`,
            authorName: user?.name || 'System Automation',
            text: `B2B Quotation ${newQuote.quoteNumber} (v${newQuote.version || 1}) created/saved for value ${(Number(totals?.totalSellingPrice) || 0).toLocaleString()} ${currency}.`,
            timestamp: new Date().toISOString()
          }
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      db.saveLead(newLead, user);
    } catch (e) {
      console.debug('Lead auto-capture from quote save:', e);
    }

    return newQuote;
  }, [
    activeQuoteId,
    agentNotes,
    clientCompany,
    clientEmail,
    clientName,
    currency,
    currentVersion,
    dayDescriptions,
    dayNotes,
    dayOverviews,
    dayThemes,
    destination,
    exclusions,
    importantInformation,
    inclusions,
    isAgent,
    isLocked,
    items,
    itineraryOverview,
    leadId,
    overallDiscountPercent,
    quoteTitle,
    quotationScope,
    routeHubs,
    sourcePackageId,
    sourcePackageName,
    totals,
    travelEndDate,
    travelStartDate,
    user,
    cancellationPolicy
  ]);

  const loadSavedQuote = useCallback((quote: Quotation) => {
    // Editing an existing saved quotation is strictly isolated from the user's standalone cart
    isEditingSavedQuoteRef.current = true;
    const savedCurr = quote.currency || 'USD';
    setCurrency(savedCurr);
    preservedSnapshotCurrencyRef.current = savedCurr;
    setItems(quote.items || []);
    setQuoteTitle(quote.title || '');
    setSourcePackageId(quote.sourcePackageId || null);
    setSourcePackageName(quote.sourcePackageName || '');
    setQuotationScope((quote.quotationScope as 'HOTEL_LAND' | 'LAND_ONLY') || 'HOTEL_LAND');
    setDestination(quote.destination || '');
    setTravelStartDate(quote.travelStartDate || '');
    setTravelEndDate(quote.travelEndDate || '');
    setRouteHubs(quote.routeHubs || []);
    setDayThemes(quote.dayThemes || {});
    setDayDescriptions(quote.dayDescriptions || {});
    setDayOverviews(quote.dayOverviews || {});
    setDayNotes(quote.dayNotes || {});
    setItineraryOverview(quote.itineraryOverview || (quote as any).narrative || '');
    setInclusions(quote.inclusions || []);
    setExclusions(quote.exclusions || []);
    setImportantInformation(quote.importantInformation || '');
    setCancellationPolicy(quote.cancellationPolicy || '');
    setClientName(quote.clientName || '');
    setClientEmail(quote.clientEmail || '');
    setClientCompany(quote.clientCompany || '');
    setLeadId(quote.leadId || '');
    setAgentNotes(quote.agentNotes || '');
    setOverallDiscountPercent(quote.overallDiscountPercent || 0);
    setActiveQuoteId(quote.id);
    setCurrentVersion(quote.version || 1);
    setIsLocked(!!quote.isLocked);
  }, [setCurrency]);

  const loadPackageIntoQuote = useCallback((pkg: B2BPackage): boolean => {
    const db = AppDatabase.getInstance();
    const freshPkg = db.getPackageById(pkg.id) || pkg;
    if (!inventoryVisibilityService.isEntityAccessibleInB2B('PACKAGE', freshPkg)) {
      setDestinationVisibilityError(
        `Package "${freshPkg.title || 'Selected Package'}" is unavailable because one or more of its destinations are not Active.`
      );
      return false;
    }
    setDestinationVisibilityError(null);
    setIsQuoteDrawerOpen(false);

    void import('../services/packageToQuoteTransformer')
      .then(({ transformPackageToQuoteState }) => {
        const transformed = transformPackageToQuoteState(freshPkg, {
          user,
          currency,
          adultsCount: paxConfig.adults || 2,
          childrenCount: paxConfig.children || 0,
          infantsCount: paxConfig.infants || 0
        });

        setSourcePackageId(transformed.sourcePackageId);
        setSourcePackageName(transformed.sourcePackageName);
        setQuoteTitle(transformed.quoteTitle);
        setDestination(transformed.destination.name);
        setQuotationScope(transformed.quotationScope);
        setTravelStartDate(transformed.startDate);
        setTravelEndDate(transformed.endDate);
        setRouteHubs(transformed.routeHubs);
        setItems(transformed.items);
        setDayThemes(transformed.dayThemes);
        setDayDescriptions(transformed.dayDescriptions);
        setDayOverviews(transformed.dayOverviews);
        setDayNotes(transformed.dayNotes);
        setItineraryOverview((freshPkg as any).overview || (freshPkg as any).narrative || '');
        setInclusions(transformed.inclusions);
        setExclusions(transformed.exclusions);
        setImportantInformation(transformed.importantInformation);
        setCancellationPolicy(transformed.cancellationPolicy);
        setAgentNotes(transformed.agentNotes);
        setQuoteSource('PACKAGE');
        setActiveQuoteId(null);
        setCurrentVersion(1);
        setIsLocked(false);
      })
      .catch((err) => {
        console.error('Failed to load package transformer module:', err);
      });

    return true;
  }, [currency, paxConfig.adults, paxConfig.children, paxConfig.infants, setIsQuoteDrawerOpen, user]);

  const deleteSavedQuote = useCallback((quoteId: string) => {
    const db = AppDatabase.getInstance();
    db.deleteQuote(quoteId, user);
    setSavedQuotes(prev => prev.filter(q => q.id !== quoteId));
  }, [user]);

  const loadQuoteItems = useCallback((
    newItems: QuoteItem[],
    options?: { preserveSavedCalculations?: boolean; savedCurrency?: CurrencyCode; isLocked?: boolean }
  ) => {
    if (options?.preserveSavedCalculations) {
      preservedSnapshotCurrencyRef.current = options.savedCurrency || currency;
    } else {
      preservedSnapshotCurrencyRef.current = null;
    }
    if (typeof options?.isLocked === 'boolean') {
      setIsLocked(options.isLocked);
    }
    setItems(newItems || []);
  }, [currency]);

  const draftDestinationReview = useMemo<QuotationDestinationReviewResult>(() => {
    const db = AppDatabase.getInstance();
    const existingQuote = activeQuoteId ? db.getQuoteByIdAuthorized(activeQuoteId, user) : null;
    const visIndex = buildDestinationVisibilityIndex(
      db.getDestinations(),
      db.getCityHubs(),
      db.getDeletedEntityIds()
    );
    return analyzeQuotationDestinationEligibility(
      {
        status: existingQuote?.status || 'DRAFT',
        destination,
        routeHubs,
        items
      },
      visIndex
    );
  }, [activeQuoteId, user, destination, routeHubs, items, visRevision]);

  const cartTotalSellingPrice = useMemo(() => {
    if (!isCartVerified || !cartOwnerUid) return 0;
    let sum = 0;
    for (const item of cartItems) {
      sum += item.calculation?.finalTotalSellingPrice || 0;
    }
    return roundCurrencyAmount(sum, currency);
  }, [cartItems, cartOwnerUid, currency, isCartVerified]);

  const contextValue = useMemo<QuotationContextType>(() => ({
    items,
    setItems,
    loadQuoteItems,
    agencyPricingOverride,
    setAgencyPricingOverride,
    cartItems: isCartVerified && cartOwnerUid === authenticatedCartUid ? cartItems : [],
    cartOwnerUid,
    isCartVerified,
    isCartMutating,
    isClearingCart,
    cartError,
    clearCartError,
    retryLastCartAction,
    cartTotalSellingPrice,
    removeFromCart,
    clearCart,
    currency,
    setCurrency,
    isQuoteDrawerOpen,
    setIsQuoteDrawerOpen,
    addProductToQuote,
    removeProductFromQuote,
    removeProductsByIds,
    reorderQuoteItem,
    updateItemPax,
    updateItemTravelDate,
    updateItemServiceTime,
    updateItemFull,
    updateQuoteItem,
    toggleItemAddon,
    updateItemNotes,
    clearQuote,
    clientName,
    setClientName,
    clientEmail,
    setClientEmail,
    clientCompany,
    setClientCompany,
    clientPhone,
    setClientPhone,
    destination,
    setDestination,
    travelStartDate,
    travelEndDate,
    setQuotationDates,
    setClientDetails,
    leadId,
    setLeadId,
    agentNotes,
    setAgentNotes,
    overallDiscountPercent,
    setOverallDiscountPercent,
    activeQuoteId,
    currentVersion,
    isLocked,
    quoteTitle,
    setQuoteTitle,
    sourcePackageId,
    setSourcePackageId,
    sourcePackageName,
    setSourcePackageName,
    quotationScope,
    setQuotationScope,
    routeHubs,
    setRouteHubs,
    paxConfig,
    setPaxConfig,
    dayThemes,
    setDayThemes,
    dayDescriptions,
    setDayDescriptions,
    dayOverviews,
    setDayOverviews,
    dayNotes,
    setDayNotes,
    itineraryOverview,
    setItineraryOverview,
    inclusions,
    setInclusions,
    exclusions,
    setExclusions,
    importantInformation,
    setImportantInformation,
    cancellationPolicy,
    setCancellationPolicy,
    handoffPayload,
    setHandoffPayload,
    quoteSource,
    setQuoteSource,
    priceRefreshNotice,
    clearPriceRefreshNotice,
    loadAiPlannerPayload,
    ...totals,
    savedQuotes,
    saveCurrentQuote,
    loadSavedQuote,
    loadPackageIntoQuote,
    deleteSavedQuote,
    draftDestinationReview,
    destinationVisibilityError,
    clearDestinationVisibilityError
  }), [
    items,
    cartItems,
    cartOwnerUid,
    authenticatedCartUid,
    isCartVerified,
    isCartMutating,
    isClearingCart,
    cartError,
    clearCartError,
    retryLastCartAction,
    cartTotalSellingPrice,
    removeFromCart,
    clearCart,
    currency,
    isQuoteDrawerOpen,
    setIsQuoteDrawerOpen,
    setCurrency,
    addProductToQuote,
    removeProductFromQuote,
    removeProductsByIds,
    reorderQuoteItem,
    updateItemPax,
    updateItemTravelDate,
    updateItemServiceTime,
    updateItemFull,
    updateQuoteItem,
    toggleItemAddon,
    updateItemNotes,
    clearQuote,
    loadQuoteItems,
    agencyPricingOverride,
    setAgencyPricingOverride,
    setQuotationDates,
    setClientDetails,
    clearPriceRefreshNotice,
    loadAiPlannerPayload,
    saveCurrentQuote,
    loadSavedQuote,
    loadPackageIntoQuote,
    deleteSavedQuote,
    clearDestinationVisibilityError,
    clientName,
    clientEmail,
    clientCompany,
    clientPhone,
    destination,
    travelStartDate,
    travelEndDate,
    leadId,
    agentNotes,
    overallDiscountPercent,
    activeQuoteId,
    currentVersion,
    isLocked,
    quoteTitle,
    sourcePackageId,
    sourcePackageName,
    quotationScope,
    routeHubs,
    paxConfig,
    dayThemes,
    dayDescriptions,
    dayOverviews,
    dayNotes,
    itineraryOverview,
    inclusions,
    exclusions,
    importantInformation,
    cancellationPolicy,
    handoffPayload,
    quoteSource,
    priceRefreshNotice,
    totals,
    savedQuotes,
    draftDestinationReview,
    destinationVisibilityError
  ]);

  const actionsValue = useMemo<QuotationActionsContextType>(() => ({
    setItems,
    loadQuoteItems,
    setAgencyPricingOverride,
    setCurrency,
    setIsQuoteDrawerOpen,
    addProductToQuote,
    removeProductFromQuote,
    removeProductsByIds,
    reorderQuoteItem,
    updateItemPax,
    updateItemTravelDate,
    updateItemServiceTime,
    updateItemFull,
    updateQuoteItem,
    toggleItemAddon,
    updateItemNotes,
    clearQuote,
    removeFromCart,
    clearCart,
    clearCartError,
    retryLastCartAction,
    setClientName,
    setClientEmail,
    setClientCompany,
    setClientPhone,
    setDestination,
    setQuotationDates,
    setClientDetails,
    setLeadId,
    setAgentNotes,
    setOverallDiscountPercent,
    setQuoteTitle,
    setSourcePackageId,
    setSourcePackageName,
    setQuotationScope,
    setRouteHubs,
    setPaxConfig,
    setDayThemes,
    setDayDescriptions,
    setDayOverviews,
    setDayNotes,
    setItineraryOverview,
    setInclusions,
    setExclusions,
    setImportantInformation,
    setCancellationPolicy,
    setHandoffPayload,
    setQuoteSource,
    clearPriceRefreshNotice,
    loadAiPlannerPayload,
    saveCurrentQuote,
    loadSavedQuote,
    loadPackageIntoQuote,
    deleteSavedQuote,
    clearDestinationVisibilityError
  }), [
    loadQuoteItems,
    setCurrency,
    setIsQuoteDrawerOpen,
    addProductToQuote,
    removeProductFromQuote,
    removeProductsByIds,
    reorderQuoteItem,
    updateItemPax,
    updateItemTravelDate,
    updateItemServiceTime,
    updateItemFull,
    updateQuoteItem,
    toggleItemAddon,
    updateItemNotes,
    clearQuote,
    removeFromCart,
    clearCart,
    clearCartError,
    retryLastCartAction,
    setQuotationDates,
    setClientDetails,
    clearPriceRefreshNotice,
    loadAiPlannerPayload,
    saveCurrentQuote,
    loadSavedQuote,
    loadPackageIntoQuote,
    deleteSavedQuote,
    clearDestinationVisibilityError
  ]);

  return (
    <QuotationActionsContext.Provider value={actionsValue}>
      <QuotationContext.Provider value={contextValue}>
        {children}
      </QuotationContext.Provider>
    </QuotationActionsContext.Provider>
  );
};

export const useQuotation = (): QuotationContextType => {
  const context = useContext(QuotationContext);
  if (!context) {
    throw new Error('useQuotation must be used within a QuotationProvider');
  }
  return context;
};

/**
 * Subscribe ONLY to quotation action dispatchers without re-rendering when quote draft fields change.
 * Prevents root shells (App, Navbar, B2BAgentPortal) from re-rendering on every Quote Builder keystroke.
 */
export const useQuotationActions = (): QuotationActionsContextType => {
  const context = useContext(QuotationActionsContext);
  if (!context) {
    throw new Error('useQuotationActions must be used within a QuotationProvider');
  }
  return context;
};
