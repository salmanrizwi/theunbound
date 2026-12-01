import { pricingCache } from './pricingCache';

// Shared in-memory cache reference for delivered pricing results so AuthContext
// can invalidate caches cleanly without statically pulling pricingEngine on entry.
export const deliveredPriceCache = new Map<string, { result: any; timestamp: number }>();

export function clearPricingEngineCache(): void {
  deliveredPriceCache.clear();
  pricingCache.clearAll();
}
