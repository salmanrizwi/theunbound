import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  setDoc,
  deleteDoc
} from 'firebase/firestore';
import { db as firestore } from './firebase';
import {
  B2BPackage,
  DestinationCommercialTermsConfig,
  DestinationTermsSection,
  DestinationTermsTargetType,
  DestinationTermsVersionRecord,
  Quotation,
  QuotationCommercialTermsSnapshot,
  QuotationDestinationTermsEntry,
  QuotationTermsExceptionApproval,
  QuotationTermsStatus,
  QuoteItem,
  TripRouteHub,
  User
} from '../types';
import { masterDataCache } from './masterDataCache';
import { MasterDataService, CANONICAL_LEGACY_MAPPINGS } from './masterDataService';
import {
  COMMERCIAL_QUOTATION_TERMS_HEADING,
  buildInitial16SectionsClone,
  renderDestinationSectionsToHtml,
  renderDestinationSectionsToPlainText,
  renderDestinationSectionsToWhatsApp
} from '../constants/commercialQuotationTerms';
import { sanitizeRichText, richTextToPlainText, richTextToWhatsApp } from '../utils/richTextFormatter';
import { AppDatabase } from './db';

const COLLECTION_TERMS = 'destination_commercial_terms';
const COLLECTION_HISTORY = 'destination_commercial_terms_history';
const LOCAL_STORAGE_TERMS_KEY = 'theunbound_destination_commercial_terms_v1';
const LOCAL_STORAGE_HISTORY_KEY = 'theunbound_destination_commercial_terms_history_v1';

export interface ResolvedTargetDescriptor {
  targetId: string;
  targetType: DestinationTermsTargetType;
  targetName: string;
  parentDestinationId?: string;
  parentDestinationName?: string;
}

export interface DestinationTermsReadinessResult {
  termsStatus: QuotationTermsStatus;
  canFinalise: boolean;
  canExportCompleteQuote: boolean;
  missingTargets: ResolvedTargetDescriptor[];
  resolvedEntries: QuotationDestinationTermsEntry[];
  snapshot: QuotationCommercialTermsSnapshot;
}

export type LegacyTermsAuditStatus =
  | 'DUPLICATE_OF_DESTINATION'
  | 'SAFE_CONSOLIDATABLE'
  | 'CONFLICTING_REVIEW_REQUIRED'
  | 'ARCHIVED';

export interface LegacySubDestinationTermsRecord {
  config: DestinationCommercialTermsConfig;
  parentDestinationId: string;
  parentDestinationName: string;
  contentHash: string;
  activeSectionCount: number;
  status: LegacyTermsAuditStatus;
  reason: string;
}

export interface DestinationLegacyMigrationAudit {
  destinationId: string;
  destinationName: string;
  hasDestinationConfig: boolean;
  destinationConfigVersion?: number;
  destinationContentHash?: string;
  legacyRecords: LegacySubDestinationTermsRecord[];
  duplicateCount: number;
  safeConsolidatableCount: number;
  conflictCount: number;
  canAutoConsolidateUnambiguously: boolean;
  unambiguousSourceTargetId?: string;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage restriction
  }
  return null;
}

function computeFNV1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function getCanonicalTermsDocId(targetId: string): string {
  const clean = (targetId || 'unknown').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  return `terms-${clean}`;
}

export function computeSectionsContentHash(sections: DestinationTermsSection[]): string {
  const active = [...(sections || [])]
    .filter((s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim()))
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

  const canonicalString = active
    .map((s) => `${(s.heading || '').trim()}::${sanitizeRichText(s.htmlContent || '').trim()}`)
    .join('||');
  return computeFNV1aHash(canonicalString);
}

/**
 * Strips undefined values recursively for safe Firestore persistence.
 */
function cleanFirestorePayload<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => cleanFirestorePayload(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = cleanFirestorePayload(v);
      }
    }
    return out as T;
  }
  return obj;
}

class DestinationCommercialTermsService {
  private static instance: DestinationCommercialTermsService;

  private memoryConfigs: Map<string, DestinationCommercialTermsConfig> = new Map();
  private memoryHistory: Map<string, DestinationTermsVersionRecord[]> = new Map();
  private inFlightTargetLoads: Map<string, Promise<DestinationCommercialTermsConfig | null>> = new Map();
  private listeners: Set<() => void> = new Set();
  private hydratedAllForAdmin = false;

  private constructor() {
    this.loadFromLocalCache();
  }

  public static getInstance(): DestinationCommercialTermsService {
    if (!DestinationCommercialTermsService.instance) {
      DestinationCommercialTermsService.instance = new DestinationCommercialTermsService();
    }
    return DestinationCommercialTermsService.instance;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    masterDataCache.bumpVersion(COLLECTION_TERMS);
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        console.warn('[DestinationTermsService] Listener error:', e);
      }
    });
  }

  private loadFromLocalCache(): void {
    const storage = getSafeStorage();
    if (!storage) return;
    try {
      const raw = storage.getItem(LOCAL_STORAGE_TERMS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as DestinationCommercialTermsConfig[];
        if (Array.isArray(parsed)) {
          parsed.forEach((cfg) => {
            if (cfg?.targetId) {
              this.memoryConfigs.set(cfg.targetId, cfg);
            }
          });
        }
      }
      const rawHist = storage.getItem(LOCAL_STORAGE_HISTORY_KEY);
      if (rawHist) {
        const parsedHist = JSON.parse(rawHist) as Record<string, DestinationTermsVersionRecord[]>;
        if (parsedHist && typeof parsedHist === 'object') {
          Object.entries(parsedHist).forEach(([k, v]) => {
            if (Array.isArray(v)) {
              this.memoryHistory.set(k, v);
            }
          });
        }
      }
    } catch {
      // ignore malformed local storage cache
    }
  }

  private saveToLocalCache(): void {
    const storage = getSafeStorage();
    if (!storage) return;
    try {
      const configsArr = Array.from(this.memoryConfigs.values());
      storage.setItem(LOCAL_STORAGE_TERMS_KEY, JSON.stringify(configsArr));

      const histObj: Record<string, DestinationTermsVersionRecord[]> = {};
      this.memoryHistory.forEach((v, k) => {
        histObj[k] = v;
      });
      storage.setItem(LOCAL_STORAGE_HISTORY_KEY, JSON.stringify(histObj));
    } catch {
      // ignore quota limits
    }
  }

  /**
   * Resets internal state (primarily for deterministic automated testing isolation).
   */
  public clearCacheForTests(): void {
    this.memoryConfigs.clear();
    this.memoryHistory.clear();
    this.inFlightTargetLoads.clear();
    this.hydratedAllForAdmin = false;
    const storage = getSafeStorage();
    if (storage) {
      storage.removeItem(LOCAL_STORAGE_TERMS_KEY);
      storage.removeItem(LOCAL_STORAGE_HISTORY_KEY);
    }
    this.notifyListeners();
  }

  /**
   * Canonical Target Resolver — normalizes destination / region / hub IDs using MasterDataService
   * and AppDatabase so legacy slugs ("dest-japan") and canonical IDs ("DST-JPN") never diverge,
   * while distinct City Hubs ("hub-tokyo", "hub-kyoto", "hub-osaka") maintain separate identities.
   */
  public resolveCanonicalTarget(input: {
    targetId?: string;
    targetName?: string;
    targetType?: DestinationTermsTargetType;
    parentDestinationId?: string;
    parentDestinationName?: string;
  }): ResolvedTargetDescriptor {
    let destinations: any[] = [];
    let hubs: any[] = [];
    let regions: any[] = [];
    try {
      const db = AppDatabase.getInstance();
      destinations = db.getDestinations() || [];
      hubs = db.getCityHubs() || [];
      regions = db.getRegions() || [];
    } catch {
      // safe fallback during bootstrap
    }

    const masterService = MasterDataService.getInstance();
    let canonicalDests = destinations;
    let canonicalHubs = hubs;
    let canonicalRegions = regions;
    try {
      canonicalDests = masterService.getAllDestinations();
      canonicalHubs = masterService.getAllHubs();
      canonicalRegions = masterService.getAllDestinationRegions();
    } catch {
      // keep AppDatabase arrays if MasterDataService not yet hydrated
    }

    const resolveDestinationCanonicalId = (rawVal?: string): string => {
      const clean = (rawVal || '').trim().toLowerCase();
      if (!clean) return '';
      const mapped = CANONICAL_LEGACY_MAPPINGS[clean];
      if (mapped?.type === 'DESTINATION') return mapped.canonicalId;
      const found = canonicalDests.find(
        (d) =>
          (d.id || '').toLowerCase() === clean ||
          (d.slug || '').toLowerCase() === clean ||
          (d.name || '').toLowerCase() === clean ||
          ((d as any).legacyId || '').toLowerCase() === clean
      );
      return found ? found.id : (rawVal || '').trim();
    };

    const resolveHubCanonicalId = (rawVal?: string): string => {
      const clean = (rawVal || '').trim().toLowerCase();
      if (!clean) return '';
      const mapped = CANONICAL_LEGACY_MAPPINGS[clean];
      if (mapped?.type === 'HUB') return mapped.canonicalId;
      const found = canonicalHubs.find(
        (h) =>
          (h.id || '').toLowerCase() === clean ||
          (h.name || '').toLowerCase() === clean ||
          ((h as any).legacyId || '').toLowerCase() === clean
      );
      return found ? found.id : (rawVal || '').trim();
    };

    const rawId = (input.targetId || '').trim();
    const rawName = (input.targetName || '').trim();

    // 1. Check City Hubs first if targetType is HUB or ID/name matches a hub
    if (input.targetType !== 'DESTINATION' && input.targetType !== 'REGION') {
      const canonicalRawHubId = resolveHubCanonicalId(rawId);
      const matchedHub = canonicalHubs.find(
        (h) =>
          (rawId && (h.id === rawId || h.id === canonicalRawHubId)) ||
          (rawName && (h.name || '').toLowerCase() === rawName.toLowerCase())
      );
      if (matchedHub) {
        const canonicalParentId = resolveDestinationCanonicalId(
          matchedHub.destinationId || input.parentDestinationId || ''
        );
        const parentDest = canonicalDests.find(
          (d) => d.id === canonicalParentId || d.id === matchedHub.destinationId
        );
        return {
          targetId: matchedHub.id,
          targetType: 'HUB',
          targetName: matchedHub.name || rawName || matchedHub.id,
          parentDestinationId: canonicalParentId || matchedHub.destinationId || undefined,
          parentDestinationName: parentDest?.name || matchedHub.destinationName || input.parentDestinationName
        };
      }
      if (input.targetType === 'HUB') {
        const canonicalParent = input.parentDestinationId
          ? resolveDestinationCanonicalId(input.parentDestinationId)
          : undefined;
        return {
          targetId: canonicalRawHubId || rawId || `hub-${rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          targetType: 'HUB',
          targetName: rawName || rawId,
          parentDestinationId: canonicalParent || undefined,
          parentDestinationName: input.parentDestinationName
        };
      }
    }

    // 2. Check Regions if targetType is REGION or ID starts with region-
    if (input.targetType === 'REGION' || rawId.startsWith('region-')) {
      const matchedRegion = canonicalRegions.find(
        (r) =>
          (rawId && r.id === rawId) ||
          (rawName && (r.name || '').toLowerCase() === rawName.toLowerCase())
      );
      if (matchedRegion) {
        const canonicalParentId = resolveDestinationCanonicalId(matchedRegion.destinationId || '');
        const parentDest = canonicalDests.find(
          (d) => d.id === canonicalParentId || d.id === matchedRegion.destinationId
        );
        return {
          targetId: matchedRegion.id,
          targetType: 'REGION',
          targetName: matchedRegion.name || rawName || matchedRegion.id,
          parentDestinationId: canonicalParentId || matchedRegion.destinationId,
          parentDestinationName: parentDest?.name || matchedRegion.destinationName || input.parentDestinationName
        };
      }
    }

    // 3. Check Master Destinations
    const canonicalDestId = resolveDestinationCanonicalId(rawId || rawName);
    const matchedDest = canonicalDests.find(
      (d) =>
        d.id === canonicalDestId ||
        d.id === rawId ||
        d.slug?.toLowerCase() === rawId.toLowerCase() ||
        (rawName && d.name?.toLowerCase() === rawName.toLowerCase())
    );

    if (matchedDest) {
      return {
        targetId: resolveDestinationCanonicalId(matchedDest.id) || matchedDest.id,
        targetType: 'DESTINATION',
        targetName: matchedDest.name || rawName || matchedDest.id
      };
    }

    const fallbackId =
      canonicalDestId ||
      rawId ||
      `dest-${rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}`;
    return {
      targetId: fallbackId,
      targetType: input.targetType || 'DESTINATION',
      targetName: rawName || rawId || fallbackId,
      parentDestinationId: input.parentDestinationId
        ? resolveDestinationCanonicalId(input.parentDestinationId)
        : undefined,
      parentDestinationName: input.parentDestinationName
    };
  }

  /**
   * Resolves any Destination, Region, or Hub input strictly to its authoritative
   * Master Destination target (targetType === 'DESTINATION').
   * Commercial Quotation Terms are maintained at the Destination level only.
   */
  public resolveCanonicalDestinationTarget(input: {
    targetId?: string;
    targetName?: string;
    targetType?: DestinationTermsTargetType;
    parentDestinationId?: string;
    parentDestinationName?: string;
  }): ResolvedTargetDescriptor {
    // 1. If an explicit parentDestinationId is provided (e.g., from a route hub or region),
    // resolve straight to that parent Destination.
    if (input.parentDestinationId) {
      const parentResolved = this.resolveCanonicalTarget({
        targetId: input.parentDestinationId,
        targetName: input.parentDestinationName,
        targetType: 'DESTINATION'
      });
      return {
        targetId: parentResolved.targetId,
        targetType: 'DESTINATION',
        targetName: parentResolved.targetName || input.parentDestinationName || parentResolved.targetId
      };
    }

    // 2. If input explicitly references a HUB or REGION (or matches one in Master Data),
    // promote it cleanly to its authoritative parent Destination.
    const rawResolved = this.resolveCanonicalTarget(input);
    if ((rawResolved.targetType === 'HUB' || rawResolved.targetType === 'REGION') && rawResolved.parentDestinationId) {
      const parentResolved = this.resolveCanonicalTarget({
        targetId: rawResolved.parentDestinationId,
        targetName: rawResolved.parentDestinationName,
        targetType: 'DESTINATION'
      });
      return {
        targetId: parentResolved.targetId,
        targetType: 'DESTINATION',
        targetName: parentResolved.targetName || rawResolved.parentDestinationName || parentResolved.targetId
      };
    }

    // 3. Direct Destination resolution
    const destResolved = this.resolveCanonicalTarget({
      targetId: input.targetId || input.targetName,
      targetName: input.targetName || input.targetId,
      targetType: 'DESTINATION'
    });
    return {
      targetId: destResolved.targetId,
      targetType: 'DESTINATION',
      targetName: destResolved.targetName || input.targetName || destResolved.targetId
    };
  }

  /**
   * Synchronous read from in-memory/local cache by canonical target ID.
   */
  public getCachedConfigByTargetId(targetId: string): DestinationCommercialTermsConfig | null {
    if (!targetId) return null;
    const direct = this.memoryConfigs.get(targetId);
    if (direct) return direct;
    const resolved = this.resolveCanonicalTarget({ targetId });
    return this.memoryConfigs.get(resolved.targetId) || null;
  }

  /**
   * Synchronous read strictly for authoritative Destination-level configs.
   * Ignores any legacy HUB or REGION records.
   */
  public getCachedDestinationConfig(destinationIdOrName: string): DestinationCommercialTermsConfig | null {
    if (!destinationIdOrName) return null;
    const canonicalDest = this.resolveCanonicalDestinationTarget({
      targetId: destinationIdOrName,
      targetName: destinationIdOrName,
      targetType: 'DESTINATION'
    });
    const cfg = this.memoryConfigs.get(canonicalDest.targetId) || this.memoryConfigs.get(destinationIdOrName);
    if (!cfg) return null;
    if (cfg.targetType === 'HUB' || cfg.targetType === 'REGION') return null;
    return cfg;
  }

  public getAllCachedConfigs(): DestinationCommercialTermsConfig[] {
    return Array.from(this.memoryConfigs.values());
  }

  /**
   * Returns only authoritative Destination-level Commercial Quotation Terms configs.
   */
  public getAllDestinationConfigs(): DestinationCommercialTermsConfig[] {
    return Array.from(this.memoryConfigs.values()).filter(
      (cfg) => cfg.targetType !== 'HUB' && cfg.targetType !== 'REGION'
    );
  }

  /**
   * Admin CMS only: loads all destination commercial terms configs (including any legacy
   * HUB/REGION records for migration audit) from Firestore.
   * Never invoked by B2B Quote Builder.
   */
  public async getAllConfigsForAdminAsync(forceRefresh = false): Promise<DestinationCommercialTermsConfig[]> {
    if (this.hydratedAllForAdmin && !forceRefresh && masterDataCache.isFresh(COLLECTION_TERMS)) {
      return this.getAllCachedConfigs();
    }
    try {
      if (firestore) {
        const snap = await getDocs(collection(firestore, COLLECTION_TERMS));
        snap.docs.forEach((d) => {
          const data = d.data() as DestinationCommercialTermsConfig;
          if (data?.targetId) {
            this.memoryConfigs.set(data.targetId, {
              ...data,
              id: data.id || d.id
            });
          }
        });
        this.hydratedAllForAdmin = true;
        masterDataCache.markHydrated(COLLECTION_TERMS);
        this.saveToLocalCache();
      }
    } catch (err) {
      console.warn('[DestinationTermsService] Admin fetch failed, using cached configs:', err);
    }
    return this.getAllCachedConfigs();
  }

  /**
   * Targeted B2B Quote Builder / Preview lookup:
   * Fetches ONLY the requested Destination-level target IDs via single-doc / batched `in` queries.
   * Never fetches or activates legacy HUB / REGION commercial terms for quotations.
   */
  public async loadPublishedTermsForTargetsAsync(
    targets: Array<ResolvedTargetDescriptor | string>,
    forceRefresh = false
  ): Promise<DestinationCommercialTermsConfig[]> {
    if (!targets || targets.length === 0) return [];

    const canonicalDestinationTargets = targets.map((t) =>
      typeof t === 'string'
        ? this.resolveCanonicalDestinationTarget({ targetId: t, targetType: 'DESTINATION' })
        : this.resolveCanonicalDestinationTarget(t)
    );
    const uniqueTargetIds = Array.from(
      new Set(canonicalDestinationTargets.map((t) => t.targetId).filter((id): id is string => Boolean(id)))
    );

    const missingOrStaleIds = uniqueTargetIds.filter((id) => {
      if (forceRefresh) return true;
      const existing = this.memoryConfigs.get(id);
      return !existing || existing.targetType === 'HUB' || existing.targetType === 'REGION';
    });

    if (missingOrStaleIds.length > 0 && firestore) {
      const batchPromises: Promise<void>[] = [];
      for (let i = 0; i < missingOrStaleIds.length; i += 10) {
        const chunk = missingOrStaleIds.slice(i, i + 10);
        const batchPromise = (async () => {
          try {
            const q = query(
              collection(firestore, COLLECTION_TERMS),
              where('targetId', 'in', chunk),
              where('status', '==', 'PUBLISHED'),
              where('isActive', '==', true)
            );
            const snap = await getDocs(q);
            snap.docs.forEach((docSnap) => {
              const data = docSnap.data() as DestinationCommercialTermsConfig;
              if (data?.targetId && data.targetType !== 'HUB' && data.targetType !== 'REGION') {
                this.memoryConfigs.set(data.targetId, {
                  ...data,
                  targetType: 'DESTINATION',
                  id: data.id || docSnap.id
                });
              }
            });
          } catch {
            // Fallback to targeted doc reads if index not yet ready or offline
            await Promise.all(
              chunk.map(async (tid) => {
                const inflightKey = tid;
                if (this.inFlightTargetLoads.has(inflightKey)) {
                  await this.inFlightTargetLoads.get(inflightKey);
                  return;
                }
                const loader = (async (): Promise<DestinationCommercialTermsConfig | null> => {
                  try {
                    const docRef = doc(firestore, COLLECTION_TERMS, getCanonicalTermsDocId(tid));
                    const docSnap = await getDoc(docRef);
                    if (docSnap.exists()) {
                      const data = docSnap.data() as DestinationCommercialTermsConfig;
                      if (
                        data?.status === 'PUBLISHED' &&
                        data?.isActive === true &&
                        data.targetType !== 'HUB' &&
                        data.targetType !== 'REGION'
                      ) {
                        this.memoryConfigs.set(data.targetId || tid, {
                          ...data,
                          targetType: 'DESTINATION',
                          id: data.id || docSnap.id
                        });
                        return data;
                      }
                    }
                  } catch {
                    // Permission or non-existent doc: treat as unconfigured/missing
                  }
                  return null;
                })();
                this.inFlightTargetLoads.set(inflightKey, loader);
                try {
                  await loader;
                } finally {
                  this.inFlightTargetLoads.delete(inflightKey);
                }
              })
            );
          }
        })();
        batchPromises.push(batchPromise);
      }

      await Promise.all(batchPromises);
      this.saveToLocalCache();
    }

    return uniqueTargetIds
      .map((id) => this.getCachedDestinationConfig(id))
      .filter((cfg): cfg is DestinationCommercialTermsConfig => Boolean(cfg));
  }

  /**
   * Derives the ordered, deduplicated list of authoritative Destination-level targets
   * from a Quotation's selected destinations, route hubs, and itinerary items.
   *
   * STRICT DESTINATION-ONLY RULE:
   * - Never returns HUB or REGION targets.
   * - Multiple hubs/cities within the same destination (e.g., Tokyo, Osaka, Kyoto) collapse cleanly
   *   to ONE unique Destination target (Japan).
   * - Multi-destination itineraries (e.g., Japan + South Korea) preserve itinerary order with each
   *   unique destination appearing exactly once.
   */
  public extractQuotationDestinationTargets(params: {
    destinationId?: string;
    destinationName?: string;
    destinationIds?: string[];
    routeHubs?: TripRouteHub[];
    items?: QuoteItem[];
  }): ResolvedTargetDescriptor[] {
    const seen = new Set<string>();
    const results: ResolvedTargetDescriptor[] = [];

    const addUniqueDestination = (rawId?: string, rawName?: string) => {
      if (!rawId && !rawName) return;
      const destDesc = this.resolveCanonicalDestinationTarget({
        targetId: rawId || rawName,
        targetName: rawName || rawId,
        targetType: 'DESTINATION'
      });
      if (!destDesc.targetId || seen.has(destDesc.targetId)) return;
      seen.add(destDesc.targetId);
      results.push({
        targetId: destDesc.targetId,
        targetType: 'DESTINATION',
        targetName: destDesc.targetName || rawName || destDesc.targetId
      });
    };

    const primaryDest =
      params.destinationId || params.destinationName
        ? this.resolveCanonicalDestinationTarget({
            targetId: params.destinationId,
            targetName: params.destinationName,
            targetType: 'DESTINATION'
          })
        : null;

    // 1. Explicit multi-destination IDs (if provided, e.g., from multi-destination packages)
    if (Array.isArray(params.destinationIds) && params.destinationIds.length > 0) {
      params.destinationIds.forEach((did) => addUniqueDestination(did));
    }

    // 2. Ordered Itinerary Route Hubs — map each hub strictly to its parent Destination
    if (Array.isArray(params.routeHubs) && params.routeHubs.length > 0) {
      const orderedHubs = [...params.routeHubs].sort(
        (a, b) => (typeof a.order === 'number' ? a.order : 0) - (typeof b.order === 'number' ? b.order : 0)
      );
      orderedHubs.forEach((hub) => {
        if (hub.destinationId || hub.destinationName) {
          addUniqueDestination(hub.destinationId, hub.destinationName);
          return;
        }
        if (hub.hubId || hub.hubName) {
          const resolvedHub = this.resolveCanonicalTarget({
            targetId: hub.hubId || hub.hubName,
            targetName: hub.hubName,
            targetType: 'HUB'
          });
          if (resolvedHub.parentDestinationId || resolvedHub.parentDestinationName) {
            addUniqueDestination(resolvedHub.parentDestinationId, resolvedHub.parentDestinationName);
            return;
          }
        }
        if (primaryDest) {
          addUniqueDestination(primaryDest.targetId, primaryDest.targetName);
        }
      });
    }

    // 3. Scan quote items for any additional destinations (preserving itinerary order)
    if (Array.isArray(params.items) && params.items.length > 0) {
      params.items.forEach((item) => {
        const prod: any = item.product || {};
        const itemDestId = prod.destinationId;
        const itemDestName = prod.destinationName || prod.country;

        if (itemDestId || itemDestName) {
          addUniqueDestination(itemDestId, itemDestName);
          return;
        }

        const itemHubId = item.hubId || prod.hubId;
        const itemCity = item.manualHotelDetails?.city || prod.city;
        if (itemHubId || itemCity) {
          const resolvedHub = this.resolveCanonicalTarget({
            targetId: itemHubId || itemCity,
            targetName: itemCity || itemHubId,
            targetType: 'HUB'
          });
          if (resolvedHub.parentDestinationId || resolvedHub.parentDestinationName) {
            addUniqueDestination(resolvedHub.parentDestinationId, resolvedHub.parentDestinationName);
          }
        }
      });
    }

    // 4. Fallback to Primary Destination when no Route Hubs or item destinations resolved
    if (results.length === 0 && primaryDest) {
      addUniqueDestination(primaryDest.targetId, primaryDest.targetName);
    }

    return results;
  }

  /**
   * Derives the ordered, deduplicated list of Destination-level targets for a Pre-Curated Multi-Day Itinerary.
   * Supports both single-destination and multi-destination packages cleanly in itinerary order.
   */
  public extractPackageDestinationTargets(pkg: Partial<B2BPackage> | null | undefined): ResolvedTargetDescriptor[] {
    if (!pkg) return [];
    const seen = new Set<string>();
    const results: ResolvedTargetDescriptor[] = [];

    const addDestinationTarget = (rawId?: string, rawName?: string) => {
      if (!rawId && !rawName) return;
      const desc = this.resolveCanonicalTarget({
        targetId: rawId || rawName,
        targetName: rawName || rawId,
        targetType: 'DESTINATION'
      });
      if (!desc.targetId || seen.has(desc.targetId)) return;
      seen.add(desc.targetId);
      results.push({
        targetId: desc.targetId,
        targetType: 'DESTINATION',
        targetName: desc.targetName || rawName || desc.targetId
      });
    };

    // 1. Explicit multi-destination array if configured on package
    if (Array.isArray(pkg.destinationIds) && pkg.destinationIds.length > 0) {
      pkg.destinationIds.forEach((destId, idx) => {
        const destName = Array.isArray(pkg.destinationNames) ? pkg.destinationNames[idx] : undefined;
        addDestinationTarget(destId, destName);
      });
    }

    // 2. Primary package destination
    if (pkg.destinationId || pkg.destinationName) {
      addDestinationTarget(pkg.destinationId, pkg.destinationName);
    }

    // 3. Additional destinations present in routeHubs (preserving itinerary order)
    if (Array.isArray(pkg.routeHubs) && pkg.routeHubs.length > 0) {
      pkg.routeHubs.forEach((hub) => {
        if (hub.destinationId || hub.destinationName) {
          addDestinationTarget(hub.destinationId, hub.destinationName);
        } else if (hub.hubId || hub.hubName) {
          const resolvedHub = this.resolveCanonicalTarget({
            targetId: hub.hubId || hub.hubName,
            targetName: hub.hubName,
            targetType: 'HUB'
          });
          if (resolvedHub.parentDestinationId) {
            addDestinationTarget(resolvedHub.parentDestinationId, resolvedHub.parentDestinationName);
          }
        }
      });
    }

    // 4. Additional destinations present in day-by-day itinerary entries
    if (Array.isArray(pkg.itinerary) && pkg.itinerary.length > 0) {
      pkg.itinerary.forEach((day) => {
        if (day.destinationId || day.destinationName) {
          addDestinationTarget(day.destinationId, day.destinationName);
        }
      });
    }

    return results;
  }

  /**
   * Targeted async loader for a Pre-Curated Package's Destination-level Commercial Quotation Terms.
   * Fetches ONLY the package's associated destinations and evaluates readiness without generic fallbacks.
   */
  public async loadPackageDestinationTermsAsync(
    pkg: Partial<B2BPackage> | null | undefined,
    options?: {
      forceRefresh?: boolean;
      user?: Partial<User> | null;
      quoteId?: string;
      quoteVersion?: number;
      isFinalised?: boolean;
    }
  ): Promise<
    DestinationTermsReadinessResult & {
      destinationTargets: ResolvedTargetDescriptor[];
      configRefs: Array<{
        destinationId: string;
        destinationName: string;
        termsConfigId: string;
        version: number;
        capturedAt: string;
      }>;
    }
  > {
    const targets = this.extractPackageDestinationTargets(pkg);
    if (targets.length > 0) {
      await this.loadPublishedTermsForTargetsAsync(targets, Boolean(options?.forceRefresh));
    }
    return this.evaluatePackageDestinationTerms(pkg, options);
  }

  /**
   * Evaluates authoritative Destination-level Commercial Quotation Terms for a Pre-Curated Package.
   * - Single destination: returns that destination's published terms with version & formatting intact.
   * - Multi-destination: keeps each destination's terms clearly separated with per-destination headings in order.
   * - Missing destination terms: returns TERMS_MISSING and explicit missingTargets — NEVER substitutes generic terms.
   */
  public evaluatePackageDestinationTerms(
    pkg: Partial<B2BPackage> | null | undefined,
    options?: {
      user?: Partial<User> | null;
      quoteId?: string;
      quoteVersion?: number;
      isFinalised?: boolean;
      termsExceptionApproval?: QuotationTermsExceptionApproval;
    }
  ): DestinationTermsReadinessResult & {
    destinationTargets: ResolvedTargetDescriptor[];
    configRefs: Array<{
      destinationId: string;
      destinationName: string;
      termsConfigId: string;
      version: number;
      capturedAt: string;
    }>;
  } {
    const destinationTargets = this.extractPackageDestinationTargets(pkg);
    const missingTargets: ResolvedTargetDescriptor[] = [];
    const entries: QuotationDestinationTermsEntry[] = [];
    const configRefs: Array<{
      destinationId: string;
      destinationName: string;
      termsConfigId: string;
      version: number;
      capturedAt: string;
    }> = [];
    const capturedAt = new Date().toISOString();

    destinationTargets.forEach((target) => {
      const resolution = this.resolvePublishedConfigForTarget(target);
      if (!resolution.config) {
        missingTargets.push(target);
        return;
      }

      const activeSections = [...(resolution.config.sections || [])]
        .filter((s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim()))
        .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

      if (activeSections.length === 0) {
        missingTargets.push(target);
        return;
      }

      const contentHash = resolution.config.contentHash || computeSectionsContentHash(activeSections);
      const htmlText = renderDestinationSectionsToHtml(activeSections);
      const plainText = renderDestinationSectionsToPlainText(activeSections);
      const whatsAppText = renderDestinationSectionsToWhatsApp(activeSections);

      entries.push({
        targetId: target.targetId,
        targetType: 'DESTINATION',
        targetName: target.targetName,
        configId: resolution.config.id,
        version: resolution.config.version || 1,
        publishedAt: resolution.config.publishedAt,
        publishedBy: resolution.config.publishedBy,
        consolidatedTargetIds: [target.targetId],
        consolidatedTargetNames: [target.targetName],
        contentHash,
        sections: activeSections.map((s) => ({ ...s })),
        htmlText,
        plainText,
        whatsAppText
      });

      configRefs.push({
        destinationId: target.targetId,
        destinationName: target.targetName,
        termsConfigId: resolution.config.id,
        version: resolution.config.version || 1,
        capturedAt
      });
    });

    const approval = options?.termsExceptionApproval;
    const isExceptionApproved = Boolean(
      approval &&
      approval.approved &&
      approval.reason?.trim() &&
      missingTargets.every((mt) => approval.missingDestinationIds.includes(mt.targetId))
    );

    let termsStatus: QuotationTermsStatus = 'DRAFT_UNCHECKED';
    if (destinationTargets.length === 0) {
      termsStatus = 'DRAFT_UNCHECKED';
    } else if (missingTargets.length > 0) {
      termsStatus = isExceptionApproved ? 'TERMS_APPROVED' : 'TERMS_MISSING';
    } else if (entries.length > 0) {
      termsStatus = options?.isFinalised ? 'QUOTATION_FINALISED' : 'TERMS_CONFIGURED';
    }

    const canFinalise =
      termsStatus === 'TERMS_CONFIGURED' ||
      termsStatus === 'TERMS_APPROVED' ||
      termsStatus === 'QUOTATION_FINALISED';

    const combinedHtml = entries
      .map((entry) => {
        const groupHeader = `<div style="margin: 8px 0 4px 0; padding: 4px 8px; background: #f8fafc; border-left: 3px solid #0f172a; font-size: 10.5px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.04em;">${entry.targetName} — Commercial Quotation Terms <span style="font-weight: 600; color: #64748b; text-transform: none;">(v${entry.version})</span></div>`;
        return `<div style="margin-bottom: 10px;">${groupHeader}${entry.htmlText}</div>`;
      })
      .join('');

    const combinedPlainText = entries
      .map((entry) => {
        const header = `${entry.targetName.toUpperCase()} — COMMERCIAL QUOTATION TERMS (v${entry.version})`;
        return `${header}\n${entry.plainText}`;
      })
      .join('\n\n----------------------------------------\n\n');

    const combinedWhatsAppText = entries
      .map((entry) => {
        const header = `📍 *${entry.targetName.toUpperCase()} — COMMERCIAL QUOTATION TERMS (v${entry.version})*`;
        return `${header}\n\n${entry.whatsAppText}`;
      })
      .join('\n\n━━━━━━━━━━━━━━━━━━━━━\n\n');

    const snapshot: QuotationCommercialTermsSnapshot = {
      snapshotId: `terms-snap-pkg-${pkg?.id || options?.quoteId || 'draft'}-v${options?.quoteVersion || 1}-${Date.now()}`,
      capturedAt,
      capturedBy: options?.user?.name || options?.user?.email || 'System',
      quoteVersion: options?.quoteVersion || 1,
      destinationIds: destinationTargets.map((t) => t.targetId),
      destinationNames: destinationTargets.map((t) => t.targetName),
      entries,
      missingDestinationIds: missingTargets.map((t) => t.targetId),
      missingDestinationNames: missingTargets.map((t) => t.targetName),
      termsStatus,
      termsExceptionApproval: isExceptionApproved ? approval : undefined,
      combinedHeading:
        entries.length === 1
          ? `${COMMERCIAL_QUOTATION_TERMS_HEADING} — ${entries[0].targetName}`
          : COMMERCIAL_QUOTATION_TERMS_HEADING,
      combinedHtml,
      combinedPlainText,
      combinedWhatsAppText
    };

    return {
      termsStatus,
      canFinalise,
      canExportCompleteQuote: canFinalise,
      missingTargets,
      resolvedEntries: entries,
      snapshot,
      destinationTargets,
      configRefs
    };
  }

  /**
   * Strict Destination-Level Published Terms Resolution.
   * - Resolves ONLY the authoritative Destination-level published & active configuration.
   * - Never resolves HUB or REGION overrides.
   * - Never falls back to unrelated destinations, regions, or hubs.
   */
  public resolvePublishedConfigForTarget(
    target: ResolvedTargetDescriptor,
    _options?: { allowParentDestinationFallback?: boolean }
  ): {
    config: DestinationCommercialTermsConfig | null;
    inheritedFromParentId?: string;
    inheritedFromParentName?: string;
  } {
    const destTarget = this.resolveCanonicalDestinationTarget(target);
    const destConfig = this.getCachedDestinationConfig(destTarget.targetId);
    if (!destConfig) {
      return { config: null };
    }

    const activeSections = (destConfig.sections || []).filter(
      (s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim())
    );
    if (destConfig.status === 'PUBLISHED' && destConfig.isActive === true && activeSections.length > 0) {
      return { config: destConfig };
    }

    return { config: null };
  }

  /**
   * Resolves all unique Destinations included in a quotation in itinerary order.
   *
   * STRICT DESTINATION-ONLY & MULTI-DESTINATION RULES:
   * - Every Destination has one authoritative set of Commercial Quotation Terms regardless
   *   of which regions, hubs, or cities within that destination are selected.
   * - A destination appearing across multiple hubs/items appears ONCE per quotation.
   * - Multi-destination quotations display each destination's terms separately under its own
   *   destination heading (never merging different destinations into one combined entry).
   * - Missing destination terms are strictly surfaced as TERMS_MISSING — never silently
   *   substituted with another destination's, region's, or hub's terms.
   */
  public evaluateQuotationCommercialTerms(params: {
    quoteId?: string;
    quoteVersion?: number;
    destinationId?: string;
    destinationName?: string;
    destinationIds?: string[];
    sourcePackageId?: string | null;
    preferDestinationLevelFallback?: boolean;
    routeHubs?: TripRouteHub[];
    items?: QuoteItem[];
    user?: Partial<User> | null;
    isFinalised?: boolean;
    termsExceptionApproval?: QuotationTermsExceptionApproval;
  }): DestinationTermsReadinessResult {
    const targets = this.extractQuotationDestinationTargets({
      destinationId: params.destinationId,
      destinationName: params.destinationName,
      destinationIds: params.destinationIds,
      routeHubs: params.routeHubs,
      items: params.items
    });

    const missingTargets: ResolvedTargetDescriptor[] = [];
    const destinationEntries: QuotationDestinationTermsEntry[] = [];

    targets.forEach((target) => {
      const resolution = this.resolvePublishedConfigForTarget(target);
      if (!resolution.config) {
        missingTargets.push(target);
        return;
      }
      const activeSections = [...(resolution.config.sections || [])]
        .filter((s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim()))
        .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

      if (activeSections.length === 0) {
        missingTargets.push(target);
        return;
      }

      const contentHash = resolution.config.contentHash || computeSectionsContentHash(activeSections);
      const htmlText = renderDestinationSectionsToHtml(activeSections);
      const plainText = renderDestinationSectionsToPlainText(activeSections);
      const whatsAppText = renderDestinationSectionsToWhatsApp(activeSections);

      destinationEntries.push({
        targetId: target.targetId,
        targetType: 'DESTINATION',
        targetName: target.targetName,
        configId: resolution.config.id,
        version: resolution.config.version || 1,
        publishedAt: resolution.config.publishedAt,
        publishedBy: resolution.config.publishedBy,
        consolidatedTargetIds: [target.targetId],
        consolidatedTargetNames: [target.targetName],
        contentHash,
        sections: activeSections.map((s) => ({ ...s })),
        htmlText,
        plainText,
        whatsAppText
      });
    });

    // Check exception approval validity (must cover every currently missing destination ID)
    const approval = params.termsExceptionApproval;
    const isExceptionApproved = Boolean(
      approval &&
      approval.approved &&
      approval.reason?.trim() &&
      missingTargets.every((mt) => approval.missingDestinationIds.includes(mt.targetId))
    );

    let termsStatus: QuotationTermsStatus = 'DRAFT_UNCHECKED';
    if (targets.length === 0) {
      termsStatus = 'DRAFT_UNCHECKED';
    } else if (missingTargets.length > 0) {
      termsStatus = isExceptionApproved ? 'TERMS_APPROVED' : 'TERMS_MISSING';
    } else if (destinationEntries.length > 0) {
      termsStatus = params.isFinalised ? 'QUOTATION_FINALISED' : 'TERMS_CONFIGURED';
    }

    const canFinalise =
      termsStatus === 'TERMS_CONFIGURED' ||
      termsStatus === 'TERMS_APPROVED' ||
      termsStatus === 'QUOTATION_FINALISED';

    // Build combined formatted outputs keeping each destination cleanly separated under its own heading
    const combinedHtml = destinationEntries
      .map((entry) => {
        const groupHeader = `<div style="margin: 8px 0 4px 0; padding: 4px 8px; background: #f8fafc; border-left: 3px solid #0f172a; font-size: 10.5px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.04em;">${entry.targetName} — Commercial Quotation Terms <span style="font-weight: 600; color: #64748b; text-transform: none;">(v${entry.version})</span></div>`;
        return `<div style="margin-bottom: 10px;">${groupHeader}${entry.htmlText}</div>`;
      })
      .join('');

    const combinedPlainText = destinationEntries
      .map((entry) => {
        const header = `${entry.targetName.toUpperCase()} — COMMERCIAL QUOTATION TERMS (v${entry.version})`;
        return `${header}\n${entry.plainText}`;
      })
      .join('\n\n----------------------------------------\n\n');

    const combinedWhatsAppText = destinationEntries
      .map((entry) => {
        const header = `📍 *${entry.targetName.toUpperCase()} — COMMERCIAL QUOTATION TERMS (v${entry.version})*`;
        return `${header}\n\n${entry.whatsAppText}`;
      })
      .join('\n\n━━━━━━━━━━━━━━━━━━━━━\n\n');

    const snapshot: QuotationCommercialTermsSnapshot = {
      snapshotId: `terms-snap-${params.quoteId || 'draft'}-v${params.quoteVersion || 1}-${Date.now()}`,
      capturedAt: new Date().toISOString(),
      capturedBy: params.user?.name || params.user?.email || 'System',
      quoteVersion: params.quoteVersion || 1,
      destinationIds: targets.map((t) => t.targetId),
      destinationNames: targets.map((t) => t.targetName),
      entries: destinationEntries,
      missingDestinationIds: missingTargets.map((t) => t.targetId),
      missingDestinationNames: missingTargets.map((t) => t.targetName),
      termsStatus,
      termsExceptionApproval: isExceptionApproved ? approval : undefined,
      combinedHeading:
        destinationEntries.length === 1
          ? `${COMMERCIAL_QUOTATION_TERMS_HEADING} — ${destinationEntries[0].targetName}`
          : COMMERCIAL_QUOTATION_TERMS_HEADING,
      combinedHtml,
      combinedPlainText,
      combinedWhatsAppText
    };

    return {
      termsStatus,
      canFinalise,
      canExportCompleteQuote: canFinalise,
      missingTargets,
      resolvedEntries: destinationEntries,
      snapshot
    };
  }

  /**
   * Preserves frozen immutable snapshot on finalised/locked quotations regardless of later CMS updates.
   * For active Draft quotations, returns newly evaluated live readiness.
   */
  public resolveQuoteEffectiveSnapshot(
    quote: Partial<Quotation> & { destination?: string },
    user?: Partial<User> | null
  ): {
    isImmutableFrozen: boolean;
    readiness: DestinationTermsReadinessResult;
  } {
    const isFinalisedQuote = Boolean(
      quote.isLocked ||
      quote.termsStatus === 'QUOTATION_FINALISED' ||
      (quote.status as string) === 'ISSUED' ||
      quote.status === 'SENT' ||
      quote.status === 'APPROVED' ||
      quote.status === 'ACCEPTED' ||
      quote.status === 'CONVERTED'
    );

    if (isFinalisedQuote && quote.commercialTermsSnapshot && quote.commercialTermsSnapshot.entries.length > 0) {
      return {
        isImmutableFrozen: true,
        readiness: {
          termsStatus: 'QUOTATION_FINALISED',
          canFinalise: true,
          canExportCompleteQuote: true,
          missingTargets: [],
          resolvedEntries: quote.commercialTermsSnapshot.entries,
          snapshot: quote.commercialTermsSnapshot
        }
      };
    }

    const readiness = this.evaluateQuotationCommercialTerms({
      quoteId: quote.id,
      quoteVersion: quote.version || 1,
      destinationName: quote.destination,
      sourcePackageId: quote.sourcePackageId,
      routeHubs: quote.routeHubs,
      items: quote.items,
      user,
      isFinalised: isFinalisedQuote,
      termsExceptionApproval: quote.termsExceptionApproval
    });

    return {
      isImmutableFrozen: false,
      readiness
    };
  }

  // ==========================================================================
  // ADMIN CMS MANAGEMENT OPERATIONS (Create, Draft, Edit, Copy, Publish, History)
  // ==========================================================================

  private assertAdminOrContentPermission(user?: Partial<User> | null): void {
    if (!user) return; // allow test/system headless calls unless role explicitly invalid
    const role = (user.role || '').toUpperCase();
    const isAllowedRole =
      role === 'ADMIN' ||
      role === 'SUPER_ADMIN' ||
      role === 'TEAM_MEMBER' ||
      role === 'DMC_STAFF';
    if (!isAllowedRole) {
      throw new Error('Unauthorized: Only Admin or authorized CMS Content Managers can modify Destination Commercial Terms.');
    }
    const cmsContentEnabled = user.permissions?.cmsContent?.enabled !== false;
    if (role !== 'ADMIN' && role !== 'SUPER_ADMIN' && !cmsContentEnabled) {
      throw new Error('Unauthorized: Your account lacks CMS Content Management permission.');
    }
  }

  private normalizeSections(sections: DestinationTermsSection[]): DestinationTermsSection[] {
    const now = new Date().toISOString();
    return [...(sections || [])]
      .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0))
      .map((s, idx) => ({
        sectionId: s.sectionId || `sec-${idx + 1}-${Math.random().toString(36).slice(2, 6)}`,
        heading: (s.heading || '').trim(),
        description: s.description ? s.description.trim() : undefined,
        htmlContent: sanitizeRichText(s.htmlContent || ''),
        displayOrder: idx + 1,
        isActive: s.isActive !== false,
        createdAt: s.createdAt || now,
        updatedAt: now
      }));
  }

  /**
   * Saves a draft OR publishes a new version strictly at the Destination level.
   * Regions, Hubs, Cities, Prefectures, and sub-areas are NOT permitted to have separate Commercial Quotation Terms.
   * When saving a Draft on an already-published config, `sections` remains the live published version
   * while `draftSections` holds the pending unpublished draft edits so B2B quotes never display unpublished drafts!
   */
  public async saveDestinationTermsAsync(params: {
    target: {
      targetId: string;
      targetName: string;
      targetType: DestinationTermsTargetType;
      parentDestinationId?: string;
      parentDestinationName?: string;
    };
    sections: DestinationTermsSection[];
    publish: boolean;
    isActive?: boolean;
    allowParentInheritance?: boolean;
    sourceTemplateType?: 'TEMPLATE_16' | 'COPIED' | 'SCRATCH';
    copiedFromTargetId?: string;
    copiedFromTargetName?: string;
    changeSummary?: string;
    user?: Partial<User> | null;
  }): Promise<DestinationCommercialTermsConfig> {
    this.assertAdminOrContentPermission(params.user);

    if (params.target.targetType === 'HUB' || params.target.targetType === 'REGION') {
      throw new Error(
        `Commercial Quotation Terms must be configured at the Destination level only. Separate terms for ${params.target.targetType} ("${params.target.targetName || params.target.targetId}") are not permitted.`
      );
    }

    const canonical = this.resolveCanonicalDestinationTarget({
      targetId: params.target.targetId,
      targetName: params.target.targetName,
      targetType: 'DESTINATION'
    });
    const existing = this.getCachedDestinationConfig(canonical.targetId);
    const now = new Date().toISOString();
    const docId = existing?.id || getCanonicalTermsDocId(canonical.targetId);
    const actorName = params.user?.name || params.user?.email || 'Admin CMS';
    const actorRole = params.user?.role || 'ADMIN';
    const actorEmail = params.user?.email || 'admin@theunbound.com';

    const sanitizedSections = this.normalizeSections(params.sections);

    let nextConfig: DestinationCommercialTermsConfig;

    if (params.publish) {
      const nextVersion = (existing?.version || 0) + 1;
      const contentHash = computeSectionsContentHash(sanitizedSections);

      nextConfig = {
        id: docId,
        targetId: canonical.targetId,
        targetType: 'DESTINATION',
        targetName: canonical.targetName,
        parentDestinationId: undefined,
        parentDestinationName: undefined,
        version: nextVersion,
        status: 'PUBLISHED',
        isActive: params.isActive !== false,
        allowParentInheritance: false,
        sections: sanitizedSections,
        draftSections: undefined,
        hasUnpublishedDraft: false,
        sourceTemplateType: params.sourceTemplateType || existing?.sourceTemplateType || 'TEMPLATE_16',
        copiedFromTargetId: params.copiedFromTargetId || existing?.copiedFromTargetId,
        copiedFromTargetName: params.copiedFromTargetName || existing?.copiedFromTargetName,
        contentHash,
        createdAt: existing?.createdAt || now,
        createdBy: existing?.createdBy || actorName,
        updatedAt: now,
        updatedBy: actorName,
        updatedByRole: actorRole,
        updatedByEmail: actorEmail,
        publishedAt: now,
        publishedBy: actorName
      };

      // Append immutable version history record
      const historyRecord: DestinationTermsVersionRecord = {
        id: `${docId}-v${nextVersion}-${Date.now()}`,
        termsConfigId: docId,
        targetId: canonical.targetId,
        targetName: canonical.targetName,
        targetType: canonical.targetType,
        version: nextVersion,
        status: 'PUBLISHED',
        allowParentInheritance: nextConfig.allowParentInheritance,
        sections: sanitizedSections.map((s) => ({ ...s })),
        changeSummary:
          params.changeSummary ||
          (nextVersion === 1
            ? `Initial Commercial Quotation Terms published for ${canonical.targetName}`
            : `Published v${nextVersion} for ${canonical.targetName}`),
        createdAt: now,
        createdBy: actorName,
        createdByEmail: actorEmail
      };

      const existingHist = this.memoryHistory.get(docId) || [];
      this.memoryHistory.set(docId, [historyRecord, ...existingHist]);

      if (firestore) {
        try {
          await setDoc(doc(firestore, COLLECTION_HISTORY, historyRecord.id), cleanFirestorePayload(historyRecord));
        } catch (err) {
          console.warn('[DestinationTermsService] Firestore history sync warning:', err);
        }
      }
    } else {
      // Save Draft without disturbing live published terms (if any exist)
      const isAlreadyPublished = existing?.status === 'PUBLISHED';
      const nextVersion = existing?.version || 1;
      nextConfig = {
        id: docId,
        targetId: canonical.targetId,
        targetType: 'DESTINATION',
        targetName: canonical.targetName,
        parentDestinationId: undefined,
        parentDestinationName: undefined,
        version: nextVersion,
        status: isAlreadyPublished ? 'PUBLISHED' : 'DRAFT',
        isActive: isAlreadyPublished ? existing!.isActive : (params.isActive !== false),
        allowParentInheritance: false,
        sections: isAlreadyPublished ? existing!.sections : sanitizedSections,
        draftSections: isAlreadyPublished ? sanitizedSections : undefined,
        hasUnpublishedDraft: isAlreadyPublished ? true : false,
        sourceTemplateType: params.sourceTemplateType || existing?.sourceTemplateType || 'TEMPLATE_16',
        copiedFromTargetId: params.copiedFromTargetId || existing?.copiedFromTargetId,
        copiedFromTargetName: params.copiedFromTargetName || existing?.copiedFromTargetName,
        contentHash: existing?.contentHash || computeSectionsContentHash(sanitizedSections),
        createdAt: existing?.createdAt || now,
        createdBy: existing?.createdBy || actorName,
        updatedAt: now,
        updatedBy: actorName,
        updatedByRole: actorRole,
        updatedByEmail: actorEmail,
        publishedAt: existing?.publishedAt,
        publishedBy: existing?.publishedBy
      };
    }

    this.memoryConfigs.set(canonical.targetId, nextConfig);
    this.saveToLocalCache();
    this.notifyListeners();

    if (firestore) {
      try {
        await setDoc(doc(firestore, COLLECTION_TERMS, docId), cleanFirestorePayload(nextConfig));
      } catch (err) {
        console.warn('[DestinationTermsService] Firestore save sync warning:', err);
      }
    }

    try {
      const db = AppDatabase.getInstance();
      db.logAudit(
        { id: params.user?.id || 'admin', name: actorName, role: (actorRole as any) || 'ADMIN' },
        'SETTINGS_UPDATED',
        'Destination Commercial Terms',
        docId,
        `${params.publish ? 'Published' : 'Saved draft'} commercial quotation terms v${nextConfig.version} for ${canonical.targetName} (${canonical.targetId})`
      );
    } catch {
      // ignore if AppDatabase unavailable in isolated test
    }

    return nextConfig;
  }

  /**
   * Convenience initializer: creates an independent copy from the 16-section template,
   * from scratch, or copied cleanly from another destination (zero shared references).
   */
  public async initializeTermsForDestinationAsync(params: {
    target: {
      targetId: string;
      targetName: string;
      targetType: DestinationTermsTargetType;
      parentDestinationId?: string;
      parentDestinationName?: string;
    };
    mode: 'TEMPLATE_16' | 'COPY_FROM' | 'SCRATCH';
    sourceTargetId?: string;
    publishImmediately?: boolean;
    allowParentInheritance?: boolean;
    user?: Partial<User> | null;
  }): Promise<DestinationCommercialTermsConfig> {
    this.assertAdminOrContentPermission(params.user);
    if (params.target.targetType === 'HUB' || params.target.targetType === 'REGION') {
      throw new Error(
        `Commercial Quotation Terms must be configured at the Destination level only. Separate terms for ${params.target.targetType} ("${params.target.targetName || params.target.targetId}") are not permitted.`
      );
    }
    const now = new Date().toISOString();
    let sections: DestinationTermsSection[] = [];
    let copiedFromTargetId: string | undefined;
    let copiedFromTargetName: string | undefined;

    if (params.mode === 'TEMPLATE_16') {
      sections = buildInitial16SectionsClone();
    } else if (params.mode === 'COPY_FROM' && params.sourceTargetId) {
      const sourceConfig = this.getCachedDestinationConfig(params.sourceTargetId);
      if (!sourceConfig) {
        throw new Error(`Source destination "${params.sourceTargetId}" does not have configured Destination-level terms to copy.`);
      }
      const sourceSections =
        sourceConfig.draftSections && sourceConfig.draftSections.length > 0
          ? sourceConfig.draftSections
          : sourceConfig.sections;
      sections = sourceSections.map((s, idx) => ({
        ...s,
        sectionId: `sec-${idx + 1}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        updatedAt: now
      }));
      copiedFromTargetId = sourceConfig.targetId;
      copiedFromTargetName = sourceConfig.targetName;
    } else {
      sections = [
        {
          sectionId: `sec-1-${Math.random().toString(36).slice(2, 6)}`,
          heading: '1. Commercial Quotation Terms',
          description: 'Custom destination booking condition',
          htmlContent: '<p>Enter destination-specific booking and payment conditions here.</p>',
          displayOrder: 1,
          isActive: true,
          createdAt: now,
          updatedAt: now
        }
      ];
    }

    return this.saveDestinationTermsAsync({
      target: params.target,
      sections,
      publish: Boolean(params.publishImmediately),
      isActive: true,
      allowParentInheritance: Boolean(params.allowParentInheritance),
      sourceTemplateType:
        params.mode === 'TEMPLATE_16' ? 'TEMPLATE_16' : params.mode === 'COPY_FROM' ? 'COPIED' : 'SCRATCH',
      copiedFromTargetId,
      copiedFromTargetName,
      changeSummary:
        params.mode === 'COPY_FROM'
          ? `Copied independent terms configuration from ${copiedFromTargetName}`
          : params.mode === 'TEMPLATE_16'
          ? 'Initialized from 16-section Commercial Quotation Terms template'
          : 'Created custom Commercial Quotation Terms from scratch',
      user: params.user
    });
  }

  public async getVersionHistoryAsync(targetId: string): Promise<DestinationTermsVersionRecord[]> {
    const canonical = this.resolveCanonicalTarget({ targetId });
    const docId = getCanonicalTermsDocId(canonical.targetId);

    if (firestore) {
      try {
        const q = query(
          collection(firestore, COLLECTION_HISTORY),
          where('termsConfigId', '==', docId),
          orderBy('version', 'desc'),
          limit(25)
        );
        const snap = await getDocs(q);
        const records = snap.docs.map((d) => d.data() as DestinationTermsVersionRecord);
        if (records.length > 0) {
          this.memoryHistory.set(docId, records);
          this.saveToLocalCache();
          return records;
        }
      } catch {
        // fallback to in-memory/local cache
      }
    }

    return [...(this.memoryHistory.get(docId) || [])].sort((a, b) => b.version - a.version);
  }

  public async deleteDestinationTermsConfigAsync(
    targetId: string,
    user?: Partial<User> | null
  ): Promise<void> {
    this.assertAdminOrContentPermission(user);
    const canonical = this.resolveCanonicalTarget({ targetId });
    const docId = getCanonicalTermsDocId(canonical.targetId);

    this.memoryConfigs.delete(canonical.targetId);
    this.saveToLocalCache();
    this.notifyListeners();

    if (firestore) {
      try {
        await deleteDoc(doc(firestore, COLLECTION_TERMS, docId));
      } catch (err) {
        console.warn('[DestinationTermsService] Firestore delete warning:', err);
      }
    }
  }

  /**
   * Notifies Administrators when a B2B Agent encounters a destination missing configured terms.
   */
  public async notifyAdminMissingTermsAsync(params: {
    quoteId: string;
    quoteNumber: string;
    missingTargets: ResolvedTargetDescriptor[];
    user?: Partial<User> | null;
  }): Promise<void> {
    const names = params.missingTargets.map((t) => `${t.targetName} (${t.targetId})`).join(', ');
    const now = new Date().toISOString();

    try {
      const db = AppDatabase.getInstance();
      db.logAudit(
        { id: params.user?.id || 'agent', name: params.user?.name || 'B2B Agent', role: (params.user?.role as any) || 'B2B_AGENT' },
        'SETTINGS_UPDATED',
        'Quotation Commercial Terms Alert',
        params.quoteId,
        `Quotation ${params.quoteNumber} requires Admin configuration of Commercial Quotation Terms for missing destination(s): ${names}`
      );

      if (firestore) {
        await setDoc(doc(firestore, 'admin_activities', `missing-terms-${params.quoteId}-${Date.now()}`), {
          type: 'MISSING_DESTINATION_TERMS',
          quoteId: params.quoteId,
          quoteNumber: params.quoteNumber,
          missingTargetIds: params.missingTargets.map((t) => t.targetId),
          missingTargetNames: params.missingTargets.map((t) => t.targetName),
          requestedBy: params.user?.name || params.user?.email || 'B2B Agent',
          requestedByEmail: params.user?.email || '',
          createdAt: now,
          status: 'PENDING_ADMIN_ACTION'
        });
      }
    } catch (err) {
      console.warn('[DestinationTermsService] Failed to record admin missing terms notification:', err);
    }
  }

  // ==========================================================================
  // LEGACY REGION / HUB TERMS AUDIT & SAFE NON-DESTRUCTIVE MIGRATION HELPERS
  // ==========================================================================

  /**
   * Returns any legacy HUB or REGION Commercial Quotation Terms records currently in cache/Firestore.
   * These records are NEVER applied to quotations; they are surfaced strictly for Admin review & safe consolidation.
   */
  public getLegacySubDestinationConfigs(destinationId?: string): DestinationCommercialTermsConfig[] {
    const canonicalFilterDestId = destinationId
      ? this.resolveCanonicalDestinationTarget({ targetId: destinationId, targetType: 'DESTINATION' }).targetId
      : null;

    return Array.from(this.memoryConfigs.values()).filter((cfg) => {
      if (cfg.targetType !== 'HUB' && cfg.targetType !== 'REGION') return false;
      if (!canonicalFilterDestId) return true;
      const parentDesc = this.resolveCanonicalDestinationTarget({
        targetId: cfg.targetId,
        targetName: cfg.targetName,
        targetType: cfg.targetType,
        parentDestinationId: cfg.parentDestinationId,
        parentDestinationName: cfg.parentDestinationName
      });
      return parentDesc.targetId === canonicalFilterDestId;
    });
  }

  /**
   * Audits all legacy HUB/REGION Commercial Quotation Terms records, mapping each to its parent
   * Master Destination and classifying whether it is:
   * - DUPLICATE_OF_DESTINATION (identical hash to existing destination-level terms)
   * - SAFE_CONSOLIDATABLE (no destination-level terms yet AND all active legacy children have identical hash)
   * - CONFLICTING_REVIEW_REQUIRED (differs from destination-level terms OR sibling legacy children conflict — NEVER auto-chosen)
   * - ARCHIVED (already archived/deactivated)
   */
  public auditLegacySubDestinationTerms(destinationId?: string): DestinationLegacyMigrationAudit[] {
    const legacyList = this.getLegacySubDestinationConfigs(destinationId);
    const grouped = new Map<string, { destinationName: string; records: DestinationCommercialTermsConfig[] }>();

    legacyList.forEach((cfg) => {
      const parentDesc = this.resolveCanonicalDestinationTarget({
        targetId: cfg.targetId,
        targetName: cfg.targetName,
        targetType: cfg.targetType,
        parentDestinationId: cfg.parentDestinationId,
        parentDestinationName: cfg.parentDestinationName
      });
      const existingGroup = grouped.get(parentDesc.targetId);
      if (existingGroup) {
        existingGroup.records.push(cfg);
      } else {
        grouped.set(parentDesc.targetId, {
          destinationName: parentDesc.targetName || cfg.parentDestinationName || parentDesc.targetId,
          records: [cfg]
        });
      }
    });

    const audits: DestinationLegacyMigrationAudit[] = [];

    grouped.forEach((group, destId) => {
      const destConfig = this.getCachedDestinationConfig(destId);
      const destSections = destConfig
        ? (destConfig.sections || []).filter((s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim()))
        : [];
      const destHash = destConfig ? (destConfig.contentHash || computeSectionsContentHash(destSections)) : undefined;

      const activeLegacyHashes = new Set<string>();
      const prepared = group.records.map((cfg) => {
        const activeSecs = (cfg.sections || []).filter(
          (s) => s.isActive !== false && (s.heading?.trim() || s.htmlContent?.trim())
        );
        const hash = cfg.contentHash || computeSectionsContentHash(activeSecs);
        const isArchived = (cfg.status as string) === 'ARCHIVED' || cfg.isActive === false;
        if (!isArchived && activeSecs.length > 0) {
          activeLegacyHashes.add(hash);
        }
        return { cfg, activeSecs, hash, isArchived };
      });

      let duplicateCount = 0;
      let safeConsolidatableCount = 0;
      let conflictCount = 0;
      let unambiguousSourceTargetId: string | undefined;

      const legacyRecords: LegacySubDestinationTermsRecord[] = prepared.map(({ cfg, activeSecs, hash, isArchived }) => {
        let status: LegacyTermsAuditStatus;
        let reason: string;

        if (isArchived) {
          status = 'ARCHIVED';
          reason = 'Archived legacy record; ignored by quotations and preserved for historical audit.';
        } else if (destConfig && destHash) {
          if (hash === destHash) {
            status = 'DUPLICATE_OF_DESTINATION';
            reason = `Matches ${group.destinationName}'s authoritative Destination-level terms (v${destConfig.version}). Safe to archive after verification.`;
            duplicateCount += 1;
          } else {
            status = 'CONFLICTING_REVIEW_REQUIRED';
            reason = `Differs from ${group.destinationName}'s authoritative Destination-level terms (v${destConfig.version}). Admin review required — never auto-applied.`;
            conflictCount += 1;
          }
        } else if (activeSecs.length === 0) {
          status = 'ARCHIVED';
          reason = 'Legacy record contains no active sections.';
        } else if (activeLegacyHashes.size === 1) {
          status = 'SAFE_CONSOLIDATABLE';
          reason = `Unambiguous candidate for ${group.destinationName} (no conflicting legacy hub/region variants).`;
          safeConsolidatableCount += 1;
          if (!unambiguousSourceTargetId) {
            unambiguousSourceTargetId = cfg.targetId;
          }
        } else {
          status = 'CONFLICTING_REVIEW_REQUIRED';
          reason = `Multiple conflicting legacy hub/region term versions exist for ${group.destinationName}. Admin must review and explicitly select or merge into Destination-level terms.`;
          conflictCount += 1;
        }

        return {
          config: cfg,
          parentDestinationId: destId,
          parentDestinationName: group.destinationName,
          contentHash: hash,
          activeSectionCount: activeSecs.length,
          status,
          reason
        };
      });

      audits.push({
        destinationId: destId,
        destinationName: group.destinationName,
        hasDestinationConfig: Boolean(destConfig),
        destinationConfigVersion: destConfig?.version,
        destinationContentHash: destHash,
        legacyRecords,
        duplicateCount,
        safeConsolidatableCount,
        conflictCount,
        canAutoConsolidateUnambiguously: !destConfig && conflictCount === 0 && safeConsolidatableCount > 0,
        unambiguousSourceTargetId: !destConfig && conflictCount === 0 ? unambiguousSourceTargetId : undefined
      });
    });

    return audits;
  }

  /**
   * Explicitly promotes a verified legacy HUB/REGION Commercial Quotation Terms record
   * into the authoritative Destination-level configuration.
   * Non-destructive: preserves the legacy source record and audit trail until Admin explicitly archives it.
   */
  public async consolidateLegacyTermsToDestinationAsync(params: {
    destinationId: string;
    destinationName?: string;
    sourceLegacyTargetId: string;
    publish: boolean;
    user?: Partial<User> | null;
  }): Promise<DestinationCommercialTermsConfig> {
    this.assertAdminOrContentPermission(params.user);
    const legacyConfig = this.memoryConfigs.get(params.sourceLegacyTargetId);
    if (!legacyConfig || (legacyConfig.targetType !== 'HUB' && legacyConfig.targetType !== 'REGION')) {
      throw new Error(`Legacy hub/region terms record "${params.sourceLegacyTargetId}" was not found.`);
    }

    const destTarget = this.resolveCanonicalDestinationTarget({
      targetId: params.destinationId,
      targetName: params.destinationName || legacyConfig.parentDestinationName,
      targetType: 'DESTINATION'
    });

    const sourceSections =
      legacyConfig.sections && legacyConfig.sections.length > 0
        ? legacyConfig.sections
        : (legacyConfig.draftSections || []);

    const clonedSections = sourceSections.map((s, idx) => ({
      ...s,
      sectionId: `sec-${idx + 1}-${Math.random().toString(36).slice(2, 6)}`,
      displayOrder: idx + 1
    }));

    return this.saveDestinationTermsAsync({
      target: {
        targetId: destTarget.targetId,
        targetName: destTarget.targetName,
        targetType: 'DESTINATION'
      },
      sections: clonedSections,
      publish: params.publish,
      isActive: true,
      sourceTemplateType: 'COPIED',
      copiedFromTargetId: legacyConfig.targetId,
      copiedFromTargetName: `${legacyConfig.targetName} (Legacy ${legacyConfig.targetType})`,
      changeSummary: `Consolidated from legacy ${legacyConfig.targetType} terms (${legacyConfig.targetName} / ${legacyConfig.targetId}) to Destination-level configuration`,
      user: params.user
    });
  }

  /**
   * Non-destructive post-verification archive of a legacy HUB/REGION terms record.
   * Preserves the source Firestore document and version history for audit/rollback while marking it inactive.
   */
  public async archiveLegacySubDestinationRecordAsync(
    legacyTargetId: string,
    user?: Partial<User> | null
  ): Promise<DestinationCommercialTermsConfig> {
    this.assertAdminOrContentPermission(user);
    const legacyConfig = this.memoryConfigs.get(legacyTargetId);
    if (!legacyConfig || (legacyConfig.targetType !== 'HUB' && legacyConfig.targetType !== 'REGION')) {
      throw new Error(`Legacy hub/region terms record "${legacyTargetId}" was not found.`);
    }
    const now = new Date().toISOString();
    const actorName = user?.name || user?.email || 'Admin CMS';
    const archived: DestinationCommercialTermsConfig = {
      ...legacyConfig,
      status: 'ARCHIVED',
      isActive: false,
      updatedAt: now,
      updatedBy: actorName
    };
    this.memoryConfigs.set(legacyConfig.targetId, archived);
    this.saveToLocalCache();
    this.notifyListeners();

    if (firestore) {
      try {
        await setDoc(doc(firestore, COLLECTION_TERMS, archived.id), cleanFirestorePayload(archived));
      } catch (err) {
        console.warn('[DestinationTermsService] Firestore archive sync warning:', err);
      }
    }
    return archived;
  }

  /**
   * Test-only helper to seed a pre-existing legacy HUB or REGION terms record into cache
   * to verify migration detection, conflict handling, and strict exclusion from quotation resolution.
   */
  public seedLegacyConfigForMigrationTests(config: DestinationCommercialTermsConfig): void {
    this.memoryConfigs.set(config.targetId, { ...config });
  }
}

export const destinationTermsService = DestinationCommercialTermsService.getInstance();
