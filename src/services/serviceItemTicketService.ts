import {
  collection,
  doc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  AuditAction,
  Booking,
  BookingActivityEventType,
  BookingItem,
  ServiceItemTicketDocument,
  ServiceItemTicketExtension,
  ServiceItemTicketMimeType,
  User
} from '../types';
import {
  auth,
  db as firestoreDb,
  FIREBASE_PROJECT_ID,
  FIREBASE_STORAGE_BUCKET,
  getFirebaseStorageAsync,
  getFirebaseStorageConfigStatus,
  probeFirebaseStorageBucketAsync
} from './firebase';
import { AppDatabase } from './db';
import { resolveServiceItemTicketPermissions } from './permissionEngine';
import {
  CanonicalAllocationStatus,
  resolveCanonicalAllocationStatus
} from './bookingOperationsSyncService';

// ============================================================================
// SERVICE ITEM TICKETS & ATTACHMENTS SERVICE
// ============================================================================
// Authoritative Storage Path:
//   bookings/{bookingId}/serviceItems/{serviceItemId}/tickets/{documentId}/{sanitizedFilename}
// Authoritative Firestore Metadata Path:
//   bookings/{bookingId}/service_item_tickets/{documentId}
//
// Architectural Guarantees:
// 1. Binary files live EXCLUSIVELY in Firebase Storage (NEVER Base64/blobs in Firestore).
// 2. Metadata is strictly keyed to immutable `bookingId` + `serviceItemId` (never array index/name/day).
// 3. Zero public download URLs — all binary retrieval uses authenticated `getBlob()`.
// 4. Strict 2-phase commit: Storage upload confirmed -> Firestore metadata persisted -> report success.
// 5. Strictly internal-only by default (B2B Agents & Buyers denied at service, sanitizer, and rules layers).
// 6. Strictly separate from Booking Vouchers (never auto-embedded into vouchers).
// ============================================================================

export const SERVICE_ITEM_TICKETS_SUBCOLLECTION = 'service_item_tickets';
export const MAX_SERVICE_ITEM_TICKET_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export interface ServiceItemTicketUploadConfig {
  /** Time allowed to establish initial upload connection before first byte progresses (ms). */
  initialConnectTimeoutMs: number;
  /** Time allowed with zero byte progress ONLY while task is actively running (paused time excluded) (ms). */
  inactivityStallTimeoutMs: number;
  /** Maximum total active transfer time for large files on slow connections (ms). */
  overallTimeoutMs: number;
  /** Maximum automatic retries for transient network errors ONLY (never used for permanent errors). */
  maxTransientRetries: number;
  /** Base delay for exponential backoff on transient retries (ms). */
  retryBaseDelayMs: number;
  /** Automatic idempotent Firestore metadata retries on the same documentId before surfacing manual retry. */
  metadataAutoRetryAttempts: number;
  /** Timeout for individual Firestore metadata operations (ms). */
  firestoreOpTimeoutMs: number;
}

export const DEFAULT_TICKET_UPLOAD_CONFIG: Readonly<ServiceItemTicketUploadConfig> = {
  initialConnectTimeoutMs: 30_000,
  inactivityStallTimeoutMs: 45_000,
  overallTimeoutMs: 10 * 60 * 1000,
  maxTransientRetries: 2,
  retryBaseDelayMs: 1500,
  metadataAutoRetryAttempts: 1,
  firestoreOpTimeoutMs: 20_000
};

const FIRESTORE_OP_TIMEOUT_MS = DEFAULT_TICKET_UPLOAD_CONFIG.firestoreOpTimeoutMs;

export const ALLOWED_TICKET_EXTENSIONS: ReadonlySet<ServiceItemTicketExtension> = new Set([
  'jpg',
  'jpeg',
  'pdf',
  'xlsx'
]);

export const ALLOWED_TICKET_MIME_TYPES: ReadonlySet<ServiceItemTicketMimeType> = new Set([
  'image/jpeg',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);

enum FirestoreOperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

interface FirestoreErrorInfo {
  error: string;
  operationType: FirestoreOperationType;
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

function handleFirestoreError(
  error: unknown,
  operationType: FirestoreOperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export type ServiceItemTicketUploadStage =
  | 'SELECTED'
  | 'VALIDATING'
  | 'UPLOADING_STORAGE'
  | 'PAUSED'
  | 'RETRYING'
  | 'SAVING_METADATA'
  | 'CLEANING_UP'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type TicketUploadLifecycleState =
  | 'SELECTED'
  | 'VALIDATING'
  | 'UPLOADING'
  | 'PAUSED'
  | 'RETRYING'
  | 'SAVING_METADATA'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type TicketUploadErrorCategory =
  | 'BUCKET_NOT_CONFIGURED'
  | 'AUTH_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'NETWORK_UNAVAILABLE'
  | 'UPLOAD_PAUSED'
  | 'UPLOAD_STALLED'
  | 'UPLOAD_FAILED'
  | 'FILE_TYPE_NOT_SUPPORTED'
  | 'FILE_SIZE_EXCEEDED'
  | 'VALIDATION_FAILED'
  | 'METADATA_SAVE_FAILED'
  | 'CANCELLED'
  | 'ITEM_NOT_CONFIRMED'
  | 'ITEM_NOT_FOUND';

export type TicketFirebaseTaskState =
  | 'idle'
  | 'running'
  | 'paused'
  | 'success'
  | 'canceled'
  | 'error';

export interface ServiceItemTicketUploadHandle {
  pause(): boolean;
  resume(): boolean;
  cancel(): boolean;
  getTaskState(): TicketFirebaseTaskState;
}

export interface ServiceItemTicketTransferSnapshot {
  bytesTransferred: number;
  totalBytes: number;
  percent: number;
  taskState: TicketFirebaseTaskState;
}

export interface ServiceItemTicketUploadProgress {
  percent: number;
  stage: ServiceItemTicketUploadStage;
  lifecycleState?: TicketUploadLifecycleState;
  message: string;
  bytesTransferred?: number;
  totalBytes?: number;
  taskState?: TicketFirebaseTaskState;
  retryCount?: number;
  maxRetries?: number;
  lastProgressTimestamp?: number;
  firebaseErrorCode?: string;
  errorCategory?: TicketUploadErrorCategory;
}

export interface ServiceItemTicketValidationResult {
  valid: boolean;
  extension?: ServiceItemTicketExtension;
  mimeType?: ServiceItemTicketMimeType;
  fileSize?: number;
  sanitizedFilename?: string;
  defaultTitle?: string;
  error?: string;
  errorCategory?: TicketUploadErrorCategory;
}

export interface ServiceItemTicketEligibility {
  isConfirmed: boolean;
  canUploadNew: boolean;
  canonicalStatus: CanonicalAllocationStatus;
  lifecycleState: 'CONFIRMED' | 'AMENDED' | 'CANCELLED' | 'UNCONFIRMED';
  statusBadgeLabel: string;
  reason?: string;
}

export interface TicketDownloadContext {
  bookingId?: string;
  documentId?: string;
  serviceItemId?: string;
  intent?: 'PREVIEW' | 'DOWNLOAD';
  forceRefresh?: boolean;
  userId?: string;
}

export interface ServiceItemTicketBinaryAdapter {
  uploadFile(params: {
    storagePath: string;
    bytes: Uint8Array;
    mimeType: ServiceItemTicketMimeType;
    customMetadata: Record<string, string>;
    onProgress?: (percent: number) => void;
    onTransferProgress?: (snapshot: ServiceItemTicketTransferSnapshot) => void;
    onTaskReady?: (handle: ServiceItemTicketUploadHandle) => void;
    uploadConfig?: Partial<ServiceItemTicketUploadConfig>;
  }): Promise<{ storagePath: string; fileSize: number }>;
  downloadBlob(storagePath: string, mimeType: string, context?: TicketDownloadContext): Promise<Blob>;
  deleteFile(storagePath: string): Promise<void>;
}

export interface ServiceItemTicketMetadataAdapter {
  createMetadata(docRecord: ServiceItemTicketDocument): Promise<void>;
  updateMetadata(
    bookingId: string,
    documentId: string,
    patch: Partial<ServiceItemTicketDocument>
  ): Promise<void>;
  listByBooking(bookingId: string): Promise<ServiceItemTicketDocument[]>;
  listByServiceItem(bookingId: string, serviceItemId: string): Promise<ServiceItemTicketDocument[]>;
}

export interface ServiceItemTicketServiceDeps {
  binaryAdapter?: ServiceItemTicketBinaryAdapter;
  metadataAdapter?: ServiceItemTicketMetadataAdapter;
  uploadConfig?: Partial<ServiceItemTicketUploadConfig>;
  /** Optional hook to override browser auth/bucket pre-flight during automated tests. */
  skipBrowserPreflight?: boolean;
}

export interface RecoverableTicketUploadDraft {
  document: ServiceItemTicketDocument;
  uploadedAtStorage: boolean;
  failureReason: string;
}

export interface ServiceItemTicketOperationResult {
  success: boolean;
  document?: ServiceItemTicketDocument;
  previousDocument?: ServiceItemTicketDocument;
  error?: string;
  errorCode?:
    | 'PERMISSION_DENIED'
    | 'AUTH_REQUIRED'
    | 'BUCKET_NOT_CONFIGURED'
    | 'NETWORK_UNAVAILABLE'
    | 'CANCELLED'
    | 'ITEM_NOT_FOUND'
    | 'ITEM_NOT_CONFIRMED'
    | 'VALIDATION_FAILED'
    | 'DUPLICATE_IN_FLIGHT'
    | 'STORAGE_UPLOAD_FAILED'
    | 'UPLOAD_TIMEOUT'
    | 'METADATA_SAVE_FAILED'
    | 'DOCUMENT_NOT_FOUND'
    | 'DELETE_FAILED';
  errorCategory?: TicketUploadErrorCategory;
  firebaseErrorCode?: string;
  isRetryable?: boolean;
  retryCount?: number;
  orphanCleanedUp?: boolean;
  recoverableDraft?: RecoverableTicketUploadDraft;
}

export interface UploadServiceItemTicketInput {
  booking: Booking;
  serviceItemId: string;
  file: File | Blob;
  originalFilename: string;
  mimeType?: string;
  title?: string;
  description?: string;
  idempotencyKey?: string;
  documentId?: string;
  onProgress?: (progress: ServiceItemTicketUploadProgress) => void;
  onTaskReady?: (handle: ServiceItemTicketUploadHandle) => void;
}

export interface ReplaceServiceItemTicketInput {
  booking: Booking;
  existingDocument: ServiceItemTicketDocument;
  file: File | Blob;
  originalFilename: string;
  mimeType?: string;
  title?: string;
  description?: string;
  replaceReason?: string;
  onProgress?: (progress: ServiceItemTicketUploadProgress) => void;
  onTaskReady?: (handle: ServiceItemTicketUploadHandle) => void;
}

export interface RenameServiceItemTicketInput {
  booking: Booking;
  existingDocument: ServiceItemTicketDocument;
  title: string;
  description?: string;
}

export interface DeleteServiceItemTicketInput {
  booking: Booking;
  existingDocument: ServiceItemTicketDocument;
  reason?: string;
}

// In-flight deduplication guard (prevents duplicate uploads from double-clicks / rapid retries)
const inFlightUploads = new Map<string, Promise<ServiceItemTicketOperationResult>>();

// Session-scoped, user-bound, TTL-limited binary cache for fast authenticated previews/downloads.
// Temporary auth/binaries are NEVER cached indefinitely and never leak across user accounts.
const SESSION_TICKET_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const SESSION_TICKET_CACHE_MAX_ENTRIES = 25;

interface CachedTicketBinaryEntry {
  bytes: Uint8Array;
  mimeType: string;
  cachedAt: number;
  uid: string;
  storagePath: string;
}

const sessionTicketBinaryCache = new Map<string, CachedTicketBinaryEntry>();

function buildTicketCacheKey(storagePath: string, uid?: string): string {
  const activeUid = uid || auth.currentUser?.uid || 'anon';
  return `${activeUid}::${storagePath}`;
}

function getCachedTicketBinary(storagePath: string, uid?: string): CachedTicketBinaryEntry | null {
  const key = buildTicketCacheKey(storagePath, uid);
  const entry = sessionTicketBinaryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > SESSION_TICKET_CACHE_TTL_MS) {
    sessionTicketBinaryCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedTicketBinary(storagePath: string, bytes: Uint8Array, mimeType: string, uid?: string): void {
  const activeUid = uid || auth.currentUser?.uid || 'anon';
  const key = buildTicketCacheKey(storagePath, activeUid);
  // Evict oldest entry when cache exceeds bounded capacity
  if (sessionTicketBinaryCache.size >= SESSION_TICKET_CACHE_MAX_ENTRIES && !sessionTicketBinaryCache.has(key)) {
    const oldestKey = sessionTicketBinaryCache.keys().next().value;
    if (oldestKey) sessionTicketBinaryCache.delete(oldestKey);
  }
  sessionTicketBinaryCache.set(key, {
    bytes,
    mimeType,
    cachedAt: Date.now(),
    uid: activeUid,
    storagePath
  });
}

function deleteCachedTicketBinaryByPath(storagePath: string): void {
  for (const [key, entry] of sessionTicketBinaryCache.entries()) {
    if (entry.storagePath === storagePath) {
      sessionTicketBinaryCache.delete(key);
    }
  }
}

function sanitizePathSegment(raw: string, maxLen = 80): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'item').slice(0, maxLen);
}

export interface ServiceItemTicketStorageLocation {
  safeBookingId: string;
  safeServiceItemId: string;
  safeDocumentId: string;
  safeFilename: string;
  storagePath: string;
}

export function sanitizeTicketFilename(
  rawFilename: string,
  enforcedExtension?: ServiceItemTicketExtension
): string {
  const leaf = String(rawFilename || '')
    .trim()
    .replace(/^.*[\\/]/, '');
  const dotIdx = leaf.lastIndexOf('.');
  const rawBase = dotIdx > 0 ? leaf.slice(0, dotIdx) : leaf;
  const rawExt = dotIdx > 0 && dotIdx < leaf.length - 1 ? leaf.slice(dotIdx + 1).toLowerCase() : '';
  const finalExt = enforcedExtension || (ALLOWED_TICKET_EXTENSIONS.has(rawExt as ServiceItemTicketExtension) ? rawExt : 'pdf');

  const cleanedBase = rawBase
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[_.-]+|[_.-]+$/g, '');

  const maxBaseLen = Math.max(12, 118 - finalExt.length - 1);
  const safeBase = (cleanedBase || 'ticket').slice(0, maxBaseLen).replace(/[_.-]+$/g, '') || 'ticket';
  return `${safeBase}.${finalExt}`;
}

export function deriveDefaultTicketTitle(originalFilename: string): string {
  const leaf = String(originalFilename || '')
    .trim()
    .replace(/^.*[\\/]/, '');
  const withoutExt = leaf.replace(/\.[^.]+$/, '').trim();
  const normalized = withoutExt.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (normalized || 'Service Ticket').slice(0, 140);
}

/**
 * Produces canonical Storage path segments AND matching metadata IDs so that
 * `storage.rules` path capture variables `{bookingId}`, `{serviceItemId}`, `{docId}`
 * ALWAYS equal `request.resource.metadata.bookingId`, `.serviceItemId`, and `.documentId`
 * verbatim — even when raw IDs contain characters replaced by path sanitization.
 */
export function buildServiceItemTicketStorageLocation(params: {
  bookingId: string;
  serviceItemId: string;
  documentId: string;
  originalFilename: string;
  enforcedExtension?: ServiceItemTicketExtension;
}): ServiceItemTicketStorageLocation {
  const safeBookingId = sanitizePathSegment(params.bookingId, 96);
  const safeServiceItemId = sanitizePathSegment(params.serviceItemId, 96);
  const safeDocumentId = sanitizePathSegment(params.documentId, 96);
  const safeFilename = sanitizeTicketFilename(params.originalFilename, params.enforcedExtension);
  return {
    safeBookingId,
    safeServiceItemId,
    safeDocumentId,
    safeFilename,
    storagePath: `bookings/${safeBookingId}/serviceItems/${safeServiceItemId}/tickets/${safeDocumentId}/${safeFilename}`
  };
}

export function buildServiceItemTicketStoragePath(params: {
  bookingId: string;
  serviceItemId: string;
  documentId: string;
  originalFilename: string;
  enforcedExtension?: ServiceItemTicketExtension;
}): string {
  return buildServiceItemTicketStorageLocation(params).storagePath;
}

export function formatTicketFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getTicketFormatBadgeLabel(ext: string): 'PDF' | 'JPG' | 'XLSX' {
  const lowered = String(ext || '').toLowerCase();
  if (lowered === 'pdf') return 'PDF';
  if (lowered === 'xlsx') return 'XLSX';
  return 'JPG';
}

export type TicketAttachmentPreviewKind = 'PDF' | 'IMAGE' | 'XLSX' | 'UNSUPPORTED';

const IMAGE_TICKET_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

/**
 * Authoritatively classifies an attachment's preview kind using extension, original filename,
 * MIME type, and (optionally) leading binary magic bytes. Never blindly forces unknown
 * document formats into an image tag.
 */
export function resolveTicketAttachmentKind(
  docRecord: Partial<Pick<ServiceItemTicketDocument, 'fileExtension' | 'originalFilename' | 'mimeType'>>,
  bytes?: Uint8Array | null
): TicketAttachmentPreviewKind {
  const extFromField = String(docRecord.fileExtension || '').trim().toLowerCase().replace(/^\./, '');
  const extFromName = extractExtension(String(docRecord.originalFilename || ''));
  const ext = extFromField || extFromName;
  const mime = String(docRecord.mimeType || '').trim().toLowerCase();

  if (ext === 'pdf' || mime === 'application/pdf') return 'PDF';
  if (
    ext === 'xlsx' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return 'XLSX';
  }
  if (
    IMAGE_TICKET_EXTENSIONS.has(ext) ||
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/png' ||
    mime === 'image/webp' ||
    mime === 'image/gif'
  ) {
    return 'IMAGE';
  }

  // Fallback magic-byte sniffing ONLY if metadata had no usable extension or MIME type
  if (!ext && (!mime || mime === 'application/octet-stream') && bytes && bytes.byteLength >= 4) {
    if (hasPdfMagicBytes(bytes)) return 'PDF';
    if (hasJpegMagicBytes(bytes)) return 'IMAGE';
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return 'IMAGE';
    }
    if (hasZipLocalHeaderMagicBytes(bytes) && isValidXlsxWorkbook(bytes)) return 'XLSX';
  }

  return 'UNSUPPORTED';
}

export function getTicketFormatDisplayLabel(
  docRecord: Partial<Pick<ServiceItemTicketDocument, 'fileExtension' | 'originalFilename' | 'mimeType'>>
): string {
  const extFromField = String(docRecord.fileExtension || '').trim().toLowerCase().replace(/^\./, '');
  const extFromName = extractExtension(String(docRecord.originalFilename || ''));
  const ext = extFromField || extFromName;
  if (ext) {
    if (ext === 'jpeg') return 'JPG';
    return ext.toUpperCase().slice(0, 8);
  }
  const kind = resolveTicketAttachmentKind(docRecord);
  if (kind === 'PDF') return 'PDF';
  if (kind === 'XLSX') return 'XLSX';
  if (kind === 'IMAGE') return 'IMAGE';
  return 'FILE';
}

/**
 * Preserves the originally uploaded filename verbatim (removing any accidental directory prefix)
 * and appends the authoritative file extension ONLY if the stored filename had no extension.
 */
export function resolveTicketDownloadFilename(
  docRecord: Partial<Pick<ServiceItemTicketDocument, 'originalFilename' | 'title' | 'fileExtension' | 'id'>>
): string {
  const leaf = String(docRecord.originalFilename || docRecord.title || `ticket_${docRecord.id || 'file'}`)
    .trim()
    .replace(/^.*[\\/]/, '')
    .replace(/[\r\n\x00-\x1f\x7f]/g, '')
    .trim();

  const cleanExt = String(docRecord.fileExtension || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
    .replace(/[^a-z0-9]/g, '');

  const base = leaf || (cleanExt ? `ticket.${cleanExt}` : 'ticket');
  if (cleanExt && !/\.[a-z0-9]{2,6}$/i.test(base)) {
    return `${base}.${cleanExt}`;
  }
  return base;
}

/**
 * Normalizes and validates a Firebase Storage object path (strips `storage://`, `gs://<bucket>/`,
 * and leading slashes; blocks path traversal and non-Storage external URLs).
 */
export function normalizeTicketStoragePath(
  rawPath: string | undefined | null,
  expectedBookingId?: string
): { valid: true; storagePath: string } | { valid: false; error: string } {
  if (typeof rawPath !== 'string') {
    return { valid: false, error: 'Attachment metadata is missing its Firebase Storage path.' };
  }
  let cleaned = rawPath.trim();
  if (!cleaned) {
    return { valid: false, error: 'Attachment metadata has an empty Firebase Storage path.' };
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return {
      valid: false,
      error: 'Invalid Storage path: temporary or external HTTP URLs cannot be used as Storage object paths.'
    };
  }
  if (/^storage:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^storage:\/\//i, '');
  } else if (/^gs:\/\//i.test(cleaned)) {
    const withoutScheme = cleaned.replace(/^gs:\/\//i, '');
    const slashIdx = withoutScheme.indexOf('/');
    if (slashIdx <= 0) {
      return { valid: false, error: 'Malformed gs:// Firebase Storage path on attachment metadata.' };
    }
    cleaned = withoutScheme.slice(slashIdx + 1);
  }
  cleaned = cleaned.replace(/^\/+/, '');

  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('\\') ||
    cleaned.includes('?') ||
    cleaned.includes('#') ||
    /[\x00-\x1f\x7f]/.test(cleaned)
  ) {
    return { valid: false, error: 'Attachment Storage path contains invalid or unsafe characters.' };
  }

  if (expectedBookingId) {
    const safeBooking = sanitizePathSegment(expectedBookingId, 96);
    const allowedPrefixes = [`bookings/${expectedBookingId}/`, `bookings/${safeBooking}/`];
    if (!allowedPrefixes.some(prefix => cleaned.startsWith(prefix))) {
      return {
        valid: false,
        error: `Attachment Storage path does not match booking "${expectedBookingId}".`
      };
    }
  }

  return { valid: true, storagePath: cleaned };
}

/**
 * Verifies downloaded binary bytes are non-empty and are NOT an HTML error page or
 * Firebase JSON error payload accidentally returned under a document filename.
 */
export function validateDownloadedTicketBytes(
  bytes: Uint8Array,
  declaredMimeType?: string
): { valid: true } | { valid: false; error: string } {
  if (!bytes || bytes.byteLength <= 0) {
    return { valid: false, error: 'The retrieved file is empty (0 bytes) and cannot be previewed or downloaded.' };
  }
  const lowerMime = String(declaredMimeType || '').toLowerCase();
  if (lowerMime.includes('text/html')) {
    return {
      valid: false,
      error: 'Received an HTML error page instead of the original attachment file.'
    };
  }
  const probeLen = Math.min(bytes.byteLength, 256);
  let head = '';
  for (let i = 0; i < probeLen; i++) {
    const b = bytes[i];
    if (b === 0) break;
    head += String.fromCharCode(b);
  }
  const trimmed = head.trim().toLowerCase();
  if (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    (trimmed.startsWith('{"error"') && !lowerMime.includes('json'))
  ) {
    return {
      valid: false,
      error: 'Received an error response instead of the original attachment binary.'
    };
  }
  return { valid: true };
}

export type TicketRetrievalErrorCode =
  | 'PERMISSION_DENIED'
  | 'AUTH_REQUIRED'
  | 'BOOKING_MISMATCH'
  | 'SERVICE_ITEM_MISMATCH'
  | 'METADATA_NOT_FOUND'
  | 'OBJECT_NOT_FOUND'
  | 'INVALID_STORAGE_PATH'
  | 'INVALID_FILE_PAYLOAD'
  | 'NETWORK_UNAVAILABLE'
  | 'STORAGE_UPLOAD_FAILED';

export class TicketRetrievalError extends Error {
  public readonly code: TicketRetrievalErrorCode;
  public readonly firebaseErrorCode?: string;
  public readonly isRetryable: boolean;

  constructor(params: {
    code: TicketRetrievalErrorCode;
    message: string;
    firebaseErrorCode?: string;
    isRetryable?: boolean;
  }) {
    super(params.message);
    this.name = 'TicketRetrievalError';
    this.code = params.code;
    this.firebaseErrorCode = params.firebaseErrorCode;
    this.isRetryable = Boolean(params.isRetryable);
  }
}

function classifyTicketRetrievalError(err: unknown, context?: { documentId?: string; bookingId?: string; storagePath?: string }): TicketRetrievalError {
  if (err instanceof TicketRetrievalError) {
    return err;
  }
  if (err instanceof ClassifiedTicketUploadError) {
    const mapped: TicketRetrievalErrorCode =
      err.category === 'AUTH_REQUIRED'
        ? 'AUTH_REQUIRED'
        : err.category === 'PERMISSION_DENIED'
        ? 'PERMISSION_DENIED'
        : err.category === 'NETWORK_UNAVAILABLE'
        ? 'NETWORK_UNAVAILABLE'
        : 'STORAGE_UPLOAD_FAILED';
    return new TicketRetrievalError({
      code: mapped,
      message: err.message,
      firebaseErrorCode: err.firebaseErrorCode,
      isRetryable: err.isRetryable
    });
  }

  const rawCode = String((err as any)?.code || '').trim();
  const rawMessage = String((err as any)?.message || err || '').trim();
  const lower = rawMessage.toLowerCase();
  const docLabel = context?.documentId ? ` (Attachment ID: ${context.documentId})` : '';

  if (rawCode === 'storage/object-not-found' || lower.includes('object does not exist') || lower.includes('not found')) {
    return new TicketRetrievalError({
      code: 'OBJECT_NOT_FOUND',
      firebaseErrorCode: rawCode || 'storage/object-not-found',
      isRetryable: false,
      message: `Original file not found in Firebase Storage${docLabel}. It may have been deleted or not finished uploading.`
    });
  }

  if (rawCode === 'storage/unauthenticated' || rawCode.startsWith('auth/') || lower.includes('unauthenticated') || lower.includes('expired')) {
    return new TicketRetrievalError({
      code: 'AUTH_REQUIRED',
      firebaseErrorCode: rawCode || 'storage/unauthenticated',
      isRetryable: false,
      message: 'Your Firebase sign-in session is missing or expired. Please sign in again and retry.'
    });
  }

  if (rawCode === 'storage/unauthorized' || rawCode === 'permission-denied' || lower.includes('permission denied') || lower.includes('not authorized')) {
    return new TicketRetrievalError({
      code: 'PERMISSION_DENIED',
      firebaseErrorCode: rawCode || 'storage/unauthorized',
      isRetryable: false,
      message: `Permission denied by Firebase Storage${docLabel}. Ensure your account is authorised for this booking and storage.rules is published.`
    });
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (
    isOffline ||
    rawCode === 'storage/network-offline' ||
    rawCode === 'storage/retry-limit-exceeded' ||
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('failed to fetch') ||
    lower.includes('timed out')
  ) {
    return new TicketRetrievalError({
      code: 'NETWORK_UNAVAILABLE',
      firebaseErrorCode: rawCode || 'storage/network-offline',
      isRetryable: true,
      message: 'Network interruption while retrieving the attachment. Please check your connection and retry.'
    });
  }

  return new TicketRetrievalError({
    code: 'STORAGE_UPLOAD_FAILED',
    firebaseErrorCode: rawCode || 'storage/unknown',
    isRetryable: true,
    message: rawMessage || 'Failed to retrieve attachment from Firebase Storage. Please retry.'
  });
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function blobToUint8Array(input: Blob | Uint8Array): Promise<Uint8Array> {
  if (input instanceof Uint8Array) return input;
  const buffer = await input.arrayBuffer();
  return new Uint8Array(buffer);
}

async function computeOptionalSha256(bytes: Uint8Array): Promise<string | undefined> {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer);
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Non-critical checksum
  }
  return undefined;
}

function stripUndefinedFields<T extends Record<string, any>>(input: T): T {
  const out: Record<string, any> = {};
  Object.entries(input).forEach(([key, value]) => {
    if (value === undefined) return;
    out[key] = value;
  });
  return out as T;
}

function extractExtension(filename: string): string {
  const leaf = String(filename || '')
    .trim()
    .replace(/^.*[\\/]/, '');
  const idx = leaf.lastIndexOf('.');
  if (idx <= 0 || idx === leaf.length - 1) return '';
  return leaf.slice(idx + 1).toLowerCase();
}

function mapExtensionToCanonicalMime(ext: ServiceItemTicketExtension): ServiceItemTicketMimeType {
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return 'image/jpeg';
}

function hasJpegMagicBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  // Allow optional leading UTF-8 BOM or whitespace before %PDF-
  const maxOffset = Math.min(bytes.length - 5, 16);
  for (let offset = 0; offset <= maxOffset; offset++) {
    if (
      bytes[offset] === 0x25 && // %
      bytes[offset + 1] === 0x50 && // P
      bytes[offset + 2] === 0x44 && // D
      bytes[offset + 3] === 0x46 && // F
      bytes[offset + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function hasZipLocalHeaderMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 && // P
    bytes[1] === 0x4b && // K
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function isValidXlsxWorkbook(bytes: Uint8Array): boolean {
  if (!hasZipLocalHeaderMagicBytes(bytes)) return false;
  try {
    const workbook = XLSX.read(bytes, { type: 'array', bookSheets: true });
    return Boolean(workbook && Array.isArray(workbook.SheetNames) && workbook.SheetNames.length > 0);
  } catch {
    return false;
  }
}

/**
 * Validates extension, MIME type, file size, and binary magic bytes / workbook integrity.
 * Rejects unsupported formats, 0-byte files, oversized files (>25MB), spoofed extensions,
 * and corrupted PDF/JPG/XLSX payloads.
 */
export async function validateServiceItemTicketFileAsync(params: {
  file: Blob | Uint8Array;
  originalFilename: string;
  mimeType?: string;
}): Promise<ServiceItemTicketValidationResult & { bytes?: Uint8Array }> {
  const rawName = String(params.originalFilename || '').trim();
  if (!rawName) {
    return { valid: false, error: 'A valid filename is required.' };
  }
  if (rawName.includes('\0')) {
    return { valid: false, error: 'Filename contains invalid characters.' };
  }

  const ext = extractExtension(rawName);
  if (!ALLOWED_TICKET_EXTENSIONS.has(ext as ServiceItemTicketExtension)) {
    return {
      valid: false,
      errorCategory: 'FILE_TYPE_NOT_SUPPORTED',
      error: `File type not supported: ".${ext || 'unknown'}". Allowed formats: JPG, JPEG, PDF, and XLSX only.`
    };
  }
  const typedExt = ext as ServiceItemTicketExtension;
  const canonicalMime = mapExtensionToCanonicalMime(typedExt);

  const declaredMime = String(params.mimeType || '').toLowerCase().trim();
  const normalizedDeclaredMime = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  if (
    normalizedDeclaredMime &&
    normalizedDeclaredMime !== 'application/octet-stream' &&
    normalizedDeclaredMime !== canonicalMime
  ) {
    return {
      valid: false,
      errorCategory: 'FILE_TYPE_NOT_SUPPORTED',
      error: `File type not supported: "${rawName}" has MIME type "${declaredMime}", which does not match .${typedExt.toUpperCase()}.`
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = await blobToUint8Array(params.file);
  } catch {
    return {
      valid: false,
      errorCategory: 'VALIDATION_FAILED',
      error: 'Unable to read the selected file. The file may be corrupted.'
    };
  }

  if (!bytes || bytes.byteLength <= 0) {
    return {
      valid: false,
      errorCategory: 'VALIDATION_FAILED',
      error: 'The selected file is empty (0 bytes) and cannot be uploaded.'
    };
  }

  if (bytes.byteLength > MAX_SERVICE_ITEM_TICKET_SIZE_BYTES) {
    return {
      valid: false,
      errorCategory: 'FILE_SIZE_EXCEEDED',
      error: `File exceeds size limit: ${formatTicketFileSize(bytes.byteLength)} exceeds the maximum limit of ${Math.round(
        MAX_SERVICE_ITEM_TICKET_SIZE_BYTES / (1024 * 1024)
      )} MB.`
    };
  }

  // Strict binary signature verification to reject corrupted or spoofed files
  if (typedExt === 'jpg' || typedExt === 'jpeg') {
    if (!hasJpegMagicBytes(bytes)) {
      return {
        valid: false,
        error: `The file "${rawName}" is not a valid JPEG image (invalid file header or corrupted image).`
      };
    }
  } else if (typedExt === 'pdf') {
    if (!hasPdfMagicBytes(bytes)) {
      return {
        valid: false,
        error: `The file "${rawName}" is not a valid PDF document (missing %PDF header or corrupted file).`
      };
    }
  } else if (typedExt === 'xlsx') {
    if (!isValidXlsxWorkbook(bytes)) {
      return {
        valid: false,
        error: `The file "${rawName}" is not a valid Excel (.xlsx) workbook (corrupted or unsupported archive).`
      };
    }
  }

  return {
    valid: true,
    extension: typedExt,
    mimeType: canonicalMime,
    fileSize: bytes.byteLength,
    sanitizedFilename: sanitizeTicketFilename(rawName),
    defaultTitle: deriveDefaultTicketTitle(rawName),
    bytes
  };
}

/**
 * Authoritative Service Item confirmation eligibility check.
 * - Only Supplier Confirmed (or Completed, non-cancelled) Service Items allow new ticket uploads.
 * - Amended / Cancelled / Unconfirmed items clearly expose their status while preserving any
 *   previously uploaded ticket history.
 */
export function evaluateServiceItemTicketEligibility(
  item: Partial<BookingItem> | null | undefined
): ServiceItemTicketEligibility {
  if (!item) {
    return {
      isConfirmed: false,
      canUploadNew: false,
      canonicalStatus: 'Pending Allocation',
      lifecycleState: 'UNCONFIRMED',
      statusBadgeLabel: 'Unknown',
      reason: 'Service item could not be found.'
    };
  }

  const canonicalStatus = resolveCanonicalAllocationStatus(item);
  const isCancelled = Boolean(item.isCancelled || canonicalStatus === 'Cancelled' || item.operationalStatus === 'Cancelled');
  if (isCancelled) {
    return {
      isConfirmed: false,
      canUploadNew: false,
      canonicalStatus: 'Cancelled',
      lifecycleState: 'CANCELLED',
      statusBadgeLabel: 'Cancelled',
      reason: 'This service item is cancelled. Existing ticket history is preserved read-only; new uploads are disabled.'
    };
  }

  const isAmended =
    canonicalStatus === 'Amendment Required' ||
    item.supplierConfirmationStatus === 'Supplier Reconfirmation Required';
  if (isAmended) {
    return {
      isConfirmed: false,
      canUploadNew: false,
      canonicalStatus,
      lifecycleState: 'AMENDED',
      statusBadgeLabel: 'Amendment / Reconfirmation Required',
      reason: 'This service item requires supplier reconfirmation before uploading new tickets. Existing tickets are preserved.'
    };
  }

  const isConfirmed =
    canonicalStatus === 'Supplier Confirmed' || canonicalStatus === 'Completed';
  if (isConfirmed) {
    return {
      isConfirmed: true,
      canUploadNew: true,
      canonicalStatus,
      lifecycleState: 'CONFIRMED',
      statusBadgeLabel: canonicalStatus === 'Completed' ? 'Completed & Confirmed' : 'Confirmed'
    };
  }

  return {
    isConfirmed: false,
    canUploadNew: false,
    canonicalStatus,
    lifecycleState: 'UNCONFIRMED',
    statusBadgeLabel: canonicalStatus,
    reason: `Ticket upload is available only for confirmed service items (current status: ${canonicalStatus}).`
  };
}

// ============================================================================
// FIREBASE STORAGE ERROR CLASSIFICATION & SAFE DIAGNOSTIC LOGGING
// ============================================================================

export class ClassifiedTicketUploadError extends Error {
  public readonly category: TicketUploadErrorCategory;
  public readonly firebaseErrorCode: string;
  public readonly isRetryable: boolean;

  constructor(params: {
    message: string;
    category: TicketUploadErrorCategory;
    firebaseErrorCode: string;
    isRetryable: boolean;
  }) {
    super(params.message);
    this.name = 'ClassifiedTicketUploadError';
    this.category = params.category;
    this.firebaseErrorCode = params.firebaseErrorCode;
    this.isRetryable = params.isRetryable;
  }
}

export interface ClassifiedUploadErrorInfo {
  category: TicketUploadErrorCategory;
  errorCode: NonNullable<ServiceItemTicketOperationResult['errorCode']>;
  firebaseErrorCode: string;
  userMessage: string;
  isRetryable: boolean;
}

export function classifyFirebaseStorageError(err: unknown): ClassifiedUploadErrorInfo {
  if (err instanceof ClassifiedTicketUploadError) {
    const mappedCode: NonNullable<ServiceItemTicketOperationResult['errorCode']> =
      err.category === 'BUCKET_NOT_CONFIGURED'
        ? 'BUCKET_NOT_CONFIGURED'
        : err.category === 'AUTH_REQUIRED'
        ? 'AUTH_REQUIRED'
        : err.category === 'PERMISSION_DENIED'
        ? 'PERMISSION_DENIED'
        : err.category === 'NETWORK_UNAVAILABLE'
        ? 'NETWORK_UNAVAILABLE'
        : err.category === 'CANCELLED'
        ? 'CANCELLED'
        : err.category === 'UPLOAD_STALLED'
        ? 'UPLOAD_TIMEOUT'
        : 'STORAGE_UPLOAD_FAILED';

    return {
      category: err.category,
      errorCode: mappedCode,
      firebaseErrorCode: err.firebaseErrorCode,
      userMessage: err.message,
      isRetryable: err.isRetryable
    };
  }

  const rawCode = String((err as any)?.code || '').trim();
  const rawMessage = String((err as any)?.message || err || '').trim();
  const lowerMsg = rawMessage.toLowerCase();

  // Permanent: Missing / unprovisioned Storage bucket
  if (
    rawCode === 'storage/bucket-not-found' ||
    rawCode === 'storage/project-not-found' ||
    lowerMsg.includes('bucket does not exist') ||
    lowerMsg.includes('storage bucket') ||
    lowerMsg.includes('not initialized')
  ) {
    const bucketLabel = FIREBASE_STORAGE_BUCKET || '(unconfigured)';
    return {
      category: 'BUCKET_NOT_CONFIGURED',
      errorCode: 'BUCKET_NOT_CONFIGURED',
      firebaseErrorCode: rawCode || 'storage/bucket-not-found',
      userMessage: `Storage bucket configuration error: Firebase Storage bucket "${bucketLabel}" on project "${FIREBASE_PROJECT_ID}" is not provisioned or unreachable (HTTP 404). Enable Firebase Storage in Firebase Console and deploy storage.rules.`,
      isRetryable: false
    };
  }

  // Permanent: Missing or expired Firebase Authentication
  if (
    rawCode === 'storage/unauthenticated' ||
    rawCode === 'auth/no-current-user' ||
    rawCode === 'auth/user-token-expired' ||
    rawCode === 'auth/id-token-expired' ||
    lowerMsg.includes('unauthenticated') ||
    lowerMsg.includes('authentication required')
  ) {
    return {
      category: 'AUTH_REQUIRED',
      errorCode: 'AUTH_REQUIRED',
      firebaseErrorCode: rawCode || 'storage/unauthenticated',
      userMessage:
        'Authentication required: your Firebase sign-in session is missing or expired. Please sign in again and retry the upload.',
      isRetryable: false
    };
  }

  // Permanent: Firebase Storage Security Rules denied access
  if (
    rawCode === 'storage/unauthorized' ||
    rawCode === 'permission-denied' ||
    lowerMsg.includes('permission denied') ||
    lowerMsg.includes('does not have permission') ||
    lowerMsg.includes('not authorized')
  ) {
    return {
      category: 'PERMISSION_DENIED',
      errorCode: 'PERMISSION_DENIED',
      firebaseErrorCode: rawCode || 'storage/unauthorized',
      userMessage:
        'Permission denied: your account is not authorised by Firebase Storage security rules to upload tickets to this booking.',
      isRetryable: false
    };
  }

  // User-initiated cancel
  if (rawCode === 'storage/canceled' || lowerMsg.includes('upload cancelled') || lowerMsg.includes('canceled')) {
    return {
      category: 'CANCELLED',
      errorCode: 'CANCELLED',
      firebaseErrorCode: rawCode || 'storage/canceled',
      userMessage: 'Upload cancelled.',
      isRetryable: false
    };
  }

  // Permanent: Quota / invalid format / invalid argument
  if (
    rawCode === 'storage/quota-exceeded' ||
    rawCode === 'storage/invalid-format' ||
    rawCode === 'storage/invalid-argument'
  ) {
    return {
      category: 'UPLOAD_FAILED',
      errorCode: 'STORAGE_UPLOAD_FAILED',
      firebaseErrorCode: rawCode,
      userMessage:
        rawCode === 'storage/quota-exceeded'
          ? 'Upload failed: Firebase Storage project quota has been exceeded.'
          : `Upload failed: invalid upload request (${rawCode}).`,
      isRetryable: false
    };
  }

  // Offline / Network unavailable
  const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (
    isBrowserOffline ||
    rawCode === 'storage/network-offline' ||
    lowerMsg.includes('network') ||
    lowerMsg.includes('offline') ||
    lowerMsg.includes('failed to fetch') ||
    lowerMsg.includes('connection reset')
  ) {
    return {
      category: 'NETWORK_UNAVAILABLE',
      errorCode: 'NETWORK_UNAVAILABLE',
      firebaseErrorCode: rawCode || 'storage/network-offline',
      userMessage:
        'Network unavailable: check your internet connection and click Retry to resume uploading.',
      isRetryable: true
    };
  }

  // Transient retryable: SDK retry limit exceeded, checksum mismatch, server wrong size, or verified stall/timeout
  if (
    rawCode === 'storage/retry-limit-exceeded' ||
    rawCode === 'storage/invalid-checksum' ||
    rawCode === 'storage/server-file-wrong-size' ||
    lowerMsg.includes('stalled') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('timeout')
  ) {
    return {
      category: 'UPLOAD_STALLED',
      errorCode: 'UPLOAD_TIMEOUT',
      firebaseErrorCode: rawCode || 'storage/retry-limit-exceeded',
      userMessage:
        rawMessage ||
        'Upload failed to make progress while connected. Please verify your network and click Retry.',
      isRetryable: true
    };
  }

  // Unknown Firebase Storage error (often surfaces from CORS/network transport failures)
  const isTransientUnknown = rawCode === 'storage/unknown' || !rawCode;
  return {
    category: 'UPLOAD_FAILED',
    errorCode: 'STORAGE_UPLOAD_FAILED',
    firebaseErrorCode: rawCode || 'storage/unknown',
    userMessage: rawMessage
      ? `Upload failed: ${rawMessage}`
      : 'Upload failed due to an unexpected Firebase Storage error. Please retry.',
    isRetryable: isTransientUnknown
  };
}

/**
 * Authorized internal diagnostic logger.
 * Strictly omits credentials, tokens, API keys, and private download URLs.
 */
function logTicketUploadDiagnostic(
  level: 'info' | 'warn' | 'error',
  event: string,
  details: Record<string, string | number | boolean | null | undefined>
): void {
  try {
    const safePayload = {
      scope: 'ServiceItemTickets',
      event,
      bucket: FIREBASE_STORAGE_BUCKET || 'UNCONFIGURED',
      projectId: FIREBASE_PROJECT_ID,
      timestamp: new Date().toISOString(),
      ...details
    };
    if (level === 'error') {
      console.error('[TicketUpload]', safePayload);
    } else if (level === 'warn') {
      console.warn('[TicketUpload]', safePayload);
    }
  } catch {
    // Diagnostic logging must never crash upload flows
  }
}

/**
 * Verifies active Firebase Auth session (including non-expired ID token) and
 * Firebase Storage bucket availability BEFORE initiating a resumable upload.
 * Prevents silent 10-minute SDK retry loops when auth is missing or bucket returns HTTP 404.
 */
export async function verifyStorageUploadPreflightAsync(): Promise<{
  uid: string;
  bucket: string;
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ClassifiedTicketUploadError({
      category: 'NETWORK_UNAVAILABLE',
      firebaseErrorCode: 'storage/network-offline',
      isRetryable: true,
      message: 'Network unavailable: your browser is currently offline. Reconnect and retry the upload.'
    });
  }

  const configStatus = getFirebaseStorageConfigStatus();
  if (!configStatus.configured) {
    throw new ClassifiedTicketUploadError({
      category: 'BUCKET_NOT_CONFIGURED',
      firebaseErrorCode: 'storage/bucket-not-found',
      isRetryable: false,
      message: `Storage bucket configuration error: no Firebase Storage bucket is configured for project "${configStatus.projectId}".`
    });
  }

  // Verify live Firebase Auth session in browser runtime
  if (typeof window !== 'undefined') {
    const currentAuthUser = auth.currentUser;
    if (!currentAuthUser || !currentAuthUser.uid) {
      throw new ClassifiedTicketUploadError({
        category: 'AUTH_REQUIRED',
        firebaseErrorCode: 'storage/unauthenticated',
        isRetryable: false,
        message:
          'Authentication required: your Firebase authentication session is not active. Please sign out and sign in with your authorised staff account before uploading tickets.'
      });
    }

    try {
      await currentAuthUser.getIdToken(false);
    } catch {
      try {
        await currentAuthUser.getIdToken(true);
      } catch (refreshErr: any) {
        throw new ClassifiedTicketUploadError({
          category: 'AUTH_REQUIRED',
          firebaseErrorCode: refreshErr?.code || 'auth/id-token-expired',
          isRetryable: false,
          message:
            'Authentication required: your Firebase sign-in token has expired and could not be refreshed. Please sign in again and retry.'
        });
      }
    }
  }

  // Pre-flight bucket existence probe (cached 5 min when reachable; detects HTTP 404 in <1s)
  const probe = await probeFirebaseStorageBucketAsync();
  if (probe.status === 'BUCKET_NOT_FOUND' || probe.status === 'MISCONFIGURED') {
    logTicketUploadDiagnostic('error', 'preflight_bucket_missing', {
      httpStatus: probe.httpStatus,
      firebaseErrorCode: probe.firebaseErrorCode || 'storage/bucket-not-found'
    });
    throw new ClassifiedTicketUploadError({
      category: 'BUCKET_NOT_CONFIGURED',
      firebaseErrorCode: probe.firebaseErrorCode || 'storage/bucket-not-found',
      isRetryable: false,
      message: `Storage bucket configuration error: Firebase Storage bucket "${probe.bucket}" on project "${probe.projectId}" does not exist (HTTP 404). Enable Firebase Storage in Firebase Console (https://console.firebase.google.com/project/${probe.projectId}/storage) and deploy storage.rules.`
    });
  }

  return {
    uid: auth.currentUser?.uid || '',
    bucket: configStatus.storageBucket
  };
}

interface ServerTicketAuthPreflightResult {
  checked: boolean;
  authorized: boolean;
  errorCode?: string;
  reason?: string;
  storageRuleCompatibility?: {
    expectedToPassDeployedRules: boolean;
    matchedRuleBranch: string;
    blockingReasons: string[];
    requiresCustomClaimsForStorageRules: boolean;
  };
}

/**
 * Calls the authoritative server-side pre-flight endpoint (`POST /api/admin/service-item-tickets/authorize-upload`)
 * to verify the caller's Firebase ID token, Firestore `users/{uid}` role/approval/permissions,
 * booking assignment scope, and Firebase Storage Rules claim compatibility BEFORE initiating a Storage upload.
 */
async function verifyServerTicketAuthorizationPreflightAsync(params: {
  action: 'UPLOAD' | 'REPLACE';
  bookingId: string;
  serviceItemId: string;
  filename: string;
  mimeType: string;
  fileSize: number;
}): Promise<ServerTicketAuthPreflightResult> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return { checked: false, authorized: true };
  }
  const currentAuthUser = auth.currentUser;
  if (!currentAuthUser || !currentAuthUser.uid) {
    return {
      checked: true,
      authorized: false,
      errorCode: 'AUTH_REQUIRED',
      reason:
        'Authentication required: your Firebase authentication session is not active. Please sign in again before uploading tickets.'
    };
  }

  let idToken = '';
  try {
    idToken = await currentAuthUser.getIdToken(false);
  } catch {
    try {
      idToken = await currentAuthUser.getIdToken(true);
    } catch {
      return {
        checked: true,
        authorized: false,
        errorCode: 'AUTH_REQUIRED',
        reason: 'Authentication required: your Firebase sign-in token expired. Please sign in again and retry.'
      };
    }
  }

  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 7000) : null;
    const res = await fetch('/api/admin/service-item-tickets/authorize-upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        action: params.action,
        bookingId: params.bookingId,
        serviceItemId: params.serviceItemId,
        file: {
          filename: params.filename,
          mimeType: params.mimeType,
          fileSize: params.fileSize
        }
      }),
      signal: controller?.signal
    }).finally(() => {
      if (timer) clearTimeout(timer);
    });

    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      return { checked: false, authorized: true };
    }

    if (res.status === 401 || res.status === 403 || res.status === 400) {
      logTicketUploadDiagnostic('warn', 'server_auth_preflight_denied', {
        httpStatus: res.status,
        errorCode: String(data.errorCode || 'PERMISSION_DENIED'),
        bookingId: params.bookingId,
        serviceItemId: params.serviceItemId,
        firestoreRole: data.actor?.firestoreRole || 'UNKNOWN',
        approvalStatus: data.actor?.approvalStatus || 'UNKNOWN'
      });
      return {
        checked: true,
        authorized: false,
        errorCode: String(data.errorCode || 'PERMISSION_DENIED'),
        reason: String(data.error || data.reason || 'Permission denied by server ticket authorization.'),
        storageRuleCompatibility: data.storageRuleCompatibility
      };
    }

    // Note: if booking was created purely in local offline state (404), do not block client retry;
    // still retain storageRuleCompatibility so storage/unauthorized errors can show exact diagnostics.
    if (res.status === 404) {
      return {
        checked: true,
        authorized: true,
        storageRuleCompatibility: data.storageRuleCompatibility
      };
    }

    if (res.status === 200) {
      return {
        checked: true,
        authorized: Boolean(data.authorized),
        storageRuleCompatibility: data.storageRuleCompatibility
      };
    }

    return { checked: false, authorized: true };
  } catch {
    // Non-blocking fallback on transient pre-flight API reachability issues;
    // Firebase Storage SDK + Storage/Firestore Security Rules remain authoritative.
    return { checked: false, authorized: true };
  }
}

function buildActionableUnauthorizedMessage(
  baseMessage: string,
  preflight?: ServerTicketAuthPreflightResult | null
): string {
  const compat = preflight?.storageRuleCompatibility;
  if (compat) {
    if (!compat.expectedToPassDeployedRules && compat.blockingReasons.length > 0) {
      return `${baseMessage} Diagnostic: ${compat.blockingReasons[0]}`;
    }
    if (compat.expectedToPassDeployedRules) {
      return `${baseMessage} Your account passed server Firestore RBAC (${compat.matchedRuleBranch}), which indicates the Firebase Storage rules currently published in Firebase Console for bucket "${FIREBASE_STORAGE_BUCKET}" have not yet been updated from the default deny-all rules.`;
    }
  }
  return baseMessage;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// DEFAULT FIREBASE STORAGE & FIRESTORE ADAPTERS
// ============================================================================

const defaultFirebaseStorageAdapter: ServiceItemTicketBinaryAdapter = {
  async uploadFile({
    storagePath,
    bytes,
    mimeType,
    customMetadata,
    onProgress,
    onTransferProgress,
    onTaskReady,
    uploadConfig
  }) {
    const cfg: ServiceItemTicketUploadConfig = {
      ...DEFAULT_TICKET_UPLOAD_CONFIG,
      ...(uploadConfig || {})
    };

    // Step 1: Pre-flight Auth + Bucket verification (fails fast on 404/unauthenticated)
    await verifyStorageUploadPreflightAsync();

    const [storageInstance, { ref, uploadBytesResumable }] = await Promise.all([
      getFirebaseStorageAsync(),
      import('firebase/storage')
    ]);
    if (!storageInstance) {
      const status = getFirebaseStorageConfigStatus();
      throw new ClassifiedTicketUploadError({
        category: 'BUCKET_NOT_CONFIGURED',
        firebaseErrorCode: 'storage/bucket-not-found',
        isRetryable: false,
        message: `Storage bucket configuration error: ${status.lastInitError || 'Firebase Storage SDK could not be initialised.'}`
      });
    }

    const storageRef = ref(storageInstance, storagePath);
    const totalBytesFallback = bytes.byteLength || 0;

    return new Promise((resolve, reject) => {
      let settled = false;
      let startedAt = Date.now();
      let lastActiveProgressAt = Date.now();
      let pausedAccumulatedMs = 0;
      let pauseStartedAt: number | null = null;
      let maxBytesTransferred = 0;
      let hasReceivedAnyTransferByte = false;
      let currentTaskState: TicketFirebaseTaskState = 'running';
      let userCancelled = false;

      const uploadTask = uploadBytesResumable(storageRef, bytes, {
        contentType: mimeType,
        customMetadata
      });

      const handle: ServiceItemTicketUploadHandle = {
        pause() {
          if (settled || currentTaskState !== 'running') return false;
          try {
            const ok = uploadTask.pause();
            if (ok) {
              currentTaskState = 'paused';
              if (pauseStartedAt === null) pauseStartedAt = Date.now();
            }
            return ok;
          } catch {
            return false;
          }
        },
        resume() {
          if (settled || currentTaskState !== 'paused') return false;
          try {
            const ok = uploadTask.resume();
            if (ok) {
              if (pauseStartedAt !== null) {
                pausedAccumulatedMs += Date.now() - pauseStartedAt;
                pauseStartedAt = null;
              }
              currentTaskState = 'running';
              // Reset inactivity clock cleanly on resume so paused duration never counts as stall
              lastActiveProgressAt = Date.now();
            }
            return ok;
          } catch {
            return false;
          }
        },
        cancel() {
          if (settled) return false;
          userCancelled = true;
          currentTaskState = 'canceled';
          try {
            return uploadTask.cancel();
          } catch {
            return false;
          }
        },
        getTaskState() {
          return currentTaskState;
        }
      };

      onTaskReady?.(handle);

      const cleanup = () => {
        clearInterval(watchdogTimer);
      };

      const abortAsStalled = (reason: string, code: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        currentTaskState = 'error';
        try {
          uploadTask.cancel();
        } catch {
          // Ignore cancel cleanup errors
        }
        reject(
          new ClassifiedTicketUploadError({
            category: 'UPLOAD_STALLED',
            firebaseErrorCode: code,
            isRetryable: true,
            message: reason
          })
        );
      };

      // State-aware lifecycle watchdog:
      // - NEVER fires while task is paused.
      // - Distinguishes initial connection setup vs active transfer stall vs overall active duration.
      // - If browser goes offline while running, classifies as NETWORK_UNAVAILABLE instead of generic stall.
      const watchdogTimer = setInterval(() => {
        if (settled) return;
        const snapshotState = uploadTask.snapshot?.state;
        if (snapshotState === 'paused' || currentTaskState === 'paused') {
          if (pauseStartedAt === null) pauseStartedAt = Date.now();
          return;
        }

        if (pauseStartedAt !== null) {
          pausedAccumulatedMs += Date.now() - pauseStartedAt;
          pauseStartedAt = null;
          lastActiveProgressAt = Date.now();
        }

        const now = Date.now();
        const activeElapsedSinceProgress = now - lastActiveProgressAt;
        const totalActiveDuration = now - startedAt - pausedAccumulatedMs;

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          settled = true;
          cleanup();
          currentTaskState = 'error';
          try {
            uploadTask.cancel();
          } catch {
            // Ignore
          }
          reject(
            new ClassifiedTicketUploadError({
              category: 'NETWORK_UNAVAILABLE',
              firebaseErrorCode: 'storage/network-offline',
              isRetryable: true,
              message:
                'Network unavailable: internet connection was lost during upload. Reconnect and click Retry.'
            })
          );
          return;
        }

        const applicableStallLimit = hasReceivedAnyTransferByte
          ? cfg.inactivityStallTimeoutMs
          : cfg.initialConnectTimeoutMs;

        if (activeElapsedSinceProgress >= applicableStallLimit) {
          const secs = Math.round(applicableStallLimit / 1000);
          logTicketUploadDiagnostic('warn', 'upload_active_stall_detected', {
            storagePath,
            bytesTransferred: maxBytesTransferred,
            totalBytes: totalBytesFallback,
            hasReceivedAnyTransferByte,
            activeElapsedMs: activeElapsedSinceProgress
          });
          abortAsStalled(
            hasReceivedAnyTransferByte
              ? `Upload stalled: no data transferred for ${secs}s while connected (${formatTicketFileSize(maxBytesTransferred)} / ${formatTicketFileSize(totalBytesFallback)}). Please retry.`
              : `Upload could not start within ${secs}s. Check network connectivity, CORS/Storage bucket availability, or Firebase Storage rules and retry.`,
            'storage/retry-limit-exceeded'
          );
          return;
        }

        if (totalActiveDuration >= cfg.overallTimeoutMs) {
          abortAsStalled(
            `Upload exceeded maximum active transfer time (${Math.round(cfg.overallTimeoutMs / 1000)}s). Please retry on a faster connection.`,
            'storage/retry-limit-exceeded'
          );
        }
      }, 1000);

      uploadTask.on(
        'state_changed',
        snapshot => {
          if (settled) return;
          const snapState = (snapshot.state || 'running') as TicketFirebaseTaskState;
          if (snapState === 'paused') {
            currentTaskState = 'paused';
            if (pauseStartedAt === null) pauseStartedAt = Date.now();
          } else if (snapState === 'running') {
            if (pauseStartedAt !== null) {
              pausedAccumulatedMs += Date.now() - pauseStartedAt;
              pauseStartedAt = null;
              lastActiveProgressAt = Date.now();
            }
            currentTaskState = 'running';
          }

          const totalBytes = snapshot.totalBytes || totalBytesFallback;
          const bytesTransferred = snapshot.bytesTransferred || 0;

          if (bytesTransferred > maxBytesTransferred) {
            maxBytesTransferred = bytesTransferred;
            hasReceivedAnyTransferByte = true;
            lastActiveProgressAt = Date.now();
          }

          const realPercent =
            totalBytes > 0 ? Math.min(100, Math.round((bytesTransferred / totalBytes) * 100)) : 0;

          onTransferProgress?.({
            bytesTransferred,
            totalBytes,
            percent: realPercent,
            taskState: currentTaskState
          });
          onProgress?.(realPercent);
        },
        err => {
          if (settled) return;
          settled = true;
          cleanup();
          if (userCancelled || (err as any)?.code === 'storage/canceled') {
            currentTaskState = 'canceled';
            reject(
              new ClassifiedTicketUploadError({
                category: 'CANCELLED',
                firebaseErrorCode: 'storage/canceled',
                isRetryable: false,
                message: 'Upload cancelled.'
              })
            );
            return;
          }
          currentTaskState = 'error';
          // If Firebase returned storage/unknown with 0 bytes transferred, re-probe bucket once
          // so an unprovisioned bucket is never misreported as a generic unknown error.
          const errCode = String((err as any)?.code || '');
          if (
            maxBytesTransferred === 0 &&
            (errCode === 'storage/unknown' || errCode === 'storage/retry-limit-exceeded' || !errCode)
          ) {
            probeFirebaseStorageBucketAsync({ forceRefresh: true })
              .then(probe => {
                if (probe.status === 'BUCKET_NOT_FOUND' || probe.status === 'MISCONFIGURED') {
                  reject(
                    new ClassifiedTicketUploadError({
                      category: 'BUCKET_NOT_CONFIGURED',
                      firebaseErrorCode: 'storage/bucket-not-found',
                      isRetryable: false,
                      message: `Storage bucket configuration error: Firebase Storage bucket "${probe.bucket}" returned HTTP 404 (Not Found) on project "${probe.projectId}". Enable Firebase Storage in Firebase Console and deploy storage.rules.`
                    })
                  );
                } else {
                  reject(err);
                }
              })
              .catch(() => reject(err));
            return;
          }
          reject(err);
        },
        () => {
          if (settled) return;
          settled = true;
          cleanup();
          currentTaskState = 'success';
          const finalPath = uploadTask.snapshot.ref.fullPath || storagePath;
          const uploadedSize = uploadTask.snapshot.metadata?.size ?? bytes.byteLength;
          setCachedTicketBinary(finalPath, bytes, mimeType, auth.currentUser?.uid);
          onTransferProgress?.({
            bytesTransferred: uploadedSize,
            totalBytes: uploadedSize,
            percent: 100,
            taskState: 'success'
          });
          onProgress?.(100);
          resolve({
            storagePath: finalPath,
            fileSize: uploadedSize
          });
        }
      );
    });
  },

  async downloadBlob(storagePath: string, mimeType: string, context?: TicketDownloadContext) {
    const pathCheck = normalizeTicketStoragePath(storagePath, context?.bookingId);
    if (!pathCheck.valid) {
      throw new TicketRetrievalError({
        code: 'INVALID_STORAGE_PATH',
        message: 'error' in pathCheck ? pathCheck.error : 'Invalid attachment storage path.',
        isRetryable: false
      });
    }
    const cleanPath = pathCheck.storagePath;
    const activeUid = auth.currentUser?.uid || context?.userId;

    if (!context?.forceRefresh) {
      const cached = getCachedTicketBinary(cleanPath, activeUid);
      if (cached) {
        return new Blob([cached.bytes.slice().buffer as ArrayBuffer], {
          type: cached.mimeType || mimeType || 'application/octet-stream'
        });
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new TicketRetrievalError({
        code: 'NETWORK_UNAVAILABLE',
        firebaseErrorCode: 'storage/network-offline',
        isRetryable: true,
        message: 'Your browser appears to be offline. Reconnect to the internet and retry.'
      });
    }

    // Verify active non-anonymous Firebase Auth session and obtain fresh ID token
    let idToken = '';
    if (typeof window !== 'undefined') {
      const currentAuthUser = auth.currentUser;
      if (!currentAuthUser || !currentAuthUser.uid || currentAuthUser.isAnonymous) {
        throw new TicketRetrievalError({
          code: 'AUTH_REQUIRED',
          firebaseErrorCode: 'storage/unauthenticated',
          isRetryable: false,
          message: 'Authentication required: please sign in with your authorised staff account to access booking attachments.'
        });
      }
      try {
        idToken = await currentAuthUser.getIdToken(false);
      } catch {
        try {
          idToken = await currentAuthUser.getIdToken(true);
        } catch (tokenErr: any) {
          throw new TicketRetrievalError({
            code: 'AUTH_REQUIRED',
            firebaseErrorCode: tokenErr?.code || 'auth/id-token-expired',
            isRetryable: false,
            message: 'Your Firebase sign-in token expired and could not be refreshed. Please sign in again.'
          });
        }
      }
    }

    // PRIMARY PATH (Browser): Authoritative same-origin Express streaming proxy.
    // Bypasses GCS bucket CORS restrictions on `?alt=media` while forwarding the caller's exact
    // Firebase ID token to both Firestore rules and Firebase Storage rules (zero public exposure).
    if (
      typeof window !== 'undefined' &&
      typeof fetch !== 'undefined' &&
      idToken &&
      context?.bookingId &&
      context?.documentId
    ) {
      const proxyUrl = new URL(
        `/api/admin/service-item-tickets/bookings/${encodeURIComponent(
          context.bookingId
        )}/tickets/${encodeURIComponent(context.documentId)}/content`,
        window.location.origin
      );
      if (context.serviceItemId) {
        proxyUrl.searchParams.set('serviceItemId', context.serviceItemId);
      }
      proxyUrl.searchParams.set('intent', context.intent || 'PREVIEW');

      const invokeProxy = async (token: string) => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 45_000) : null;
        try {
          return await fetch(proxyUrl.toString(), {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`
            },
            credentials: 'same-origin',
            signal: controller?.signal
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      try {
        let res = await invokeProxy(idToken);
        // If Firebase token was just invalidated/expired, force-refresh once and retry
        if (res.status === 401 && auth.currentUser) {
          try {
            const refreshed = await auth.currentUser.getIdToken(true);
            if (refreshed && refreshed !== idToken) {
              idToken = refreshed;
              res = await invokeProxy(idToken);
            }
          } catch {
            // Fall through to 401 error handling
          }
        }

        const resContentType = String(res.headers.get('content-type') || '').toLowerCase();

        if (res.ok) {
          const buf = await res.arrayBuffer();
          const bytes = new Uint8Array(buf);
          const payloadCheck = validateDownloadedTicketBytes(bytes, resContentType || mimeType);
          if (!payloadCheck.valid) {
            throw new TicketRetrievalError({
              code: 'INVALID_FILE_PAYLOAD',
              message: 'error' in payloadCheck ? payloadCheck.error : 'Storage returned an invalid file payload.',
              isRetryable: false
            });
          }
          const finalMime =
            (mimeType && mimeType !== 'application/octet-stream' ? mimeType : '') ||
            (resContentType && !resContentType.includes('application/octet-stream') ? resContentType : '') ||
            'application/octet-stream';
          setCachedTicketBinary(cleanPath, bytes, finalMime, activeUid);
          return new Blob([bytes.slice().buffer as ArrayBuffer], { type: finalMime });
        }

        // Parse structured JSON errors from our authoritative backend route
        if (resContentType.includes('application/json')) {
          const payload = (await res.json().catch(() => null)) as Record<string, any> | null;
          const serverCode = String(payload?.errorCode || '');
          const serverError = String(payload?.error || '');

          if (serverCode === 'STORAGE_OBJECT_NOT_FOUND') {
            throw new TicketRetrievalError({
              code: 'OBJECT_NOT_FOUND',
              firebaseErrorCode: 'storage/object-not-found',
              isRetryable: false,
              message:
                serverError ||
                `Original file for attachment "${context.documentId}" was not found in Firebase Storage.`
            });
          }
          if (serverCode === 'METADATA_NOT_FOUND' || serverCode === 'ATTACHMENT_DELETED') {
            throw new TicketRetrievalError({
              code: 'METADATA_NOT_FOUND',
              isRetryable: false,
              message:
                serverError ||
                `Attachment metadata record "${context.documentId}" was not found on booking "${context.bookingId}".`
            });
          }
          if (serverCode === 'BOOKING_MISMATCH') {
            throw new TicketRetrievalError({
              code: 'BOOKING_MISMATCH',
              isRetryable: false,
              message: serverError || 'Attachment does not belong to this booking.'
            });
          }
          if (serverCode === 'SERVICE_ITEM_MISMATCH') {
            throw new TicketRetrievalError({
              code: 'SERVICE_ITEM_MISMATCH',
              isRetryable: false,
              message: serverError || 'Attachment does not belong to this service item.'
            });
          }
          if (serverCode === 'INVALID_STORAGE_PATH') {
            throw new TicketRetrievalError({
              code: 'INVALID_STORAGE_PATH',
              isRetryable: false,
              message: serverError || 'Attachment references an invalid Storage path.'
            });
          }
          if (serverCode === 'AUTH_REQUIRED' || serverCode === 'AUTH_INVALID' || serverCode === 'AUTH_EXPIRED' || res.status === 401) {
            throw new TicketRetrievalError({
              code: 'AUTH_REQUIRED',
              firebaseErrorCode: 'storage/unauthenticated',
              isRetryable: false,
              message: serverError || 'Your Firebase authentication session has expired. Please sign in again.'
            });
          }
          if (
            res.status === 403 ||
            serverCode === 'PERMISSION_DENIED' ||
            serverCode === 'STORAGE_PERMISSION_DENIED' ||
            serverCode === 'EXTERNAL_ROLE_DENIED' ||
            serverCode === 'BOOKING_ACCESS_RESTRICTED'
          ) {
            throw new TicketRetrievalError({
              code: 'PERMISSION_DENIED',
              firebaseErrorCode: 'storage/unauthorized',
              isRetryable: false,
              message:
                serverError ||
                'Permission denied while retrieving this booking attachment.'
            });
          }
          if (serverCode === 'INVALID_FILE_PAYLOAD') {
            throw new TicketRetrievalError({
              code: 'INVALID_FILE_PAYLOAD',
              isRetryable: false,
              message: serverError || 'Storage returned an invalid file payload.'
            });
          }
        }
        // For unexpected 5xx / unmounted route HTML responses, fall through to direct Firebase Storage SDK fallback
      } catch (proxyErr: unknown) {
        if (proxyErr instanceof TicketRetrievalError) {
          throw proxyErr;
        }
        // Network/abort error reaching Express proxy: fall through to direct SDK fallback below
        logTicketUploadDiagnostic('warn', 'ticket_proxy_fetch_fallback_to_sdk', {
          bookingId: context.bookingId,
          documentId: context.documentId,
          storagePath: cleanPath,
          reason: proxyErr instanceof Error ? proxyErr.message : String(proxyErr)
        });
      }
    }

    // FALLBACK PATH: Direct authenticated Firebase Storage SDK `getBlob()`
    const [storageInstance, { ref, getBlob }] = await Promise.all([
      getFirebaseStorageAsync(),
      import('firebase/storage')
    ]);
    if (!storageInstance) {
      throw new TicketRetrievalError({
        code: 'STORAGE_UPLOAD_FAILED',
        firebaseErrorCode: 'storage/bucket-not-found',
        isRetryable: false,
        message: 'Storage bucket configuration error: Firebase Storage is not initialised.'
      });
    }

    try {
      const storageRef = ref(storageInstance, cleanPath);
      const blob = await runWithTimeout(
        getBlob(storageRef),
        25_000,
        'Downloading service ticket from Firebase Storage'
      );
      const arr = new Uint8Array(await blob.arrayBuffer());
      const payloadCheck = validateDownloadedTicketBytes(arr, blob.type || mimeType);
      if (!payloadCheck.valid) {
        throw new TicketRetrievalError({
          code: 'INVALID_FILE_PAYLOAD',
          isRetryable: false,
          message: 'error' in payloadCheck ? payloadCheck.error : 'Storage returned an invalid file payload.'
        });
      }
      const resolvedMime =
        (mimeType && mimeType !== 'application/octet-stream' ? mimeType : '') ||
        blob.type ||
        'application/octet-stream';
      setCachedTicketBinary(cleanPath, arr, resolvedMime, activeUid);
      return new Blob([arr.slice().buffer as ArrayBuffer], { type: resolvedMime });
    } catch (sdkErr: unknown) {
      throw classifyTicketRetrievalError(sdkErr, {
        documentId: context?.documentId,
        bookingId: context?.bookingId,
        storagePath: cleanPath
      });
    }
  },

  async deleteFile(storagePath: string) {
    deleteCachedTicketBinaryByPath(storagePath);
    const [storageInstance, { ref, deleteObject }] = await Promise.all([
      getFirebaseStorageAsync(),
      import('firebase/storage')
    ]);
    if (!storageInstance) {
      throw new ClassifiedTicketUploadError({
        category: 'BUCKET_NOT_CONFIGURED',
        firebaseErrorCode: 'storage/bucket-not-found',
        isRetryable: false,
        message: 'Storage bucket configuration error: Firebase Storage is not initialised.'
      });
    }
    const storageRef = ref(storageInstance, storagePath);
    await runWithTimeout(
      deleteObject(storageRef),
      FIRESTORE_OP_TIMEOUT_MS,
      'Deleting service ticket from Firebase Storage'
    );
  }
};

function getTicketDocPath(bookingId: string, documentId: string): string {
  return `bookings/${bookingId}/${SERVICE_ITEM_TICKETS_SUBCOLLECTION}/${documentId}`;
}

function getTicketCollectionPath(bookingId: string): string {
  return `bookings/${bookingId}/${SERVICE_ITEM_TICKETS_SUBCOLLECTION}`;
}

const defaultFirestoreMetadataAdapter: ServiceItemTicketMetadataAdapter = {
  async createMetadata(docRecord: ServiceItemTicketDocument) {
    const path = getTicketDocPath(docRecord.bookingId, docRecord.id);
    const cleaned = stripUndefinedFields(docRecord);
    if (typeof window !== 'undefined') {
      try {
        await runWithTimeout(
          setDoc(
            doc(firestoreDb, 'bookings', docRecord.bookingId, SERVICE_ITEM_TICKETS_SUBCOLLECTION, docRecord.id),
            cleaned
          ),
          FIRESTORE_OP_TIMEOUT_MS,
          'Saving service item ticket metadata to Firestore'
        );
      } catch (err) {
        handleFirestoreError(err, FirestoreOperationType.CREATE, path);
      }
    }
    AppDatabase.getInstance().upsertServiceItemTicketDocumentLocal(docRecord);
  },

  async updateMetadata(
    bookingId: string,
    documentId: string,
    patch: Partial<ServiceItemTicketDocument>
  ) {
    const path = getTicketDocPath(bookingId, documentId);
    const cleanedPatch = stripUndefinedFields(patch as Record<string, any>);
    if (typeof window !== 'undefined') {
      try {
        await runWithTimeout(
          updateDoc(
            doc(firestoreDb, 'bookings', bookingId, SERVICE_ITEM_TICKETS_SUBCOLLECTION, documentId),
            cleanedPatch
          ),
          FIRESTORE_OP_TIMEOUT_MS,
          'Updating service item ticket metadata in Firestore'
        );
      } catch (err) {
        handleFirestoreError(err, FirestoreOperationType.UPDATE, path);
      }
    }
    const db = AppDatabase.getInstance();
    const existing = db
      .getServiceItemTicketDocumentsLocal(bookingId, undefined, {
        includeReplaced: true,
        includeDeleted: true
      })
      .find(d => d.id === documentId);
    if (existing) {
      db.upsertServiceItemTicketDocumentLocal({ ...existing, ...patch });
    }
  },

  async listByBooking(bookingId: string) {
    const db = AppDatabase.getInstance();
    const path = getTicketCollectionPath(bookingId);
    if (typeof window !== 'undefined' && auth.currentUser) {
      try {
        const q = query(
          collection(firestoreDb, 'bookings', bookingId, SERVICE_ITEM_TICKETS_SUBCOLLECTION),
          where('bookingId', '==', bookingId),
          where('isInternalOnly', '==', true)
        );
        const snap = await runWithTimeout(
          getDocs(q),
          FIRESTORE_OP_TIMEOUT_MS,
          'Loading booking service item tickets'
        );
        const docs: ServiceItemTicketDocument[] = [];
        snap.forEach(docSnap => {
          const data = docSnap.data() as ServiceItemTicketDocument;
          docs.push({
            ...data,
            id: data.id || docSnap.id,
            documentId: data.documentId || data.id || docSnap.id
          });
        });
        db.mergeServiceItemTicketDocumentsLocal(bookingId, docs);
        return docs.sort(
          (a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime()
        );
      } catch (err) {
        handleFirestoreError(err, FirestoreOperationType.LIST, path);
      }
    }
    return db.getServiceItemTicketDocumentsLocal(bookingId, undefined, {
      includeReplaced: true,
      includeDeleted: true
    });
  },

  async listByServiceItem(bookingId: string, serviceItemId: string) {
    const db = AppDatabase.getInstance();
    const path = getTicketCollectionPath(bookingId);
    if (typeof window !== 'undefined' && auth.currentUser) {
      try {
        const q = query(
          collection(firestoreDb, 'bookings', bookingId, SERVICE_ITEM_TICKETS_SUBCOLLECTION),
          where('bookingId', '==', bookingId),
          where('isInternalOnly', '==', true),
          where('serviceItemId', '==', serviceItemId)
        );
        const snap = await runWithTimeout(
          getDocs(q),
          FIRESTORE_OP_TIMEOUT_MS,
          'Loading service item tickets'
        );
        const docs: ServiceItemTicketDocument[] = [];
        snap.forEach(docSnap => {
          const data = docSnap.data() as ServiceItemTicketDocument;
          docs.push({
            ...data,
            id: data.id || docSnap.id,
            documentId: data.documentId || data.id || docSnap.id
          });
        });
        docs.forEach(d => db.upsertServiceItemTicketDocumentLocal(d));
        return docs.sort(
          (a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime()
        );
      } catch (err) {
        handleFirestoreError(err, FirestoreOperationType.LIST, path);
      }
    }
    return db.getServiceItemTicketDocumentsLocal(bookingId, serviceItemId, {
      includeReplaced: true,
      includeDeleted: true
    });
  }
};

// ============================================================================
// AUDIT LOGGING HELPER (REUSES EXISTING AUDIT & BOOKING ACTIVITY INFRASTRUCTURE)
// ============================================================================

export type ServiceItemTicketAuditOperation =
  | 'UPLOAD'
  | 'PREVIEW'
  | 'DOWNLOAD'
  | 'RENAME'
  | 'REPLACE'
  | 'DELETE';

function mapTicketOpToAuditAction(op: ServiceItemTicketAuditOperation): AuditAction {
  switch (op) {
    case 'UPLOAD':
      return 'SERVICE_ITEM_TICKET_UPLOADED';
    case 'PREVIEW':
      return 'SERVICE_ITEM_TICKET_PREVIEWED';
    case 'DOWNLOAD':
      return 'SERVICE_ITEM_TICKET_DOWNLOADED';
    case 'RENAME':
      return 'SERVICE_ITEM_TICKET_RENAMED';
    case 'REPLACE':
      return 'SERVICE_ITEM_TICKET_REPLACED';
    case 'DELETE':
      return 'SERVICE_ITEM_TICKET_DELETED';
  }
}

function mapTicketOpToActivityEventType(op: ServiceItemTicketAuditOperation): BookingActivityEventType {
  switch (op) {
    case 'UPLOAD':
      return 'SERVICE_ITEM_TICKET_UPLOADED';
    case 'PREVIEW':
      return 'SERVICE_ITEM_TICKET_PREVIEWED';
    case 'DOWNLOAD':
      return 'SERVICE_ITEM_TICKET_DOWNLOADED';
    case 'RENAME':
      return 'SERVICE_ITEM_TICKET_RENAMED';
    case 'REPLACE':
      return 'SERVICE_ITEM_TICKET_REPLACED';
    case 'DELETE':
      return 'SERVICE_ITEM_TICKET_DELETED';
  }
}

export function recordServiceItemTicketAudit(params: {
  bookingId: string;
  bookingReference?: string;
  serviceItemId: string;
  serviceItemName?: string;
  documentId: string;
  operation: ServiceItemTicketAuditOperation;
  user: User | null;
  status: 'SUCCESS' | 'FAILED';
  previousMetadata?: Record<string, any>;
  newMetadata?: Record<string, any>;
  detailMessage: string;
}): void {
  try {
    const db = AppDatabase.getInstance();
    const auditAction = mapTicketOpToAuditAction(params.operation);
    const eventType = mapTicketOpToActivityEventType(params.operation);
    const actorUid = auth.currentUser?.uid || params.user?.id || 'system';
    const actorName = params.user?.displayName || params.user?.name || params.user?.email || 'Authorized Staff';
    const actorRole = params.user?.role || 'ADMIN';
    const now = new Date().toISOString();

    db.logAudit(
      params.user,
      auditAction,
      'ServiceItemTicket',
      params.documentId,
      `[${params.status}] Booking ${params.bookingReference || params.bookingId} | Item ${params.serviceItemId} | ${params.detailMessage}`
    );

    // Also record to Booking Activity Timeline for mutations (Upload, Rename, Replace, Delete)
    // without ever logging file contents, base64 payloads, or URLs.
    if (params.operation !== 'PREVIEW' && params.operation !== 'DOWNLOAD') {
      db.recordBookingActivity(
        {
          eventId: `ticket-evt-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
          bookingId: params.bookingId,
          bookingItemId: params.serviceItemId,
          serviceItemName: params.serviceItemName,
          eventType,
          previousValue: params.previousMetadata,
          newValue: params.newMetadata,
          actorId: actorUid,
          actorRole,
          actorName,
          timestamp: now,
          relatedDocumentId: params.documentId,
          metadata: {
            operation: params.operation,
            status: params.status,
            documentId: params.documentId,
            serviceItemId: params.serviceItemId
          },
          description: params.detailMessage
        },
        params.user
      );
    }
  } catch {
    // Audit logging must never crash primary ticket workflows
  }
}

// ============================================================================
// CORE OPERATIONS
// ============================================================================

/**
 * Lists all ticket metadata records for a booking (strictly internal RBAC).
 */
export async function listBookingServiceItemTicketsAsync(
  bookingId: string,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {},
  options?: { includeReplaced?: boolean; includeDeleted?: boolean }
): Promise<ServiceItemTicketDocument[]> {
  const perms = resolveServiceItemTicketPermissions(user);
  if (!perms.canView) {
    return [];
  }
  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
  const all = await metadataAdapter.listByBooking(bookingId);
  return all.filter(d => {
    if (!options?.includeDeleted && d.status === 'DELETED') return false;
    if (!options?.includeReplaced && d.status === 'REPLACED') return false;
    return true;
  });
}

/**
 * Queries ticket metadata scoped strictly to a specific bookingId + serviceItemId.
 * Designed so future authorised voucher/release workflows can retrieve tickets cleanly.
 */
export async function listServiceItemTicketsAsync(
  bookingId: string,
  serviceItemId: string,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {},
  options?: { includeReplaced?: boolean; includeDeleted?: boolean }
): Promise<ServiceItemTicketDocument[]> {
  const perms = resolveServiceItemTicketPermissions(user);
  if (!perms.canView) {
    return [];
  }
  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
  const scoped = await metadataAdapter.listByServiceItem(bookingId, serviceItemId);
  return scoped.filter(d => {
    if (d.bookingId !== bookingId || d.serviceItemId !== serviceItemId) return false;
    if (!options?.includeDeleted && d.status === 'DELETED') return false;
    if (!options?.includeReplaced && d.status === 'REPLACED') return false;
    return true;
  });
}

async function executeBinaryUploadWithControlledRetry(params: {
  binaryAdapter: ServiceItemTicketBinaryAdapter;
  storagePath: string;
  bytes: Uint8Array;
  mimeType: ServiceItemTicketMimeType;
  customMetadata: Record<string, string>;
  originalFilename: string;
  config: ServiceItemTicketUploadConfig;
  onProgress?: (progress: ServiceItemTicketUploadProgress) => void;
  onTaskReady?: (handle: ServiceItemTicketUploadHandle) => void;
}): Promise<{ storagePath: string; fileSize: number; retryCount: number }> {
  const { config } = params;
  const totalBytesFallback = params.bytes.byteLength || 0;
  let cancelledByUser = false;
  let activeInnerHandle: ServiceItemTicketUploadHandle | null = null;
  let pendingRetryReject: ((err: Error) => void) | null = null;
  let pendingRetryTimer: ReturnType<typeof setTimeout> | null = null;

  const wrapperHandle: ServiceItemTicketUploadHandle = {
    pause() {
      return activeInnerHandle ? activeInnerHandle.pause() : false;
    },
    resume() {
      return activeInnerHandle ? activeInnerHandle.resume() : false;
    },
    cancel() {
      cancelledByUser = true;
      if (pendingRetryTimer) {
        clearTimeout(pendingRetryTimer);
        pendingRetryTimer = null;
      }
      if (pendingRetryReject) {
        const rejectFn = pendingRetryReject;
        pendingRetryReject = null;
        rejectFn(
          new ClassifiedTicketUploadError({
            category: 'CANCELLED',
            firebaseErrorCode: 'storage/canceled',
            isRetryable: false,
            message: 'Upload cancelled.'
          })
        );
      }
      return activeInnerHandle ? activeInnerHandle.cancel() : true;
    },
    getTaskState() {
      if (cancelledByUser) return 'canceled';
      return activeInnerHandle ? activeInnerHandle.getTaskState() : 'idle';
    }
  };

  params.onTaskReady?.(wrapperHandle);

  for (let attempt = 0; attempt <= config.maxTransientRetries; attempt++) {
    if (cancelledByUser) {
      throw new ClassifiedTicketUploadError({
        category: 'CANCELLED',
        firebaseErrorCode: 'storage/canceled',
        isRetryable: false,
        message: 'Upload cancelled.'
      });
    }

    let lastEmittedBytes = 0;
    let receivedTransferSnapshot = false;

    params.onProgress?.({
      percent: 0,
      stage: attempt === 0 ? 'UPLOADING_STORAGE' : 'RETRYING',
      lifecycleState: attempt === 0 ? 'UPLOADING' : 'RETRYING',
      bytesTransferred: 0,
      totalBytes: totalBytesFallback,
      taskState: 'running',
      retryCount: attempt,
      maxRetries: config.maxTransientRetries,
      lastProgressTimestamp: Date.now(),
      message:
        attempt === 0
          ? `Uploading ${params.originalFilename} to Firebase Storage...`
          : `Retrying upload (${attempt}/${config.maxTransientRetries})...`
    });

    try {
      const storageRes = await params.binaryAdapter.uploadFile({
        storagePath: params.storagePath,
        bytes: params.bytes,
        mimeType: params.mimeType,
        customMetadata: params.customMetadata,
        uploadConfig: config,
        onTaskReady: innerHandle => {
          activeInnerHandle = innerHandle;
          if (cancelledByUser) {
            innerHandle.cancel();
          }
        },
        onTransferProgress: snap => {
          receivedTransferSnapshot = true;
          lastEmittedBytes = snap.bytesTransferred;
          const isPaused = snap.taskState === 'paused';
          params.onProgress?.({
            percent: snap.percent,
            stage: isPaused ? 'PAUSED' : 'UPLOADING_STORAGE',
            lifecycleState: isPaused ? 'PAUSED' : 'UPLOADING',
            bytesTransferred: snap.bytesTransferred,
            totalBytes: snap.totalBytes,
            taskState: snap.taskState,
            retryCount: attempt,
            maxRetries: config.maxTransientRetries,
            lastProgressTimestamp: Date.now(),
            message: isPaused
              ? `Upload paused (${snap.percent}% — ${formatTicketFileSize(snap.bytesTransferred)} / ${formatTicketFileSize(snap.totalBytes)})`
              : `Uploading (${snap.percent}% — ${formatTicketFileSize(snap.bytesTransferred)} / ${formatTicketFileSize(snap.totalBytes)})`
          });
        },
        onProgress: pct => {
          // Compatibility fallback for adapters that only emit percent (never overrides real transfer snapshots)
          if (receivedTransferSnapshot) return;
          const clampedPct = Math.min(100, Math.max(0, Math.round(pct)));
          const approxBytes = Math.round((clampedPct / 100) * totalBytesFallback);
          lastEmittedBytes = approxBytes;
          params.onProgress?.({
            percent: clampedPct,
            stage: 'UPLOADING_STORAGE',
            lifecycleState: 'UPLOADING',
            bytesTransferred: approxBytes,
            totalBytes: totalBytesFallback,
            taskState: 'running',
            retryCount: attempt,
            maxRetries: config.maxTransientRetries,
            lastProgressTimestamp: Date.now(),
            message: `Uploading (${clampedPct}%)...`
          });
        }
      });

      activeInnerHandle = null;
      return {
        storagePath: storageRes.storagePath,
        fileSize: storageRes.fileSize,
        retryCount: attempt
      };
    } catch (err) {
      activeInnerHandle = null;
      const classified = classifyFirebaseStorageError(err);

      logTicketUploadDiagnostic('warn', 'storage_upload_attempt_failed', {
        storagePath: params.storagePath,
        filename: params.originalFilename,
        fileSize: totalBytesFallback,
        bytesTransferred: lastEmittedBytes,
        attempt,
        maxRetries: config.maxTransientRetries,
        firebaseErrorCode: classified.firebaseErrorCode,
        errorCategory: classified.category,
        isRetryable: classified.isRetryable
      });

      const canAutoRetry =
        !cancelledByUser &&
        classified.isRetryable &&
        attempt < config.maxTransientRetries;

      if (!canAutoRetry) {
        throw new ClassifiedTicketUploadError({
          category: classified.category,
          firebaseErrorCode: classified.firebaseErrorCode,
          isRetryable: classified.isRetryable,
          message: classified.userMessage
        });
      }

      const backoffMs = Math.max(200, config.retryBaseDelayMs * Math.pow(2, attempt));
      params.onProgress?.({
        percent: 0,
        stage: 'RETRYING',
        lifecycleState: 'RETRYING',
        bytesTransferred: 0,
        totalBytes: totalBytesFallback,
        taskState: 'running',
        retryCount: attempt + 1,
        maxRetries: config.maxTransientRetries,
        lastProgressTimestamp: Date.now(),
        firebaseErrorCode: classified.firebaseErrorCode,
        errorCategory: classified.category,
        message: `Network issue detected (${classified.firebaseErrorCode}). Retrying attempt ${attempt + 1}/${config.maxTransientRetries} in ${Math.max(1, Math.round(backoffMs / 1000))}s...`
      });

      await new Promise<void>((resolve, reject) => {
        pendingRetryReject = reject;
        pendingRetryTimer = setTimeout(() => {
          pendingRetryTimer = null;
          pendingRetryReject = null;
          resolve();
        }, backoffMs);
      });
    }
  }

  throw new ClassifiedTicketUploadError({
    category: 'UPLOAD_FAILED',
    firebaseErrorCode: 'storage/retry-limit-exceeded',
    isRetryable: true,
    message: 'Upload failed after maximum retry attempts.'
  });
}

/**
 * Two-phase atomic/recoverable ticket upload for a single confirmed Service Item:
 * 1. Enforce RBAC + authoritative Service Item confirmation check.
 * 2. Validate extension, MIME, size, and binary magic bytes (rejecting invalid/corrupted files).
 * 3. Guard against duplicate simultaneous submissions (idempotencyKey).
 * 4. Upload file to Firebase Storage at `bookings/{bookingId}/serviceItems/{serviceItemId}/tickets/{documentId}/{filename}`
 *    with real byte progress, state-aware watchdog, pause/resume/cancel handles, and backoff for transient errors only.
 * 5. Confirm Storage upload succeeded BEFORE writing Firestore metadata.
 * 6. If Firestore metadata write fails, retry idempotently on the exact same documentId + storagePath;
 *    if still failing, preserve uploaded Storage file in a recoverable pending-metadata state so the user
 *    can Retry Save Metadata without re-uploading (or explicitly discard to delete the Storage file).
 * 7. Report success ONLY after both Storage and Firestore succeed.
 */
export async function uploadServiceItemTicketAsync(
  input: UploadServiceItemTicketInput,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult> {
  const perms = resolveServiceItemTicketPermissions(user, input.booking);
  if (!user || !perms.canUpload) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      errorCategory: 'PERMISSION_DENIED',
      isRetryable: false,
      error: 'Permission denied: you do not have permission to upload service item tickets for this booking.'
    };
  }

  const serviceItem = (input.booking.items || []).find(it => it.id === input.serviceItemId);
  if (!serviceItem) {
    return {
      success: false,
      errorCode: 'ITEM_NOT_FOUND',
      errorCategory: 'ITEM_NOT_FOUND',
      isRetryable: false,
      error: `Service item ${input.serviceItemId} was not found on booking ${input.booking.bookingReference || input.booking.id}.`
    };
  }

  const eligibility = evaluateServiceItemTicketEligibility(serviceItem);
  if (!eligibility.canUploadNew) {
    return {
      success: false,
      errorCode: 'ITEM_NOT_CONFIRMED',
      errorCategory: 'ITEM_NOT_CONFIRMED',
      isRetryable: false,
      error: eligibility.reason || 'Tickets can only be uploaded for confirmed service items.'
    };
  }

  const fileSizeHint = input.file instanceof Blob ? input.file.size : 0;
  const dedupeKey = input.idempotencyKey
    ? `${input.booking.id}::${input.serviceItemId}::${input.idempotencyKey}`
    : `${input.booking.id}::${input.serviceItemId}::${input.originalFilename}::${fileSizeHint}`;

  const existingPromise = inFlightUploads.get(dedupeKey);
  if (existingPromise) {
    return existingPromise;
  }

  const execution = (async (): Promise<ServiceItemTicketOperationResult> => {
    const binaryAdapter = deps.binaryAdapter || defaultFirebaseStorageAdapter;
    const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
    const uploadConfig: ServiceItemTicketUploadConfig = {
      ...DEFAULT_TICKET_UPLOAD_CONFIG,
      ...(deps.uploadConfig || {})
    };

    input.onProgress?.({
      percent: 0,
      stage: 'VALIDATING',
      lifecycleState: 'VALIDATING',
      bytesTransferred: 0,
      totalBytes: fileSizeHint,
      taskState: 'idle',
      retryCount: 0,
      maxRetries: uploadConfig.maxTransientRetries,
      lastProgressTimestamp: Date.now(),
      message: `Validating ${input.originalFilename}...`
    });

    const validation = await validateServiceItemTicketFileAsync({
      file: input.file,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType
    });
    if (!validation.valid || !validation.bytes || !validation.extension || !validation.mimeType) {
      const errorCategory = validation.errorCategory || 'VALIDATION_FAILED';
      input.onProgress?.({
        percent: 0,
        stage: 'FAILED',
        lifecycleState: 'FAILED',
        bytesTransferred: 0,
        totalBytes: fileSizeHint,
        taskState: 'error',
        errorCategory,
        message: validation.error || 'File validation failed.'
      });
      return {
        success: false,
        errorCode: 'VALIDATION_FAILED',
        errorCategory,
        isRetryable: false,
        error: validation.error || 'Invalid file.'
      };
    }

    // Check existing persisted doc for explicit idempotencyKey to avoid duplicate records
    if (input.idempotencyKey) {
      const existingDocs = await metadataAdapter
        .listByServiceItem(input.booking.id, input.serviceItemId)
        .catch(() => []);
      const duplicate = existingDocs.find(
        d => d.idempotencyKey === input.idempotencyKey && d.status === 'ACTIVE'
      );
      if (duplicate) {
        input.onProgress?.({
          percent: 100,
          stage: 'COMPLETED',
          lifecycleState: 'COMPLETED',
          bytesTransferred: duplicate.fileSize,
          totalBytes: duplicate.fileSize,
          taskState: 'success',
          message: 'Ticket already uploaded.'
        });
        return { success: true, document: duplicate };
      }
    }

    const now = new Date().toISOString();
    const documentId =
      input.documentId ||
      `tkt_${sanitizePathSegment(input.serviceItemId, 28)}_${Date.now()}_${Math.floor(
        Math.random() * 100000
      )}`;
    const storageLocation = buildServiceItemTicketStorageLocation({
      bookingId: input.booking.id,
      serviceItemId: input.serviceItemId,
      documentId,
      originalFilename: input.originalFilename,
      enforcedExtension: validation.extension
    });
    const storagePath = storageLocation.storagePath;
    const uploaderUid = auth.currentUser?.uid || user.id;
    const uploaderName = user.displayName || user.name || user.email || 'Authorized Staff';
    const uploaderRole = user.role || 'ADMIN';
    const checksumSha256 = await computeOptionalSha256(validation.bytes);

    // Authoritative server-side RBAC, booking-assignment, and Storage Rules compatibility pre-flight
    // (executed for live Firebase Storage uploads; skipped when test mocks inject a custom binaryAdapter)
    let serverAuthPreflight: ServerTicketAuthPreflightResult | null = null;
    if (!deps.binaryAdapter) {
      serverAuthPreflight = await verifyServerTicketAuthorizationPreflightAsync({
        action: 'UPLOAD',
        bookingId: input.booking.id,
        serviceItemId: input.serviceItemId,
        filename: storageLocation.safeFilename,
        mimeType: validation.mimeType,
        fileSize: validation.bytes.byteLength
      });
      if (serverAuthPreflight.checked && !serverAuthPreflight.authorized) {
        const denyMsg =
          serverAuthPreflight.reason ||
          'Permission denied: your account is not authorised to upload tickets to this booking.';
        const category: TicketUploadErrorCategory =
          serverAuthPreflight.errorCode === 'AUTH_REQUIRED' || serverAuthPreflight.errorCode === 'AUTH_INVALID'
            ? 'AUTH_REQUIRED'
            : 'PERMISSION_DENIED';
        input.onProgress?.({
          percent: 0,
          stage: 'FAILED',
          lifecycleState: 'FAILED',
          bytesTransferred: 0,
          totalBytes: validation.bytes.byteLength,
          taskState: 'error',
          errorCategory: category,
          message: denyMsg
        });
        return {
          success: false,
          errorCode: category === 'AUTH_REQUIRED' ? 'PERMISSION_DENIED' : 'PERMISSION_DENIED',
          errorCategory: category,
          isRetryable: false,
          error: denyMsg
        };
      }
    }

    // PHASE 1: Upload binary bytes exclusively to Firebase Storage (real progress + controlled backoff)
    let finalStoragePath = storagePath;
    let uploadedFileSize = validation.bytes.byteLength;
    let uploadRetryCount = 0;

    try {
      const storageRes = await executeBinaryUploadWithControlledRetry({
        binaryAdapter,
        storagePath,
        bytes: validation.bytes,
        mimeType: validation.mimeType,
        customMetadata: {
          bookingId: storageLocation.safeBookingId,
          serviceItemId: storageLocation.safeServiceItemId,
          documentId: storageLocation.safeDocumentId,
          rawBookingId: input.booking.id,
          rawServiceItemId: input.serviceItemId,
          originalFilename: storageLocation.safeFilename,
          uploadedByUid: uploaderUid
        },
        originalFilename: input.originalFilename,
        config: uploadConfig,
        onProgress: input.onProgress,
        onTaskReady: input.onTaskReady
      });
      finalStoragePath = storageRes.storagePath;
      uploadedFileSize = storageRes.fileSize;
      uploadRetryCount = storageRes.retryCount;
    } catch (storageErr: unknown) {
      const classified = classifyFirebaseStorageError(storageErr);
      const isCancelled = classified.category === 'CANCELLED';
      const resolvedMessage =
        classified.category === 'PERMISSION_DENIED'
          ? buildActionableUnauthorizedMessage(classified.userMessage, serverAuthPreflight)
          : classified.userMessage;

      input.onProgress?.({
        percent: 0,
        stage: isCancelled ? 'CANCELLED' : 'FAILED',
        lifecycleState: isCancelled ? 'CANCELLED' : 'FAILED',
        bytesTransferred: 0,
        totalBytes: validation.bytes.byteLength,
        taskState: isCancelled ? 'canceled' : 'error',
        firebaseErrorCode: classified.firebaseErrorCode,
        errorCategory: classified.category,
        message: resolvedMessage
      });

      if (!isCancelled) {
        recordServiceItemTicketAudit({
          bookingId: input.booking.id,
          bookingReference: input.booking.bookingReference,
          serviceItemId: input.serviceItemId,
          serviceItemName: serviceItem.productName,
          documentId,
          operation: 'UPLOAD',
          user,
          status: 'FAILED',
          detailMessage: `Storage upload failed (${classified.firebaseErrorCode}) for "${input.originalFilename}" (${validation.extension.toUpperCase()}).`
        });
      }

      return {
        success: false,
        errorCode: classified.errorCode,
        errorCategory: classified.category,
        firebaseErrorCode: classified.firebaseErrorCode,
        isRetryable: classified.isRetryable,
        error: resolvedMessage
      };
    }

    const cleanTitle = (input.title?.trim() || validation.defaultTitle || 'Service Ticket').slice(0, 140);
    const cleanDescription = input.description?.trim() ? input.description.trim().slice(0, 1000) : undefined;

    const docRecord: ServiceItemTicketDocument = {
      id: documentId,
      documentId,
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference || input.booking.id,
      serviceItemId: serviceItem.id,
      serviceItemNameSnapshot: serviceItem.productName,
      quotationItemId: serviceItem.quotationItemId || undefined,
      itineraryDayId: serviceItem.itineraryDayId || serviceItem.dayId || undefined,
      title: cleanTitle,
      description: cleanDescription,
      originalFilename: input.originalFilename.trim().slice(0, 200),
      storagePath: finalStoragePath,
      fileExtension: validation.extension,
      mimeType: validation.mimeType,
      fileSize: uploadedFileSize,
      checksumSha256,
      uploadedByUid: uploaderUid,
      uploadedByName: uploaderName,
      uploadedByRole: uploaderRole,
      uploadedAt: now,
      updatedAt: now,
      status: 'ACTIVE',
      version: 1,
      idempotencyKey: input.idempotencyKey || `${input.booking.id}::${serviceItem.id}::${documentId}`,
      isInternalOnly: true
    };

    // PHASE 2: Persist metadata in Firestore ONLY AFTER Storage upload confirmed.
    // Performs bounded idempotent auto-retry on the EXACT same documentId + storagePath.
    let lastMetaErr: any = null;
    const totalMetaAttempts = 1 + Math.max(0, uploadConfig.metadataAutoRetryAttempts);

    for (let metaAttempt = 0; metaAttempt < totalMetaAttempts; metaAttempt++) {
      try {
        input.onProgress?.({
          percent: 100,
          stage: 'SAVING_METADATA',
          lifecycleState: 'SAVING_METADATA',
          bytesTransferred: uploadedFileSize,
          totalBytes: uploadedFileSize,
          taskState: 'success',
          retryCount: uploadRetryCount,
          maxRetries: uploadConfig.maxTransientRetries,
          lastProgressTimestamp: Date.now(),
          message:
            metaAttempt === 0
              ? 'Saving ticket metadata to Firestore...'
              : 'Retrying Firestore metadata save (file already in Storage)...'
        });

        await metadataAdapter.createMetadata(docRecord);

        recordServiceItemTicketAudit({
          bookingId: input.booking.id,
          bookingReference: input.booking.bookingReference,
          serviceItemId: serviceItem.id,
          serviceItemName: serviceItem.productName,
          documentId: docRecord.id,
          operation: 'UPLOAD',
          user,
          status: 'SUCCESS',
          newMetadata: {
            title: docRecord.title,
            originalFilename: docRecord.originalFilename,
            fileExtension: docRecord.fileExtension,
            fileSize: docRecord.fileSize,
            version: docRecord.version
          },
          detailMessage: `Uploaded ticket "${docRecord.title}" (${docRecord.originalFilename}, ${formatTicketFileSize(
            docRecord.fileSize
          )}) for service item "${serviceItem.productName}".`
        });

        input.onProgress?.({
          percent: 100,
          stage: 'COMPLETED',
          lifecycleState: 'COMPLETED',
          bytesTransferred: uploadedFileSize,
          totalBytes: uploadedFileSize,
          taskState: 'success',
          retryCount: uploadRetryCount,
          maxRetries: uploadConfig.maxTransientRetries,
          lastProgressTimestamp: Date.now(),
          message: 'Ticket uploaded and saved permanently.'
        });

        return {
          success: true,
          document: docRecord,
          retryCount: uploadRetryCount
        };
      } catch (metaErr: any) {
        lastMetaErr = metaErr;
        const metaMsg = String(metaErr?.message || '').toLowerCase();
        const isMetaPermDenied =
          metaErr?.code === 'permission-denied' || metaMsg.includes('permission-denied') || metaMsg.includes('missing or insufficient permissions');
        if (isMetaPermDenied || metaAttempt + 1 >= totalMetaAttempts) {
          break;
        }
        await sleepMs(Math.min(1000, uploadConfig.retryBaseDelayMs));
      }
    }

    // Storage succeeded, but Firestore metadata failed even after idempotent auto-retry.
    // Preserve the uploaded Storage object in a recoverable pending-metadata state so the user
    // can click "Retry Save Metadata" using the exact same documentId + storagePath without re-uploading.
    const failureReason = lastMetaErr?.message || 'Firestore metadata write failed';
    const firebaseErrorCode = String(lastMetaErr?.code || 'firestore/metadata-write-failed');

    logTicketUploadDiagnostic('error', 'firestore_metadata_save_failed_after_storage', {
      bookingId: input.booking.id,
      serviceItemId: serviceItem.id,
      documentId: docRecord.id,
      storagePath: finalStoragePath,
      firebaseErrorCode
    });

    input.onProgress?.({
      percent: 100,
      stage: 'FAILED',
      lifecycleState: 'FAILED',
      bytesTransferred: uploadedFileSize,
      totalBytes: uploadedFileSize,
      taskState: 'error',
      firebaseErrorCode,
      errorCategory: 'METADATA_SAVE_FAILED',
      message:
        'Storage upload completed, but metadata save failed. Click Retry Save Metadata to finish without re-uploading.'
    });

    recordServiceItemTicketAudit({
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      serviceItemId: serviceItem.id,
      serviceItemName: serviceItem.productName,
      documentId: docRecord.id,
      operation: 'UPLOAD',
      user,
      status: 'FAILED',
      detailMessage: `Storage upload succeeded, but Firestore metadata save failed for "${docRecord.originalFilename}". Pending recoverable metadata retry.`
    });

    return {
      success: false,
      errorCode: 'METADATA_SAVE_FAILED',
      errorCategory: 'METADATA_SAVE_FAILED',
      firebaseErrorCode,
      isRetryable: true,
      retryCount: uploadRetryCount,
      orphanCleanedUp: false,
      error:
        'Storage upload completed, but metadata save failed. Click Retry Save Metadata to finish without re-uploading.',
      recoverableDraft: {
        document: docRecord,
        uploadedAtStorage: true,
        failureReason
      }
    };
  })();

  inFlightUploads.set(dedupeKey, execution);
  try {
    return await execution;
  } finally {
    inFlightUploads.delete(dedupeKey);
  }
}

/**
 * Retries saving Firestore metadata for a previously uploaded Storage object using the exact
 * same documentId & storagePath (zero duplicate files or metadata records, no re-upload).
 */
export async function retrySaveServiceItemTicketMetadataAsync(
  draft: RecoverableTicketUploadDraft,
  booking: Booking,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult> {
  const perms = resolveServiceItemTicketPermissions(user, booking);
  if (!user || !perms.canUpload) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      errorCategory: 'PERMISSION_DENIED',
      isRetryable: false,
      error: 'Permission denied while retrying ticket metadata save.'
    };
  }
  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
  const refreshedDoc: ServiceItemTicketDocument = {
    ...draft.document,
    updatedAt: new Date().toISOString()
  };

  try {
    await metadataAdapter.createMetadata(refreshedDoc);
    recordServiceItemTicketAudit({
      bookingId: booking.id,
      bookingReference: booking.bookingReference,
      serviceItemId: refreshedDoc.serviceItemId,
      serviceItemName: refreshedDoc.serviceItemNameSnapshot,
      documentId: refreshedDoc.id,
      operation: 'UPLOAD',
      user,
      status: 'SUCCESS',
      newMetadata: {
        title: refreshedDoc.title,
        originalFilename: refreshedDoc.originalFilename,
        version: refreshedDoc.version
      },
      detailMessage: `Completed recovered metadata save for ticket "${refreshedDoc.title}".`
    });
    return { success: true, document: refreshedDoc };
  } catch (err: any) {
    return {
      success: false,
      errorCode: 'METADATA_SAVE_FAILED',
      errorCategory: 'METADATA_SAVE_FAILED',
      firebaseErrorCode: String(err?.code || 'firestore/metadata-write-failed'),
      isRetryable: true,
      orphanCleanedUp: false,
      error:
        'Storage upload completed, but metadata save failed again. Please verify Firestore connectivity and click Retry Save Metadata.',
      recoverableDraft: {
        document: refreshedDoc,
        uploadedAtStorage: true,
        failureReason: err?.message || 'Firestore metadata write failed'
      }
    };
  }
}

/**
 * Safely deletes an unlinked Storage object if an Admin chooses to discard a
 * pending-metadata upload rather than retrying Firestore persistence.
 */
export async function discardRecoverableServiceItemTicketDraftAsync(
  draft: RecoverableTicketUploadDraft,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<{ success: boolean; orphanCleanedUp: boolean; error?: string }> {
  const perms = resolveServiceItemTicketPermissions(user);
  if (!user || !perms.canUpload) {
    return {
      success: false,
      orphanCleanedUp: false,
      error: 'Permission denied while cleaning up pending upload.'
    };
  }
  const binaryAdapter = deps.binaryAdapter || defaultFirebaseStorageAdapter;
  try {
    if (draft.document.storagePath) {
      await binaryAdapter.deleteFile(draft.document.storagePath);
    }
    return { success: true, orphanCleanedUp: true };
  } catch (err: any) {
    return {
      success: false,
      orphanCleanedUp: false,
      error: err?.message || 'Could not clean up uploaded Storage object.'
    };
  }
}

/**
 * Uploads multiple files concurrently against the same confirmed Service Item with independent
 * per-file progress and independent success/failure outcomes.
 */
export async function uploadMultipleServiceItemTicketsAsync(
  items: Array<{
    file: File | Blob;
    originalFilename: string;
    mimeType?: string;
    title?: string;
    description?: string;
    idempotencyKey?: string;
    onProgress?: (progress: ServiceItemTicketUploadProgress) => void;
  }>,
  booking: Booking,
  serviceItemId: string,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult[]> {
  return Promise.all(
    items.map(entry =>
      uploadServiceItemTicketAsync(
        {
          booking,
          serviceItemId,
          file: entry.file,
          originalFilename: entry.originalFilename,
          mimeType: entry.mimeType,
          title: entry.title,
          description: entry.description,
          idempotencyKey: entry.idempotencyKey,
          onProgress: entry.onProgress
        },
        user,
        deps
      )
    )
  );
}

/**
 * Renames or edits the Title & Description of an existing Service Item Ticket.
 */
export async function renameServiceItemTicketAsync(
  input: RenameServiceItemTicketInput,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult> {
  const perms = resolveServiceItemTicketPermissions(user, input.booking);
  if (!user || !perms.canEdit) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: 'You do not have permission to edit service item ticket details.'
    };
  }

  if (input.existingDocument.bookingId !== input.booking.id) {
    return {
      success: false,
      errorCode: 'DOCUMENT_NOT_FOUND',
      error: 'Ticket document does not belong to this booking.'
    };
  }

  const trimmedTitle = String(input.title || '').trim();
  if (!trimmedTitle) {
    return {
      success: false,
      errorCode: 'VALIDATION_FAILED',
      error: 'Ticket title cannot be empty.'
    };
  }
  if (trimmedTitle.length > 140) {
    return {
      success: false,
      errorCode: 'VALIDATION_FAILED',
      error: 'Ticket title must be 140 characters or fewer.'
    };
  }

  const trimmedDesc = input.description?.trim() ? input.description.trim().slice(0, 1000) : '';
  const now = new Date().toISOString();
  const actorUid = auth.currentUser?.uid || user.id;
  const actorName = user.displayName || user.name || user.email || 'Authorized Staff';

  const patch: Partial<ServiceItemTicketDocument> = {
    title: trimmedTitle,
    description: trimmedDesc,
    updatedAt: now,
    updatedByUid: actorUid,
    updatedByName: actorName
  };

  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
  try {
    await metadataAdapter.updateMetadata(input.booking.id, input.existingDocument.id, patch);
    const updatedDoc: ServiceItemTicketDocument = {
      ...input.existingDocument,
      ...patch
    };
    recordServiceItemTicketAudit({
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      serviceItemId: input.existingDocument.serviceItemId,
      serviceItemName: input.existingDocument.serviceItemNameSnapshot,
      documentId: input.existingDocument.id,
      operation: 'RENAME',
      user,
      status: 'SUCCESS',
      previousMetadata: {
        title: input.existingDocument.title,
        description: input.existingDocument.description || ''
      },
      newMetadata: {
        title: trimmedTitle,
        description: trimmedDesc
      },
      detailMessage: `Updated ticket metadata from "${input.existingDocument.title}" to "${trimmedTitle}".`
    });
    return { success: true, document: updatedDoc };
  } catch (err: any) {
    return {
      success: false,
      errorCode: 'METADATA_SAVE_FAILED',
      error: err?.message || 'Failed to update ticket title/description in Firestore.'
    };
  }
}

/**
 * Replaces an existing Service Item Ticket safely:
 * 1. Uploads replacement file to a brand-new `documentId` and unique Firebase Storage path FIRST.
 * 2. Verifies Storage upload succeeded.
 * 3. Creates the new ACTIVE Firestore metadata record with `version = prev.version + 1` and `replacesDocumentId`.
 * 4. Marks the previous metadata record `status = 'REPLACED'` with `replacedByDocumentId`, preserving
 *    its Storage file and full version history (NEVER overwrites or deletes the prior file).
 */
export async function replaceServiceItemTicketAsync(
  input: ReplaceServiceItemTicketInput,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult> {
  const perms = resolveServiceItemTicketPermissions(user, input.booking);
  if (!user || !perms.canReplace) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: 'You do not have permission to replace service item tickets for this booking.'
    };
  }

  const prevDoc = input.existingDocument;
  if (prevDoc.bookingId !== input.booking.id) {
    return {
      success: false,
      errorCode: 'DOCUMENT_NOT_FOUND',
      error: 'Ticket document does not belong to this booking.'
    };
  }

  const serviceItem = (input.booking.items || []).find(it => it.id === prevDoc.serviceItemId);
  if (!serviceItem) {
    return {
      success: false,
      errorCode: 'ITEM_NOT_FOUND',
      error: 'Associated service item was not found on this booking.'
    };
  }

  const eligibility = evaluateServiceItemTicketEligibility(serviceItem);
  if (!eligibility.canUploadNew) {
    return {
      success: false,
      errorCode: 'ITEM_NOT_CONFIRMED',
      error: eligibility.reason || 'Replacement tickets can only be uploaded for confirmed service items.'
    };
  }

  const binaryAdapter = deps.binaryAdapter || defaultFirebaseStorageAdapter;
  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;

  input.onProgress?.({
    percent: 5,
    stage: 'VALIDATING',
    message: `Validating replacement ${input.originalFilename}...`
  });

  const validation = await validateServiceItemTicketFileAsync({
    file: input.file,
    originalFilename: input.originalFilename,
    mimeType: input.mimeType
  });
  if (!validation.valid || !validation.bytes || !validation.extension || !validation.mimeType) {
    input.onProgress?.({
      percent: 0,
      stage: 'FAILED',
      message: validation.error || 'Replacement file validation failed.'
    });
    return {
      success: false,
      errorCode: 'VALIDATION_FAILED',
      error: validation.error || 'Invalid replacement file.'
    };
  }

  const now = new Date().toISOString();
  const nextVersion = (prevDoc.version || 1) + 1;
  const newDocumentId = `tkt_${sanitizePathSegment(prevDoc.serviceItemId, 28)}_v${nextVersion}_${Date.now()}_${Math.floor(
    Math.random() * 100000
  )}`;
  const newStorageLocation = buildServiceItemTicketStorageLocation({
    bookingId: input.booking.id,
    serviceItemId: prevDoc.serviceItemId,
    documentId: newDocumentId,
    originalFilename: input.originalFilename,
    enforcedExtension: validation.extension
  });
  const newStoragePath = newStorageLocation.storagePath;

  const actorUid = auth.currentUser?.uid || user.id;
  const actorName = user.displayName || user.name || user.email || 'Authorized Staff';
  const actorRole = user.role || 'ADMIN';
  const checksumSha256 = await computeOptionalSha256(validation.bytes);

  const uploadConfig: ServiceItemTicketUploadConfig = {
    ...DEFAULT_TICKET_UPLOAD_CONFIG,
    ...(deps.uploadConfig || {})
  };

  let serverAuthPreflight: ServerTicketAuthPreflightResult | null = null;
  if (!deps.binaryAdapter) {
    serverAuthPreflight = await verifyServerTicketAuthorizationPreflightAsync({
      action: 'REPLACE',
      bookingId: input.booking.id,
      serviceItemId: prevDoc.serviceItemId,
      filename: newStorageLocation.safeFilename,
      mimeType: validation.mimeType,
      fileSize: validation.bytes.byteLength
    });
    if (serverAuthPreflight.checked && !serverAuthPreflight.authorized) {
      const denyMsg =
        serverAuthPreflight.reason ||
        'Permission denied: your account is not authorised to replace tickets on this booking.';
      input.onProgress?.({
        percent: 0,
        stage: 'FAILED',
        lifecycleState: 'FAILED',
        errorCategory: 'PERMISSION_DENIED',
        message: denyMsg
      });
      return {
        success: false,
        errorCode: 'PERMISSION_DENIED',
        errorCategory: 'PERMISSION_DENIED',
        isRetryable: false,
        error: `${denyMsg} The previous ticket remains active and unchanged.`
      };
    }
  }

  // STEP 1: Upload replacement file FIRST — previous file remains completely untouched
  let finalStoragePath = newStoragePath;
  let uploadedFileSize = validation.bytes.byteLength;
  try {
    const uploaded = await executeBinaryUploadWithControlledRetry({
      binaryAdapter,
      storagePath: newStoragePath,
      bytes: validation.bytes,
      mimeType: validation.mimeType,
      customMetadata: {
        bookingId: newStorageLocation.safeBookingId,
        serviceItemId: newStorageLocation.safeServiceItemId,
        documentId: newStorageLocation.safeDocumentId,
        rawBookingId: input.booking.id,
        rawServiceItemId: prevDoc.serviceItemId,
        replacesDocumentId: prevDoc.id,
        version: String(nextVersion),
        originalFilename: newStorageLocation.safeFilename,
        uploadedByUid: actorUid
      },
      originalFilename: input.originalFilename,
      config: uploadConfig,
      onProgress: input.onProgress,
      onTaskReady: input.onTaskReady
    });
    finalStoragePath = uploaded.storagePath;
    uploadedFileSize = uploaded.fileSize;
  } catch (err: unknown) {
    const classified = classifyFirebaseStorageError(err);
    const isCancelled = classified.category === 'CANCELLED';
    const resolvedMessage =
      classified.category === 'PERMISSION_DENIED'
        ? buildActionableUnauthorizedMessage(classified.userMessage, serverAuthPreflight)
        : classified.userMessage;
    input.onProgress?.({
      percent: 0,
      stage: isCancelled ? 'CANCELLED' : 'FAILED',
      lifecycleState: isCancelled ? 'CANCELLED' : 'FAILED',
      firebaseErrorCode: classified.firebaseErrorCode,
      errorCategory: classified.category,
      message: resolvedMessage
    });
    return {
      success: false,
      errorCode: classified.errorCode,
      errorCategory: classified.category,
      firebaseErrorCode: classified.firebaseErrorCode,
      isRetryable: classified.isRetryable,
      error: `${resolvedMessage} The previous ticket remains active and unchanged.`
    };
  }

  const newDoc: ServiceItemTicketDocument = {
    id: newDocumentId,
    documentId: newDocumentId,
    bookingId: input.booking.id,
    bookingReference: input.booking.bookingReference || input.booking.id,
    serviceItemId: prevDoc.serviceItemId,
    serviceItemNameSnapshot: serviceItem.productName || prevDoc.serviceItemNameSnapshot,
    quotationItemId: serviceItem.quotationItemId || prevDoc.quotationItemId,
    itineraryDayId: serviceItem.itineraryDayId || serviceItem.dayId || prevDoc.itineraryDayId,
    title: (input.title?.trim() || prevDoc.title || validation.defaultTitle || 'Service Ticket').slice(0, 140),
    description:
      input.description !== undefined
        ? input.description.trim().slice(0, 1000) || undefined
        : prevDoc.description,
    originalFilename: input.originalFilename.trim().slice(0, 200),
    storagePath: finalStoragePath,
    fileExtension: validation.extension,
    mimeType: validation.mimeType,
    fileSize: uploadedFileSize,
    checksumSha256,
    uploadedByUid: actorUid,
    uploadedByName: actorName,
    uploadedByRole: actorRole,
    uploadedAt: now,
    updatedAt: now,
    status: 'ACTIVE',
    version: nextVersion,
    replacesDocumentId: prevDoc.id,
    replaceReason: input.replaceReason?.trim() ? input.replaceReason.trim().slice(0, 400) : undefined,
    idempotencyKey: `${input.booking.id}::${prevDoc.serviceItemId}::${newDocumentId}`,
    isInternalOnly: true
  };

  // STEP 2: Persist new ACTIVE record, then mark previous record REPLACED (preserving prior Storage file)
  try {
    input.onProgress?.({
      percent: 84,
      stage: 'SAVING_METADATA',
      message: 'Linking replacement version in Firestore...'
    });
    await metadataAdapter.createMetadata(newDoc);

    const prevPatch: Partial<ServiceItemTicketDocument> = {
      status: 'REPLACED',
      replacedByDocumentId: newDoc.id,
      replacedAt: now,
      replacedByUid: actorUid,
      replacedByName: actorName,
      replaceReason: input.replaceReason?.trim()
        ? input.replaceReason.trim().slice(0, 400)
        : 'Replaced with updated ticket copy',
      updatedAt: now,
      updatedByUid: actorUid,
      updatedByName: actorName
    };
    await metadataAdapter.updateMetadata(input.booking.id, prevDoc.id, prevPatch);

    const updatedPrevDoc: ServiceItemTicketDocument = { ...prevDoc, ...prevPatch };
    recordServiceItemTicketAudit({
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      serviceItemId: prevDoc.serviceItemId,
      serviceItemName: serviceItem.productName,
      documentId: newDoc.id,
      operation: 'REPLACE',
      user,
      status: 'SUCCESS',
      previousMetadata: {
        documentId: prevDoc.id,
        originalFilename: prevDoc.originalFilename,
        version: prevDoc.version
      },
      newMetadata: {
        documentId: newDoc.id,
        originalFilename: newDoc.originalFilename,
        version: newDoc.version,
        replaceReason: prevPatch.replaceReason
      },
      detailMessage: `Replaced ticket v${prevDoc.version} ("${prevDoc.originalFilename}") with v${newDoc.version} ("${newDoc.originalFilename}"). Previous version preserved in history.`
    });

    input.onProgress?.({
      percent: 100,
      stage: 'COMPLETED',
      message: `Replaced with v${newDoc.version}. Previous version preserved.`
    });

    return {
      success: true,
      document: newDoc,
      previousDocument: updatedPrevDoc
    };
  } catch (err: any) {
    // Clean up orphaned new file if Firestore write failed; prior active ticket stays untouched
    let orphanCleanedUp = false;
    try {
      await binaryAdapter.deleteFile(finalStoragePath);
      orphanCleanedUp = true;
    } catch {
      orphanCleanedUp = false;
    }
    input.onProgress?.({
      percent: 0,
      stage: 'FAILED',
      message: 'Failed to save replacement metadata.'
    });
    return {
      success: false,
      errorCode: 'METADATA_SAVE_FAILED',
      orphanCleanedUp,
      error:
        err?.message ||
        'Replacement file uploaded, but saving metadata failed. Previous ticket remains active.'
    };
  }
}

/**
 * Deletes ONLY the selected ticket document:
 * 1. Enforces delete permission & booking/serviceItem ownership.
 * 2. Soft-deletes metadata in Firestore (`status = 'DELETED'`) so audit history is preserved.
 * 3. Deletes the binary file from Firebase Storage ONLY if no other active/replaced record shares `storagePath`.
 * 4. Never affects sibling tickets on the same or other Service Items.
 */
export async function deleteServiceItemTicketAsync(
  input: DeleteServiceItemTicketInput,
  user: User | null,
  deps: ServiceItemTicketServiceDeps = {}
): Promise<ServiceItemTicketOperationResult> {
  const perms = resolveServiceItemTicketPermissions(user, input.booking);
  if (!user || !perms.canDelete) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: 'You do not have permission to delete service item tickets.'
    };
  }

  const target = input.existingDocument;
  if (target.bookingId !== input.booking.id) {
    return {
      success: false,
      errorCode: 'DOCUMENT_NOT_FOUND',
      error: 'Ticket document does not belong to this booking.'
    };
  }

  const binaryAdapter = deps.binaryAdapter || defaultFirebaseStorageAdapter;
  const metadataAdapter = deps.metadataAdapter || defaultFirestoreMetadataAdapter;
  const now = new Date().toISOString();
  const actorUid = auth.currentUser?.uid || user.id;
  const actorName = user.displayName || user.name || user.email || 'Authorized Staff';

  const patch: Partial<ServiceItemTicketDocument> = {
    status: 'DELETED',
    deletedAt: now,
    deletedByUid: actorUid,
    deletedByName: actorName,
    deleteReason: input.reason?.trim() ? input.reason.trim().slice(0, 400) : 'Removed by authorized admin',
    updatedAt: now,
    updatedByUid: actorUid,
    updatedByName: actorName
  };

  try {
    // Check if any other non-deleted document references the exact same storagePath before deleting binary
    const siblings = await metadataAdapter.listByBooking(input.booking.id).catch(() => []);
    const sharedRefCount = siblings.filter(
      d => d.id !== target.id && d.status !== 'DELETED' && d.storagePath === target.storagePath
    ).length;

    await metadataAdapter.updateMetadata(input.booking.id, target.id, patch);

    if (sharedRefCount === 0 && target.storagePath) {
      await binaryAdapter.deleteFile(target.storagePath).catch(() => {
        // Storage object may already have been cleaned up; metadata is already marked DELETED
      });
    }

    const deletedDoc: ServiceItemTicketDocument = { ...target, ...patch };
    recordServiceItemTicketAudit({
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      serviceItemId: target.serviceItemId,
      serviceItemName: target.serviceItemNameSnapshot,
      documentId: target.id,
      operation: 'DELETE',
      user,
      status: 'SUCCESS',
      previousMetadata: {
        title: target.title,
        originalFilename: target.originalFilename,
        status: target.status,
        version: target.version
      },
      newMetadata: {
        status: 'DELETED',
        deleteReason: patch.deleteReason
      },
      detailMessage: `Deleted ticket "${target.title}" (${target.originalFilename}) from service item ${target.serviceItemId}.`
    });

    return {
      success: true,
      document: deletedDoc
    };
  } catch (err: any) {
    return {
      success: false,
      errorCode: 'DELETE_FAILED',
      error: err?.message || 'Failed to delete service item ticket.'
    };
  }
}

export interface FetchServiceItemTicketBlobOptions {
  booking?: Booking;
  expectedBookingId?: string;
  expectedServiceItemId?: string;
  forceRefresh?: boolean;
}

export interface FetchServiceItemTicketBlobResult {
  success: boolean;
  blob?: Blob;
  mimeType?: string;
  filename?: string;
  fileSize?: number;
  error?: string;
  errorCode?: TicketRetrievalErrorCode;
  isRetryable?: boolean;
}

/**
 * Records a DOWNLOAD audit event without triggering a redundant duplicate binary network fetch
 * when the modal already holds verified original bytes from the active preview session.
 */
export function recordServiceItemTicketDownloadAudit(
  docRecord: ServiceItemTicketDocument,
  user: User | null
): void {
  recordServiceItemTicketAudit({
    bookingId: docRecord.bookingId,
    bookingReference: docRecord.bookingReference,
    serviceItemId: docRecord.serviceItemId,
    serviceItemName: docRecord.serviceItemNameSnapshot,
    documentId: docRecord.id,
    operation: 'DOWNLOAD',
    user,
    status: 'SUCCESS',
    detailMessage: `Downloaded ticket "${docRecord.title}" (${resolveTicketDownloadFilename(docRecord)}).`
  });
}

/**
 * Authoritative authenticated binary retrieval (for Preview or Download Original File).
 * - Enforces internal RBAC + assigned-booking permissions.
 * - Verifies bookingId and serviceItemId association against the active booking context.
 * - Validates Storage path integrity and retrieved payload bytes (rejects 0-byte or HTML error pages).
 * - Uses CORS-free same-origin authenticated backend streaming proxy (with Firebase Storage SDK fallback).
 * - Zero public URLs are exposed; records Preview/Download audit events.
 */
export async function fetchServiceItemTicketBlobAsync(
  docRecord: ServiceItemTicketDocument,
  user: User | null,
  intent: 'PREVIEW' | 'DOWNLOAD',
  deps: ServiceItemTicketServiceDeps = {},
  options?: FetchServiceItemTicketBlobOptions
): Promise<FetchServiceItemTicketBlobResult> {
  if (!docRecord || !docRecord.id) {
    return {
      success: false,
      errorCode: 'METADATA_NOT_FOUND',
      isRetryable: false,
      error: 'Attachment metadata record is missing or incomplete.'
    };
  }

  const perms = resolveServiceItemTicketPermissions(user, options?.booking);
  if (!user || !perms.canView) {
    return {
      success: false,
      errorCode: 'PERMISSION_DENIED',
      isRetryable: false,
      error: 'You do not have permission to access service item tickets for this booking.'
    };
  }

  const expectedBookingId = options?.expectedBookingId || options?.booking?.id;
  if (expectedBookingId && docRecord.bookingId !== expectedBookingId) {
    return {
      success: false,
      errorCode: 'BOOKING_MISMATCH',
      isRetryable: false,
      error: `Attachment "${docRecord.id}" does not belong to booking "${expectedBookingId}".`
    };
  }

  if (options?.expectedServiceItemId && docRecord.serviceItemId !== options.expectedServiceItemId) {
    return {
      success: false,
      errorCode: 'SERVICE_ITEM_MISMATCH',
      isRetryable: false,
      error: `Attachment "${docRecord.id}" does not belong to the selected service item.`
    };
  }

  if (docRecord.status === 'DELETED') {
    return {
      success: false,
      errorCode: 'METADATA_NOT_FOUND',
      isRetryable: false,
      error: `Attachment "${docRecord.id}" has been deleted and is no longer available.`
    };
  }

  const pathCheck = normalizeTicketStoragePath(docRecord.storagePath, docRecord.bookingId);
  if (!pathCheck.valid) {
    return {
      success: false,
      errorCode: 'INVALID_STORAGE_PATH',
      isRetryable: false,
      error: 'error' in pathCheck ? pathCheck.error : 'Invalid attachment storage path.'
    };
  }

  const binaryAdapter = deps.binaryAdapter || defaultFirebaseStorageAdapter;
  try {
    const blob = await binaryAdapter.downloadBlob(pathCheck.storagePath, docRecord.mimeType, {
      bookingId: docRecord.bookingId,
      documentId: docRecord.id,
      serviceItemId: docRecord.serviceItemId,
      intent,
      forceRefresh: options?.forceRefresh,
      userId: user.id
    });

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const payloadCheck = validateDownloadedTicketBytes(bytes, blob.type || docRecord.mimeType);
    if (!payloadCheck.valid) {
      return {
        success: false,
        errorCode: 'INVALID_FILE_PAYLOAD',
        isRetryable: false,
        error: 'error' in payloadCheck ? payloadCheck.error : 'Storage returned an invalid file payload.'
      };
    }

    const resolvedMime =
      (docRecord.mimeType && (docRecord.mimeType as string) !== 'application/octet-stream' ? docRecord.mimeType : '') ||
      blob.type ||
      'application/octet-stream';
    const resolvedFilename = resolveTicketDownloadFilename(docRecord);
    const verifiedBlob = new Blob([bytes.buffer as ArrayBuffer], { type: resolvedMime });

    recordServiceItemTicketAudit({
      bookingId: docRecord.bookingId,
      bookingReference: docRecord.bookingReference,
      serviceItemId: docRecord.serviceItemId,
      serviceItemName: docRecord.serviceItemNameSnapshot,
      documentId: docRecord.id,
      operation: intent,
      user,
      status: 'SUCCESS',
      detailMessage:
        intent === 'PREVIEW'
          ? `Previewed ticket "${docRecord.title}" (${resolvedFilename}).`
          : `Downloaded ticket "${docRecord.title}" (${resolvedFilename}).`
    });

    return {
      success: true,
      blob: verifiedBlob,
      mimeType: resolvedMime,
      filename: resolvedFilename,
      fileSize: bytes.byteLength
    };
  } catch (err: unknown) {
    const classified = classifyTicketRetrievalError(err, {
      documentId: docRecord.id,
      bookingId: docRecord.bookingId,
      storagePath: pathCheck.storagePath
    });
    recordServiceItemTicketAudit({
      bookingId: docRecord.bookingId,
      bookingReference: docRecord.bookingReference,
      serviceItemId: docRecord.serviceItemId,
      serviceItemName: docRecord.serviceItemNameSnapshot,
      documentId: docRecord.id,
      operation: intent,
      user,
      status: 'FAILED',
      detailMessage: `${intent} failed (${classified.code}) for "${docRecord.originalFilename}": ${classified.message}`
    });
    return {
      success: false,
      errorCode: classified.code,
      isRetryable: classified.isRetryable,
      error: classified.message
    };
  }
}

/**
 * Parses an XLSX Blob safely into plain read-only sheet tables for modal preview.
 * Caps rendered rows/columns so very large workbooks never freeze the browser.
 */
export async function parseXlsxBlobForSafePreviewAsync(
  blob: Blob,
  options?: { maxRows?: number; maxCols?: number }
): Promise<{
  sheets: Array<{
    name: string;
    rows: string[][];
    totalRows: number;
    totalCols: number;
    truncated: boolean;
  }>;
}> {
  const maxRows = options?.maxRows ?? 250;
  const maxCols = options?.maxCols ?? 40;
  const buf = await blob.arrayBuffer();
  const workbook = XLSX.read(new Uint8Array(buf), { type: 'array' });
  const sheets = (workbook.SheetNames || []).map(sheetName => {
    const sheet = workbook.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json<any[]>(sheet, {
      header: 1,
      raw: false,
      defval: ''
    });
    const totalRows = rawRows.length;
    const totalCols = rawRows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
    const truncated = totalRows > maxRows || totalCols > maxCols;
    const sliced = rawRows.slice(0, maxRows).map(r => {
      const arr = Array.isArray(r) ? r.slice(0, maxCols) : [];
      return arr.map(cell => (cell === null || cell === undefined ? '' : String(cell)));
    });
    return {
      name: sheetName,
      rows: sliced,
      totalRows,
      totalCols,
      truncated
    };
  });
  return { sheets };
}

export function clearSessionTicketBinaryCache(): void {
  sessionTicketBinaryCache.clear();
}
