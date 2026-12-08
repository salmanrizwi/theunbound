import React, { Suspense } from 'react';
import { Product, QuoteItem, Hotel } from '../../types';
import { 
  getConfiguratorForProduct,
  ResolvedConfigurator,
  ProductCategoryEnum
} from '../../services/configuratorRegistry';
import { AlertCircle } from 'lucide-react';
import { inventoryVisibilityService } from '../../services/inventoryVisibilityService';
import { AppDatabase } from '../../services/db';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { InlineBrandedModuleLoader } from '../common/BrandedLoader';

// The 11 Dedicated Configurators — code-split on demand so catalogs, search, cart & quote builder stay fast
const PrivateTourConfigurator = lazyWithRetry(() => import('./PrivateTourConfigurator').then(m => ({ default: m.PrivateTourConfigurator })));
const GroupTourConfigurator = lazyWithRetry(() => import('./GroupTourConfigurator').then(m => ({ default: m.GroupTourConfigurator })));
const TransferConfigurator = lazyWithRetry(() => import('./TransferConfigurator').then(m => ({ default: m.TransferConfigurator })));
const TicketConfigurator = lazyWithRetry(() => import('./TicketConfigurator').then(m => ({ default: m.TicketConfigurator })));
const PrivateYachtConfigurator = lazyWithRetry(() => import('./PrivateYachtConfigurator').then(m => ({ default: m.PrivateYachtConfigurator })));
const FerryConfigurator = lazyWithRetry(() => import('./FerryConfigurator').then(m => ({ default: m.FerryConfigurator })));
const GuideConfigurator = lazyWithRetry(() => import('./GuideConfigurator').then(m => ({ default: m.GuideConfigurator })));
const HotelConfigurator = lazyWithRetry(() => import('./HotelConfigurator').then(m => ({ default: m.HotelConfigurator })));
const VisaServiceAndFacilitationConfigurator = lazyWithRetry(() => import('./VisaServiceAndFacilitationConfigurator').then(m => ({ default: m.VisaServiceAndFacilitationConfigurator })));
const RailJourneyModal = lazyWithRetry(() => import('../RailJourneyModal').then(m => ({ default: m.RailJourneyModal })));
const RestaurantConfigurator = lazyWithRetry(() => import('./RestaurantConfigurator').then(m => ({ default: m.RestaurantConfigurator })));

const ConfiguratorSuspenseFallback: React.FC = () => (
  <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
    <div className="bg-white rounded-3xl px-8 py-6 shadow-2xl border border-slate-200">
      <InlineBrandedModuleLoader label="Loading Configurator..." />
    </div>
  </div>
);

export interface GlobalConfiguratorRouterProps {
  isOpen: boolean;
  itemOrProduct: Product | QuoteItem | Hotel | null;
  portalOrigin?: 'BUYER' | 'B2B_AGENT' | 'B2B_QUOTE_BUILDER' | 'ADMIN_CMS' | 'CART';
  existingQuoteItemId?: string;
  initialTravelDate?: string;
  initialDayNumber?: number;
  calendarDays?: Array<{ dayNumber: number; dateString: string; dayOfWeek?: string; formattedDate?: string }>;
  initialAdults?: number;
  initialChildren?: number;
  initialInfants?: number;
  initialServiceTime?: string;
  initialNotes?: string;
  onClose: () => void;
  onSuccess?: (item: any, details?: any) => void;
  onFallbackEdit?: () => void;
  fallbackActionLabel?: string;
}

/**
 * AUTHORITATIVE GLOBAL CONFIGURATOR ROUTING ENGINE
 *
 * Implements Section 1, 3, 4 & 5 of TheUnbound Master Product Architecture:
 * EXACTLY 11 Authoritative Categories -> EXACTLY 11 Dedicated Configurators
 *
 * 1. Private Tours               -> Private Tour Configurator
 * 2. Group Tours                 -> Group Tour Configurator
 * 3. Transfers                   -> Transfer Configurator
 * 4. Tickets                     -> Ticket Configurator
 * 5. Private Yacht               -> Private Yacht Configurator
 * 6. Ferries                     -> Ferry Configurator
 * 7. Guides                      -> Guide Configurator
 * 8. Hotels                      -> Hotel Configurator
 * 9. Visa & Ancillary Services   -> Visa & Ancillary Services Configurator
 * 10. Rail / Shinkansen          -> Shinkansen Dynamic Journey Configurator
 * 11. Lunch / Dinner Restaurant  -> Restaurant Configurator
 *
 * ZERO GENERIC CUSTOMIZER sits in the configuration flow.
 */
export const GlobalConfiguratorRouter: React.FC<GlobalConfiguratorRouterProps> = ({
  isOpen,
  itemOrProduct,
  portalOrigin = 'BUYER',
  existingQuoteItemId,
  initialTravelDate,
  initialDayNumber,
  calendarDays,
  initialAdults,
  initialChildren,
  initialInfants,
  initialServiceTime,
  initialNotes,
  onClose,
  onSuccess,
  onFallbackEdit,
  fallbackActionLabel = 'Open Service Item Editor'
}) => {
  if (!isOpen || !itemOrProduct) return null;

  // Always resolve the latest saved master Product record by its own authoritative product.id
  // when opening a configurator for a catalog product (never touching existing QuoteItem snapshots).
  const isQuoteItemPayload = Boolean('product' in itemOrProduct && (itemOrProduct as QuoteItem).product);
  const effectiveItemOrProduct: Product | QuoteItem | Hotel = (() => {
    if (isQuoteItemPayload || existingQuoteItemId) return itemOrProduct;
    const raw = itemOrProduct as any;
    const isSyntheticOrHotel =
      raw?.accommodationType === 'manual' ||
      Array.isArray(raw?.roomTypes) ||
      Boolean(raw?.visaType) ||
      Boolean(raw?.serviceName) ||
      Boolean(raw?.dataAllowance);
    if (!isSyntheticOrHotel && raw?.id) {
      const freshMaster = AppDatabase.getInstance().getProductById(raw.id);
      if (freshMaster && freshMaster.id === raw.id) {
        return freshMaster;
      }
    }
    return itemOrProduct;
  })();

  // Resolve authoritative configurator via Central Resolver (Section 11)
  const resolved = getConfiguratorForProduct(effectiveItemOrProduct);

  if (!resolved) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl max-w-md w-full p-6 text-center shadow-2xl border border-slate-200 animate-in fade-in">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto mb-3">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900 mb-2">Category Not Resolved</h3>
          <p className="text-xs text-slate-600 mb-5 leading-relaxed">
            Unable to determine the Product Management category for this service item. Assign an authoritative category in the Service Item Editor to launch its dedicated configurator.
          </p>
          <div className="flex items-center justify-center gap-2.5">
            {onFallbackEdit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onFallbackEdit();
                }}
                className="px-4 py-2.5 bg-[#00C6A6] hover:bg-[#00b093] text-slate-950 text-xs font-bold rounded-xl transition-all cursor-pointer"
              >
                {fallbackActionLabel}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isB2BPortalContext =
    portalOrigin === 'B2B_AGENT' || portalOrigin === 'B2B_QUOTE_BUILDER' || portalOrigin === 'CART';

  if (isB2BPortalContext && !existingQuoteItemId) {
    const rawTarget =
      'product' in effectiveItemOrProduct && effectiveItemOrProduct.product
        ? effectiveItemOrProduct.product
        : (effectiveItemOrProduct as any);
    let entityType: 'PRODUCT' | 'HOTEL' | 'VISA' | 'PROTECTION' | 'VIP_GROUND' | 'CONNECTIVITY' = 'PRODUCT';
    if (resolved.categoryEnum === 'HOTELS') {
      entityType = 'HOTEL';
    } else if (resolved.categoryEnum === 'VISA_ANCILLARY') {
      if ('visaType' in rawTarget || String(rawTarget?.sku || '').startsWith('VSA-')) entityType = 'VISA';
      else if ('serviceName' in rawTarget) entityType = 'PROTECTION';
      else if ('serviceType' in rawTarget) entityType = 'VIP_GROUND';
      else if ('dataAllowance' in rawTarget) entityType = 'CONNECTIVITY';
    }
    const isManualHotelEntry = rawTarget?.accommodationType === 'manual';
    if (!isManualHotelEntry && !inventoryVisibilityService.isEntityAccessibleInB2B(entityType, rawTarget)) {
      return (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 text-center shadow-2xl border border-slate-200 animate-in fade-in">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto mb-3">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 mb-2">Service Unavailable</h3>
            <p className="text-xs text-slate-600 mb-5 leading-relaxed">
              This service is mapped to a destination that is currently inactive and cannot be configured or added in the B2B Agent Portal.
            </p>
            <button
              onClick={onClose}
              className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      );
    }
  }

  const handleSuccess = (configuredItem: any, details?: any) => {
    onClose();
    if (onSuccess) onSuccess(configuredItem, details);
  };

  const renderConfigurator = (): React.ReactNode => {
    switch (resolved.categoryEnum) {
      // 01 — Private Tours
      case 'PRIVATE_TOURS':
        return (
          <PrivateTourConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 02 — Group Tours
      case 'GROUP_TOURS':
        return (
          <GroupTourConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 03 — Transfers
      case 'TRANSFERS':
        return (
          <TransferConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 04 — Tickets
      case 'TICKETS':
        return (
          <TicketConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 05 — Private Yacht
      case 'PRIVATE_YACHT':
        return (
          <PrivateYachtConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 06 — Ferries
      case 'FERRIES':
        return (
          <FerryConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 07 — Guides
      case 'GUIDES':
        return (
          <GuideConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 08 — Hotels
      case 'HOTELS':
        return (
          <HotelConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 09 — Visa & Ancillary Services
      case 'VISA_ANCILLARY':
        return (
          <VisaServiceAndFacilitationConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // 10 — Rail / Shinkansen
      case 'SHINKANSEN':
      case 'RAIL': {
        const isQuoteItem = Boolean((effectiveItemOrProduct as QuoteItem).product);
        const quoteItemObj = isQuoteItem ? (effectiveItemOrProduct as QuoteItem) : undefined;
        const product: Product = isQuoteItem ? (effectiveItemOrProduct as QuoteItem).product : (effectiveItemOrProduct as Product);
        const existingSnapshot = (effectiveItemOrProduct as QuoteItem).japanRailJourneySnapshot ||
          (effectiveItemOrProduct as any).metadata?.journeySnapshot ||
          (effectiveItemOrProduct as QuoteItem).railJourneyDetails;

        return (
          <RailJourneyModal
            product={product}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId || (isQuoteItem ? (effectiveItemOrProduct as QuoteItem).id : undefined)}
            existingQuoteItem={quoteItemObj}
            existingJourneySnapshot={existingSnapshot}
            initialOriginStationId={(effectiveItemOrProduct as QuoteItem).railJourneyDetails?.originStationId || 'JP-ST-TOKYO'}
            initialDestinationStationId={(effectiveItemOrProduct as QuoteItem).railJourneyDetails?.destinationStationId || 'JP-ST-KYOTO'}
            initialTravelDate={initialTravelDate || (effectiveItemOrProduct as QuoteItem).travelDate}
            initialDayNumber={initialDayNumber}
            calendarDays={calendarDays}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            onClose={onClose}
            onAddToQuote={handleSuccess}
          />
        );
      }

      // 11 — Lunch / Dinner Restaurant
      case 'RESTAURANT':
        return (
          <RestaurantConfigurator
            isOpen={true}
            itemOrProduct={effectiveItemOrProduct}
            portalOrigin={portalOrigin}
            existingQuoteItemId={existingQuoteItemId}
            initialTravelDate={initialTravelDate}
            initialAdults={initialAdults}
            initialChildren={initialChildren}
            initialInfants={initialInfants}
            initialServiceTime={initialServiceTime}
            initialNotes={initialNotes}
            onClose={onClose}
            onSuccess={handleSuccess}
          />
        );

      // Strict Architectural Fallback
      default:
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl max-w-md w-full p-6 text-center shadow-2xl border border-slate-200 animate-in fade-in">
              <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto mb-3">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900 mb-2">Category Not Resolved</h3>
              <p className="text-xs text-slate-600 mb-5 leading-relaxed">
                Unable to determine the configuration module for this product. Please contact an administrator.
              </p>
              <button
                onClick={onClose}
                className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        );
    }
  };

  return (
    <Suspense fallback={<ConfiguratorSuspenseFallback />}>
      {renderConfigurator()}
    </Suspense>
  );
};
