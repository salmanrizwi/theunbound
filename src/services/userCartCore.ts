import {
  CartAddedByRole,
  Product,
  QuoteItem,
  User,
  UserCartItemDocument,
  UserCartPassengerConfig
} from '../types';

// ============================================================================
// CONSTANTS & PURE ERROR FORMATTING
// ============================================================================

export const USER_CART_SCHEMA_VERSION = 2;
export const LEGACY_SHARED_CART_KEY = 'theunbound_cart_items';
export const UID_CART_CACHE_PREFIX = 'theunbound_cart_v2_uid_';
export const ADMIN_QUARANTINE_LOCAL_KEY = 'theunbound_admin_quarantined_legacy_cart_v1';

const MASTER_ADMIN_EMAILS = new Set([
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
]);

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

export enum CartOperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface CartFirestoreErrorInfo {
  error: string;
  operationType: CartOperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function extractReadableCartErrorMessage(
  error: unknown,
  fallback = 'Unable to update your cart in Firebase. Please retry.'
): string {
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  let detail = rawMessage.trim();

  if (detail.startsWith('{') && detail.endsWith('}')) {
    try {
      const parsed = JSON.parse(detail) as Partial<CartFirestoreErrorInfo>;
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        detail = parsed.error.trim();
      }
    } catch {
      // Keep original detail if JSON parse fails
    }
  }

  const lower = detail.toLowerCase();
  if (!detail) return fallback;
  if (lower.includes('permission_denied') || lower.includes('missing or insufficient permissions')) {
    return 'Cart permission denied by Firebase security rules. Please ensure you are signed in with an approved B2B account and try again.';
  }
  if (lower.includes('unauthenticated') || lower.includes('authentication required') || lower.includes('401')) {
    return 'Your authentication session has expired. Please sign in again and retry.';
  }
  if (lower.includes('cart_clear_in_progress')) {
    return 'Your cart is currently being cleared. Please wait a moment and try again.';
  }
  if (lower.includes('network') || lower.includes('unavailable') || lower.includes('failed to fetch') || lower.includes('offline')) {
    return 'Network connection to Firebase was interrupted. Your cart items were preserved—please retry.';
  }
  return detail;
}

// ============================================================================
// AUTHORITATIVE IDENTITY, OWNERSHIP & ROLE VALIDATION
// ============================================================================

export function isValidCartDocumentId(id: string | undefined | null): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && VALID_ID_REGEX.test(id);
}

export function sanitizeCartItemId(rawId?: string): string {
  const base = (rawId || `cart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 120);
  return base || `cart_${Date.now()}`;
}

/**
 * Resolves the canonical Firebase Authentication UID for cart ownership.
 * STRICT RULE: Agency ID is NEVER accepted as a primary cart owner identifier.
 * Returns null if unauthenticated, anonymous, or BUYER.
 */
export function resolveAuthenticatedCartUid(
  user: User | null | undefined,
  firebaseUser?: { uid?: string | null; isAnonymous?: boolean } | null
): string | null {
  if (!user) return null;
  if (user.role === 'BUYER' || (user as any).userType === 'BUYER') return null;
  if (firebaseUser?.isAnonymous) return null;

  const fbUid = typeof firebaseUser?.uid === 'string' ? firebaseUser.uid.trim() : '';
  const profileFbUid = typeof (user as any).firebaseUid === 'string' ? (user as any).firebaseUid.trim() : '';
  const userId = typeof user.id === 'string' ? user.id.trim() : '';

  const resolved = fbUid || profileFbUid || userId;
  if (!resolved || !isValidCartDocumentId(resolved)) return null;
  return resolved;
}

/**
 * Strictly checks whether an actor is an authorised CMS operator permitted to manage
 * another agent's cart or inspect quarantined legacy cart records.
 * - Master / Super Admin: full access.
 * - Admin: access unless CMS, account management, or cart management permissions are revoked.
 * - Team Member / DMC Staff: access ONLY when explicitly granted `permissions.canManageAgentCarts === true`.
 * - B2B Agents, Buyers, Viewers, and unapproved accounts: strictly denied.
 */
export function isAuthorisedCartAdmin(actor: User | null | undefined): boolean {
  if (!actor) return false;
  const email = (actor.email || '').trim().toLowerCase();
  if (MASTER_ADMIN_EMAILS.has(email)) return true;

  const role = String(actor.role || '').toUpperCase();
  const userType = String((actor as any).userType || '').toUpperCase();
  if (
    role === 'BUYER' ||
    userType === 'BUYER' ||
    role === 'B2B_AGENT' ||
    role === 'AGENT' ||
    role === 'AGENCY_OWNER' ||
    role === 'VIEWER' ||
    role === 'PUBLIC'
  ) {
    return false;
  }

  const status = String(actor.approvalStatus || 'APPROVED').toUpperCase();
  if (status !== 'APPROVED') return false;

  if (role === 'SUPER_ADMIN') return true;

  const perms = actor.permissions;
  if (perms?.canAccessCMS === false) return false;

  if (role === 'ADMIN') {
    if (perms?.canManageAgentCarts === false) return false;
    if (perms?.cmsFinance?.enabled === false && perms?.canManageAgentCarts !== true) return false;
    if (perms?.cmsFinance?.accountManagement === false && perms?.canManageAgentCarts !== true) return false;
    return true;
  }

  if (role === 'TEAM_MEMBER' || role === 'DMC_STAFF') {
    return perms?.canManageAgentCarts === true;
  }

  return false;
}

export function resolveTargetAgentUid(targetAgent: User | null | undefined): string | null {
  if (!targetAgent) return null;
  if (targetAgent.role === 'BUYER' || (targetAgent as any).userType === 'BUYER') return null;
  const uid = (
    (typeof (targetAgent as any).firebaseUid === 'string' && (targetAgent as any).firebaseUid.trim()) ||
    (typeof targetAgent.id === 'string' && targetAgent.id.trim()) ||
    ''
  );
  if (!uid || !isValidCartDocumentId(uid)) return null;
  return uid;
}

export function resolveSecondaryAgencyId(user: User | null | undefined): string | null {
  if (!user) return null;
  const raw =
    (user as any).companyId ||
    (user as any).agencyId ||
    null;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().slice(0, 128) : null;
}

// ============================================================================
// COMPACT PAYLOAD SANITIZATION & SCHEMA BUILDERS
// ============================================================================

export function compactQuoteItemPayloadForCart(item: QuoteItem): QuoteItem {
  const prod = item.product as any;
  if (!prod) return { ...item };

  const nextProd: Record<string, any> = { ...prod };
  if (Array.isArray(prod.galleryImages) && prod.galleryImages.length > 1) {
    nextProd.galleryImages = prod.galleryImages.slice(0, 1);
  }
  if (Array.isArray(prod.images) && prod.images.length > 1) {
    nextProd.images = prod.images.slice(0, 1);
  }
  if (typeof prod.image === 'string' && prod.image.startsWith('data:') && prod.image.length > 8192) {
    delete nextProd.image;
  }
  if (typeof prod.longDescription === 'string' && prod.longDescription.length > 600) {
    nextProd.longDescription = prod.longDescription.slice(0, 600);
  }
  if (Array.isArray(prod.roomTypes) && prod.roomTypes.length > 0) {
    delete nextProd.roomTypes;
  }

  return {
    ...item,
    product: nextProd as Product
  };
}

export function buildUserCartItemDocument(params: {
  ownerUid: string;
  agencyId?: string | null;
  quoteItem: QuoteItem;
  addedByUid: string;
  addedByRole: CartAddedByRole;
  addedByName?: string;
  addedByEmail?: string;
  adminNote?: string;
  existingDoc?: UserCartItemDocument | null;
}): UserCartItemDocument {
  const {
    ownerUid,
    agencyId = null,
    quoteItem,
    addedByUid,
    addedByRole,
    addedByName,
    addedByEmail,
    adminNote,
    existingDoc
  } = params;

  if (!isValidCartDocumentId(ownerUid)) {
    throw new Error('Invalid ownerUid: cart item requires a valid Firebase Authentication UID.');
  }
  if (!isValidCartDocumentId(addedByUid)) {
    throw new Error('Invalid addedByUid: cart item requires a valid actor Firebase Authentication UID.');
  }

  // Immutable ownership check on update
  if (existingDoc && existingDoc.ownerUid !== ownerUid) {
    throw new Error('Forbidden: ownerUid on an existing cart item is immutable and cannot be changed.');
  }

  const nowIso = new Date().toISOString();
  const cartItemId = existingDoc?.cartItemId || sanitizeCartItemId(quoteItem.id);
  const compactedItem = compactQuoteItemPayloadForCart({
    ...quoteItem,
    id: cartItemId,
    ownerUid,
    agencyId: existingDoc?.agencyId ?? agencyId ?? null,
    addedByUid: existingDoc?.addedByUid || addedByUid,
    addedByRole: existingDoc?.addedByRole || addedByRole,
    addedByName: existingDoc?.addedByName || addedByName,
    addedByEmail: existingDoc?.addedByEmail || addedByEmail,
    adminCartNote: adminNote !== undefined ? adminNote : existingDoc?.adminNote || quoteItem.adminCartNote,
    addedAt: existingDoc?.addedAt || quoteItem.addedAt || nowIso,
    updatedAt: nowIso,
    cartSchemaVersion: USER_CART_SCHEMA_VERSION
  });

  const prod = compactedItem.product || ({} as any);
  const pax: UserCartPassengerConfig = {
    adults: Math.max(1, Number(compactedItem.pax?.adults) || 1),
    children: Math.max(0, Number(compactedItem.pax?.children) || 0),
    infants: Math.max(0, Number(compactedItem.pax?.infants) || 0),
    ...(Array.isArray((compactedItem.pax as any)?.childAges)
      ? { childAges: (compactedItem.pax as any).childAges }
      : {})
  };

  const productId = String(
    compactedItem.productId || prod.id || compactedItem.master_product_id || cartItemId
  ).slice(0, 128);
  const productName = String(
    compactedItem.customTitle || compactedItem.title || compactedItem.productName || prod.name || 'Service'
  ).slice(0, 240);
  const productCategory = String(
    compactedItem.category || prod.category || prod.productType || 'SERVICE'
  ).slice(0, 80);
  const destinationId = String(
    prod.destinationId || prod.destinationName || prod.country || 'UNSPECIFIED'
  ).slice(0, 128);
  const hubId =
    compactedItem.hubId || (prod as any).hubId || (compactedItem.metadata as any)?.hubId || null;
  const selectedServiceDate = String(compactedItem.travelDate || compactedItem.checkInDate || '').slice(0, 32);
  const quantity = Math.max(
    1,
    Number(compactedItem.roomsCount) || Number(pax.adults + pax.children) || 1
  );

  const ticketTierId =
    compactedItem.ticketTierId ||
    (compactedItem.selected_options as any)?.ticketTierId ||
    (compactedItem.configuration_snapshot as any)?.ticketTierId ||
    compactedItem.calculation?.selectedTicketTierId;
  const ticketTierName =
    compactedItem.ticketTierName ||
    (compactedItem.selected_options as any)?.ticketTierName ||
    (compactedItem.configuration_snapshot as any)?.ticketTierName ||
    compactedItem.calculation?.selectedTicketTierName;
  const ticketTierDescription =
    compactedItem.ticketTierDescription ||
    (compactedItem.selected_options as any)?.ticketTierDescription ||
    (compactedItem.configuration_snapshot as any)?.ticketTierDescription ||
    compactedItem.calculation?.selectedTicketTierDescription;

  if (ticketTierId) compactedItem.ticketTierId = ticketTierId;
  if (ticketTierName) compactedItem.ticketTierName = ticketTierName;
  if (ticketTierDescription) compactedItem.ticketTierDescription = ticketTierDescription;

  const selectedOptions: Record<string, any> = {
    ...(compactedItem.selected_options || {}),
    ...(Array.isArray(compactedItem.selectedAddonIds) && compactedItem.selectedAddonIds.length > 0
      ? { selectedAddonIds: compactedItem.selectedAddonIds }
      : {}),
    ...(Array.isArray(compactedItem.selectedUpsellIds) && compactedItem.selectedUpsellIds.length > 0
      ? { selectedUpsellIds: compactedItem.selectedUpsellIds }
      : {}),
    ...(compactedItem.serviceTime ? { serviceTime: compactedItem.serviceTime } : {}),
    ...(compactedItem.roomTypeId ? { roomTypeId: compactedItem.roomTypeId } : {}),
    ...(compactedItem.mealPlanCode ? { mealPlanCode: compactedItem.mealPlanCode } : {}),
    ...(compactedItem.nights ? { nights: compactedItem.nights } : {}),
    ...(compactedItem.roomsCount ? { roomsCount: compactedItem.roomsCount } : {}),
    ...(ticketTierId ? { ticketTierId } : {}),
    ...(ticketTierName ? { ticketTierName } : {}),
    ...(ticketTierDescription ? { ticketTierDescription } : {})
  };

  return {
    cartItemId,
    ownerUid,
    agencyId: existingDoc?.agencyId ?? agencyId ?? null,
    productId,
    productName,
    productCategory,
    destinationId,
    hubId: hubId ? String(hubId).slice(0, 128) : null,
    selectedServiceDate,
    quantity,
    passengerConfig: pax,
    selectedOptions,
    notes: compactedItem.notes ? String(compactedItem.notes).slice(0, 2000) : '',
    itemPayload: compactedItem,
    addedByUid: existingDoc?.addedByUid || addedByUid,
    addedByRole: existingDoc?.addedByRole || addedByRole,
    addedByName: (existingDoc?.addedByName || addedByName || '').slice(0, 160),
    addedByEmail: (existingDoc?.addedByEmail || addedByEmail || '').slice(0, 160),
    adminNote:
      adminNote !== undefined
        ? String(adminNote).slice(0, 1000)
        : existingDoc?.adminNote || '',
    addedAt: existingDoc?.addedAt || nowIso,
    updatedAt: nowIso,
    status: 'ACTIVE',
    schemaVersion: USER_CART_SCHEMA_VERSION
  };
}

/**
 * Converts a verified UserCartItemDocument back to a QuoteItem for UI rendering,
 * asserting strict ownership before returning.
 */
export function cartDocumentToVerifiedQuoteItem(
  docData: UserCartItemDocument,
  expectedOwnerUid: string
): QuoteItem | null {
  if (!docData || !expectedOwnerUid) return null;
  if (docData.ownerUid !== expectedOwnerUid) return null;
  if (docData.status !== 'ACTIVE') return null;
  if (!docData.itemPayload || !docData.itemPayload.product) return null;

  const resolvedTierId =
    docData.itemPayload.ticketTierId ||
    docData.selectedOptions?.ticketTierId ||
    (docData.itemPayload as any).selected_options?.ticketTierId ||
    (docData.itemPayload as any).configuration_snapshot?.ticketTierId ||
    docData.itemPayload.calculation?.selectedTicketTierId;
  const resolvedTierName =
    docData.itemPayload.ticketTierName ||
    docData.selectedOptions?.ticketTierName ||
    (docData.itemPayload as any).selected_options?.ticketTierName ||
    (docData.itemPayload as any).configuration_snapshot?.ticketTierName ||
    docData.itemPayload.calculation?.selectedTicketTierName;
  const resolvedTierDescription =
    docData.itemPayload.ticketTierDescription ||
    docData.selectedOptions?.ticketTierDescription ||
    (docData.itemPayload as any).selected_options?.ticketTierDescription ||
    (docData.itemPayload as any).configuration_snapshot?.ticketTierDescription ||
    docData.itemPayload.calculation?.selectedTicketTierDescription;

  return {
    ...docData.itemPayload,
    id: docData.cartItemId,
    ...(resolvedTierId ? { ticketTierId: resolvedTierId } : {}),
    ...(resolvedTierName ? { ticketTierName: resolvedTierName } : {}),
    ...(resolvedTierDescription ? { ticketTierDescription: resolvedTierDescription } : {}),
    ownerUid: docData.ownerUid,
    agencyId: docData.agencyId ?? null,
    addedByUid: docData.addedByUid,
    addedByRole: docData.addedByRole,
    addedByName: docData.addedByName,
    addedByEmail: docData.addedByEmail,
    adminCartNote: docData.adminNote || undefined,
    addedAt: docData.addedAt,
    updatedAt: docData.updatedAt,
    cartSchemaVersion: docData.schemaVersion
  };
}

// ============================================================================
// UID-NAMESPACED NON-AUTHORITATIVE LOCAL CACHE (STRICT ISOLATION)
// ============================================================================

interface UidCartCacheEnvelope {
  ownerUid: string;
  schemaVersion: number;
  updatedAt: string;
  docs: UserCartItemDocument[];
}

export function getUidCartCacheKey(ownerUid: string): string {
  return `${UID_CART_CACHE_PREFIX}${ownerUid}`;
}

export function readUidNamespacedCartCache(ownerUid: string): UserCartItemDocument[] {
  if (typeof window === 'undefined' || !isValidCartDocumentId(ownerUid)) return [];
  const key = getUidCartCacheKey(ownerUid);
  try {
    const raw = window.sessionStorage?.getItem(key) || window.localStorage?.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as UidCartCacheEnvelope;
    if (!parsed || parsed.ownerUid !== ownerUid || !Array.isArray(parsed.docs)) {
      return [];
    }
    return parsed.docs.filter(
      (d) =>
        d &&
        d.ownerUid === ownerUid &&
        d.status === 'ACTIVE' &&
        isValidCartDocumentId(d.cartItemId) &&
        Boolean(d.itemPayload?.product)
    );
  } catch {
    return [];
  }
}

export function writeUidNamespacedCartCache(ownerUid: string, docs: UserCartItemDocument[]): void {
  if (typeof window === 'undefined' || !isValidCartDocumentId(ownerUid)) return;
  const key = getUidCartCacheKey(ownerUid);
  const ownedDocs = docs.filter((d) => d && d.ownerUid === ownerUid && d.status === 'ACTIVE');
  if (ownedDocs.length === 0) {
    clearUidNamespacedCartCache(ownerUid);
    return;
  }
  const envelope: UidCartCacheEnvelope = {
    ownerUid,
    schemaVersion: USER_CART_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    docs: ownedDocs
  };
  try {
    const serialized = JSON.stringify(envelope);
    try {
      window.sessionStorage?.setItem(key, serialized);
    } catch {}
    if (serialized.length <= 262144) {
      try {
        window.localStorage?.setItem(key, serialized);
      } catch {}
    }
  } catch {
    // Non-fatal cache write skip
  }
}

export function clearUidNamespacedCartCache(ownerUid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (ownerUid && isValidCartDocumentId(ownerUid)) {
      const key = getUidCartCacheKey(ownerUid);
      window.sessionStorage?.removeItem(key);
      window.localStorage?.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearAllUidCartCachesFromDevice(): void {
  if (typeof window === 'undefined') return;
  const storages: Storage[] = [];
  try {
    if (window.sessionStorage) storages.push(window.sessionStorage);
  } catch {}
  try {
    if (window.localStorage) storages.push(window.localStorage);
  } catch {}

  for (const store of storages) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && (k.startsWith(UID_CART_CACHE_PREFIX) || k === LEGACY_SHARED_CART_KEY)) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => store.removeItem(k));
    } catch {
      // Ignore storage access errors
    }
  }
}
