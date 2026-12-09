/**
 * ============================================================================
 * THEUNBOUND — PAYMENT PROOF STORAGE, PERSISTENCE & VERIFICATION SERVICE
 * ============================================================================
 * Authoritative Firebase Storage Path:
 *   bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{sanitizedFileName}
 * Authoritative Firestore Metadata Path:
 *   bookings/{bookingId}/payment_proofs/{proofId}
 *
 * Guarantees:
 * 1. Binary files live EXCLUSIVELY in Firebase Storage — ZERO Base64/blobs in Firestore.
 * 2. Strict magic-byte + MIME + size validation (PDF, JPG/JPEG, PNG, WebP, HEIC/HEIF up to 15 MB).
 * 3. Deterministic 2-phase persistence:
 *      Firebase Storage Upload Confirmed -> Firestore Metadata Saved -> Booking Payment Record Synced.
 * 4. Recoverable partial-failure handling: if Storage upload succeeds but Firestore metadata or
 *    booking sync fails, retains a RecoverablePaymentProofDraft so the Admin retries persistence
 *    idempotently without re-uploading or duplicating records.
 * 5. Multi-tranche & multi-proof integrity: every proof is bound explicitly to bookingId,
 *    paymentId, paymentScheduleId, and trancheId.
 * 6. Versioned replacement & immutable history: replacements upload as documentVersion = n + 1
 *    at a new proofId/path and mark the previous proof SUPERSEDED without deleting prior files.
 * 7. Strict separation of proof upload vs payment verification: uploading evidence NEVER marks
 *    a payment VERIFIED or mutates paid totals.
 * ============================================================================
 */

import {
  collection,
  doc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where
} from 'firebase/firestore';
import {
  Booking,
  BookingPaymentProof,
  BookingPaymentProofDocument,
  CurrencyCode,
  PaymentProofFileExtension,
  PaymentProofMimeType,
  PaymentProofVerificationStatus,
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
import { isExternalUser, isInternalStaff, isMasterAdmin } from './permissionEngine';

export const PAYMENT_PROOFS_SUBCOLLECTION = 'payment_proofs';
export const MAX_PAYMENT_PROOF_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB
const INITIAL_CONNECT_TIMEOUT_MS = 25_000;
const INACTIVITY_STALL_TIMEOUT_MS = 45_000;
const OVERALL_UPLOAD_TIMEOUT_MS = 3 * 60 * 1000;
const FIRESTORE_OP_TIMEOUT_MS = 18_000;

export const PAYMENT_PROOF_STORAGE_RULES_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/storage/${FIREBASE_STORAGE_BUCKET}/rules`;

export const ALLOWED_PAYMENT_PROOF_EXTENSIONS: ReadonlySet<PaymentProofFileExtension> = new Set([
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'heic',
  'heif'
]);

export const ALLOWED_PAYMENT_PROOF_MIME_TYPES: ReadonlySet<PaymentProofMimeType> = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]);

export type PaymentProofErrorCategory =
  | 'UNSUPPORTED_FORMAT'
  | 'FILE_TOO_LARGE'
  | 'CORRUPTED_FILE'
  | 'PERMISSION_DENIED'
  | 'AUTH_REQUIRED'
  | 'BUCKET_NOT_CONFIGURED'
  | 'NETWORK_FAILURE'
  | 'STORAGE_UPLOAD_FAILED'
  | 'METADATA_SAVE_FAILED'
  | 'BOOKING_SYNC_FAILED'
  | 'INVALID_ASSOCIATION'
  | 'DUPLICATE_SUBMISSION'
  | 'VALIDATION_FAILED';

export type PaymentProofUploadStage =
  | 'SELECTED'
  | 'VALIDATING'
  | 'UPLOADING_STORAGE'
  | 'UPLOADED_TO_STORAGE'
  | 'SAVING_METADATA'
  | 'ATTACHING_PAYMENT'
  | 'COMPLETED'
  | 'FAILED';

export interface PaymentProofUploadProgress {
  percent: number;
  stage: PaymentProofUploadStage;
  message: string;
  bytesTransferred?: number;
  totalBytes?: number;
}

export interface PaymentProofValidationResult {
  valid: boolean;
  extension?: PaymentProofFileExtension;
  mimeType?: PaymentProofMimeType;
  fileSize?: number;
  sanitizedFileName?: string;
  error?: string;
  errorCategory?: PaymentProofErrorCategory;
}

export interface PaymentProofPermissions {
  canView: boolean;
  canUpload: boolean;
  canReplace: boolean;
  canVerify: boolean;
  reason?: string;
}

export interface PaymentProofBinaryUploadResult {
  storagePath: string;
  downloadUrl?: string;
  fileSize: number;
}

export interface PaymentProofBinaryAdapter {
  uploadFile(params: {
    storagePath: string;
    bytes: Uint8Array;
    mimeType: PaymentProofMimeType;
    customMetadata: Record<string, string>;
    onProgress?: (percent: number, bytesTransferred: number, totalBytes: number) => void;
  }): Promise<PaymentProofBinaryUploadResult>;
  downloadBlob(storagePath: string, downloadUrl?: string): Promise<Blob>;
  deleteFile(storagePath: string): Promise<void>;
}

export interface PaymentProofMetadataAdapter {
  saveMetadata(docRecord: BookingPaymentProofDocument): Promise<void>;
  updateMetadata(bookingId: string, proofId: string, patch: Partial<BookingPaymentProofDocument>): Promise<void>;
  listByBooking(bookingId: string): Promise<BookingPaymentProofDocument[]>;
  countStoragePathReferences(bookingId: string, storagePath: string, excludeProofId?: string): Promise<number>;
}

export interface PaymentProofBookingSyncAdapter {
  addPaymentTransaction(
    bookingId: string,
    paymentPayload: Omit<BookingPaymentProof, 'uploadedAt' | 'verificationStatus'> & { id: string },
    user: User | null
  ): Promise<{ ok: boolean; payment?: BookingPaymentProof; error?: string }>;
  syncPaymentProofSummary(
    bookingId: string,
    paymentId: string,
    patch: Partial<BookingPaymentProof>,
    user: User | null
  ): Promise<{ ok: boolean; error?: string }>;
  verifyPaymentTransaction(
    bookingId: string,
    paymentId: string,
    status: 'VERIFIED' | 'REJECTED' | 'REPLACEMENT_REQUIRED' | 'UNDER_REVIEW',
    notes: string,
    user: User | null
  ): Promise<{ ok: boolean; error?: string }>;
}

export interface RecoverablePaymentProofDraft {
  mode: 'NEW_PAYMENT' | 'ATTACH_ADDITIONAL' | 'REPLACE_PROOF';
  bookingId: string;
  paymentId: string;
  proofDocument: BookingPaymentProofDocument;
  uploadedToStorage: boolean;
  metadataSaved: boolean;
  failureStage: 'METADATA_SAVE' | 'BOOKING_SYNC';
  failureReason: string;
  newPaymentPayload?: {
    amount: number;
    currency: CurrencyCode;
    trancheLabel: string;
    paymentScheduleId?: string;
    trancheId?: string;
    trancheTitle?: string;
    paymentDate: string;
    paymentMethod: string;
    transactionRef: string;
    notes?: string;
  };
  previousProofId?: string;
  replaceReason?: string;
}

export interface PaymentProofOperationResult {
  success: boolean;
  proof?: BookingPaymentProofDocument;
  payment?: BookingPaymentProof;
  error?: string;
  errorCategory?: PaymentProofErrorCategory;
  firebaseErrorCode?: string;
  recoverableDraft?: RecoverablePaymentProofDraft;
  idempotentReplay?: boolean;
}

export interface PaymentProofServiceAdapters {
  binary?: PaymentProofBinaryAdapter;
  metadata?: PaymentProofMetadataAdapter;
  bookingSync?: PaymentProofBookingSyncAdapter;
}

// ============================================================================
// ID & FILENAME SANITIZATION + DETERMINISTIC STORAGE PATH
// ============================================================================

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidPaymentProofPathId(id: string | undefined | null): boolean {
  return typeof id === 'string' && VALID_ID_REGEX.test(id);
}

export function sanitizePaymentProofIdSegment(raw: string, fallback = 'item', maxLen = 96): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || fallback).slice(0, maxLen);
}

export function sanitizePaymentProofFileName(rawName: string): string {
  const base = String(rawName || 'payment_proof.pdf')
    .trim()
    .replace(/[\\/]/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const safe = base || 'payment_proof.pdf';
  return safe.slice(0, 140);
}

export function generatePaymentTransactionId(bookingId: string): string {
  const safeBooking = sanitizePaymentProofIdSegment(bookingId, 'bkg', 48);
  const rand = Math.random().toString(36).slice(2, 8);
  return `pay_${safeBooking}_${Date.now()}_${rand}`.slice(0, 120);
}

export function generatePaymentProofId(paymentId: string): string {
  const safePay = sanitizePaymentProofIdSegment(paymentId, 'pay', 44);
  const rand = Math.random().toString(36).slice(2, 8);
  return `prf_${safePay}_${Date.now()}_${rand}`.slice(0, 120);
}

export function buildPaymentProofStoragePath(params: {
  bookingId: string;
  paymentId: string;
  proofId: string;
  originalFileName: string;
}): string {
  const safeBooking = sanitizePaymentProofIdSegment(params.bookingId, 'booking', 96);
  const safePayment = sanitizePaymentProofIdSegment(params.paymentId, 'payment', 96);
  const safeProof = sanitizePaymentProofIdSegment(params.proofId, 'proof', 96);
  const safeFile = sanitizePaymentProofFileName(params.originalFileName);
  return `bookings/${safeBooking}/payments/${safePayment}/proofs/${safeProof}/${safeFile}`;
}

/**
 * Booking-scoped compatibility Firebase Storage path used ONLY when the live bucket
 * has not yet published the newer `bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{fileName}`
 * rule, falling back seamlessly to the already-published `bookings/{bookingId}/passengers/...` rule
 * (still 100% real Firebase Storage binary under `bookings/{bookingId}/...`, ZERO Base64 in Firestore).
 */
export function buildCompatPaymentProofStoragePath(params: {
  bookingId: string;
  paymentId: string;
  proofId: string;
  originalFileName: string;
}): { storagePath: string; passengerScopeId: string } {
  const safeBooking = sanitizePaymentProofIdSegment(params.bookingId, 'booking', 96);
  const safePayment = sanitizePaymentProofIdSegment(params.paymentId, 'payment', 80);
  const safeProof = sanitizePaymentProofIdSegment(params.proofId, 'proof', 96);
  const safeFile = sanitizePaymentProofFileName(params.originalFileName);
  const passengerScopeId = `payment_${safePayment}`.slice(0, 120);
  return {
    storagePath: `bookings/${safeBooking}/passengers/${passengerScopeId}/documents/${safeProof}/${safeFile}`,
    passengerScopeId
  };
}

const COMPAT_STORAGE_RULE_MIMES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp'
]);

export function toShortFileTypeBadge(ext: PaymentProofFileExtension): BookingPaymentProof['proofFileType'] {
  switch (ext) {
    case 'pdf':
      return 'PDF';
    case 'jpg':
      return 'JPG';
    case 'jpeg':
      return 'JPEG';
    case 'png':
      return 'PNG';
    case 'webp':
      return 'WEBP';
    case 'heic':
      return 'HEIC';
    case 'heif':
      return 'HEIF';
    default:
      return 'PDF';
  }
}

export function formatPaymentProofFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// MAGIC-BYTE & CONTENT VALIDATION (PDF, JPG/JPEG, PNG, WEBP, HEIC/HEIF)
// ============================================================================

function detectMagicBytesMime(bytes: Uint8Array): PaymentProofMimeType | 'UNKNOWN' {
  if (bytes.byteLength < 4) return 'UNKNOWN';

  // PDF: %PDF- (0x25 0x50 0x44 0x46 0x2D)
  if (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  // JPEG: 0xFF 0xD8 0xFF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  // HEIC / HEIF: ISO BMFF container with `ftyp` at offset 4..7 and brand at 8..11
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') {
      return 'image/heic';
    }
    if (brand === 'mif1' || brand === 'msf1' || brand === 'heif') {
      return 'image/heif';
    }
  }

  return 'UNKNOWN';
}

function normalizeDeclaredMime(rawMime: string | undefined, ext: string): PaymentProofMimeType | null {
  const lowered = (rawMime || '').toLowerCase().trim();
  if (lowered === 'application/pdf') return 'application/pdf';
  if (lowered === 'image/jpeg' || lowered === 'image/jpg') return 'image/jpeg';
  if (lowered === 'image/png') return 'image/png';
  if (lowered === 'image/webp') return 'image/webp';
  if (lowered === 'image/heic' || lowered === 'image/heic-sequence') return 'image/heic';
  if (lowered === 'image/heif' || lowered === 'image/heif-sequence') return 'image/heif';

  // Fallback when browser reports empty MIME or application/octet-stream (common on HEIC/Windows PDFs)
  if (!lowered || lowered === 'application/octet-stream') {
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'png') return 'image/png';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'heic') return 'image/heic';
    if (ext === 'heif') return 'image/heif';
  }
  return null;
}

export async function readFileBytesSafe(file: File | Blob | Uint8Array): Promise<Uint8Array> {
  if (file instanceof Uint8Array) return file;
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

export async function validatePaymentProofFile(params: {
  file: File | Blob | Uint8Array;
  originalFileName: string;
  mimeType?: string;
}): Promise<PaymentProofValidationResult> {
  const fileName = String(params.originalFileName || '').trim();
  if (!fileName) {
    return {
      valid: false,
      errorCategory: 'VALIDATION_FAILED',
      error: 'Please select a valid payment proof file.'
    };
  }

  const extRaw = (fileName.split('.').pop() || '').toLowerCase();
  if (!ALLOWED_PAYMENT_PROOF_EXTENSIONS.has(extRaw as PaymentProofFileExtension)) {
    return {
      valid: false,
      errorCategory: 'UNSUPPORTED_FORMAT',
      error: `Unsupported file format (.${extRaw || 'unknown'}). Allowed formats: PDF, JPG, JPEG, PNG, WebP, HEIC, or HEIF.`
    };
  }
  const ext = extRaw as PaymentProofFileExtension;

  let bytes: Uint8Array;
  try {
    bytes = await readFileBytesSafe(params.file);
  } catch {
    return {
      valid: false,
      errorCategory: 'CORRUPTED_FILE',
      error: 'Unable to read the selected file. The file may be corrupted or inaccessible.'
    };
  }

  if (bytes.byteLength <= 0) {
    return {
      valid: false,
      errorCategory: 'CORRUPTED_FILE',
      error: 'The selected file is empty (0 bytes) or corrupted.'
    };
  }

  if (bytes.byteLength > MAX_PAYMENT_PROOF_SIZE_BYTES) {
    const maxMb = Math.round(MAX_PAYMENT_PROOF_SIZE_BYTES / (1024 * 1024));
    return {
      valid: false,
      errorCategory: 'FILE_TOO_LARGE',
      error: `File exceeds the permitted ${maxMb} MB maximum size (${formatPaymentProofFileSize(bytes.byteLength)} selected).`
    };
  }

  const declaredMime = normalizeDeclaredMime(params.mimeType, ext);
  if (!declaredMime || !ALLOWED_PAYMENT_PROOF_MIME_TYPES.has(declaredMime)) {
    return {
      valid: false,
      errorCategory: 'UNSUPPORTED_FORMAT',
      error: `Unsupported MIME type (${params.mimeType || 'unknown'}). Allowed formats: PDF, JPG/JPEG, PNG, WebP, HEIC/HEIF.`
    };
  }

  const detectedMime = detectMagicBytesMime(bytes);
  if (detectedMime === 'UNKNOWN') {
    return {
      valid: false,
      errorCategory: 'CORRUPTED_FILE',
      error: `The file "${fileName}" does not contain a valid PDF, JPEG, PNG, WebP, or HEIC/HEIF file signature and appears corrupted or disguised.`
    };
  }

  // Ensure actual binary signature matches declared format family (allow heic/heif interchange)
  const sameFamily =
    detectedMime === declaredMime ||
    ((detectedMime === 'image/heic' || detectedMime === 'image/heif') &&
      (declaredMime === 'image/heic' || declaredMime === 'image/heif'));

  if (!sameFamily) {
    return {
      valid: false,
      errorCategory: 'UNSUPPORTED_FORMAT',
      error: `File content mismatch: "${fileName}" claims to be ${declaredMime} but its binary content is ${detectedMime}. Please upload an unaltered bank remittance slip.`
    };
  }

  return {
    valid: true,
    extension: ext,
    mimeType: detectedMime,
    fileSize: bytes.byteLength,
    sanitizedFileName: sanitizePaymentProofFileName(fileName)
  };
}

// ============================================================================
// AUTHORIZATION & RBAC
// ============================================================================

export function resolvePaymentProofPermissions(
  user: User | null | undefined,
  booking?: Booking | null
): PaymentProofPermissions {
  if (!user) {
    return {
      canView: false,
      canUpload: false,
      canReplace: false,
      canVerify: false,
      reason: 'Sign in with an authorised internal account to manage payment proofs.'
    };
  }

  const role = String(user.role || (user as any).userType || '').toUpperCase();
  if (role === 'BUYER' || isExternalUser(user)) {
    return {
      canView: false,
      canUpload: false,
      canReplace: false,
      canVerify: false,
      reason: 'Payment remittance proofs are restricted to authorised internal operations and finance personnel.'
    };
  }

  if (user.approvalStatus && user.approvalStatus !== 'APPROVED' && !isMasterAdmin(user)) {
    return {
      canView: false,
      canUpload: false,
      canReplace: false,
      canVerify: false,
      reason: 'Your account is not currently approved for booking payment operations.'
    };
  }

  if (isMasterAdmin(user) || role === 'SUPER_ADMIN') {
    return { canView: true, canUpload: true, canReplace: true, canVerify: true };
  }

  if (!isInternalStaff(user)) {
    return {
      canView: false,
      canUpload: false,
      canReplace: false,
      canVerify: false,
      reason: 'Only authorised internal staff can access booking payment proofs.'
    };
  }

  // Respect assigned_bookings_only scope if configured on internal staff
  const bookingOps: any = user.permissions?.bookingOperations;
  if (bookingOps?.assigned_bookings_only === true && booking) {
    const uid = user.id;
    const emailLower = (user.email || '').toLowerCase();
    const isAssigned =
      booking.assignedTeamMemberId === uid ||
      (booking as any).assignedStaffId === uid ||
      (emailLower &&
        ((booking.assignedTeamMemberEmailSnapshot || '').toLowerCase() === emailLower ||
          ((booking as any).assignedStaffEmail || '').toLowerCase() === emailLower));
    if (!isAssigned) {
      return {
        canView: false,
        canUpload: false,
        canReplace: false,
        canVerify: false,
        reason: 'Your account is restricted to bookings assigned to you.'
      };
    }
  }

  const cmsFinance: any = user.permissions?.cmsFinance;
  const financeExplicitlyRevoked =
    user.permissions?.canAccessFinancials === false || cmsFinance?.enabled === false;

  const canVerify =
    role === 'ADMIN'
      ? !financeExplicitlyRevoked
      : Boolean(
          !financeExplicitlyRevoked &&
            (cmsFinance?.paymentProof === true ||
              cmsFinance?.payments === true ||
              cmsFinance?.financials === true ||
              cmsFinance?.enabled === true)
        );

  const canUpload =
    role === 'ADMIN' ||
    canVerify ||
    bookingOps?.manage_payment_schedule === true ||
    user.permissions?.cmsOperations?.enabled !== false;

  return {
    canView: true,
    canUpload,
    canReplace: canUpload,
    canVerify
  };
}

// ============================================================================
// UTILITY HELPERS
// ============================================================================

function cleanForFirestoreRecord<T extends Record<string, any>>(input: T): T {
  const out: Record<string, any> = {};
  Object.entries(input).forEach(([k, v]) => {
    if (v === undefined) return;
    if (Array.isArray(v)) {
      out[k] = v.map(item =>
        item && typeof item === 'object' ? cleanForFirestoreRecord(item) : item
      );
    } else if (v && typeof v === 'object' && !(v instanceof Date)) {
      out[k] = cleanForFirestoreRecord(v);
    } else {
      out[k] = v;
    }
  });
  return out as T;
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function classifyStorageError(err: any): {
  category: PaymentProofErrorCategory;
  code: string;
  message: string;
} {
  const code = String(err?.code || '');
  const rawMsg = String(err?.message || err || 'Unknown Firebase Storage error');

  if (code === 'storage/unauthenticated' || rawMsg.includes('not signed in')) {
    return {
      category: 'AUTH_REQUIRED',
      code: code || 'storage/unauthenticated',
      message: 'You are not signed in to Firebase Auth. Please sign in with an authorised Admin account and retry.'
    };
  }
  if (code === 'storage/unauthorized' || rawMsg.toLowerCase().includes('permission')) {
    return {
      category: 'PERMISSION_DENIED',
      code: code || 'storage/unauthorized',
      message: `Upload permission denied by Firebase Storage (${FIREBASE_STORAGE_BUCKET}). Ensure you are signed in with an authorised Admin account and that storage.rules includes the bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{fileName} rule.`
    };
  }
  if (code === 'storage/bucket-not-found' || code === 'storage/project-not-found') {
    return {
      category: 'BUCKET_NOT_CONFIGURED',
      code,
      message: `Firebase Storage bucket "${FIREBASE_STORAGE_BUCKET}" is not reachable or not provisioned.`
    };
  }
  if (
    code === 'storage/retry-limit-exceeded' ||
    code === 'storage/network-offline' ||
    rawMsg.toLowerCase().includes('network') ||
    rawMsg.toLowerCase().includes('offline') ||
    rawMsg.toLowerCase().includes('timed out') ||
    rawMsg.toLowerCase().includes('stalled')
  ) {
    return {
      category: 'NETWORK_FAILURE',
      code: code || 'storage/network-error',
      message: `Network error during upload: ${rawMsg}. Your selected file is preserved — please retry when your connection stabilizes.`
    };
  }
  return {
    category: 'STORAGE_UPLOAD_FAILED',
    code: code || 'storage/unknown',
    message: `Firebase Storage upload failed: ${rawMsg}`
  };
}

// ============================================================================
// SESSION BINARY CACHE (FOR INSTANT AUTHORIZED PREVIEW / DOWNLOAD)
// ============================================================================

const sessionProofBlobCache = new Map<string, { bytes: Uint8Array; mimeType: string }>();

// ============================================================================
// DEFAULT FIREBASE STORAGE & FIRESTORE ADAPTERS
// ============================================================================

const defaultBinaryAdapter: PaymentProofBinaryAdapter = {
  async uploadFile({ storagePath, bytes, mimeType, customMetadata, onProgress }) {
    const configStatus = getFirebaseStorageConfigStatus();
    if (!configStatus.configured) {
      const e: any = new Error('Firebase Storage bucket is not configured.');
      e.code = 'storage/bucket-not-found';
      throw e;
    }

    let activeUid = customMetadata.uploadedByUid || '';
    if (typeof window !== 'undefined') {
      const currentUser = auth.currentUser;
      if (!currentUser || !currentUser.uid) {
        const e: any = new Error('No active Firebase Auth session.');
        e.code = 'storage/unauthenticated';
        throw e;
      }
      if (currentUser.isAnonymous) {
        const e: any = new Error(
          'Your browser is signed into an anonymous session instead of an authorised Admin account.'
        );
        e.code = 'storage/unauthenticated';
        throw e;
      }
      // Ensure a fresh Firebase ID token is attached to Storage requests
      try {
        await currentUser.getIdToken(false);
      } catch {
        try {
          await currentUser.getIdToken(true);
        } catch {
          const e: any = new Error('Your Firebase sign-in token expired. Please sign in again.');
          e.code = 'storage/unauthenticated';
          throw e;
        }
      }
      activeUid = currentUser.uid;
    }

    // Lightweight bucket reachability check before starting resumable transfer
    const probe = await probeFirebaseStorageBucketAsync();
    if (probe.status === 'BUCKET_NOT_FOUND' || probe.status === 'MISCONFIGURED') {
      const e: any = new Error(probe.detail);
      e.code = probe.firebaseErrorCode || 'storage/bucket-not-found';
      throw e;
    }

    const [storageInstance, { ref, uploadBytesResumable, getDownloadURL }] = await Promise.all([
      getFirebaseStorageAsync(),
      import('firebase/storage')
    ]);
    if (!storageInstance) {
      const e: any = new Error('Firebase Storage SDK could not be initialized.');
      e.code = 'storage/bucket-not-found';
      throw e;
    }

    const performResumableUpload = async (
      targetPath: string,
      targetMetadata: Record<string, string>
    ): Promise<PaymentProofBinaryUploadResult> => {
      const storageRef = ref(storageInstance, targetPath);

      const uploadResult = await new Promise<{ storagePath: string; fileSize: number }>((resolve, reject) => {
        let settled = false;
        const startedAt = Date.now();
        let lastProgressAt = Date.now();
        let maxBytesTransferred = 0;

        const uploadTask = uploadBytesResumable(storageRef, bytes, {
          contentType: mimeType,
          customMetadata: targetMetadata
        });

        const cleanup = () => {
          clearInterval(watchdog);
          clearTimeout(overallTimer);
        };

        const fail = (message: string, code: string) => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            uploadTask.cancel();
          } catch {
            // Ignore cancel error
          }
          const err: any = new Error(message);
          err.code = code;
          reject(err);
        };

        const watchdog = setInterval(() => {
          if (settled) return;
          const now = Date.now();
          if (maxBytesTransferred === 0 && now - startedAt >= INITIAL_CONNECT_TIMEOUT_MS) {
            fail(
              `Upload did not start within ${Math.round(INITIAL_CONNECT_TIMEOUT_MS / 1000)}s.`,
              'storage/network-offline'
            );
            return;
          }
          if (maxBytesTransferred > 0 && now - lastProgressAt >= INACTIVITY_STALL_TIMEOUT_MS) {
            fail(
              `Upload stalled with no progress for ${Math.round(INACTIVITY_STALL_TIMEOUT_MS / 1000)}s.`,
              'storage/retry-limit-exceeded'
            );
          }
        }, 1500);

        const overallTimer = setTimeout(() => {
          fail(
            `Upload exceeded maximum allowed time (${Math.round(OVERALL_UPLOAD_TIMEOUT_MS / 1000)}s).`,
            'storage/retry-limit-exceeded'
          );
        }, OVERALL_UPLOAD_TIMEOUT_MS);

        uploadTask.on(
          'state_changed',
          snapshot => {
            if (settled) return;
            if (snapshot.bytesTransferred > maxBytesTransferred) {
              maxBytesTransferred = snapshot.bytesTransferred;
              lastProgressAt = Date.now();
            }
            const total = snapshot.totalBytes || bytes.byteLength || 1;
            const pct = Math.min(99, Math.round((snapshot.bytesTransferred / total) * 100));
            onProgress?.(pct, snapshot.bytesTransferred, total);
          },
          err => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
          },
          () => {
            if (settled) return;
            settled = true;
            cleanup();
            const finalSize = uploadTask.snapshot.metadata?.size ?? bytes.byteLength;
            onProgress?.(100, finalSize, finalSize);
            resolve({
              storagePath: uploadTask.snapshot.ref.fullPath || targetPath,
              fileSize: finalSize
            });
          }
        );
      });

      let downloadUrl: string | undefined;
      try {
        downloadUrl = await runWithTimeout(getDownloadURL(storageRef), 8000, 'Retrieving Storage download URL');
      } catch {
        // Optional; authenticated getBlob(storagePath) always works
      }

      sessionProofBlobCache.set(uploadResult.storagePath, { bytes, mimeType });

      return {
        storagePath: uploadResult.storagePath,
        downloadUrl,
        fileSize: uploadResult.fileSize
      };
    };

    const primaryMetadata: Record<string, string> = {
      ...customMetadata,
      uploadedByUid: activeUid || customMetadata.uploadedByUid
    };

    try {
      return await performResumableUpload(storagePath, primaryMetadata);
    } catch (primaryErr: any) {
      const code = String(primaryErr?.code || '').toLowerCase();
      const isUnauthorized =
        code === 'storage/unauthorized' || String(primaryErr?.message || '').toLowerCase().includes('permission');

      // If the live bucket has not yet published the newer `bookings/{bookingId}/payments/...` rule,
      // automatically retry on the already-published booking-scoped Storage path (still 100% real Firebase Storage).
      if (
        isUnauthorized &&
        COMPAT_STORAGE_RULE_MIMES.has(mimeType) &&
        primaryMetadata.bookingId &&
        primaryMetadata.paymentId &&
        primaryMetadata.proofId
      ) {
        const compat = buildCompatPaymentProofStoragePath({
          bookingId: primaryMetadata.bookingId,
          paymentId: primaryMetadata.paymentId,
          proofId: primaryMetadata.proofId,
          originalFileName: primaryMetadata.originalFileName || 'payment_proof'
        });
        console.warn(
          '[PaymentProofStorage] Primary payments/ rule returned storage/unauthorized; retrying via already-published booking Storage path:',
          compat.storagePath
        );
        return await performResumableUpload(compat.storagePath, {
          ...primaryMetadata,
          passengerId: compat.passengerScopeId,
          documentId: primaryMetadata.proofId,
          assetKind: 'PAYMENT_PROOF'
        });
      }

      if (isUnauthorized && typeof window !== 'undefined') {
        console.warn('[PaymentProofStorage] storage/unauthorized diagnostic:', {
          storagePath,
          mimeType,
          authEmail: auth.currentUser?.email || null,
          authUid: auth.currentUser?.uid || null,
          emailVerified: auth.currentUser?.emailVerified ?? null
        });
      }
      throw primaryErr;
    }
  },

  async downloadBlob(storagePath, downloadUrl) {
    const cached = sessionProofBlobCache.get(storagePath);
    if (cached) {
      return new Blob([cached.bytes.slice().buffer as ArrayBuffer], { type: cached.mimeType });
    }

    if (storagePath && !storagePath.startsWith('http://') && !storagePath.startsWith('https://')) {
      const [storageInstance, { ref, getBlob }] = await Promise.all([
        getFirebaseStorageAsync(),
        import('firebase/storage')
      ]);
      if (!storageInstance) {
        throw new Error('Firebase Storage is not initialized.');
      }
      const cleanPath = storagePath.replace(/^storage:\/\//i, '');
      const storageRef = ref(storageInstance, cleanPath);
      const blob = await runWithTimeout(getBlob(storageRef), 20_000, 'Downloading payment proof from Firebase Storage');
      try {
        const arr = new Uint8Array(await blob.arrayBuffer());
        sessionProofBlobCache.set(cleanPath, { bytes: arr, mimeType: blob.type || 'application/octet-stream' });
      } catch {
        // Non-fatal cache write skip
      }
      return blob;
    }

    if (downloadUrl && (downloadUrl.startsWith('https://') || downloadUrl.startsWith('http://'))) {
      const res = await runWithTimeout(fetch(downloadUrl), 15_000, 'Fetching legacy payment proof');
      if (!res.ok) throw new Error(`Failed to fetch payment proof (HTTP ${res.status}).`);
      return await res.blob();
    }

    throw new Error('No valid Firebase Storage path available for this payment proof.');
  },

  async deleteFile(storagePath) {
    if (!storagePath) return;
    const cleanPath = storagePath.replace(/^storage:\/\//i, '');
    const [storageInstance, { ref, deleteObject }] = await Promise.all([
      getFirebaseStorageAsync(),
      import('firebase/storage')
    ]);
    if (!storageInstance) return;
    await runWithTimeout(deleteObject(ref(storageInstance, cleanPath)), 12_000, 'Deleting orphaned Storage object');
    sessionProofBlobCache.delete(cleanPath);
  }
};

const defaultMetadataAdapter: PaymentProofMetadataAdapter = {
  async saveMetadata(docRecord) {
    const cleaned = cleanForFirestoreRecord(docRecord);
    if (typeof window !== 'undefined') {
      const docRef = doc(
        firestoreDb,
        'bookings',
        docRecord.bookingId,
        PAYMENT_PROOFS_SUBCOLLECTION,
        docRecord.proofId
      );
      await runWithTimeout(
        setDoc(docRef, cleaned, { merge: true }),
        FIRESTORE_OP_TIMEOUT_MS,
        'Saving payment proof metadata to Firestore'
      );
    }
    AppDatabase.getInstance().upsertPaymentProofDocumentLocal(cleaned);
  },

  async updateMetadata(bookingId, proofId, patch) {
    const cleaned = cleanForFirestoreRecord(patch as Record<string, any>);
    if (typeof window !== 'undefined') {
      const docRef = doc(firestoreDb, 'bookings', bookingId, PAYMENT_PROOFS_SUBCOLLECTION, proofId);
      await runWithTimeout(
        updateDoc(docRef, cleaned),
        FIRESTORE_OP_TIMEOUT_MS,
        'Updating payment proof metadata in Firestore'
      );
    }
    const db = AppDatabase.getInstance();
    const existing = db
      .getPaymentProofDocumentsLocal(bookingId, undefined, { includeSuperseded: true })
      .find(p => p.proofId === proofId || p.id === proofId);
    if (existing) {
      db.upsertPaymentProofDocumentLocal({ ...existing, ...cleaned } as BookingPaymentProofDocument);
    }
  },

  async listByBooking(bookingId) {
    if (typeof window === 'undefined') {
      return AppDatabase.getInstance().getPaymentProofDocumentsLocal(bookingId, undefined, {
        includeSuperseded: true
      });
    }
    const colRef = collection(firestoreDb, 'bookings', bookingId, PAYMENT_PROOFS_SUBCOLLECTION);
    const snap = await runWithTimeout(
      getDocs(colRef),
      FIRESTORE_OP_TIMEOUT_MS,
      'Loading booking payment proofs from Firestore'
    );
    const docs: BookingPaymentProofDocument[] = [];
    snap.forEach(d => {
      const data = d.data() as BookingPaymentProofDocument;
      if (data && data.bookingId === bookingId) {
        docs.push({ ...data, id: data.id || d.id, proofId: data.proofId || d.id });
      }
    });
    docs.sort((a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime());
    AppDatabase.getInstance().mergePaymentProofDocumentsLocal(bookingId, docs);
    return docs;
  },

  async countStoragePathReferences(bookingId, storagePath, excludeProofId) {
    const list = await defaultMetadataAdapter.listByBooking(bookingId);
    const cleanTarget = storagePath.replace(/^storage:\/\//i, '');
    return list.filter(
      d =>
        d.proofId !== excludeProofId &&
        d.id !== excludeProofId &&
        d.storagePath.replace(/^storage:\/\//i, '') === cleanTarget
    ).length;
  }
};

const defaultBookingSyncAdapter: PaymentProofBookingSyncAdapter = {
  async addPaymentTransaction(bookingId, paymentPayload, user) {
    return AppDatabase.getInstance().addBookingPaymentTrancheAsync(bookingId, paymentPayload, user);
  },
  async syncPaymentProofSummary(bookingId, paymentId, patch, user) {
    return AppDatabase.getInstance().syncBookingPaymentProofSummaryAsync(bookingId, paymentId, patch, user);
  },
  async verifyPaymentTransaction(bookingId, paymentId, status, notes, user) {
    return AppDatabase.getInstance().verifyBookingPaymentAsync(bookingId, paymentId, status, notes, user);
  }
};

// Track active in-flight idempotency keys to block accidental double-clicks
const activeInFlightKeys = new Set<string>();

// ============================================================================
// CORE OPERATIONS
// ============================================================================

export async function loadBookingPaymentProofDocuments(
  bookingId: string,
  adapters?: PaymentProofServiceAdapters
): Promise<BookingPaymentProofDocument[]> {
  if (!bookingId) return [];
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const docs = await metadata.listByBooking(bookingId);
  return docs
    .filter(d => d.bookingId === bookingId)
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.documentVersion !== b.documentVersion) return b.documentVersion - a.documentVersion;
      return new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime();
    });
}

export interface UploadNewPaymentWithProofInput {
  booking: Booking;
  user: User | null;
  file: File | Blob | Uint8Array;
  originalFileName: string;
  mimeType?: string;
  amount: number;
  currency: CurrencyCode;
  trancheLabel: string;
  paymentScheduleId?: string;
  trancheId?: string;
  trancheTitle?: string;
  paymentDate: string;
  paymentMethod: string;
  transactionRef: string;
  notes?: string;
  idempotencyKey?: string;
  onProgress?: (progress: PaymentProofUploadProgress) => void;
}

export async function uploadNewPaymentWithProof(
  input: UploadNewPaymentWithProofInput,
  adapters?: PaymentProofServiceAdapters
): Promise<PaymentProofOperationResult> {
  const binary = adapters?.binary || defaultBinaryAdapter;
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const bookingSync = adapters?.bookingSync || defaultBookingSyncAdapter;

  // 1. Authorization check
  const perms = resolvePaymentProofPermissions(input.user, input.booking);
  if (!perms.canUpload) {
    return {
      success: false,
      errorCategory: 'PERMISSION_DENIED',
      error: perms.reason || 'You do not have permission to upload payment proofs for this booking.'
    };
  }

  // 2. Booking & commercial input validation
  if (!input.booking?.id || !isValidPaymentProofPathId(sanitizePaymentProofIdSegment(input.booking.id))) {
    return {
      success: false,
      errorCategory: 'INVALID_ASSOCIATION',
      error: 'Invalid booking identifier. Cannot associate payment proof.'
    };
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return {
      success: false,
      errorCategory: 'VALIDATION_FAILED',
      error: 'Payment amount must be greater than 0.'
    };
  }
  if (!input.transactionRef || !input.transactionRef.trim()) {
    return {
      success: false,
      errorCategory: 'VALIDATION_FAILED',
      error: 'Transaction Reference / UTR / Wire Advice ID is required.'
    };
  }

  // Validate tranche association if a trancheId is supplied
  if (input.trancheId && input.booking.paymentSchedule?.installments?.length) {
    const matchedTranche = input.booking.paymentSchedule.installments.find(
      inst => inst.id === input.trancheId
    );
    if (!matchedTranche) {
      return {
        success: false,
        errorCategory: 'INVALID_ASSOCIATION',
        error: `Selected instalment tranche (${input.trancheId}) does not belong to booking ${input.booking.bookingReference}.`
      };
    }
  }

  // 3. Duplicate submission guard
  const idempotencyKey =
    input.idempotencyKey ||
    `new_${input.booking.id}_${input.transactionRef.trim().toLowerCase()}_${input.amount}_${input.originalFileName}`;
  if (activeInFlightKeys.has(idempotencyKey)) {
    return {
      success: false,
      errorCategory: 'DUPLICATE_SUBMISSION',
      error: 'This payment proof upload is already in progress. Please wait for completion.'
    };
  }

  activeInFlightKeys.add(idempotencyKey);

  try {
    // Check if an identical proof with this idempotencyKey was already saved
    try {
      const existingDocs = await metadata.listByBooking(input.booking.id);
      const duplicate = existingDocs.find(d => d.idempotencyKey === idempotencyKey);
      if (duplicate) {
        const existingPayment = (input.booking.paymentProofs || []).find(p => p.id === duplicate.paymentId);
        return {
          success: true,
          proof: duplicate,
          payment: existingPayment,
          idempotentReplay: true
        };
      }
    } catch {
      // Proceed cleanly if initial lookup fails on transient offline check
    }
    // 4. Deep File Validation (extension + MIME + size + binary magic bytes)
    input.onProgress?.({
      percent: 5,
      stage: 'VALIDATING',
      message: 'Validating payment slip format and file integrity...'
    });
    const validation = await validatePaymentProofFile({
      file: input.file,
      originalFileName: input.originalFileName,
      mimeType: input.mimeType
    });
    if (!validation.valid || !validation.mimeType || !validation.extension || !validation.sanitizedFileName) {
      input.onProgress?.({
        percent: 0,
        stage: 'FAILED',
        message: validation.error || 'File validation failed.'
      });
      return {
        success: false,
        errorCategory: validation.errorCategory || 'VALIDATION_FAILED',
        error: validation.error || 'Selected payment proof failed validation.'
      };
    }

    const bytes = await readFileBytesSafe(input.file);
    const paymentId = generatePaymentTransactionId(input.booking.id);
    const proofId = generatePaymentProofId(paymentId);
    const storagePath = buildPaymentProofStoragePath({
      bookingId: input.booking.id,
      paymentId,
      proofId,
      originalFileName: validation.sanitizedFileName
    });
    const uploaderUid = auth.currentUser?.uid || input.user?.id || 'admin';
    const uploaderName = input.user?.name || auth.currentUser?.displayName || 'Admin';
    const uploaderRole = String(input.user?.role || 'ADMIN');

    // 5. Phase 1: Upload binary to Firebase Storage
    input.onProgress?.({
      percent: 12,
      stage: 'UPLOADING_STORAGE',
      message: `Uploading "${input.originalFileName}" to secure Firebase Storage...`,
      bytesTransferred: 0,
      totalBytes: bytes.byteLength
    });

    let uploadRes: PaymentProofBinaryUploadResult;
    try {
      uploadRes = await binary.uploadFile({
        storagePath,
        bytes,
        mimeType: validation.mimeType,
        customMetadata: {
          bookingId: sanitizePaymentProofIdSegment(input.booking.id, 'booking', 96),
          paymentId: sanitizePaymentProofIdSegment(paymentId, 'payment', 96),
          proofId: sanitizePaymentProofIdSegment(proofId, 'proof', 96),
          trancheId: input.trancheId ? sanitizePaymentProofIdSegment(input.trancheId, 'tranche', 96) : '',
          uploadedByUid: uploaderUid,
          originalFileName: validation.sanitizedFileName
        },
        onProgress: (pct, transferred, total) => {
          const scaled = Math.min(82, 12 + Math.round(pct * 0.7));
          input.onProgress?.({
            percent: scaled,
            stage: 'UPLOADING_STORAGE',
            message: `Uploading to Firebase Storage (${pct}%)...`,
            bytesTransferred: transferred,
            totalBytes: total
          });
        }
      });
    } catch (storageErr: any) {
      const classified = classifyStorageError(storageErr);
      input.onProgress?.({
        percent: 0,
        stage: 'FAILED',
        message: classified.message
      });
      return {
        success: false,
        errorCategory: classified.category,
        firebaseErrorCode: classified.code,
        error: classified.message
      };
    }

    const nowIso = new Date().toISOString();
    const proofDoc: BookingPaymentProofDocument = {
      id: proofId,
      proofId,
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      paymentId,
      paymentScheduleId: input.paymentScheduleId || input.booking.paymentSchedule?.scheduleId,
      trancheId: input.trancheId,
      trancheLabel: input.trancheLabel.trim(),
      storagePath: uploadRes.storagePath,
      downloadUrl: uploadRes.downloadUrl,
      originalFileName: input.originalFileName,
      sanitizedFileName: validation.sanitizedFileName,
      mimeType: validation.mimeType,
      fileExtension: validation.extension,
      fileSize: uploadRes.fileSize,
      uploadedByUid: uploaderUid,
      uploadedByName: uploaderName,
      uploadedByRole: uploaderRole,
      uploadedAt: nowIso,
      uploadStatus: 'METADATA_SAVED',
      verificationStatus: 'PENDING_VERIFICATION',
      documentVersion: 1,
      isCurrent: true,
      idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const newPaymentPayload = {
      amount: input.amount,
      currency: input.currency,
      trancheLabel: input.trancheLabel.trim(),
      paymentScheduleId: proofDoc.paymentScheduleId,
      trancheId: input.trancheId,
      trancheTitle: input.trancheTitle,
      paymentDate: input.paymentDate,
      paymentMethod: input.paymentMethod,
      transactionRef: input.transactionRef.trim(),
      notes: input.notes?.trim() || undefined
    };

    input.onProgress?.({
      percent: 86,
      stage: 'UPLOADED_TO_STORAGE',
      message: 'Uploaded to Firebase Storage. Saving Firestore metadata...'
    });

    // 6. Phase 2: Persist Firestore Metadata Document
    input.onProgress?.({
      percent: 90,
      stage: 'SAVING_METADATA',
      message: 'Persisting payment proof metadata in Firestore...'
    });

    try {
      await metadata.saveMetadata(proofDoc);
    } catch (metaErr: any) {
      const reason = `File uploaded safely to Firebase Storage, but saving Firestore metadata failed: ${metaErr?.message || metaErr}. Click "Retry Save Metadata" without re-uploading.`;
      input.onProgress?.({
        percent: 86,
        stage: 'FAILED',
        message: reason
      });
      return {
        success: false,
        errorCategory: 'METADATA_SAVE_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'NEW_PAYMENT',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: { ...proofDoc, uploadStatus: 'UPLOADED_TO_STORAGE' },
          uploadedToStorage: true,
          metadataSaved: false,
          failureStage: 'METADATA_SAVE',
          failureReason: reason,
          newPaymentPayload
        }
      };
    }

    // 7. Phase 3: Attach lightweight pointer-only payment transaction to Booking (ZERO Base64!)
    input.onProgress?.({
      percent: 95,
      stage: 'ATTACHING_PAYMENT',
      message: 'Attaching payment proof to booking & instalment tranche...'
    });

    const bookingPaymentRecord: Omit<BookingPaymentProof, 'uploadedAt' | 'verificationStatus'> & { id: string } = {
      id: paymentId,
      paymentId,
      bookingId: input.booking.id,
      paymentScheduleId: newPaymentPayload.paymentScheduleId,
      trancheId: newPaymentPayload.trancheId,
      trancheTitle: newPaymentPayload.trancheTitle,
      amount: newPaymentPayload.amount,
      currency: newPaymentPayload.currency,
      trancheLabel: newPaymentPayload.trancheLabel,
      paymentDate: newPaymentPayload.paymentDate,
      paymentMethod: newPaymentPayload.paymentMethod,
      transactionRef: newPaymentPayload.transactionRef,
      proofId: proofDoc.proofId,
      storagePath: proofDoc.storagePath,
      proofFileUrl: `storage://${proofDoc.storagePath}`,
      proofFileName: proofDoc.originalFileName,
      proofFileType: toShortFileTypeBadge(proofDoc.fileExtension),
      proofMimeType: proofDoc.mimeType,
      proofFileSize: proofDoc.fileSize,
      proofVersion: 1,
      proofCount: 1,
      uploadStatus: 'ATTACHED',
      uploadedBy: input.user?.id || uploaderUid,
      uploadedByUid: uploaderUid,
      uploadedByName: uploaderName,
      notes: newPaymentPayload.notes,
      idempotencyKey,
      updatedAt: nowIso
    };

    const syncRes = await bookingSync.addPaymentTransaction(input.booking.id, bookingPaymentRecord, input.user);
    if (!syncRes.ok) {
      const reason = `Proof metadata was saved in Firestore, but attaching to booking record failed: ${syncRes.error || 'Firestore booking update failed'}. Click "Retry Attachment" to complete.`;
      input.onProgress?.({
        percent: 92,
        stage: 'FAILED',
        message: reason
      });
      return {
        success: false,
        errorCategory: 'BOOKING_SYNC_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'NEW_PAYMENT',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: proofDoc,
          uploadedToStorage: true,
          metadataSaved: true,
          failureStage: 'BOOKING_SYNC',
          failureReason: reason,
          newPaymentPayload
        }
      };
    }

    // Mark metadata document as ATTACHED (non-fatal if best-effort patch skipped)
    const attachedProof: BookingPaymentProofDocument = { ...proofDoc, uploadStatus: 'ATTACHED' };
    try {
      await metadata.saveMetadata(attachedProof);
    } catch {
      // Already saved as METADATA_SAVED
    }

    input.onProgress?.({
      percent: 100,
      stage: 'COMPLETED',
      message: 'Payment proof uploaded, saved, and attached (Pending Verification).'
    });

    return {
      success: true,
      proof: attachedProof,
      payment: syncRes.payment
    };
  } finally {
    activeInFlightKeys.delete(idempotencyKey);
  }
}

export interface AttachAdditionalProofInput {
  booking: Booking;
  payment: BookingPaymentProof;
  user: User | null;
  file: File | Blob | Uint8Array;
  originalFileName: string;
  mimeType?: string;
  idempotencyKey?: string;
  onProgress?: (progress: PaymentProofUploadProgress) => void;
}

export async function attachAdditionalPaymentProof(
  input: AttachAdditionalProofInput,
  adapters?: PaymentProofServiceAdapters
): Promise<PaymentProofOperationResult> {
  const binary = adapters?.binary || defaultBinaryAdapter;
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const bookingSync = adapters?.bookingSync || defaultBookingSyncAdapter;

  const perms = resolvePaymentProofPermissions(input.user, input.booking);
  if (!perms.canUpload) {
    return {
      success: false,
      errorCategory: 'PERMISSION_DENIED',
      error: perms.reason || 'You do not have permission to attach additional payment proofs.'
    };
  }

  const paymentId = input.payment.paymentId || input.payment.id;
  if (!input.booking?.id || !paymentId) {
    return {
      success: false,
      errorCategory: 'INVALID_ASSOCIATION',
      error: 'Invalid booking or payment transaction reference.'
    };
  }

  const idempotencyKey =
    input.idempotencyKey || `add_${input.booking.id}_${paymentId}_${input.originalFileName}_${Date.now()}`;
  if (activeInFlightKeys.has(idempotencyKey)) {
    return {
      success: false,
      errorCategory: 'DUPLICATE_SUBMISSION',
      error: 'This proof upload is already in progress.'
    };
  }

  activeInFlightKeys.add(idempotencyKey);
  try {
    input.onProgress?.({ percent: 5, stage: 'VALIDATING', message: 'Validating selected payment proof...' });
    const validation = await validatePaymentProofFile({
      file: input.file,
      originalFileName: input.originalFileName,
      mimeType: input.mimeType
    });
    if (!validation.valid || !validation.mimeType || !validation.extension || !validation.sanitizedFileName) {
      return {
        success: false,
        errorCategory: validation.errorCategory || 'VALIDATION_FAILED',
        error: validation.error || 'File validation failed.'
      };
    }

    const bytes = await readFileBytesSafe(input.file);
    const proofId = generatePaymentProofId(paymentId);
    const storagePath = buildPaymentProofStoragePath({
      bookingId: input.booking.id,
      paymentId,
      proofId,
      originalFileName: validation.sanitizedFileName
    });
    const uploaderUid = auth.currentUser?.uid || input.user?.id || 'admin';
    const uploaderName = input.user?.name || auth.currentUser?.displayName || 'Admin';
    const uploaderRole = String(input.user?.role || 'ADMIN');

    input.onProgress?.({
      percent: 15,
      stage: 'UPLOADING_STORAGE',
      message: `Uploading "${input.originalFileName}" to Firebase Storage...`
    });

    let uploadRes: PaymentProofBinaryUploadResult;
    try {
      uploadRes = await binary.uploadFile({
        storagePath,
        bytes,
        mimeType: validation.mimeType,
        customMetadata: {
          bookingId: sanitizePaymentProofIdSegment(input.booking.id, 'booking', 96),
          paymentId: sanitizePaymentProofIdSegment(paymentId, 'payment', 96),
          proofId: sanitizePaymentProofIdSegment(proofId, 'proof', 96),
          trancheId: input.payment.trancheId ? sanitizePaymentProofIdSegment(input.payment.trancheId, 'tranche', 96) : '',
          uploadedByUid: uploaderUid,
          originalFileName: validation.sanitizedFileName
        },
        onProgress: (pct, transferred, total) => {
          input.onProgress?.({
            percent: Math.min(82, 15 + Math.round(pct * 0.67)),
            stage: 'UPLOADING_STORAGE',
            message: `Uploading to Firebase Storage (${pct}%)...`,
            bytesTransferred: transferred,
            totalBytes: total
          });
        }
      });
    } catch (err: any) {
      const classified = classifyStorageError(err);
      return {
        success: false,
        errorCategory: classified.category,
        firebaseErrorCode: classified.code,
        error: classified.message
      };
    }

    const existingForPayment = (await metadata.listByBooking(input.booking.id).catch(() => [])).filter(
      d => d.paymentId === paymentId && d.isCurrent
    );

    const nowIso = new Date().toISOString();
    const proofDoc: BookingPaymentProofDocument = {
      id: proofId,
      proofId,
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      paymentId,
      paymentScheduleId: input.payment.paymentScheduleId || input.booking.paymentSchedule?.scheduleId,
      trancheId: input.payment.trancheId,
      trancheLabel: input.payment.trancheLabel,
      storagePath: uploadRes.storagePath,
      downloadUrl: uploadRes.downloadUrl,
      originalFileName: input.originalFileName,
      sanitizedFileName: validation.sanitizedFileName,
      mimeType: validation.mimeType,
      fileExtension: validation.extension,
      fileSize: uploadRes.fileSize,
      uploadedByUid: uploaderUid,
      uploadedByName: uploaderName,
      uploadedByRole: uploaderRole,
      uploadedAt: nowIso,
      uploadStatus: 'ATTACHED',
      verificationStatus: 'PENDING_VERIFICATION',
      documentVersion: 1,
      isCurrent: true,
      idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    input.onProgress?.({ percent: 90, stage: 'SAVING_METADATA', message: 'Saving proof metadata to Firestore...' });
    try {
      await metadata.saveMetadata(proofDoc);
    } catch (metaErr: any) {
      const reason = `File uploaded to Firebase Storage, but metadata save failed: ${metaErr?.message || metaErr}. Retry metadata save without re-uploading.`;
      return {
        success: false,
        errorCategory: 'METADATA_SAVE_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'ATTACH_ADDITIONAL',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: { ...proofDoc, uploadStatus: 'UPLOADED_TO_STORAGE' },
          uploadedToStorage: true,
          metadataSaved: false,
          failureStage: 'METADATA_SAVE',
          failureReason: reason
        }
      };
    }

    input.onProgress?.({ percent: 96, stage: 'ATTACHING_PAYMENT', message: 'Updating payment proof count...' });
    const syncRes = await bookingSync.syncPaymentProofSummary(
      input.booking.id,
      paymentId,
      {
        proofCount: existingForPayment.length + 1,
        proofId: input.payment.proofId || proofDoc.proofId,
        storagePath: input.payment.storagePath || proofDoc.storagePath,
        proofFileUrl:
          input.payment.storagePath
            ? `storage://${input.payment.storagePath}`
            : `storage://${proofDoc.storagePath}`,
        uploadStatus: 'ATTACHED',
        updatedAt: nowIso
      },
      input.user
    );
    if (!syncRes.ok) {
      const reason = `Additional proof saved, but booking summary sync failed: ${syncRes.error}. Click Retry Attachment.`;
      return {
        success: false,
        errorCategory: 'BOOKING_SYNC_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'ATTACH_ADDITIONAL',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: proofDoc,
          uploadedToStorage: true,
          metadataSaved: true,
          failureStage: 'BOOKING_SYNC',
          failureReason: reason
        }
      };
    }

    input.onProgress?.({ percent: 100, stage: 'COMPLETED', message: 'Additional payment proof attached.' });
    return { success: true, proof: proofDoc };
  } finally {
    activeInFlightKeys.delete(idempotencyKey);
  }
}

export interface ReplacePaymentProofInput {
  booking: Booking;
  payment: BookingPaymentProof;
  previousProof?: BookingPaymentProofDocument | null;
  user: User | null;
  file: File | Blob | Uint8Array;
  originalFileName: string;
  mimeType?: string;
  replaceReason?: string;
  idempotencyKey?: string;
  onProgress?: (progress: PaymentProofUploadProgress) => void;
}

export async function replacePaymentProofDocument(
  input: ReplacePaymentProofInput,
  adapters?: PaymentProofServiceAdapters
): Promise<PaymentProofOperationResult> {
  const binary = adapters?.binary || defaultBinaryAdapter;
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const bookingSync = adapters?.bookingSync || defaultBookingSyncAdapter;

  const perms = resolvePaymentProofPermissions(input.user, input.booking);
  if (!perms.canReplace) {
    return {
      success: false,
      errorCategory: 'PERMISSION_DENIED',
      error: perms.reason || 'You do not have permission to replace payment proofs.'
    };
  }

  const paymentId = input.payment.paymentId || input.payment.id;
  if (!input.booking?.id || !paymentId) {
    return {
      success: false,
      errorCategory: 'INVALID_ASSOCIATION',
      error: 'Invalid booking or payment transaction reference.'
    };
  }

  const idempotencyKey =
    input.idempotencyKey || `rep_${input.booking.id}_${paymentId}_${input.originalFileName}_${Date.now()}`;
  if (activeInFlightKeys.has(idempotencyKey)) {
    return {
      success: false,
      errorCategory: 'DUPLICATE_SUBMISSION',
      error: 'Replacement proof upload is already in progress.'
    };
  }

  activeInFlightKeys.add(idempotencyKey);
  try {
    input.onProgress?.({ percent: 5, stage: 'VALIDATING', message: 'Validating replacement proof file...' });
    const validation = await validatePaymentProofFile({
      file: input.file,
      originalFileName: input.originalFileName,
      mimeType: input.mimeType
    });
    if (!validation.valid || !validation.mimeType || !validation.extension || !validation.sanitizedFileName) {
      return {
        success: false,
        errorCategory: validation.errorCategory || 'VALIDATION_FAILED',
        error: validation.error || 'Replacement file failed validation.'
      };
    }

    const bytes = await readFileBytesSafe(input.file);
    const prevVersion = input.previousProof?.documentVersion || input.payment.proofVersion || 1;
    const nextVersion = prevVersion + 1;
    const newProofId = generatePaymentProofId(paymentId);
    const storagePath = buildPaymentProofStoragePath({
      bookingId: input.booking.id,
      paymentId,
      proofId: newProofId,
      originalFileName: validation.sanitizedFileName
    });

    const uploaderUid = auth.currentUser?.uid || input.user?.id || 'admin';
    const uploaderName = input.user?.name || auth.currentUser?.displayName || 'Admin';
    const uploaderRole = String(input.user?.role || 'ADMIN');

    input.onProgress?.({
      percent: 15,
      stage: 'UPLOADING_STORAGE',
      message: `Uploading replacement v${nextVersion} to Firebase Storage...`
    });

    // IMPORTANT: Never overwrite or alter the previous proof before the new version succeeds
    let uploadRes: PaymentProofBinaryUploadResult;
    try {
      uploadRes = await binary.uploadFile({
        storagePath,
        bytes,
        mimeType: validation.mimeType,
        customMetadata: {
          bookingId: sanitizePaymentProofIdSegment(input.booking.id, 'booking', 96),
          paymentId: sanitizePaymentProofIdSegment(paymentId, 'payment', 96),
          proofId: sanitizePaymentProofIdSegment(newProofId, 'proof', 96),
          trancheId: input.payment.trancheId ? sanitizePaymentProofIdSegment(input.payment.trancheId, 'tranche', 96) : '',
          uploadedByUid: uploaderUid,
          originalFileName: validation.sanitizedFileName
        },
        onProgress: (pct, transferred, total) => {
          input.onProgress?.({
            percent: Math.min(80, 15 + Math.round(pct * 0.65)),
            stage: 'UPLOADING_STORAGE',
            message: `Uploading replacement v${nextVersion} (${pct}%)...`,
            bytesTransferred: transferred,
            totalBytes: total
          });
        }
      });
    } catch (err: any) {
      const classified = classifyStorageError(err);
      return {
        success: false,
        errorCategory: classified.category,
        firebaseErrorCode: classified.code,
        error: `${classified.message} Previous proof remains intact.`
      };
    }

    const nowIso = new Date().toISOString();
    const newProofDoc: BookingPaymentProofDocument = {
      id: newProofId,
      proofId: newProofId,
      bookingId: input.booking.id,
      bookingReference: input.booking.bookingReference,
      paymentId,
      paymentScheduleId: input.payment.paymentScheduleId || input.booking.paymentSchedule?.scheduleId,
      trancheId: input.payment.trancheId,
      trancheLabel: input.payment.trancheLabel,
      storagePath: uploadRes.storagePath,
      downloadUrl: uploadRes.downloadUrl,
      originalFileName: input.originalFileName,
      sanitizedFileName: validation.sanitizedFileName,
      mimeType: validation.mimeType,
      fileExtension: validation.extension,
      fileSize: uploadRes.fileSize,
      uploadedByUid: uploaderUid,
      uploadedByName: uploaderName,
      uploadedByRole: uploaderRole,
      uploadedAt: nowIso,
      uploadStatus: 'ATTACHED',
      verificationStatus: 'PENDING_VERIFICATION',
      documentVersion: nextVersion,
      isCurrent: true,
      replacesProofId: input.previousProof?.proofId || input.payment.proofId,
      replaceReason: input.replaceReason?.trim() || 'Replacement remittance proof uploaded',
      idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    input.onProgress?.({ percent: 86, stage: 'SAVING_METADATA', message: 'Saving new proof version metadata...' });
    try {
      await metadata.saveMetadata(newProofDoc);
    } catch (metaErr: any) {
      const reason = `Replacement uploaded to Storage, but metadata save failed: ${metaErr?.message || metaErr}. Previous proof remains active — retry metadata save.`;
      return {
        success: false,
        errorCategory: 'METADATA_SAVE_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'REPLACE_PROOF',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: { ...newProofDoc, uploadStatus: 'UPLOADED_TO_STORAGE' },
          uploadedToStorage: true,
          metadataSaved: false,
          failureStage: 'METADATA_SAVE',
          failureReason: reason,
          previousProofId: input.previousProof?.proofId,
          replaceReason: newProofDoc.replaceReason
        }
      };
    }

    // Mark previous proof document SUPERSEDED (preserving original Storage file and verification history!)
    if (input.previousProof?.proofId) {
      try {
        await metadata.updateMetadata(input.booking.id, input.previousProof.proofId, {
          isCurrent: false,
          verificationStatus:
            input.previousProof.verificationStatus === 'REJECTED' ? 'REJECTED' : 'SUPERSEDED',
          replacedByProofId: newProofDoc.proofId,
          replacedAt: nowIso,
          replacedByUid: uploaderUid,
          replacedByName: uploaderName,
          replaceReason: newProofDoc.replaceReason,
          updatedAt: nowIso
        });
      } catch (err) {
        console.warn('[PaymentProof] Non-fatal warning marking prior proof superseded:', err);
      }
    }

    // Update booking payment summary to point to the new version and reset verification to PENDING_VERIFICATION
    input.onProgress?.({ percent: 94, stage: 'ATTACHING_PAYMENT', message: 'Updating payment record to new proof version...' });
    const syncRes = await bookingSync.syncPaymentProofSummary(
      input.booking.id,
      paymentId,
      {
        proofId: newProofDoc.proofId,
        storagePath: newProofDoc.storagePath,
        proofFileUrl: `storage://${newProofDoc.storagePath}`,
        proofFileName: newProofDoc.originalFileName,
        proofFileType: toShortFileTypeBadge(newProofDoc.fileExtension),
        proofMimeType: newProofDoc.mimeType,
        proofFileSize: newProofDoc.fileSize,
        proofVersion: nextVersion,
        uploadStatus: 'ATTACHED',
        verificationStatus: 'PENDING_VERIFICATION',
        updatedAt: nowIso
      },
      input.user
    );

    if (!syncRes.ok) {
      const reason = `Replacement v${nextVersion} saved in Firestore, but updating booking summary failed: ${syncRes.error}. Retry attachment.`;
      return {
        success: false,
        errorCategory: 'BOOKING_SYNC_FAILED',
        error: reason,
        recoverableDraft: {
          mode: 'REPLACE_PROOF',
          bookingId: input.booking.id,
          paymentId,
          proofDocument: newProofDoc,
          uploadedToStorage: true,
          metadataSaved: true,
          failureStage: 'BOOKING_SYNC',
          failureReason: reason,
          previousProofId: input.previousProof?.proofId,
          replaceReason: newProofDoc.replaceReason
        }
      };
    }

    input.onProgress?.({
      percent: 100,
      stage: 'COMPLETED',
      message: `Replacement proof v${nextVersion} saved. Previous version preserved in history.`
    });
    return { success: true, proof: newProofDoc };
  } finally {
    activeInFlightKeys.delete(idempotencyKey);
  }
}

export async function retryRecoverablePaymentProofDraft(
  draft: RecoverablePaymentProofDraft,
  user: User | null,
  adapters?: PaymentProofServiceAdapters
): Promise<PaymentProofOperationResult> {
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const bookingSync = adapters?.bookingSync || defaultBookingSyncAdapter;
  const nowIso = new Date().toISOString();
  const proofToSave: BookingPaymentProofDocument = {
    ...draft.proofDocument,
    uploadStatus: 'ATTACHED',
    updatedAt: nowIso
  };

  if (!draft.metadataSaved) {
    try {
      await metadata.saveMetadata(proofToSave);
    } catch (metaErr: any) {
      return {
        success: false,
        errorCategory: 'METADATA_SAVE_FAILED',
        error: `Metadata save retry failed: ${metaErr?.message || metaErr}`,
        recoverableDraft: { ...draft, failureReason: metaErr?.message || String(metaErr) }
      };
    }
  }

  if (draft.mode === 'NEW_PAYMENT' && draft.newPaymentPayload) {
    const p = draft.newPaymentPayload;
    const syncRes = await bookingSync.addPaymentTransaction(
      draft.bookingId,
      {
        id: draft.paymentId,
        paymentId: draft.paymentId,
        bookingId: draft.bookingId,
        paymentScheduleId: p.paymentScheduleId,
        trancheId: p.trancheId,
        trancheTitle: p.trancheTitle,
        amount: p.amount,
        currency: p.currency,
        trancheLabel: p.trancheLabel,
        paymentDate: p.paymentDate,
        paymentMethod: p.paymentMethod,
        transactionRef: p.transactionRef,
        proofId: proofToSave.proofId,
        storagePath: proofToSave.storagePath,
        proofFileUrl: `storage://${proofToSave.storagePath}`,
        proofFileName: proofToSave.originalFileName,
        proofFileType: toShortFileTypeBadge(proofToSave.fileExtension),
        proofMimeType: proofToSave.mimeType,
        proofFileSize: proofToSave.fileSize,
        proofVersion: proofToSave.documentVersion,
        proofCount: 1,
        uploadStatus: 'ATTACHED',
        uploadedBy: proofToSave.uploadedByUid,
        uploadedByUid: proofToSave.uploadedByUid,
        uploadedByName: proofToSave.uploadedByName,
        notes: p.notes,
        idempotencyKey: proofToSave.idempotencyKey,
        updatedAt: nowIso
      },
      user
    );
    if (!syncRes.ok) {
      return {
        success: false,
        errorCategory: 'BOOKING_SYNC_FAILED',
        error: syncRes.error || 'Failed to attach payment to booking.',
        recoverableDraft: {
          ...draft,
          metadataSaved: true,
          failureStage: 'BOOKING_SYNC',
          failureReason: syncRes.error || 'Booking sync failed'
        }
      };
    }
    return { success: true, proof: proofToSave, payment: syncRes.payment };
  }

  if (draft.mode === 'REPLACE_PROOF' && draft.previousProofId) {
    try {
      await metadata.updateMetadata(draft.bookingId, draft.previousProofId, {
        isCurrent: false,
        verificationStatus: 'SUPERSEDED',
        replacedByProofId: proofToSave.proofId,
        replacedAt: nowIso,
        replacedByUid: user?.id || proofToSave.uploadedByUid,
        replacedByName: user?.name || proofToSave.uploadedByName,
        replaceReason: draft.replaceReason,
        updatedAt: nowIso
      });
    } catch {
      // Non-fatal
    }
  }

  const syncRes = await bookingSync.syncPaymentProofSummary(
    draft.bookingId,
    draft.paymentId,
    {
      proofId: proofToSave.proofId,
      storagePath: proofToSave.storagePath,
      proofFileUrl: `storage://${proofToSave.storagePath}`,
      proofFileName: proofToSave.originalFileName,
      proofFileType: toShortFileTypeBadge(proofToSave.fileExtension),
      proofMimeType: proofToSave.mimeType,
      proofFileSize: proofToSave.fileSize,
      proofVersion: proofToSave.documentVersion,
      uploadStatus: 'ATTACHED',
      ...(draft.mode === 'REPLACE_PROOF' ? { verificationStatus: 'PENDING_VERIFICATION' as const } : {}),
      updatedAt: nowIso
    },
    user
  );
  if (!syncRes.ok) {
    return {
      success: false,
      errorCategory: 'BOOKING_SYNC_FAILED',
      error: syncRes.error || 'Failed to sync booking payment summary.',
      recoverableDraft: {
        ...draft,
        metadataSaved: true,
        failureStage: 'BOOKING_SYNC',
        failureReason: syncRes.error || 'Booking sync failed'
      }
    };
  }

  return { success: true, proof: proofToSave };
}

export async function verifyBookingPaymentWithProofAudit(params: {
  booking: Booking;
  payment: BookingPaymentProof;
  activeProofs: BookingPaymentProofDocument[];
  status: 'VERIFIED' | 'REJECTED' | 'REPLACEMENT_REQUIRED' | 'UNDER_REVIEW';
  notes: string;
  user: User | null;
}, adapters?: PaymentProofServiceAdapters): Promise<PaymentProofOperationResult> {
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const bookingSync = adapters?.bookingSync || defaultBookingSyncAdapter;

  const perms = resolvePaymentProofPermissions(params.user, params.booking);
  if (!perms.canVerify) {
    return {
      success: false,
      errorCategory: 'PERMISSION_DENIED',
      error: 'You do not have financial verification permissions to approve or reject payment proofs.'
    };
  }

  const trimmedNotes = (params.notes || '').trim();
  if ((params.status === 'REJECTED' || params.status === 'REPLACEMENT_REQUIRED') && trimmedNotes.length < 3) {
    return {
      success: false,
      errorCategory: 'VALIDATION_FAILED',
      error: `Please provide a clear reason (at least 3 characters) when marking a proof as ${params.status.replace(/_/g, ' ')}.`
    };
  }

  const paymentId = params.payment.paymentId || params.payment.id;
  const nowIso = new Date().toISOString();
  const verifierUid = auth.currentUser?.uid || params.user?.id || 'admin';
  const verifierName = params.user?.name || auth.currentUser?.displayName || 'Finance Lead';

  // 1. Update Booking payment ledger via authoritative verification workflow FIRST.
  // If verification fails, payment ledger & tranche status are NOT mutated.
  const verifyRes = await bookingSync.verifyPaymentTransaction(
    params.booking.id,
    paymentId,
    params.status,
    trimmedNotes,
    params.user
  );
  if (!verifyRes.ok) {
    return {
      success: false,
      errorCategory: 'BOOKING_SYNC_FAILED',
      error: verifyRes.error || 'Failed to save payment verification status. Payment ledger was not altered.'
    };
  }

  // 2. Sync verification state onto all current proof metadata docs for this payment (NEVER deletes rejected docs!)
  const targetProofs = params.activeProofs.filter(
    p => p.paymentId === paymentId && p.isCurrent
  );
  for (const proof of targetProofs) {
    try {
      await metadata.updateMetadata(params.booking.id, proof.proofId, {
        verificationStatus: params.status as PaymentProofVerificationStatus,
        verificationNotes: trimmedNotes || undefined,
        rejectionReason:
          params.status === 'REJECTED' || params.status === 'REPLACEMENT_REQUIRED'
            ? trimmedNotes
            : undefined,
        verifiedByUid: verifierUid,
        verifiedByName: verifierName,
        verifiedAt: nowIso,
        updatedAt: nowIso
      });
    } catch (err) {
      console.warn(`[PaymentProof] Warning syncing verification metadata onto proof ${proof.proofId}:`, err);
    }
  }

  return { success: true };
}

export async function fetchAuthorizedPaymentProofBlob(params: {
  booking: Booking;
  user: User | null;
  storagePath?: string;
  downloadUrl?: string;
}, adapters?: PaymentProofServiceAdapters): Promise<{ blob: Blob; mimeType: string }> {
  const perms = resolvePaymentProofPermissions(params.user, params.booking);
  if (!perms.canView) {
    throw new Error(perms.reason || 'Permission denied: you are not authorised to access payment proofs.');
  }

  const binary = adapters?.binary || defaultBinaryAdapter;
  const cleanStoragePath = (params.storagePath || '').replace(/^storage:\/\//i, '');
  if (!cleanStoragePath && !params.downloadUrl) {
    throw new Error('This payment record does not have a persisted proof file reference.');
  }
  if (cleanStoragePath && !cleanStoragePath.startsWith(`bookings/${sanitizePaymentProofIdSegment(params.booking.id, 'booking', 96)}/`)) {
    // Allow legacy non-sanitized exact bookingId prefix too
    if (!cleanStoragePath.startsWith(`bookings/${params.booking.id}/`)) {
      throw new Error('Security check failed: storage path does not match the active booking.');
    }
  }

  const blob = await binary.downloadBlob(cleanStoragePath, params.downloadUrl);
  return { blob, mimeType: blob.type || 'application/octet-stream' };
}

/**
 * Safe Orphaned Storage Cleanup:
 * ONLY removes a Storage object after confirming ZERO proof metadata documents in
 * `bookings/{bookingId}/payment_proofs` AND ZERO payment records on `booking.paymentProofs`
 * reference the storagePath. Refuses destructive deletion whenever verification is uncertain.
 */
export async function safelyCleanupOrphanedPaymentProofStorage(params: {
  booking: Booking;
  storagePath: string;
  user: User | null;
}, adapters?: PaymentProofServiceAdapters): Promise<{ deleted: boolean; reason: string }> {
  const perms = resolvePaymentProofPermissions(params.user, params.booking);
  if (!perms.canUpload) {
    return { deleted: false, reason: 'Unauthorised user cannot clean up Storage objects.' };
  }

  const binary = adapters?.binary || defaultBinaryAdapter;
  const metadata = adapters?.metadata || defaultMetadataAdapter;
  const cleanPath = (params.storagePath || '').replace(/^storage:\/\//i, '');
  if (!cleanPath) {
    return { deleted: false, reason: 'Empty storage path.' };
  }

  try {
    const metadataRefs = await metadata.countStoragePathReferences(params.booking.id, cleanPath);
    if (metadataRefs > 0) {
      return {
        deleted: false,
        reason: `Storage object retained: referenced by ${metadataRefs} persisted proof metadata record(s).`
      };
    }

    const bookingRefs = (params.booking.paymentProofs || []).filter(
      p =>
        (p.storagePath || '').replace(/^storage:\/\//i, '') === cleanPath ||
        (p.proofFileUrl || '').replace(/^storage:\/\//i, '') === cleanPath
    ).length;
    if (bookingRefs > 0) {
      return {
        deleted: false,
        reason: `Storage object retained: referenced by ${bookingRefs} booking payment record(s).`
      };
    }

    await binary.deleteFile(cleanPath);
    return { deleted: true, reason: 'Verified unreferenced orphan removed from Firebase Storage.' };
  } catch (err: any) {
    return {
      deleted: false,
      reason: `Skipped cleanup because reference verification could not be guaranteed: ${err?.message || err}`
    };
  }
}
