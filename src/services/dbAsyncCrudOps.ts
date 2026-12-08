import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  where,
  limit
} from 'firebase/firestore';
import { auth, db as firestoreDb } from './firebase';
import { canonicalImageService } from './imageService';
import { pricingCache } from './pricingCache';
import { performanceMonitor } from './performanceMonitor';
import { withBoundedTimeout } from './quotationOperationsService';
import { canUserViewInternalCostBreakdown } from './permissionEngine';
import { MasterDataService } from './masterDataService';
import { fetchWithTimeout } from '../utils/networkTimeout';
import { cleanForFirestore } from './db';
import { secureDeleteRecordInDb, secureArchiveRecordInDb } from './dbRecordLifecycleOps';
import { resolveAuthoritativeCategory, syncConfigurationIdentityFields } from './configuratorCore';
import type {
  Product,
  User,
  Booking,
  Quotation,
  BookingPricingSnapshot,
  BookingManualDiscountAdjustment,
  BookingInvoice,
  QuoteVersionRecord,
  QuotationVersionSectionId,
  QuotationVersionSectionDocument,
  B2BPackage,
  PackageItemRef,
  TravelLead,
  CMSDeletableEntityType,
  SecureDeleteResult,
  MasterRegion,
  Destination,
  DestinationRegionItem,
  BlogArticle,
  Hotel,
  CityHub
} from '../types';
import type { JapanRailCommercialProduct } from '../types/rail';

export async function executeSaveProductAsync(
  dbHost: any,
  product: Product,
  user: User | null,
  fallbackAuthUser: User | null
): Promise<Product> {
  const { savedProd, products, existingIndex, prev, primaryImageDto } = dbHost.prepareProductForSave(product, user);

  dbHost.unmarkEntityDeleted('products', savedProd.id);
  dbHost.unmarkEntityDeleted('Product', savedProd.id);

  const effectiveEmail =
    auth.currentUser?.email ||
    fallbackAuthUser?.email ||
    (savedProd as any)?.updatedByEmail ||
    'business@theunbound.in';
  const effectiveUid =
    auth.currentUser?.uid ||
    fallbackAuthUser?.id ||
    (savedProd as any)?.updatedBy ||
    'usr-admin-business';
  const enrichedData = {
    ...savedProd,
    updatedByRole: 'ADMIN',
    updatedByEmail: effectiveEmail,
    updatedBy: effectiveUid,
    isDeleted: false
  };
  const cleanData = cleanForFirestore(enrichedData);
  const docRef = doc(firestoreDb, 'products', savedProd.id);

  // 1. Wait for Firestore write to succeed (throws on failure)
  await setDoc(docRef, cleanData, { merge: true });

  // 2. Read back from Firestore to reliably verify the persisted value
  const snap = await getDoc(docRef);
  if (!snap.exists()) {
    throw new Error(`Firestore read-back verification failed: Document products/${savedProd.id} was not found after write.`);
  }
  const persistedRaw = snap.data() as Product;
  const persistedImages = canonicalImageService.extractPersistedProductImages(persistedRaw);
  const expectedPrimaryCheck = canonicalImageService.validateImage(savedProd.heroImage);
  const actualPrimaryCheck = canonicalImageService.validateImage(persistedImages[0]);
  const expectedPrimary = expectedPrimaryCheck.isValid ? expectedPrimaryCheck.cleanUrl : (savedProd.heroImage || null);
  const actualPrimary = actualPrimaryCheck.isValid ? actualPrimaryCheck.cleanUrl : (persistedImages[0] || null);

  if (expectedPrimary !== actualPrimary) {
    throw new Error(
      `Firestore read-back image mismatch for ${savedProd.sku || savedProd.id}: expected "${expectedPrimary}", read back "${actualPrimary}".`
    );
  }

  const verifiedProd: Product = {
    ...savedProd,
    ...persistedRaw,
    id: savedProd.id,
    images: persistedImages,
    heroImage: actualPrimary,
    imageUrl: actualPrimary,
    primaryImageId: actualPrimary ? savedProd.primaryImageId : null,
    primaryImage: actualPrimary ? savedProd.primaryImage : null
  };

  // Synchronize dual Japan Rail Commercial Products collection if Rail product
  const isRail =
    savedProd.id === 'RAIL-JP-ORD-RESERVED' ||
    savedProd.id === 'RAIL-JP-GREEN-RESERVED' ||
    savedProd.category === 'Rail' ||
    savedProd.category === 'Rail / Shinkansen';
  if (isRail) {
    const railCode =
      savedProd.id === 'RAIL-JP-GREEN-RESERVED' || (savedProd.sku && savedProd.sku.includes('GRN'))
        ? 'GREEN_RESERVED'
        : 'ORDINARY_RESERVED';
    const railDocRef = doc(firestoreDb, 'japan_rail_commercial_products', savedProd.id);
    const existingRailSnap = await getDoc(railDocRef);
    const existingRailData = existingRailSnap.exists() ? existingRailSnap.data() : {};

    const existingRailPricing =
      existingRailData.pricingConfiguration && typeof existingRailData.pricingConfiguration === 'object'
        ? existingRailData.pricingConfiguration
        : {};
    const railMarginType = savedProd.marginType === 'FIXED' ? 'FIXED' : 'PERCENTAGE';
    const railMarginValue =
      railMarginType === 'FIXED'
        ? Number(savedProd.marginFixed ?? 0)
        : Number(savedProd.b2bAgentMarkupPercent ?? savedProd.defaultMarkupPercent ?? existingRailPricing.marginValue ?? 12);

    const railCommercialDoc = {
      ...existingRailData,
      id: savedProd.id,
      productCode: railCode,
      productName: savedProd.name,
      category: 'RAIL',
      destinationId: savedProd.destinationId || 'dest-japan',
      ...(Array.isArray(savedProd.destinationIds) ? { destinationIds: savedProd.destinationIds } : {}),
      destinationName: savedProd.destinationName || 'Japan',
      ...(savedProd.regionId ? { regionId: savedProd.regionId } : {}),
      ...(savedProd.regionName ? { regionName: savedProd.regionName } : {}),
      ...(Array.isArray(savedProd.regionIds) ? { regionIds: savedProd.regionIds } : {}),
      ...(Array.isArray(savedProd.regionNames) ? { regionNames: savedProd.regionNames } : {}),
      ...(savedProd.hubId ? { hubId: savedProd.hubId } : {}),
      ...(Array.isArray(savedProd.hubIds) ? { hubIds: savedProd.hubIds } : {}),
      ...(Array.isArray(savedProd.hubNames) ? { hubNames: savedProd.hubNames } : {}),
      productType: railCode,
      imageUrl: actualPrimary || '',
      heroImage: actualPrimary || '',
      images: persistedImages,
      nativeCurrency: savedProd.nativeCurrency || savedProd.currency || 'JPY',
      pricingConfiguration: {
        ...existingRailPricing,
        marginType: railMarginType,
        marginValue: railMarginValue
      },
      status: savedProd.status,
      updatedAt: new Date().toISOString(),
      updatedBy: user?.name || user?.email || effectiveUid || 'Admin',
      updatedByRole: 'ADMIN',
      updatedByEmail: effectiveEmail,
      isDeleted: false,
      schemaVersion: 1
    };

    await setDoc(railDocRef, cleanForFirestore(railCommercialDoc), { merge: true });

    // Verify read-back from japan_rail_commercial_products
    const railReadSnap = await getDoc(railDocRef);
    if (!railReadSnap.exists()) {
      throw new Error(`Firestore read-back verification failed: Document japan_rail_commercial_products/${savedProd.id} not found.`);
    }
    const readBackRailData = railReadSnap.data();
    const readBackRailImg = readBackRailData.imageUrl || (Array.isArray(readBackRailData.images) ? readBackRailData.images[0] : '');
    if (expectedPrimary && readBackRailImg !== expectedPrimary) {
      throw new Error(
        `Firestore read-back image mismatch for japan_rail_commercial_products/${savedProd.id}: expected "${expectedPrimary}", read back "${readBackRailImg}".`
      );
    }

    // Update local storage for japan_rail_commercial_products
    const railList: JapanRailCommercialProduct[] = dbHost.getJapanRailCommercialProducts();
    const rIdx = railList.findIndex(p => p.id === savedProd.id || p.productCode === railCode);
    if (rIdx >= 0) {
      railList[rIdx] = { ...railList[rIdx], ...railCommercialDoc } as JapanRailCommercialProduct;
    } else {
      railList.push(railCommercialDoc as unknown as JapanRailCommercialProduct);
    }
    dbHost.setItem('japan_rail_commercial_products', railList, false);
    if (actualPrimary) {
      canonicalImageService.syncImage('RAIL', savedProd.id, actualPrimary, 'PRIMARY', savedProd.name);
    }
  }

  // 3. Sync image_metadata non-blockingly
  if (primaryImageDto && primaryImageDto.imageId && primaryImageDto.url) {
    const metaPayload = {
      imageId: primaryImageDto.imageId,
      entityType: 'PRODUCT',
      entityId: verifiedProd.id,
      role: 'PRIMARY',
      sourceUrl: primaryImageDto.url,
      storageUrl: primaryImageDto.url,
      altText: primaryImageDto.altText || verifiedProd.name,
      status: 'SYNCED',
      version: primaryImageDto.version,
      updatedAt: new Date().toISOString(),
      updatedByRole: 'ADMIN',
      updatedByEmail: effectiveEmail,
      updatedBy: effectiveUid
    };
    dbHost.syncFirestoreDoc('image_metadata', primaryImageDto.imageId, metaPayload);
    if (verifiedProd.sku && verifiedProd.sku !== verifiedProd.id) {
      const skuImageId = canonicalImageService.computeImageId('PRODUCT', verifiedProd.sku, 'PRIMARY');
      dbHost.syncFirestoreDoc('image_metadata', skuImageId, { ...metaPayload, imageId: skuImageId, entityId: verifiedProd.sku });
    }
  }

  // 4. Update local application state and notify listeners
  if (existingIndex >= 0) {
    products[existingIndex] = verifiedProd;
    dbHost.logAudit(
      user,
      'PRODUCT_UPDATED',
      'Product',
      verifiedProd.id,
      `Updated product: ${verifiedProd.name} (SKU: ${verifiedProd.sku})`,
      prev ? JSON.stringify({ name: prev.name, price: prev.adultNetPrice, heroImage: prev.heroImage }) : undefined,
      JSON.stringify({ name: verifiedProd.name, price: verifiedProd.adultNetPrice, heroImage: verifiedProd.heroImage })
    );
  } else {
    products.unshift(verifiedProd);
    dbHost.logAudit(
      user,
      'PRODUCT_CREATED',
      'Product',
      verifiedProd.id,
      `Created new product: ${verifiedProd.name} (SKU: ${verifiedProd.sku})`
    );
  }

  canonicalImageService.extractAllImagesFromRecord(verifiedProd, 'PRODUCT', verifiedProd.id);
  canonicalImageService.notify();
  dbHost.setItem('products', products);
  dbHost.productLookupCache = null;
  dbHost.syncAuthoritativeMarginCacheFromProduct(verifiedProd, prev, user, 'PRODUCT_MANAGEMENT', true);
  pricingCache.clearAll();
  return verifiedProd;
}

export async function executeDuplicateProductAsync(
  dbHost: any,
  productId: string,
  user: User | null
): Promise<Product> {
  const product: Product | undefined = dbHost.getProductById(productId);
  if (!product) {
    throw new Error(`Product not found with ID: ${productId}`);
  }

  const newId = `prod-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const cleanImages = canonicalImageService.extractPersistedProductImages(product);
  const primaryUrl = cleanImages[0] || null;
  const nowIso = new Date().toISOString();

  // Generate unique SKU
  let candidateSku = `${product.sku || 'UB-PROD'}-COPY`;
  const existingSkus = new Set((dbHost.getProducts() as Product[]).map(p => (p.sku || '').toUpperCase().trim()));
  let counter = 1;
  while (existingSkus.has(candidateSku.toUpperCase())) {
    counter++;
    candidateSku = `${product.sku || 'UB-PROD'}-COPY-${counter}`;
  }

  const newName = `${product.name} (Copy)`;
  const newTitle = newName;
  const baseSlug = (product.name || 'product')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  const newSlug = `${baseSlug || 'product'}-copy-${Date.now().toString().slice(-4)}`;

  const clonedRestaurantConfig = product.restaurantConfig
    ? JSON.parse(JSON.stringify(product.restaurantConfig))
    : undefined;
  if (clonedRestaurantConfig && typeof clonedRestaurantConfig === 'object' && 'restaurantName' in clonedRestaurantConfig) {
    clonedRestaurantConfig.restaurantName = newName;
  }

  const authoritativeCat = resolveAuthoritativeCategory(product);
  const clonedConfig = product.configuration
    ? (() => {
        const rawCfg = JSON.parse(JSON.stringify(product.configuration));
        return {
          ...rawCfg,
          configuration_id: `cfg-dup-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          product_id: newId,
          configuration_version: 1,
          created_at: nowIso,
          updated_at: nowIso,
          configuration_data: syncConfigurationIdentityFields(
            authoritativeCat,
            { ...product, id: newId, name: newName },
            rawCfg.configuration_data || {}
          )
        };
      })()
    : undefined;

  const duplicated: Product = {
    ...product,
    id: newId,
    product_id: newId,
    sku: candidateSku,
    name: newName,
    title: newTitle,
    slug: newSlug,
    duplicatedFromProductId: product.id,
    ...((product as any).restaurantName !== undefined ? { restaurantName: newName } : {}),
    operatingDays: Array.isArray(product.operatingDays) ? [...product.operatingDays] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    images: cleanImages.length > 0 ? [...cleanImages] : [],
    inclusions: Array.isArray(product.inclusions) ? [...product.inclusions] : [],
    exclusions: Array.isArray(product.exclusions) ? [...product.exclusions] : [],
    importantInformation: Array.isArray(product.importantInformation) ? [...product.importantInformation] : [],
    surcharges: Array.isArray(product.surcharges) ? JSON.parse(JSON.stringify(product.surcharges)) : [],
    validity: product.validity ? { ...product.validity } : undefined,
    vehicleConfig: product.vehicleConfig ? JSON.parse(JSON.stringify(product.vehicleConfig)) : undefined,
    tieredPricing: Array.isArray(product.tieredPricing) ? JSON.parse(JSON.stringify(product.tieredPricing)) : [],
    capacityTiers: Array.isArray(product.capacityTiers) ? JSON.parse(JSON.stringify(product.capacityTiers)) : undefined,
    restaurantConfig: clonedRestaurantConfig,
    ticketConfig: product.ticketConfig ? JSON.parse(JSON.stringify(product.ticketConfig)) : undefined,
    guideConfig: product.guideConfig ? JSON.parse(JSON.stringify(product.guideConfig)) : undefined,
    ferryConfig: product.ferryConfig ? JSON.parse(JSON.stringify(product.ferryConfig)) : undefined,
    upsells: Array.isArray(product.upsells) ? JSON.parse(JSON.stringify(product.upsells)) : undefined,
    optionalUpgradeProductIds: Array.isArray(product.optionalUpgradeProductIds) ? [...product.optionalUpgradeProductIds] : [],
    destinationIds: Array.isArray(product.destinationIds) ? [...product.destinationIds] : (product.destinationId ? [product.destinationId] : []),
    regionIds: Array.isArray(product.regionIds) ? [...product.regionIds] : (product.regionId ? [product.regionId] : []),
    regionNames: Array.isArray(product.regionNames) ? [...product.regionNames] : (product.regionName ? [product.regionName] : []),
    hubIds: Array.isArray(product.hubIds) ? [...product.hubIds] : (product.hubId ? [product.hubId] : []),
    hubNames: Array.isArray(product.hubNames) ? [...product.hubNames] : (product.city ? [product.city] : []),
    configuration: clonedConfig,
    heroImage: primaryUrl,
    imageUrl: primaryUrl,
    primaryImageId: primaryUrl ? canonicalImageService.computeImageId('PRODUCT', newId, 'PRIMARY') : null,
    primaryImage: primaryUrl
      ? {
          imageId: canonicalImageService.computeImageId('PRODUCT', newId, 'PRIMARY'),
          url: primaryUrl,
          version: nowIso,
          altText: newName,
          lastSyncedAt: nowIso
        }
      : null,
    status: 'DRAFT',
    updatedAt: nowIso,
    lastUpdated: nowIso.split('T')[0],
    createdBy: user?.name || user?.email || 'Admin CMS',
    updatedBy: user?.name || user?.email || 'Admin CMS',
    isDeleted: false
  } as Product;

  delete (duplicated as any).docId;
  delete (duplicated as any)._id;

  return dbHost.saveProductAsync(duplicated, user);
}

export async function executeDeleteProductAsync(
  dbHost: any,
  productId: string,
  user: User | null
): Promise<{ success: boolean; error?: string }> {
  if (user) {
    const authResult = dbHost.canUserWriteCMS(user, 'OPERATIONS', 'Product');
    if (!authResult.allowed) {
      return { success: false, error: `Unauthorized delete attempt: ${authResult.reason}` };
    }
  }

  const products: Product[] = dbHost.getProducts();
  const target = products.find(p => p.id === productId);
  if (!target) {
    return { success: false, error: 'Product not found.' };
  }

  // Check package references
  const packages: B2BPackage[] = dbHost.getPackages();
  const referencingPackages = packages.filter(pkg => pkg.productIds && pkg.productIds.includes(productId));
  if (referencingPackages.length > 0) {
    return {
      success: false,
      error: `Cannot delete product "${target.name}". It is referenced by ${referencingPackages.length} package(s): ${referencingPackages.map(p => p.title).slice(0, 3).join(', ')}`
    };
  }

  // Check package line items
  const pkgItems: PackageItemRef[] = dbHost.getPackageItems();
  const referencingItems = pkgItems.filter(pi => pi.itemId === productId && pi.itemType === 'product');
  if (referencingItems.length > 0) {
    return {
      success: false,
      error: `Cannot delete product "${target.name}". It is allocated in ${referencingItems.length} package line item(s).`
    };
  }

  dbHost.setItem('products', products.filter(p => p.id !== productId));

  const deleted = await dbHost.deleteFirestoreDocAsync('products', productId, {
    productName: target.name,
    sku: target.sku,
    destinationId: target.destinationId
  });

  dbHost.logAudit(
    user,
    'PRODUCT_ARCHIVED',
    'Product',
    productId,
    `Deleted product: ${target.name} (SKU: ${target.sku})`
  );

  return { success: deleted };
}

export async function executeConvertQuotationToBookingAsync(
  dbHost: any,
  quoteOrId: string | Quotation,
  user: User | null,
  specialNotes?: string
): Promise<Booking | null> {
  const quote: Quotation | undefined =
    typeof quoteOrId === 'string' ? dbHost.getQuoteByIdAuthorized(quoteOrId, user) : quoteOrId;
  if (!quote) return null;

  const hasFirebaseSession = typeof window !== 'undefined' && Boolean(auth.currentUser);
  const bookings: Booking[] = dbHost.getAllBookings();
  const localExisting = bookings.find(b => b.quoteId === quote.id);
  if (localExisting) {
    return user?.role === 'B2B_AGENT' || user?.role === 'BUYER'
      ? dbHost.sanitizeBookingForExternalUser(localExisting)
      : localExisting;
  }

  if (hasFirebaseSession && auth.currentUser) {
    try {
      const allowInternal = canUserViewInternalCostBreakdown(user);
      const dupQuery = allowInternal
        ? query(collection(firestoreDb, 'bookings'), where('quoteId', '==', quote.id), limit(1))
        : query(
            collection(firestoreDb, 'bookings'),
            where('quoteId', '==', quote.id),
            where('submittedByUserId', '==', auth.currentUser.uid),
            limit(1)
          );
      const remoteSnap = await withBoundedTimeout(
        getDocs(dupQuery),
        10000,
        'Check Existing Booking',
        'FIRESTORE_READ_TIMEOUT'
      );
      if (!remoteSnap.empty) {
        const existingRemote = remoteSnap.docs[0].data() as Booking;
        const merged = [existingRemote, ...bookings.filter(b => b.id !== existingRemote.id)];
        dbHost.setItem('bookings', merged);
        return user?.role === 'B2B_AGENT' || user?.role === 'BUYER'
          ? dbHost.sanitizeBookingForExternalUser(existingRemote)
          : existingRemote;
      }
    } catch (lookupErr: any) {
      console.debug('[DB] Remote booking duplicate precheck note:', lookupErr?.message || lookupErr);
    }
  }

  const prevBookingsSnapshot = [...bookings];
  const prevQuotesSnapshot = [...dbHost.getAllSavedQuotes()];
  const converted: Booking | null = dbHost.convertQuotationToBooking(quote, user, specialNotes);
  if (!converted) return null;

  const latestFullBooking: Booking =
    (dbHost.getAllBookings() as Booking[]).find(b => b.id === converted.id) || converted;
  const allowInternal = canUserViewInternalCostBreakdown(user);
  const firestoreBookingPayload: any = allowInternal
    ? { ...latestFullBooking }
    : dbHost.sanitizeBookingForExternalUser(latestFullBooking);
  if (!allowInternal) {
    delete firestoreBookingPayload.totalSupplierCost;
    delete firestoreBookingPayload.isInternalManualBooking;
    if (hasFirebaseSession && auth.currentUser?.uid) {
      firestoreBookingPayload.submittedByUserId = auth.currentUser.uid;
      if (
        !firestoreBookingPayload.submittingAgentId &&
        !firestoreBookingPayload.agentId &&
        !firestoreBookingPayload.userId
      ) {
        firestoreBookingPayload.submittingAgentId = auth.currentUser.uid;
      }
    }
  }

  const bookingSynced = await dbHost.syncFirestoreDocAsync('bookings', latestFullBooking.id, firestoreBookingPayload);
  if (hasFirebaseSession && !bookingSynced) {
    dbHost.setItem('bookings', prevBookingsSnapshot);
    dbHost.setItem('saved_quotes', prevQuotesSnapshot);
    throw new Error('Failed to persist confirmed booking to Firestore within timeout. Please retry.');
  }

  const updatedMasterQuote: Quotation | undefined = (dbHost.getAllSavedQuotes() as Quotation[]).find(
    q => q.id === quote.id
  );
  if (updatedMasterQuote) {
    const quoteSynced = await dbHost.syncFirestoreDocAsync(
      'quotations',
      quote.id,
      dbHost.stripInternalCommercialKeysForFirestore(updatedMasterQuote, user)
    );
    if (hasFirebaseSession && !quoteSynced) {
      console.warn(`[DB] Booking ${latestFullBooking.id} persisted, but quotation status sync to Firestore timed out.`);
    }
  }

  const leadId = quote.leadId || quote.linkedLeadId;
  if (leadId) {
    const updatedLead: TravelLead | undefined = (dbHost.getLeads() as TravelLead[]).find(
      l => l.id === leadId || l.leadNumber === leadId
    );
    if (updatedLead) {
      dbHost.syncFirestoreDocAsync('leads', updatedLead.id, updatedLead).catch(() => undefined);
    }
  }

  return converted;
}

export async function executeCommitBookingManualDiscountSnapshotAsync(
  dbHost: any,
  updatedBooking: Booking,
  newSnapshot: BookingPricingSnapshot,
  adjustment: BookingManualDiscountAdjustment,
  actor: User | null,
  syncToFirestore: boolean = true,
  initialSnapshotToPersist?: BookingPricingSnapshot
): Promise<{
  booking: Booking;
  adjustment: BookingManualDiscountAdjustment;
  revisedInvoice?: BookingInvoice;
  supersededInvoices: BookingInvoice[];
  firestorePersisted: boolean;
  error?: string;
}> {
  const { finalBooking, enrichedAdjustment, supersededInvoices, revisedInvoice } =
    dbHost.prepareInvoiceSynchronizationForDiscount(
      updatedBooking,
      newSnapshot,
      adjustment,
      actor
    );

  if (syncToFirestore && auth.currentUser) {
    try {
      if (initialSnapshotToPersist) {
        const okInit = await dbHost.syncFirestoreDocAsync(
          'booking_pricing_snapshots',
          initialSnapshotToPersist.snapshotId,
          initialSnapshotToPersist
        );
        if (!okInit) {
          return {
            booking: finalBooking,
            adjustment: enrichedAdjustment,
            revisedInvoice,
            supersededInvoices,
            firestorePersisted: false,
            error: 'Failed to persist baseline pricing snapshot to Firestore.'
          };
        }
      }
      const okAdj = await dbHost.syncFirestoreDocAsync(
        'booking_manual_discounts',
        enrichedAdjustment.adjustmentId,
        enrichedAdjustment
      );
      const okSnap = await dbHost.syncFirestoreDocAsync(
        'booking_pricing_snapshots',
        newSnapshot.snapshotId,
        newSnapshot
      );
      for (const sup of supersededInvoices) {
        await dbHost.syncFirestoreDocAsync('invoices', sup.id, sup);
      }
      if (revisedInvoice) {
        await dbHost.syncFirestoreDocAsync('invoices', revisedInvoice.id, revisedInvoice);
      }
      const okBooking = await dbHost.syncFirestoreDocAsync(
        'bookings',
        finalBooking.id,
        finalBooking
      );
      if (!okAdj || !okSnap || !okBooking) {
        return {
          booking: finalBooking,
          adjustment: enrichedAdjustment,
          revisedInvoice,
          supersededInvoices,
          firestorePersisted: false,
          error: 'Failed to persist manual discount snapshot and booking update to Firestore.'
        };
      }
    } catch (err: any) {
      return {
        booking: finalBooking,
        adjustment: enrichedAdjustment,
        revisedInvoice,
        supersededInvoices,
        firestorePersisted: false,
        error: err?.message || 'Firestore persistence failed while committing manual discount.'
      };
    }
  }

  const saved = dbHost.commitBookingManualDiscountSnapshot(
    finalBooking,
    newSnapshot,
    enrichedAdjustment,
    actor,
    false,
    initialSnapshotToPersist,
    { supersededInvoices, revisedInvoice }
  );
  return {
    booking: saved,
    adjustment: enrichedAdjustment,
    revisedInvoice,
    supersededInvoices,
    firestorePersisted: Boolean(syncToFirestore && auth.currentUser)
  };
}

export async function executeCleanupFailedOrPreparingVersionDocAsync(
  quoteId: string,
  versionId: string
): Promise<void> {
  if (!quoteId || !versionId) return;
  if (typeof window === 'undefined' || !auth.currentUser) return;
  try {
    const secSnap = await getDocs(collection(firestoreDb, 'quotations', quoteId, 'versions', versionId, 'sections'));
    for (const sDoc of secSnap.docs) {
      await deleteDoc(sDoc.ref).catch(() => undefined);
    }
    await deleteDoc(doc(firestoreDb, 'quotations', quoteId, 'versions', versionId)).catch(() => undefined);
  } catch (err) {
    console.debug(`[DB] cleanupFailedOrPreparingVersionDocAsync note (${versionId}):`, err);
  }
}

export async function executeHydrateMasterQuotationFromVersionAsync(
  dbHost: any,
  quoteId: string,
  versionIdOrNumber: string | number,
  user: User | null = null
): Promise<Quotation | null> {
  if (!quoteId || !versionIdOrNumber) return null;
  const cacheKey = `${quoteId}:${versionIdOrNumber}`;
  const inFlight = dbHost.pendingMasterHydrations.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async (): Promise<Quotation | null> => {
    try {
      const verNum =
        typeof versionIdOrNumber === 'number'
          ? versionIdOrNumber
          : Number(String(versionIdOrNumber).split('__v').pop() || 0) || 1;
      const loadedVer = await dbHost.loadQuotationVersionFullAsync(quoteId, verNum, user);
      if (!loadedVer) return null;
      const existingQuotes: Quotation[] = dbHost.getAllSavedQuotes();
      const idx = existingQuotes.findIndex(q => q.id === quoteId);
      if (idx < 0) return null;
      const hydrated = dbHost.applyVersionFieldsToMasterQuotation(existingQuotes[idx], loadedVer);
      existingQuotes[idx] = hydrated;
      dbHost.setItem('saved_quotes', existingQuotes, false);
      return dbHost.getQuoteByIdAuthorized(quoteId, user);
    } finally {
      dbHost.pendingMasterHydrations.delete(cacheKey);
    }
  })();

  dbHost.pendingMasterHydrations.set(cacheKey, task);
  return task;
}

export async function executeLoadQuotationVersionSectionsAsync(
  dbHost: any,
  quoteId: string,
  versionNumberOrId: number | string,
  logicalSections: QuotationVersionSectionId[],
  user: User | null = null
): Promise<QuotationVersionSectionDocument[]> {
  const verNum =
    typeof versionNumberOrId === 'number'
      ? versionNumberOrId
      : Number(String(versionNumberOrId).split('__v').pop() || 0);
  const versionId =
    typeof versionNumberOrId === 'string' && versionNumberOrId.includes('__v')
      ? versionNumberOrId
      : `${quoteId}__v${verNum}`;

  let sectionDocs: QuotationVersionSectionDocument[] = dbHost.memorySplitVersionSections.get(versionId) || [];
  if (sectionDocs.length === 0 && typeof window !== 'undefined' && auth.currentUser) {
    const snap = await getDocs(
      collection(firestoreDb, 'quotations', quoteId, 'versions', versionId, 'sections')
    );
    performanceMonitor.recordFirestoreRead(snap.size || 1);
    sectionDocs = snap.docs.map(d => d.data() as QuotationVersionSectionDocument);
    dbHost.memorySplitVersionSections.set(versionId, sectionDocs);
  }

  const filtered = sectionDocs.filter(s => logicalSections.includes(s.logicalSection));
  return user === null || canUserViewInternalCostBreakdown(user)
    ? filtered
    : (dbHost.stripInternalCommercialKeysForFirestore(filtered, user) as QuotationVersionSectionDocument[]);
}

export async function executeFetchQuotationVersionsFromFirestoreAsync(
  dbHost: any,
  quoteId: string,
  user: User | null = null
): Promise<QuoteVersionRecord[]> {
  if (!quoteId) return [];
  if (typeof window !== 'undefined' && auth.currentUser) {
    try {
      const snap = await getDocs(collection(firestoreDb, 'quotations', quoteId, 'versions'));
      performanceMonitor.recordFirestoreRead(snap.size || 1);
      if (!snap.empty) {
        const prevCached: QuoteVersionRecord[] = dbHost.getItem(`quote_versions_${quoteId}`, []);
        const prevMap = new Map<string, QuoteVersionRecord>();
        prevCached.forEach(p => {
          if (p.id) prevMap.set(p.id, p);
        });

        const remoteList: QuoteVersionRecord[] = [];
        snap.forEach(docSnap => {
          const raw = docSnap.data() as QuoteVersionRecord;
          if ((raw as any).isDeleted === true) return;
          if (raw.manifestStatus === 'FAILED' || raw.manifestStatus === 'PREPARING') return;
          const verId = raw.id || docSnap.id;
          const hydrated = dbHost.hydratedSplitVersionCache.get(verId) || prevMap.get(verId);
          if (hydrated && hydrated.hasHydratedSections && raw.storageFormat === 'SPLIT_SECTIONS_V2') {
            remoteList.push({
              ...raw,
              ...hydrated,
              id: verId,
              quoteId: raw.quoteId || quoteId,
              version: Number(raw.versionNumber || raw.version || 1),
              versionNumber: Number(raw.versionNumber || raw.version || 1)
            });
          } else {
            remoteList.push({
              ...raw,
              id: verId,
              quoteId: raw.quoteId || quoteId,
              version: Number(raw.versionNumber || raw.version || 1),
              versionNumber: Number(raw.versionNumber || raw.version || 1)
            });
          }
        });
        dbHost.setItem(`quote_versions_${quoteId}`, remoteList, false);
      }
    } catch (err) {
      console.debug(`[DB] fetchQuotationVersionsFromFirestoreAsync note (${quoteId}):`, err);
    }
  }
  return dbHost.getQuotationVersions(quoteId, user);
}

export async function executeDeleteRecordAsync(
  dbHost: any,
  entityType: CMSDeletableEntityType,
  recordId: string,
  user: User | null
): Promise<SecureDeleteResult> {
  const res: SecureDeleteResult = secureDeleteRecordInDb(dbHost, entityType, recordId, user);
  if (!res.success) {
    return res;
  }
  try {
    const colMap: Record<string, string> = {
      Product: 'products',
      Hotel: 'hotels',
      Package: 'b2b_packages',
      B2BPackage: 'b2b_packages',
      MasterRegion: 'master_regions',
      Destination: 'destinations',
      CityHub: 'city_hubs',
      CustomPage: 'custom_pages',
      Blog: 'blog_articles',
      BlogArticle: 'blog_articles',
      User: 'users',
      Booking: 'bookings',
      Lead: 'leads',
      TravelLead: 'leads',
      HotelRoom: 'hotel_rooms',
      HotelRate: 'hotel_rates',
      HotelMealPlan: 'hotel_meal_plans',
      ProductRate: 'product_pricing_rates',
      ProductCapacity: 'product_capacities',
      TransferRoute: 'transfer_routes',
      TransferRate: 'transfer_rates',
      Visa: 'visas',
      VisaRate: 'visa_rates',
      TravelProtectionPlan: 'travel_protection_plans',
      VipGroundService: 'vip_ground_services',
      ConnectivityPlan: 'connectivity_plans',
      PackageItem: 'package_items'
    };
    const col = colMap[entityType] || entityType.toLowerCase() + 's';
    await dbHost.deleteFirestoreDocAsync(col, recordId, { entityType });
  } catch (e: any) {
    console.warn(`[DB] deleteRecordAsync note (${entityType}/${recordId}):`, e);
  }
  return res;
}

export async function executeSecureDeleteRecordAsync(
  dbHost: any,
  entityType: CMSDeletableEntityType,
  recordId: string,
  user: User | null,
  options?: { forceHardDelete?: boolean }
): Promise<SecureDeleteResult> {
  const res: SecureDeleteResult = secureDeleteRecordInDb(dbHost, entityType, recordId, user, options);
  if (!res.success) return res;

  let col = '';
  switch (entityType) {
    case 'Product': col = 'products'; break;
    case 'Hotel': col = 'hotels'; break;
    case 'Package': col = 'b2b_packages'; break;
    case 'CityHub': col = 'city_hubs'; break;
    case 'Destination': col = 'destinations'; break;
    case 'MasterRegion': col = 'master_regions'; break;
    case 'DestinationRegion': col = 'regions'; break;
    case 'DestinationFAQ': col = 'faqs'; break;
    case 'Blog': col = 'blog_articles'; break;
    case 'Review': col = 'google_reviews'; break;
    case 'Promotion': col = 'promotions'; break;
    case 'GalleryImage': col = 'gallery_items'; break;
    case 'Visa': case 'VisaRequirement': col = 'visas'; break;
    case 'TravelProtectionPlan': col = 'travel_protection_plans'; break;
    case 'VipGroundService': col = 'vip_ground_services'; break;
    case 'ConnectivityPlan': col = 'connectivity_plans'; break;
    case 'CustomPage': col = 'custom_pages'; break;
    case 'MenuItem': col = 'menu_items'; break;
    case 'Quote': col = 'quotations'; break;
    case 'Lead': col = 'leads'; break;
    case 'RosterResource': col = 'roster_resources'; break;
    case 'CalendarTask': col = 'calendar_tasks'; break;
    default: col = entityType.toLowerCase() + 's'; break;
  }

  if (col && !(entityType === 'Booking' && res.action !== 'DELETED')) {
    await dbHost.deleteFirestoreDocAsync(col, recordId, {
      entityType,
      recordId,
      deletedBy: user?.email || user?.name || 'Admin'
    });
  }

  if (entityType === 'User') {
    try {
      const actor = user || dbHost.getCurrentUser();
      const targetUser = dbHost.getUserById(recordId);
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => null) : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
      await fetchWithTimeout(`/api/admin/users/${encodeURIComponent(recordId)}/delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          actorUid: actor?.id,
          actorEmail: actor?.email,
          actorRole: actor?.role,
          targetEmail: targetUser?.email,
          targetRole: targetUser?.role
        }),
        timeoutMs: 8000,
        operationLabel: 'Admin user delete'
      }).catch(e => console.debug('[DB] Backend delete user notice:', e));
    } catch (err) {
      console.debug('[DB] Backend delete user notice:', err);
    }
  }

  dbHost.notify();
  return res;
}

export async function executeSecureArchiveRecordAsync(
  dbHost: any,
  entityType: CMSDeletableEntityType,
  recordId: string,
  user: User | null
): Promise<SecureDeleteResult> {
  const res: SecureDeleteResult = secureArchiveRecordInDb(dbHost, entityType, recordId, user);
  if (!res.success) return res;

  let col = '';
  switch (entityType) {
    case 'User': col = 'users'; break;
    case 'Product': col = 'products'; break;
    case 'Hotel': col = 'hotels'; break;
    case 'Package': col = 'b2b_packages'; break;
    case 'CityHub': col = 'city_hubs'; break;
    case 'Destination': col = 'destinations'; break;
    case 'MasterRegion': col = 'master_regions'; break;
    case 'DestinationRegion': col = 'regions'; break;
    case 'DestinationFAQ': col = 'faqs'; break;
    case 'Blog': col = 'blog_articles'; break;
    case 'Review': col = 'google_reviews'; break;
    case 'Promotion': col = 'promotions'; break;
    case 'Visa': case 'VisaRequirement': col = 'visas'; break;
    case 'TravelProtectionPlan': col = 'travel_protection_plans'; break;
    case 'VipGroundService': col = 'vip_ground_services'; break;
    case 'ConnectivityPlan': col = 'connectivity_plans'; break;
    case 'CustomPage': col = 'custom_pages'; break;
    default: col = entityType.toLowerCase() + 's'; break;
  }

  if (col) {
    try {
      await setDoc(doc(firestoreDb, col, recordId), {
        status: 'ARCHIVED',
        isArchived: true,
        archivedAt: new Date().toISOString()
      }, { merge: true });
    } catch (e) {
      console.debug('Firestore archive note:', e);
    }
  }

  dbHost.notify();
  return res;
}

const ADMIN_EMAIL_WHITELIST = ['business@theunbound.in', 'admin@theunbound.com', 'marcus@theunbound.in'];

function isExplicitCmsAdmin(user: User | null | undefined): boolean {
  return Boolean(
    user?.role === 'ADMIN' ||
      (user as any)?.role === 'SUPER_ADMIN' ||
      (user?.email && ADMIN_EMAIL_WHITELIST.includes(user.email.toLowerCase()))
  );
}

export async function executeSaveMasterRegionAsync(
  dbHost: any,
  region: MasterRegion,
  user: User | null
): Promise<MasterRegion> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to modify Master Regions.');
  }

  if (!region.name || !region.name.trim()) {
    throw new Error('Master Region name is required.');
  }
  const cleanName = region.name.trim();
  const cleanSlug = (region.slug || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim();
  const cleanCode = (region.code || cleanName.slice(0, 4).toUpperCase()).trim();

  const existing: MasterRegion[] = dbHost.getMasterRegions();
  const duplicate = existing.find(
    r =>
      r.id !== region.id &&
      (r.name.toLowerCase() === cleanName.toLowerCase() ||
        (r.slug && r.slug.toLowerCase() === cleanSlug.toLowerCase()) ||
        (r.code && cleanCode && r.code.toUpperCase() === cleanCode.toUpperCase()))
  );
  if (duplicate) {
    throw new Error(`A Master Region with name "${cleanName}", slug "${cleanSlug}", or code "${cleanCode}" already exists (${duplicate.name}).`);
  }

  const regId = region.id && region.id.trim() ? region.id.trim() : `reg-${cleanSlug}`;
  const now = new Date().toISOString();

  const recordToSave: MasterRegion & {
    updatedByRole: string;
    updatedByEmail: string;
    updatedBy: string;
    createdBy?: string;
    createdAt?: string;
    updatedAt?: string;
  } = {
    ...region,
    id: regId,
    name: cleanName,
    code: cleanCode,
    slug: cleanSlug,
    status: region.status || 'ACTIVE',
    isPublished: region.isPublished ?? true,
    displayOrder: Number(region.displayOrder) || existing.length + 1,
    createdBy: (region as any).createdBy || user?.id || 'usr-admin-business',
    createdAt: (region as any).createdAt || now,
    updatedBy: user?.id || 'usr-admin-business',
    updatedByRole: 'ADMIN',
    updatedByEmail: user?.email || 'business@theunbound.in',
    updatedAt: now
  };

  dbHost.unmarkEntityDeleted('master_regions', regId);
  dbHost.unmarkEntityDeleted('MasterRegion', regId);

  await setDoc(doc(firestoreDb, 'master_regions', regId), cleanForFirestore(recordToSave), { merge: true });

  const index = existing.findIndex(r => r.id === regId);
  if (index >= 0) existing[index] = recordToSave;
  else existing.push(recordToSave);
  dbHost.setItem('master_regions', existing);

  dbHost.logAudit(
    user,
    'DESTINATION_UPDATED',
    'MasterRegion',
    regId,
    `${index >= 0 ? 'Updated' : 'Created'} Master Region: ${cleanName} (${cleanCode})`
  );
  return recordToSave;
}

export async function executeDeleteMasterRegionAsync(
  dbHost: any,
  regionId: string,
  user: User | null
): Promise<boolean> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to delete Master Regions.');
  }

  const regions: MasterRegion[] = dbHost.getMasterRegions();
  const target = regions.find(r => r.id === regionId);
  if (!target) return true;

  const childDests: Destination[] = dbHost
    .getDestinations()
    .filter((d: Destination) => d.regionId === regionId || d.regionName?.toLowerCase() === target.name.toLowerCase());
  if (childDests.length > 0) {
    throw new Error(
      `Cannot delete Master Region "${target.name}": It has ${childDests.length} child Destination(s) (${childDests.map(d => d.name).join(', ')}). Delete or reassign child destinations first.`
    );
  }

  await dbHost.deleteFirestoreDocAsync('master_regions', regionId);
  dbHost.setItem('master_regions', regions.filter(r => r.id !== regionId));
  dbHost.logAudit(user, 'DESTINATION_UPDATED', 'MasterRegion', regionId, `Deleted Master Region: ${target.name}`);
  return true;
}

export async function executeSaveDestinationAsync(
  dbHost: any,
  destination: Destination,
  user: User | null
): Promise<Destination> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to modify Destinations.');
  }

  if (!destination.name || !destination.name.trim()) {
    throw new Error('Destination name is required.');
  }

  const masterRegions: MasterRegion[] = dbHost.getMasterRegions();
  const parentRegion = destination.regionId
    ? masterRegions.find(r => r.id === destination.regionId!.trim())
    : masterRegions[0];

  const cleanName = destination.name.trim();
  const cleanSlug = (destination.slug || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim();

  const existing: Destination[] = dbHost.getDestinations();
  const duplicate = existing.find(
    d =>
      d.id !== destination.id &&
      (d.name.toLowerCase() === cleanName.toLowerCase() || (d.slug && d.slug.toLowerCase() === cleanSlug.toLowerCase()))
  );
  if (duplicate) {
    throw new Error(`A Destination with name "${cleanName}" or slug "${cleanSlug}" already exists (${duplicate.name}).`);
  }

  const destId = destination.id && destination.id.trim() ? destination.id.trim() : `dest-${cleanSlug}`;
  const now = new Date().toISOString();
  const childRegions: DestinationRegionItem[] = dbHost.getRegions().filter((r: DestinationRegionItem) => r.destinationId === destId);

  const normalizedStatus = (
    typeof destination.status === 'string' && destination.status.trim()
      ? destination.status.trim().toUpperCase()
      : 'INACTIVE'
  ) as Destination['status'];

  const recordToSave: Destination & {
    visibilityStatus: string;
    updatedByRole: string;
    updatedByEmail: string;
    updatedBy: string;
    createdBy?: string;
    createdAt?: string;
    updatedAt?: string;
  } = {
    ...destination,
    id: destId,
    name: cleanName,
    slug: cleanSlug,
    regionId: parentRegion?.id || destination.regionId || 'REG-001',
    regionName: parentRegion?.name || destination.regionName || 'East Asia',
    regions: childRegions,
    status: normalizedStatus,
    isActive: normalizedStatus === 'ACTIVE',
    visibilityStatus: normalizedStatus,
    createdBy: (destination as any).createdBy || user?.id || 'usr-admin-business',
    createdAt: (destination as any).createdAt || now,
    updatedBy: user?.id || 'usr-admin-business',
    updatedByRole: 'ADMIN',
    updatedByEmail: user?.email || 'business@theunbound.in',
    updatedAt: now
  };

  dbHost.unmarkEntityDeleted('destinations', destId);
  dbHost.unmarkEntityDeleted('Destination', destId);

  await setDoc(doc(firestoreDb, 'destinations', destId), cleanForFirestore(recordToSave), { merge: true });

  const index = existing.findIndex(d => d.id === destId);
  if (index >= 0) existing[index] = recordToSave;
  else existing.push(recordToSave);
  dbHost.setItem('destinations', existing);

  dbHost.logAudit(
    user,
    'DESTINATION_UPDATED',
    'Destination',
    destId,
    `${index >= 0 ? 'Updated' : 'Created'} Destination: ${cleanName}`
  );
  return recordToSave;
}

export async function executeDeleteDestinationAsync(
  dbHost: any,
  destinationId: string,
  user: User | null
): Promise<boolean> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to delete Destinations.');
  }

  const destinations: Destination[] = dbHost.getDestinations();
  const target = destinations.find(d => d.id === destinationId);
  if (!target) return true;

  const childRegions: DestinationRegionItem[] = dbHost.getRegions().filter((r: DestinationRegionItem) => r.destinationId === destinationId);
  if (childRegions.length > 0) {
    throw new Error(
      `Cannot delete Destination "${target.name}": It has ${childRegions.length} dependent Region(s) (${childRegions.map(r => r.name).join(', ')}). Delete or reassign child regions first.`
    );
  }

  const childHubs: CityHub[] = dbHost.getCityHubs().filter((h: CityHub) => h.destinationId === destinationId);
  if (childHubs.length > 0) {
    throw new Error(
      `Cannot delete Destination "${target.name}": It has ${childHubs.length} dependent City Hub(s) (${childHubs.map(h => h.name).join(', ')}). Delete or reassign child hubs first.`
    );
  }

  const childProducts: Product[] = dbHost.getProducts().filter((p: Product) => p.destinationId === destinationId);
  if (childProducts.length > 0) {
    throw new Error(
      `Cannot delete Destination "${target.name}": It has ${childProducts.length} dependent Product(s). Reassign or delete linked products first.`
    );
  }

  await dbHost.deleteFirestoreDocAsync('destinations', destinationId);
  dbHost.setItem('destinations', destinations.filter(d => d.id !== destinationId));
  dbHost.logAudit(user, 'DESTINATION_UPDATED', 'Destination', destinationId, `Removed destination: ${target.name}`);
  return true;
}

export async function executeSaveRegionAsync(
  dbHost: any,
  region: DestinationRegionItem,
  user: User | null
): Promise<DestinationRegionItem> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to modify Regions.');
  }

  const masterData = MasterDataService.getInstance();
  const validation = masterData.validateRegionRelationship(region.destinationId);
  if (!validation.valid || !validation.destination) {
    throw new Error(`Data Integrity Error: ${validation.error || 'Region must reference an existing Destination.'}`);
  }
  const parentDest = validation.destination;
  const cleanName = (region.name || '').trim();
  if (!cleanName) {
    throw new Error('Region name is required.');
  }
  const cleanSlug = (region.slug || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim();
  const regions: DestinationRegionItem[] = dbHost.getRegions();
  const duplicate = regions.find(
    r => r.id !== region.id && r.destinationId === parentDest.id && r.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`A Region named "${cleanName}" already exists under Destination "${parentDest.name}".`);
  }

  const regId = region.id && region.id.trim() ? region.id.trim() : `region-${parentDest.slug || parentDest.id.toLowerCase()}-${cleanSlug}`;
  const now = new Date().toISOString();

  const recordToSave: DestinationRegionItem & Record<string, any> = {
    ...region,
    id: regId,
    name: cleanName,
    slug: cleanSlug,
    destinationId: parentDest.id,
    destinationName: parentDest.name,
    status: region.status || 'ACTIVE',
    isActive: (region.status || 'ACTIVE') === 'ACTIVE',
    orderIndex: Number(region.orderIndex) || regions.filter(r => r.destinationId === parentDest.id).length + 1,
    updatedBy: user?.id || 'usr-admin-business',
    updatedByRole: 'ADMIN',
    updatedByEmail: user?.email || 'business@theunbound.in',
    updatedAt: now
  };

  dbHost.unmarkEntityDeleted('regions', regId);
  dbHost.unmarkEntityDeleted('DestinationRegion', regId);

  await setDoc(doc(firestoreDb, 'regions', regId), cleanForFirestore(recordToSave), { merge: true });

  const index = regions.findIndex(r => r.id === regId);
  if (index >= 0) regions[index] = recordToSave;
  else regions.push(recordToSave);
  dbHost.setItem('regions', regions);

  const destinations: Destination[] = dbHost.getDestinations();
  const dIdx = destinations.findIndex(d => d.id === parentDest.id);
  if (dIdx >= 0) {
    const destRegions = regions.filter(r => r.destinationId === parentDest.id);
    destinations[dIdx] = { ...destinations[dIdx], regions: destRegions };
    dbHost.setItem('destinations', destinations);
    dbHost.syncFirestoreDoc('destinations', parentDest.id, destinations[dIdx]);
  }

  dbHost.logAudit(
    user,
    'DESTINATION_UPDATED',
    'DestinationRegion',
    regId,
    `${index >= 0 ? 'Updated' : 'Created'} Region: ${cleanName} under ${parentDest.name}`
  );
  return recordToSave;
}

export async function executeDeleteRegionAsync(
  dbHost: any,
  regionId: string,
  user: User | null
): Promise<boolean> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to delete Regions.');
  }

  const regions: DestinationRegionItem[] = dbHost.getRegions();
  const target = regions.find(r => r.id === regionId);
  if (!target) return true;

  const childHubs: CityHub[] = dbHost.getCityHubs().filter((h: CityHub) => h.regionId === regionId);
  if (childHubs.length > 0) {
    throw new Error(
      `Cannot delete Region "${target.name}": It has ${childHubs.length} dependent City Hub(s) (${childHubs.map(h => h.name).join(', ')}). Delete or reassign child hubs first.`
    );
  }

  const childProducts: Product[] = dbHost
    .getProducts()
    .filter((p: Product) => p.regionId === regionId || (Array.isArray((p as any).regionIds) && (p as any).regionIds.includes(regionId)));
  if (childProducts.length > 0) {
    throw new Error(
      `Cannot delete Region "${target.name}": It has ${childProducts.length} dependent Product(s). Reassign or delete linked products first.`
    );
  }

  await dbHost.deleteFirestoreDocAsync('regions', regionId);
  const remaining = regions.filter(r => r.id !== regionId);
  dbHost.setItem('regions', remaining);

  const destinations: Destination[] = dbHost.getDestinations();
  const dIdx = destinations.findIndex(d => d.id === target.destinationId);
  if (dIdx >= 0) {
    destinations[dIdx] = {
      ...destinations[dIdx],
      regions: remaining.filter(r => r.destinationId === target.destinationId)
    };
    dbHost.setItem('destinations', destinations);
    dbHost.syncFirestoreDoc('destinations', target.destinationId, destinations[dIdx]);
  }

  dbHost.logAudit(user, 'DESTINATION_UPDATED', 'DestinationRegion', regionId, `Deleted region: ${target.name}`);
  return true;
}

export async function executeSaveBlogAsync(
  dbHost: any,
  blog: BlogArticle,
  user: User | null
): Promise<BlogArticle> {
  if (!blog.title || !blog.title.trim()) {
    throw new Error('Blog title is required.');
  }
  if (!blog.slug || !blog.slug.trim()) {
    throw new Error('Blog slug is required.');
  }

  const dup = dbHost.checkDuplicateRecord('BlogArticle', {
    id: blog.id,
    slug: blog.slug
  });
  if (dup.isDuplicate && dup.duplicateType === 'EXACT') {
    throw new Error(dup.message || 'An active blog article with this slug already exists.');
  }

  const blogs: BlogArticle[] = dbHost.getBlogs();
  const index = blogs.findIndex(b => b.id === blog.id);
  let savedBlog: BlogArticle;
  if (index >= 0) {
    savedBlog = { ...blog, updatedAt: new Date().toISOString() };
    blogs[index] = savedBlog;
  } else {
    savedBlog = {
      ...blog,
      id: blog.id || `blog-${Date.now()}`,
      createdAt: (blog as any).createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    blogs.unshift(savedBlog);
  }

  dbHost.setItem('blogs', blogs);

  dbHost.unmarkEntityDeleted('blog_articles', savedBlog.id);
  dbHost.unmarkEntityDeleted('BlogArticle', savedBlog.id);

  try {
    const enrichedData = {
      ...savedBlog,
      isDeleted: false,
      updatedByRole: 'ADMIN',
      updatedByEmail: 'business@theunbound.in',
      updatedBy: 'usr-admin-business'
    };
    await setDoc(doc(firestoreDb, 'blog_articles', savedBlog.id), cleanForFirestore(enrichedData), { merge: true });
  } catch (err: any) {
    console.warn(`[DB] Firestore saveBlogAsync warning (${savedBlog.id}):`, err?.message || err);
  }

  dbHost.logAudit(
    user,
    index >= 0 ? 'BLOG_UPDATED' : 'BLOG_CREATED',
    'Blog',
    savedBlog.id,
    `${index >= 0 ? 'Updated' : 'Created'} blog article: ${savedBlog.title}`
  );

  return savedBlog;
}

export async function executeDeleteBlogAsync(
  dbHost: any,
  blogId: string,
  user: User | null
): Promise<{ success: boolean; error?: string }> {
  const blogs: BlogArticle[] = dbHost.getBlogs();
  const target = blogs.find(b => b.id === blogId);
  if (!target) {
    return { success: false, error: 'Blog not found.' };
  }

  dbHost.setItem('blogs', blogs.filter(b => b.id !== blogId));

  const deleted = await dbHost.deleteFirestoreDocAsync('blog_articles', blogId, {
    title: target.title,
    slug: target.slug
  });

  dbHost.logAudit(user, 'BLOG_UPDATED', 'Blog', blogId, `Deleted blog article: ${target.title}`);

  return { success: deleted };
}

export async function executeSavePackageAsync(
  dbHost: any,
  pkgInput: B2BPackage,
  user?: User | null
): Promise<B2BPackage> {
  if (user) {
    const authResult = dbHost.canUserWriteCMS(user, 'OPERATIONS', 'Package');
    if (!authResult.allowed) {
      throw new Error(`Unauthorized write attempt: ${authResult.reason}`);
    }
  }

  let pkg = pkgInput;
  if (!pkg.title || !pkg.title.trim()) {
    throw new Error('Package title is required.');
  }

  const pkgs: B2BPackage[] = dbHost.getPackages();
  const prevPkgsSnapshot = [...pkgs];
  let idx = pkgs.findIndex(p => p.id === pkg.id);
  if (idx < 0) {
    const dupIdx = pkgs.findIndex(
      p =>
        p.destinationId === pkg.destinationId &&
        ((pkg.slug && (p.slug || '').toLowerCase() === pkg.slug.toLowerCase()) ||
          (p.title || '').trim().toLowerCase() === pkg.title.trim().toLowerCase())
    );
    if (dupIdx >= 0) {
      idx = dupIdx;
      pkg = { ...pkg, id: pkgs[dupIdx].id, package_id: pkgs[dupIdx].id };
    }
  }
  const timestamp = new Date().toISOString();
  const isNew = idx < 0;

  const status = pkg.status || (pkg.isPublished ? 'PUBLISHED' : 'DRAFT');
  const isPublished = pkg.status ? pkg.status === 'PUBLISHED' : Boolean(pkg.isPublished);

  canonicalImageService.extractAllImagesFromRecord(pkg, 'PACKAGE', pkg.id);
  const pkgPrimaryDto = canonicalImageService.getCanonicalImageDto(pkg, 'PACKAGE');

  const hasExplicitPkgGuide = typeof pkg.licensedGuideIncluded === 'boolean';
  const normalizedItineraryForSave = Array.isArray(pkg.itinerary)
    ? pkg.itinerary.map(day => ({
        ...day,
        guideIncluded:
          pkg.licensedGuideIncluded === false
            ? false
            : day.guideIncluded === true
              ? true
              : day.guideIncluded === false
                ? false
                : false
      }))
    : pkg.itinerary;

  const updatedPkg: B2BPackage = {
    ...pkg,
    package_id: pkg.id,
    title: pkg.title || pkg.name || 'Custom Package Itinerary',
    name: pkg.title || pkg.name || 'Custom Package Itinerary',
    heroImage: pkg.heroImage || pkgPrimaryDto.url,
    primaryImageId: pkgPrimaryDto.imageId,
    primaryImage: pkgPrimaryDto as any,
    ...(hasExplicitPkgGuide
      ? {
          licensedGuideIncluded: pkg.licensedGuideIncluded === true,
          licensedGuideAuditStatus: 'EXPLICIT' as const
        }
      : {}),
    itinerary: normalizedItineraryForSave,
    status,
    isPublished,
    updatedBy: user?.name || user?.email || 'Admin CMS',
    updatedAt: timestamp
  };

  if (isNew) {
    updatedPkg.createdAt = pkg.createdAt || timestamp;
    updatedPkg.createdBy = pkg.createdBy || user?.name || 'Admin CMS';
    pkgs.unshift(updatedPkg);
  } else {
    pkgs[idx] = updatedPkg;
  }

  dbHost.setItem('b2b_packages', pkgs);
  canonicalImageService.notify();

  dbHost.unmarkEntityDeleted('b2b_packages', pkg.id);
  dbHost.unmarkEntityDeleted('Package', pkg.id);
  dbHost.unmarkEntityDeleted('B2BPackage', pkg.id);

  const hasFirebaseSession = typeof window !== 'undefined' && Boolean(auth.currentUser);
  try {
    const firebaseEmail = typeof window !== 'undefined' ? auth.currentUser?.email : undefined;
    const firebaseUid = typeof window !== 'undefined' ? auth.currentUser?.uid : undefined;
    const enrichedData = {
      ...updatedPkg,
      isDeleted: false,
      updatedByRole: user?.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
      updatedByEmail: firebaseEmail || user?.email || 'business@theunbound.in',
      updatedBy: firebaseUid || user?.id || 'usr-admin-business'
    };
    await withBoundedTimeout(
      setDoc(doc(firestoreDb, 'b2b_packages', pkg.id), cleanForFirestore(enrichedData), { merge: true }),
      15000,
      `Save Master Package (${pkg.title})`,
      'FIRESTORE_WRITE_TIMEOUT'
    );
  } catch (err: any) {
    console.warn(`[DB] Firestore savePackageAsync error (${pkg.id}):`, err?.message || err);
    if (hasFirebaseSession) {
      dbHost.setItem('b2b_packages', prevPkgsSnapshot);
      throw new Error(err?.message || `Failed to save Master Package "${pkg.title}" to Firestore.`);
    }
  }

  dbHost.logAudit(
    user || null,
    isNew ? ('PACKAGE_CREATE' as any) : ('PACKAGE_UPDATE' as any),
    'Package',
    pkg.id,
    `${isNew ? 'Created' : 'Updated'} package "${updatedPkg.title}" (${updatedPkg.destinationName})`
  );

  return updatedPkg;
}

export async function executeDeletePackageAsync(
  dbHost: any,
  id: string,
  user?: User | null
): Promise<{ success: boolean; error?: string }> {
  if (user) {
    const authResult = dbHost.canUserWriteCMS(user, 'OPERATIONS', 'Package');
    if (!authResult.allowed) {
      return { success: false, error: `Unauthorized delete attempt: ${authResult.reason}` };
    }
  }

  const packages: B2BPackage[] = dbHost.getPackages();
  const target = packages.find(p => p.id === id);
  if (!target) {
    return { success: false, error: 'Package not found.' };
  }

  dbHost.setItem('b2b_packages', packages.filter(p => p.id !== id));

  const deleted = await dbHost.deleteFirestoreDocAsync('b2b_packages', id, {
    title: target.title,
    destinationId: target.destinationId
  });

  dbHost.logAudit(user || null, 'PACKAGE_DELETE' as any, 'Package', id, `Deleted package "${target.title}"`);

  return { success: deleted };
}

export async function executeSaveHotelAsync(
  dbHost: any,
  hotel: Hotel,
  user: User | null
): Promise<Hotel> {
  if (user) {
    const authResult = dbHost.canUserWriteCMS(user, 'OPERATIONS', 'Hotel');
    if (!authResult.allowed) {
      throw new Error(`Unauthorized write attempt: ${authResult.reason}`);
    }
  }

  if (!hotel.name || !hotel.name.trim()) {
    throw new Error('Hotel name is required.');
  }

  const dup = dbHost.checkDuplicateRecord('Hotel', {
    id: hotel.id,
    name: hotel.name,
    code: hotel.code,
    destinationId: hotel.destinationId,
    hubId: hotel.cityId
  });
  if (dup.isDuplicate && dup.duplicateType === 'EXACT') {
    throw new Error(dup.message || 'An active hotel with this Code or Name already exists.');
  }

  const hotels: Hotel[] = dbHost.getHotels();
  const index = hotels.findIndex(h => h.id === hotel.id);
  canonicalImageService.extractAllImagesFromRecord(hotel, 'HOTEL', hotel.id);
  const primaryDto = canonicalImageService.getCanonicalImageDto(hotel, 'HOTEL');
  const hotelWithImages: Hotel = {
    ...hotel,
    heroImage: primaryDto.url,
    images: canonicalImageService.getGalleryImages('HOTEL', hotel.id, hotel.city || 'Tokyo'),
    primaryImageId: primaryDto.imageId,
    primaryImage: primaryDto as any
  };
  let savedHotel: Hotel;
  if (index >= 0) {
    savedHotel = { ...hotelWithImages, hotel_id: hotel.id, updatedAt: new Date().toISOString() };
    hotels[index] = savedHotel;
  } else {
    savedHotel = {
      ...hotelWithImages,
      hotel_id: hotel.id,
      createdAt: (hotel as any).createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    hotels.unshift(savedHotel);
  }

  dbHost.setItem('hotels', hotels);
  canonicalImageService.notify();

  dbHost.unmarkEntityDeleted('hotels', savedHotel.id);
  dbHost.unmarkEntityDeleted('Hotel', savedHotel.id);

  try {
    const enrichedData = {
      ...savedHotel,
      isDeleted: false,
      updatedByRole: 'ADMIN',
      updatedByEmail: 'business@theunbound.in',
      updatedBy: 'usr-admin-business'
    };
    await setDoc(doc(firestoreDb, 'hotels', savedHotel.id), cleanForFirestore(enrichedData), { merge: true });
  } catch (err: any) {
    console.warn(`[DB] Firestore saveHotelAsync warning (${savedHotel.id}):`, err?.message || err);
  }

  dbHost.logAudit(
    user,
    index >= 0 ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED',
    'Hotel',
    savedHotel.id,
    `${index >= 0 ? 'Updated' : 'Created'} hotel property: ${savedHotel.name} (${savedHotel.code || savedHotel.id})`
  );

  return savedHotel;
}

export async function executeDeleteHotelAsync(
  dbHost: any,
  hotelId: string,
  user: User | null
): Promise<{ success: boolean; error?: string }> {
  if (user) {
    const authResult = dbHost.canUserWriteCMS(user, 'OPERATIONS', 'Hotel');
    if (!authResult.allowed) {
      return { success: false, error: `Unauthorized delete attempt: ${authResult.reason}` };
    }
  }

  const hotels: Hotel[] = dbHost.getHotels();
  const target = hotels.find(h => h.id === hotelId);
  if (!target) {
    return { success: false, error: 'Hotel not found.' };
  }

  const pkgItems: PackageItemRef[] = dbHost.getPackageItems();
  const referencing = pkgItems.filter(pi => pi.itemId === hotelId && pi.itemType === 'hotel');
  if (referencing.length > 0) {
    return {
      success: false,
      error: `Cannot delete hotel "${target.name}". It is referenced by ${referencing.length} package day item(s).`
    };
  }

  dbHost.setItem('hotels', hotels.filter(h => h.id !== hotelId));

  const deleted = await dbHost.deleteFirestoreDocAsync('hotels', hotelId, {
    hotelName: target.name,
    code: target.code,
    destinationId: target.destinationId
  });

  dbHost.logAudit(user, 'PRODUCT_ARCHIVED', 'Hotel', hotelId, `Deleted hotel property: ${target.name}`);

  return { success: deleted };
}

export async function executeSaveCityHubAsync(
  dbHost: any,
  cityHub: CityHub,
  user: User | null
): Promise<CityHub> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to modify City Hubs.');
  }

  if (!cityHub.name || !cityHub.name.trim()) {
    throw new Error('City Hub name is required.');
  }

  const masterData = MasterDataService.getInstance();
  const validation = masterData.validateHubRelationship(cityHub.destinationId, cityHub.regionId);
  if (!validation.valid || !validation.destination || !validation.destinationRegion) {
    throw new Error(`Data Integrity Error: ${validation.error || 'City Hub must reference a valid Destination and Region.'}`);
  }
  const parentDest = validation.destination;
  const parentRegion = validation.destinationRegion;

  const cleanName = cityHub.name.trim();
  const cleanSlug = (cityHub.slug || cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim();

  const existing: CityHub[] = dbHost.getCityHubs();
  const duplicate = existing.find(
    h =>
      h.id !== cityHub.id &&
      h.destinationId === parentDest.id &&
      (h.name.toLowerCase() === cleanName.toLowerCase() || (h.slug && h.slug.toLowerCase() === cleanSlug.toLowerCase()))
  );
  if (duplicate) {
    throw new Error(`A City Hub named "${cleanName}" already exists for ${parentDest.name}.`);
  }

  const hubId = cityHub.id && cityHub.id.trim() ? cityHub.id.trim() : `hub-${cleanSlug}`;
  const now = new Date().toISOString();

  const recordToSave: CityHub & {
    updatedByRole: string;
    updatedByEmail: string;
    updatedBy: string;
    createdBy?: string;
    createdAt?: string;
    updatedAt?: string;
  } = {
    ...cityHub,
    id: hubId,
    name: cleanName,
    slug: cleanSlug,
    destinationId: parentDest.id,
    destinationName: parentDest.name,
    country: parentDest.name,
    regionId: parentRegion.id,
    regionName: parentRegion.name,
    status: cityHub.status || 'ACTIVE',
    isPublished: cityHub.isPublished ?? true,
    displayOrder: Number(cityHub.displayOrder) || existing.length + 1,
    createdBy: (cityHub as any).createdBy || user?.id || 'usr-admin-business',
    createdAt: (cityHub as any).createdAt || now,
    updatedBy: user?.id || 'usr-admin-business',
    updatedByRole: 'ADMIN',
    updatedByEmail: user?.email || 'business@theunbound.in',
    updatedAt: now
  };

  dbHost.unmarkEntityDeleted('city_hubs', hubId);
  dbHost.unmarkEntityDeleted('CityHub', hubId);

  await setDoc(doc(firestoreDb, 'city_hubs', hubId), cleanForFirestore(recordToSave), { merge: true });

  const index = existing.findIndex(h => h.id === hubId);
  if (index >= 0) existing[index] = recordToSave;
  else existing.push(recordToSave);
  dbHost.setItem('city_hubs', existing);

  dbHost.logAudit(
    user,
    'DESTINATION_UPDATED',
    'CityHub',
    hubId,
    `${index >= 0 ? 'Updated' : 'Created'} City Hub: ${cleanName} in ${parentRegion.name}, ${parentDest.name}`
  );
  return recordToSave;
}

export async function executeDeleteCityHubAsync(
  dbHost: any,
  cityHubId: string,
  user: User | null
): Promise<boolean> {
  if (!isExplicitCmsAdmin(user) && user) {
    throw new Error('Unauthorized: Administrator privilege required to delete City Hubs.');
  }

  const hubs: CityHub[] = dbHost.getCityHubs();
  const target = hubs.find(c => c.id === cityHubId);
  if (!target) return true;

  const linkedProducts: Product[] = dbHost
    .getProducts()
    .filter(
      (p: Product) =>
        p.hubId === cityHubId || (p as any).cityHubId === cityHubId || (Array.isArray(p.hubIds) && p.hubIds.includes(cityHubId))
    );
  if (linkedProducts.length > 0) {
    throw new Error(
      `Cannot delete City Hub "${target.name}": It has ${linkedProducts.length} linked Product(s). Reassign or delete linked products first.`
    );
  }

  const linkedHotels: Hotel[] = dbHost
    .getHotels()
    .filter((h: Hotel) => h.hubId === cityHubId || h.cityId === cityHubId);
  if (linkedHotels.length > 0) {
    throw new Error(
      `Cannot delete City Hub "${target.name}": It has ${linkedHotels.length} linked Hotel(s). Reassign or delete linked hotels first.`
    );
  }

  await dbHost.deleteFirestoreDocAsync('city_hubs', cityHubId);
  dbHost.setItem('city_hubs', hubs.filter(c => c.id !== cityHubId));
  dbHost.logAudit(user, 'DESTINATION_UPDATED', 'CityHub', cityHubId, `Deleted city hub: ${target.name}`);
  return true;
}

