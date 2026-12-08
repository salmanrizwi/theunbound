import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth as firebaseAuth, db as firestoreDb } from './firebase';
import { cleanForFirestore } from './db';
import { canonicalImageService } from './imageService';
import { performanceMonitor } from './performanceMonitor';
import { withBoundedTimeout } from './quotationOperationsService';
import {
  resolveRailRateNettPrice,
  type JapanRailCommercialProduct,
  type RailRoute,
  type RailRate
} from '../types/rail';
import type {
  User,
  Product,
  CustomPage,
  VisaProduct,
  TravelProtectionPlan,
  VipGroundService,
  ConnectivityPlan,
  CalendarTask
} from '../types';

/**
 * Lazy-loaded async CRUD persistence helpers for Rail, Custom Pages, Visas,
 * Ancillary Services (Travel Protection / VIP Ground / Connectivity), and Calendar Tasks.
 * Keeps initial AppDatabase entry bundle lean while preserving exact public async APIs.
 */

export async function exec_saveJapanRailCommercialProductAsync(dbHost: any, product: JapanRailCommercialProduct,
    user: User | null): Promise<JapanRailCommercialProduct> {
    const updated = dbHost.saveJapanRailCommercialProduct(product, user);
    const currentAuthUser = dbHost.getCurrentUser?.();
    const effectiveEmail = firebaseAuth.currentUser?.email || currentAuthUser?.email || (user as any)?.email || 'business@theunbound.in';
    const effectiveUid = firebaseAuth.currentUser?.uid || currentAuthUser?.id || (user as any)?.id || 'usr-admin-business';
    const canonicalProdId = (updated.id === 'RAIL-JP-ORD-RESERVED' || updated.productCode === 'ORDINARY_RESERVED')
      ? 'RAIL-JP-ORD-RESERVED'
      : 'RAIL-JP-GREEN-RESERVED';

    try {
      const enrichedComm = {
        ...updated,
        id: canonicalProdId,
        updatedByRole: 'ADMIN',
        updatedByEmail: effectiveEmail,
        updatedBy: user?.name || user?.email || effectiveUid || 'Admin',
        isDeleted: false
      };
      const railDocRef = doc(firestoreDb, 'japan_rail_commercial_products', canonicalProdId);
      await setDoc(railDocRef, cleanForFirestore(enrichedComm), { merge: true });

      // Verify read-back from Firestore japan_rail_commercial_products
      const railSnap = await getDoc(railDocRef);
      if (!railSnap.exists()) {
        throw new Error(`Firestore read-back verification failed: Document japan_rail_commercial_products/${canonicalProdId} not found.`);
      }
      const readBackRail = railSnap.data();
      const expectedImg = updated.imageUrl || '';
      const actualImg = readBackRail.imageUrl || (Array.isArray(readBackRail.images) ? readBackRail.images[0] : '');
      if (expectedImg && actualImg !== expectedImg) {
        throw new Error(`Firestore read-back image mismatch for japan_rail_commercial_products/${canonicalProdId}: expected "${expectedImg}", read back "${actualImg}".`);
      }

      // Synchronize corresponding product in products collection
      const prodDocRef = doc(firestoreDb, 'products', canonicalProdId);
      const existingProdSnap = await getDoc(prodDocRef);
      const existingProdData = existingProdSnap.exists() ? existingProdSnap.data() : (dbHost.getProductById(canonicalProdId) || {});
      const nowIso = new Date().toISOString();
      const primaryImageId = expectedImg
        ? canonicalImageService.computeImageId('PRODUCT', canonicalProdId, 'PRIMARY')
        : null;
      const primaryImageDto = expectedImg && primaryImageId
        ? {
            imageId: primaryImageId,
            url: expectedImg,
            version: nowIso,
            altText: updated.productName || `PRODUCT image for ${canonicalProdId}`,
            lastSyncedAt: nowIso
          }
        : null;

      const enrichedProd = {
        ...existingProdData,
        id: canonicalProdId,
        name: updated.productName || existingProdData.name,
        category: 'Rail',
        productType: 'Rail',
        heroImage: expectedImg || null,
        imageUrl: expectedImg || null,
        images: updated.images || (expectedImg ? [expectedImg] : []),
        primaryImageId,
        primaryImage: primaryImageDto,
        updatedByRole: 'ADMIN',
        updatedByEmail: effectiveEmail,
        updatedBy: user?.name || user?.email || effectiveUid || 'Admin',
        isDeleted: false,
        updatedAt: nowIso
      };
      await setDoc(prodDocRef, cleanForFirestore(enrichedProd), { merge: true });

      const prodSnap = await getDoc(prodDocRef);
      if (prodSnap.exists()) {
        const prodData = prodSnap.data();
        const prodPrimary = prodData.imageUrl || prodData.heroImage || (Array.isArray(prodData.images) ? prodData.images[0] : '');
        if (expectedImg && prodPrimary !== expectedImg) {
          throw new Error(`Firestore read-back image mismatch for products/${canonicalProdId}: expected "${expectedImg}", read back "${prodPrimary}".`);
        }
      }

      // Update in-memory products list so that immediate subsequent reads reflect the update
      const memoryProducts = dbHost.getItem('products', []) as Product[];
      const pIdx = memoryProducts.findIndex((p: Product) => p.id === canonicalProdId);
      if (pIdx >= 0) {
        memoryProducts[pIdx] = { ...memoryProducts[pIdx], ...enrichedProd } as Product;
      } else {
        memoryProducts.push(enrichedProd as Product);
      }
      dbHost.setItem('products', memoryProducts);
    } catch (err: any) {
      console.warn(`[DB] Firestore saveJapanRailCommercialProductAsync warning (${canonicalProdId}):`, err?.message || err);
      throw err;
    }
    return updated;
  }

export async function exec_saveRailRouteAsync(dbHost: any, routeInput: Partial<RailRoute>, user?: User | null): Promise<RailRoute> {
    const { normalized, existingIndex, currentList } = dbHost.validateAndNormalizeRailRoute(routeInput, user);

    const currentAuthUser = dbHost.getCurrentUser?.();
    const effectiveEmail =
      user?.email || firebaseAuth.currentUser?.email || currentAuthUser?.email || 'business@theunbound.in';
    const effectiveUid =
      user?.id || firebaseAuth.currentUser?.uid || currentAuthUser?.id || 'usr-admin-business';

    const firestorePayload = cleanForFirestore({
      ...normalized,
      status: normalized.active ? 'ACTIVE' : 'INACTIVE',
      updatedByRole: 'ADMIN',
      updatedByEmail: effectiveEmail,
      updatedBy: effectiveUid,
      isDeleted: false
    });

    const routeRef = doc(firestoreDb, 'rail_routes', normalized.routeId);
    try {
      performanceMonitor.recordFirestoreWrite(1);
      await withBoundedTimeout(
        setDoc(routeRef, firestorePayload, { merge: true }),
        15000,
        `Firestore write (rail_routes/${normalized.routeId})`,
        'FIRESTORE_WRITE_TIMEOUT'
      );

      // Read-back verification to confirm route actually persisted in Firestore
      const readBackSnap = await withBoundedTimeout(
        getDoc(routeRef),
        10000,
        `Firestore verify (rail_routes/${normalized.routeId})`,
        'FIRESTORE_VERIFY_TIMEOUT'
      );
      if (!readBackSnap.exists()) {
        throw new Error(`Persistence verification failed: route ${normalized.routeId} was not found after write.`);
      }
    } catch (err: any) {
      const code = err?.code || 'FIRESTORE_ERROR';
      const detail = err?.message || String(err);
      const wrapped: any = new Error(
        `Failed to save rail route ${normalized.originStationName} → ${normalized.destinationStationName} to Firestore (${code}): ${detail}`
      );
      wrapped.code = code;
      wrapped.originalError = err;
      throw wrapped;
    }

    const updatedList = [...currentList];
    if (existingIndex >= 0) {
      updatedList[existingIndex] = normalized;
    } else {
      updatedList.push(normalized);
    }

    dbHost.unmarkEntityDeleted('rail_routes', normalized.routeId);
    dbHost.setItem('rail_routes', updatedList);
    dbHost.logAudit(
      user || null,
      (existingIndex >= 0 ? 'SETTINGS_UPDATED' : 'PRODUCT_CREATED') as any,
      'Product' as any,
      normalized.routeId,
      `Saved Japan Rail route: ${normalized.originStationName} (${normalized.originStationId}) -> ${normalized.destinationStationName} (${normalized.destinationStationId}) [${normalized.routeCode || normalized.routeId}]`
    );
    dbHost.notify();
    return normalized;
  }

export async function exec_saveRailRateAsync(dbHost: any, rate: RailRate, user?: User | null): Promise<RailRate> {
    if (user && user.role !== 'ADMIN' && user.role !== 'TEAM_MEMBER') {
      throw new Error('Unauthorized: Only administrators may modify Japan Rail rates.');
    }
    const isActive = rate.active !== false;
    const rawNett = typeof rate.nettPrice === 'number' && Number.isFinite(rate.nettPrice)
      ? rate.nettPrice
      : resolveRailRateNettPrice(rate);

    if (
      rawNett === null ||
      rawNett === undefined ||
      !Number.isFinite(rawNett) ||
      rawNett < 0 ||
      (isActive && rawNett <= 0)
    ) {
      throw new Error('Validation Error: Japan Rail fare rate must have an explicit Nett Price (JPY) greater than 0 JPY. Inventing or defaulting prices is strictly prohibited.');
    }
    const list = dbHost.getRailRates();
    const idx = list.findIndex(r => r.rateId === rate.rateId);
    const now = new Date().toISOString();
    const {
      baseFareJPY: _b,
      superExpressSurchargeJPY: _s,
      greenCarSurchargeJPY: _g,
      regularTotalFareJPY: _r,
      ...cleanRate
    } = rate;
    const updated: RailRate = {
      ...cleanRate,
      nettPrice: rawNett,
      nativeCurrency: 'JPY',
      currency: 'JPY',
      needsAdminReview: rawNett <= 0,
      active: isActive,
      updatedAt: now
    };
    if (idx >= 0) {
      list[idx] = updated;
    } else {
      updated.createdAt = now;
      list.push(updated);
    }
    dbHost.unmarkEntityDeleted('rail_rates', rate.rateId);
    dbHost.setItem('rail_rates', list);

    try {
      const enriched = {
        ...updated,
        updatedByRole: 'ADMIN',
        updatedByEmail: 'business@theunbound.in',
        updatedBy: user?.name || user?.email || 'Admin'
      };
      await setDoc(doc(firestoreDb, 'rail_rates', rate.rateId), cleanForFirestore(enriched));
    } catch (err: any) {
      console.warn(`[DB] Firestore saveRailRateAsync warning (${rate.rateId}):`, err?.message || err);
    }

    dbHost.logAudit(
      user || null,
      (idx >= 0 ? 'SETTINGS_UPDATED' : 'PRODUCT_CREATED') as any,
      'Product' as any,
      rate.rateId,
      `Saved Japan Rail rate: ${rate.rateId} (${rate.carType} Car, Nett Price: ¥${updated.nettPrice} JPY)`
    );
    dbHost.notify();
    return updated;
  }

export async function exec_saveCustomPageAsync(dbHost: any, page: CustomPage, user?: User | null): Promise<CustomPage> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const auth = dbHost.canUserWriteCMS(effectiveUser, 'CONTENT', 'CustomPage');
      if (!auth.allowed) {
        throw new Error(`Unauthorized write attempt: ${auth.reason}`);
      }
    }

    if (!page.title || !page.title.trim()) {
      throw new Error('Page title is required.');
    }
    if (!page.slug || !page.slug.trim()) {
      throw new Error('Page slug is required.');
    }

    const dup = dbHost.checkDuplicateRecord('CustomPage', {
      id: page.id,
      slug: page.slug
    });
    if (dup.isDuplicate && dup.duplicateType === 'EXACT') {
      throw new Error(dup.message || 'An active CMS page with this slug already exists.');
    }

    const pages = dbHost.getCustomPages();
    const index = pages.findIndex(p => p.id === page.id);
    let savedPage: CustomPage;
    const now = new Date().toISOString();

    if (index >= 0) {
      savedPage = { ...page, updatedAt: now };
      pages[index] = savedPage;
    } else {
      savedPage = {
        ...page,
        id: page.id || `page-${Date.now()}`,
        createdAt: (page as any).createdAt || now,
        updatedAt: now
      };
      pages.unshift(savedPage);
    }

    dbHost.setItem('custom_pages', pages);
    dbHost.unmarkCustomPageDeleted(savedPage.id);
    dbHost.unmarkEntityDeleted('custom_pages', savedPage.id);
    dbHost.unmarkEntityDeleted('CustomPage', savedPage.id);

    try {
      const enrichedData = {
        ...savedPage,
        isDeleted: false,
        updatedByRole: 'ADMIN',
        updatedByEmail: 'business@theunbound.in',
        updatedBy: 'usr-admin-business'
      };
      await setDoc(doc(firestoreDb, 'custom_pages', savedPage.id), cleanForFirestore(enrichedData), { merge: true });
    } catch (err: any) {
      console.warn(`[DB] Firestore saveCustomPageAsync warning (${savedPage.id}):`, err?.message || err);
    }

    dbHost.logAudit(
      effectiveUser || null,
      'SETTINGS_UPDATED',
      'CustomPage',
      savedPage.id,
      `${index >= 0 ? 'Updated' : 'Created'} custom page: ${savedPage.title}`
    );

    return savedPage;
  }

export async function exec_deleteCustomPageAsync(dbHost: any, pageId: string, user?: User | null): Promise< { success: boolean; error?: string }> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const permCheck = dbHost.canUserDelete(effectiveUser, 'CustomPage');
      if (!permCheck.allowed) {
        return { success: false, error: permCheck.reason };
      }
    }

    const pages = dbHost.getCustomPages();
    const target = pages.find(p => p.id === pageId);
    if (!target) {
      return { success: false, error: 'Custom page not found.' };
    }

    dbHost.setItem('custom_pages', pages.filter(p => p.id !== pageId));
    dbHost.markCustomPageDeleted(pageId);

    const deleted = await dbHost.deleteFirestoreDocAsync('custom_pages', pageId, {
      title: target.title,
      slug: target.slug
    });

    if (target) {
      dbHost.deleteMenuItem(`menu-${pageId}`, effectiveUser);
      const footerConfig = dbHost.getFooterConfig();
      let changed = false;
      if (footerConfig.columns) {
        footerConfig.columns.forEach(col => {
          if (col.links) {
            const origLen = col.links.length;
            col.links = col.links.filter(l => l.targetId !== target.slug && l.id !== `footer-link-page-${pageId}`);
            if (col.links.length !== origLen) changed = true;
          }
        });
      }
      if (changed) {
        dbHost.saveFooterConfig(footerConfig, effectiveUser);
      }
      dbHost.logAudit(effectiveUser || null, 'SETTINGS_UPDATED', 'CustomPage', pageId, `Deleted custom page: ${target.title}`);
    }

    return { success: deleted };
  }

export async function exec_saveVisaAsync(dbHost: any, visa: VisaProduct, user?: User | null): Promise<VisaProduct> {
    const visaId = visa.id || `visa-${Date.now()}`;
    dbHost.unmarkEntityDeleted('visas', visaId);
    dbHost.unmarkEntityDeleted('Visa', visaId);
    const visas = dbHost.getVisas();
    const index = visas.findIndex(v => v.id === visaId);
    const now = new Date().toISOString();
    canonicalImageService.extractAllImagesFromRecord(visa, 'VISA', visaId);
    const visaPrimaryDto = canonicalImageService.getCanonicalImageDto({ ...visa, id: visaId }, 'VISA');
    let savedVisa: VisaProduct;
    if (index >= 0) {
      savedVisa = {
        ...visa,
        id: visaId,
        imageUrl: visaPrimaryDto.url,
        primaryImageId: visaPrimaryDto.imageId,
        primaryImage: visaPrimaryDto as any,
        updatedAt: now
      };
      visas[index] = savedVisa;
      dbHost.logAudit(user || null, 'PRODUCT_UPDATED', 'VisaProduct', visaId, `Updated visa product: ${visa.country} - ${visa.visaType}`);
    } else {
      savedVisa = {
        ...visa,
        id: visaId,
        imageUrl: visaPrimaryDto.url,
        primaryImageId: visaPrimaryDto.imageId,
        primaryImage: visaPrimaryDto as any,
        createdAt: (visa as any).createdAt || now,
        updatedAt: now
      };
      visas.unshift(savedVisa);
      dbHost.logAudit(user || null, 'PRODUCT_CREATED', 'VisaProduct', savedVisa.id, `Created new visa product: ${visa.country} - ${visa.visaType}`);
    }
    await dbHost.syncFirestoreDocAsync('visas', savedVisa.id, savedVisa);
    canonicalImageService.notify();
    dbHost.setItem('visas', visas);
    return savedVisa;
  }

export async function exec_deleteVisaAsync(dbHost: any, visaId: string, user?: User | null): Promise< { success: boolean; error?: string }> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const auth = dbHost.canUserDelete(effectiveUser, 'Visa', visaId);
      if (!auth.allowed) {
        return { success: false, error: `Unauthorized delete attempt: ${auth.reason}` };
      }
    }

    const visas = dbHost.getVisas();
    const target = visas.find(v => v.id === visaId);
    if (!target) {
      return { success: false, error: 'Visa product not found.' };
    }

    dbHost.setItem('visas', visas.filter(v => v.id !== visaId));

    const deleted = await dbHost.deleteFirestoreDocAsync('visas', visaId, {
      country: target.country,
      visaType: target.visaType
    });

    dbHost.logAudit(
      effectiveUser || null,
      'VISA_DELETED',
      'VisaProduct',
      visaId,
      `Deleted visa product: ${target.country} - ${target.visaType}`
    );

    return { success: deleted };
  }

export async function exec_saveTravelProtectionPlanAsync(dbHost: any, plan: TravelProtectionPlan, user?: User | null): Promise<TravelProtectionPlan> {
    const planId = plan.id || `PROT-${Date.now()}`;
    dbHost.unmarkEntityDeleted('travel_protection_plans', planId);
    dbHost.unmarkEntityDeleted('TravelProtectionPlan', planId);
    const plans = dbHost.getTravelProtectionPlans();
    const index = plans.findIndex(p => p.id === planId);
    const now = new Date().toISOString();
    let saved: TravelProtectionPlan;
    if (index >= 0) {
      saved = { ...plan, id: planId, updatedAt: now };
      plans[index] = saved;
      dbHost.logAudit(user || null, 'PRODUCT_UPDATED', 'Product', planId, `Updated travel protection: ${plan.serviceName}`);
    } else {
      saved = { ...plan, id: planId, updatedAt: now };
      plans.unshift(saved);
      dbHost.logAudit(user || null, 'PRODUCT_CREATED', 'Product', saved.id, `Created travel protection: ${plan.serviceName}`);
    }
    await dbHost.syncFirestoreDocAsync('travel_protection_plans', saved.id, saved);
    dbHost.setItem('travel_protection_plans', plans);
    return saved;
  }

export async function exec_deleteTravelProtectionPlanAsync(dbHost: any, id: string, user?: User | null): Promise< { success: boolean; error?: string }> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const auth = dbHost.canUserDelete(effectiveUser, 'TravelProtectionPlan', id);
      if (!auth.allowed) {
        return { success: false, error: `Unauthorized delete attempt: ${auth.reason}` };
      }
    }

    const plans = dbHost.getTravelProtectionPlans();
    const target = plans.find(p => p.id === id);
    if (!target) {
      return { success: false, error: 'Travel protection plan not found.' };
    }

    dbHost.setItem('travel_protection_plans', plans.filter(p => p.id !== id));

    const deleted = await dbHost.deleteFirestoreDocAsync('travel_protection_plans', id, {
      serviceName: target.serviceName,
      provider: target.provider
    });

    dbHost.logAudit(
      effectiveUser || null,
      'PRODUCT_DELETED',
      'TravelProtectionPlan',
      id,
      `Deleted travel protection plan: ${target.serviceName}`
    );

    return { success: deleted };
  }

export async function exec_saveVipGroundServiceAsync(dbHost: any, service: VipGroundService, user?: User | null): Promise<VipGroundService> {
    const serviceId = service.id || `VIP-${Date.now()}`;
    dbHost.unmarkEntityDeleted('vip_ground_services', serviceId);
    dbHost.unmarkEntityDeleted('VipGroundService', serviceId);
    const services = dbHost.getVipGroundServices();
    const index = services.findIndex(s => s.id === serviceId);
    const now = new Date().toISOString();
    let saved: VipGroundService;
    if (index >= 0) {
      saved = { ...service, id: serviceId, updatedAt: now };
      services[index] = saved;
      dbHost.logAudit(user || null, 'PRODUCT_UPDATED', 'Product', serviceId, `Updated VIP ground service: ${service.name}`);
    } else {
      saved = { ...service, id: serviceId, updatedAt: now };
      services.unshift(saved);
      dbHost.logAudit(user || null, 'PRODUCT_CREATED', 'Product', saved.id, `Created VIP ground service: ${service.name}`);
    }
    await dbHost.syncFirestoreDocAsync('vip_ground_services', saved.id, saved);
    dbHost.setItem('vip_ground_services', services);
    return saved;
  }

export async function exec_deleteVipGroundServiceAsync(dbHost: any, id: string, user?: User | null): Promise< { success: boolean; error?: string }> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const auth = dbHost.canUserDelete(effectiveUser, 'VipGroundService', id);
      if (!auth.allowed) {
        return { success: false, error: `Unauthorized delete attempt: ${auth.reason}` };
      }
    }

    const services = dbHost.getVipGroundServices();
    const target = services.find(s => s.id === id);
    if (!target) {
      return { success: false, error: 'VIP ground service not found.' };
    }

    dbHost.setItem('vip_ground_services', services.filter(s => s.id !== id));

    const deleted = await dbHost.deleteFirestoreDocAsync('vip_ground_services', id, {
      name: target.name,
      supplierName: target.supplierName
    });

    dbHost.logAudit(
      effectiveUser || null,
      'PRODUCT_DELETED',
      'VipGroundService',
      id,
      `Deleted VIP ground service: ${target.name}`
    );

    return { success: deleted };
  }

export async function exec_saveConnectivityPlanAsync(dbHost: any, plan: ConnectivityPlan, user?: User | null): Promise<ConnectivityPlan> {
    const planId = plan.id || `ESIM-${Date.now()}`;
    dbHost.unmarkEntityDeleted('connectivity_plans', planId);
    dbHost.unmarkEntityDeleted('ConnectivityPlan', planId);
    const plans = dbHost.getConnectivityPlans();
    const index = plans.findIndex(c => c.id === planId);
    const now = new Date().toISOString();
    let saved: ConnectivityPlan;
    if (index >= 0) {
      saved = { ...plan, id: planId, updatedAt: now };
      plans[index] = saved;
      dbHost.logAudit(user || null, 'PRODUCT_UPDATED', 'Product', planId, `Updated 5G connectivity: ${plan.name}`);
    } else {
      saved = { ...plan, id: planId, updatedAt: now };
      plans.unshift(saved);
      dbHost.logAudit(user || null, 'PRODUCT_CREATED', 'Product', saved.id, `Created 5G connectivity: ${plan.name}`);
    }
    await dbHost.syncFirestoreDocAsync('connectivity_plans', saved.id, saved);
    dbHost.setItem('connectivity_plans', plans);
    return saved;
  }

export async function exec_deleteConnectivityPlanAsync(dbHost: any, id: string, user?: User | null): Promise< { success: boolean; error?: string }> {
    const effectiveUser = user || dbHost.getCurrentUser();
    if (effectiveUser) {
      const auth = dbHost.canUserDelete(effectiveUser, 'ConnectivityPlan', id);
      if (!auth.allowed) {
        return { success: false, error: `Unauthorized delete attempt: ${auth.reason}` };
      }
    }

    const plans = dbHost.getConnectivityPlans();
    const target = plans.find(c => c.id === id);
    if (!target) {
      return { success: false, error: '5G connectivity plan not found.' };
    }

    dbHost.setItem('connectivity_plans', plans.filter(c => c.id !== id));

    const deleted = await dbHost.deleteFirestoreDocAsync('connectivity_plans', id, {
      name: target.name,
      coverageZone: target.coverageZone
    });

    dbHost.logAudit(
      effectiveUser || null,
      'PRODUCT_DELETED',
      'ConnectivityPlan',
      id,
      `Deleted 5G connectivity plan: ${target.name}`
    );

    return { success: deleted };
  }

export async function exec_saveCalendarTaskAsync(dbHost: any, task: CalendarTask, user?: User | null): Promise<CalendarTask> {
    if (!task || !task.id) {
      throw new Error('Valid task ID is required for persistence');
    }

    const tasks = dbHost.getCalendarTasks();
    const index = tasks.findIndex(t => t.id === task.id || (t.taskId && t.taskId === task.id));
    const now = new Date().toISOString();
    let saved: CalendarTask;

    if (index >= 0) {
      saved = { ...task, updatedAt: now };
    } else {
      saved = {
        ...task,
        id: task.id || `task-${Date.now()}`,
        createdAt: task.createdAt || now,
        updatedAt: now
      };
    }

    // Update local list and notify subscribers immediately
    if (index >= 0) {
      tasks[index] = saved;
      dbHost.logAudit(user || null, 'SETTINGS_UPDATED', 'CalendarTask', saved.id, `Updated task: ${saved.title} (Status: ${saved.status})`);
    } else {
      tasks.unshift(saved);
      dbHost.logAudit(user || null, 'SETTINGS_UPDATED', 'CalendarTask', saved.id, `Created task: ${saved.title} (Assigned: ${saved.assignedToEmail})`);
    }
    dbHost.setItem('calendar_tasks', tasks);

    // Remote persistence to Firestore
    try {
      const cleanData = cleanForFirestore(saved);
      await setDoc(doc(firestoreDb, 'calendar_tasks', saved.id), cleanData, { merge: true });
    } catch (firestoreErr: any) {
      console.warn(`[DB] Firestore saveCalendarTaskAsync remote sync note for ${saved.id}:`, firestoreErr);
      // Fallback: sync via background queue
      dbHost.syncFirestoreDoc('calendar_tasks', saved.id, saved);
    }

    // Live Admin Activity Stream notification
    try {
      const isPending = saved.status === 'PENDING';
      const isUrgent = saved.priority === 'URGENT';
      dbHost.recordAdminActivity({
        category: 'OPERATIONS',
        activityType: saved.status === 'COMPLETED' ? 'OPERATIONS_JOB_UPDATED' : 'OPERATIONS_JOB_CREATED',
        actorName: user?.name || saved.completedBy || 'Operations Dispatch',
        actorType: user?.role === 'ADMIN' ? 'ADMIN' : user?.role === 'TEAM_MEMBER' ? 'TEAM_MEMBER' : 'SYSTEM',
        severity: isUrgent ? 'CRITICAL' : saved.priority === 'HIGH' ? 'WARNING' : 'INFO',
        actionRequired: isPending,
        actionLabel: 'View Task',
        summary: `Operational Task: ${saved.title} (${saved.status})`,
        details: {
          taskTitle: saved.title,
          status: saved.status,
          priority: saved.priority,
          dueDate: saved.dueAt,
          actionNeeded: isPending ? 'Ensure SLA fulfillment for operations dispatch' : undefined
        },
        targetSection: 'NOTIFICATIONS_MANAGEMENT',
        targetSubTab: 'TASKS',
        recordId: saved.id,
        entityId: saved.id,
        entityType: 'CalendarTask'
      });
    } catch {
      // Non-blocking
    }

    return saved;
  }
