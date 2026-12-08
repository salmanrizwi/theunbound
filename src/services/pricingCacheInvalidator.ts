import { pricingCache } from './pricingCache';

// Shared in-memory cache references for delivered pricing and hotel stay calculations so
// AuthContext and AppDatabase can invalidate caches cleanly without statically pulling
// pricingEngine or hotelHelpers onto the initial entry critical path.
export const deliveredPriceCache = new Map<string, { result: any; timestamp: number }>();
export const hotelStayPriceCache = new Map<string, any>();

export function clearHotelStayPriceCache(): void {
  hotelStayPriceCache.clear();
}

export function clearPricingEngineCache(): void {
  deliveredPriceCache.clear();
  hotelStayPriceCache.clear();
  pricingCache.clearAll();
}
