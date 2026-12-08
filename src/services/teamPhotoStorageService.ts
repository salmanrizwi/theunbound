/**
 * ============================================================================
 * THEUNBOUND — TEAM PHOTOGRAPH STORAGE & CLIENT-SIDE OPTIMIZATION SERVICE
 * ============================================================================
 * Handles strict file validation (MIME + extension + binary magic bytes +
 * browser decode integrity), canvas resizing & compression (display + thumbnail
 * variants preserving natural aspect ratio), authenticated Firebase Storage
 * resumable uploads with live progress under:
 *   `websiteContent/aboutUs/meetOurTeam/{teamMemberId}/`
 * and shared-asset reference checking before deletion.
 *
 * Strictly enforces Firebase Storage as the sole persistence target — never
 * falls back to Base64 data URLs or temporary browser blob URLs.
 */

import { collection, getDocs, query, where, limit } from 'firebase/firestore';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  FIREBASE_STORAGE_BUCKET,
  getFirebaseStorageAsync,
  getFirebaseStorageConfigStatus,
  probeFirebaseStorageBucketAsync
} from './firebase';
import { TeamMemberRecord } from '../types/teamGallery';

export const ALLOWED_TEAM_PHOTO_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif'
] as const;

export const ALLOWED_TEAM_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif'] as const;

export const MAX_TEAM_PHOTO_RAW_BYTES = 10 * 1024 * 1024; // 10 MB raw upload ceiling
export const DISPLAY_MAX_DIMENSION = 1200; // px longest side
export const THUMBNAIL_MAX_DIMENSION = 480; // px longest side
export const TEAM_PHOTO_UPLOAD_STALL_TIMEOUT_MS = 45_000;
export const TEAM_PHOTO_STORAGE_PREFIX = 'websiteContent/aboutUs/meetOurTeam/';
export const TEAM_PHOTO_STORAGE_RULES_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/storage/${FIREBASE_STORAGE_BUCKET}/rules`;
export const TEAM_PHOTO_STORAGE_RULES_SNIPPET = `    match /websiteContent/aboutUs/meetOurTeam/{teamMemberId}/{fileName} {
      allow read: if isValidPathId(teamMemberId)
        && fileName is string
        && fileName.size() > 0
        && fileName.size() <= 160
        && fileName.lower().matches('^[a-z0-9._-]+\\\\.(jpg|jpeg|png|webp|avif)$');

      allow create, update: if isAuthenticated()
        && !isExplicitExternalRole()
        && !isAccountSuspendedOrRevoked()
        && (
          isBootstrapSuperAdminEmail()
          || ('role' in request.auth.token && request.auth.token.role in ['SUPER_ADMIN', 'ADMIN', 'TEAM_MEMBER', 'DMC_STAFF', 'OPERATIONS', 'MANAGEMENT'])
          || ('isInternalStaff' in request.auth.token && request.auth.token.isInternalStaff == true)
          || (
            'email' in request.auth.token
            && request.auth.token.email is string
            && request.auth.token.email.lower().matches('^[^@]+@theunbound\\\\.(in|com)$')
          )
        )
        && isValidPathId(teamMemberId)
        && fileName is string
        && fileName.size() > 0
        && fileName.size() <= 160
        && fileName.lower().matches('^[a-z0-9._-]+\\\\.(jpg|jpeg|png|webp|avif)$')
        && request.resource != null
        && request.resource.size > 0
        && request.resource.size <= 10 * 1024 * 1024
        && request.resource.contentType in ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif']
        && request.resource.metadata != null
        && 'teamMemberId' in request.resource.metadata
        && request.resource.metadata.teamMemberId == teamMemberId
        && 'uploadedByUid' in request.resource.metadata
        && request.resource.metadata.uploadedByUid == request.auth.uid;

      allow delete: if isAuthenticated()
        && !isExplicitExternalRole()
        && !isAccountSuspendedOrRevoked()
        && (
          isBootstrapSuperAdminEmail()
          || ('role' in request.auth.token && request.auth.token.role in ['SUPER_ADMIN', 'ADMIN', 'TEAM_MEMBER', 'DMC_STAFF', 'OPERATIONS', 'MANAGEMENT'])
          || ('isInternalStaff' in request.auth.token && request.auth.token.isInternalStaff == true)
          || (
            'email' in request.auth.token
            && request.auth.token.email is string
            && request.auth.token.email.lower().matches('^[^@]+@theunbound\\\\.(in|com)$')
          )
        )
        && isValidPathId(teamMemberId)
        && fileName is string
        && fileName.size() > 0
        && fileName.size() <= 160
        && fileName.lower().matches('^[a-z0-9._-]+\\\\.(jpg|jpeg|png|webp|avif)$');
    }`;

export interface TeamPhotoValidationResult {
  valid: boolean;
  error?: string;
  detectedExtension?: string;
}

export type TeamPhotoUploadStage =
  | 'validating'
  | 'optimizing'
  | 'uploading'
  | 'finalizing'
  | 'complete';

export interface TeamPhotoUploadProgress {
  percent: number;
  stage: TeamPhotoUploadStage;
  bytesTransferred: number;
  totalBytes: number;
  message: string;
}

export interface OptimizedTeamPhotoResult {
  displayBlob: Blob;
  thumbnailBlob: Blob;
  width: number;
  height: number;
  outputMimeType: string;
  extension: string;
  originalBytes: number;
  optimizedBytes: number;
  thumbnailBytes: number;
}

export interface UploadedTeamPhotoResult {
  imageStoragePath: string;
  imageUrl: string;
  thumbnailStoragePath: string;
  thumbnailUrl: string;
  imageWidth: number;
  imageHeight: number;
  originalBytes: number;
  optimizedBytes: number;
  thumbnailBytes: number;
  storageProvider: 'firebase_storage';
  uploadedFileName: string;
  bucket: string;
}

export interface TeamPhotoStorageUploadParams {
  storagePath: string;
  blob: Blob;
  contentType: string;
  customMetadata: Record<string, string>;
  onBytesProgress?: (bytesTransferred: number, totalBytes: number) => void;
  signal?: AbortSignal;
}

export interface TeamPhotoStorageAdapter {
  uploadBlob: (params: TeamPhotoStorageUploadParams) => Promise<{
    storagePath: string;
    downloadUrl: string;
  }>;
  deletePath?: (storagePath: string) => Promise<void>;
}

export interface UploadTeamPhotoOptions {
  onProgress?: (progress: TeamPhotoUploadProgress) => void;
  signal?: AbortSignal;
  /** Optional adapter override used in automated integration tests. */
  storageAdapter?: TeamPhotoStorageAdapter;
  /** Optional optimizer override used in Node-based tests without browser canvas. */
  optimizer?: (file: File) => Promise<OptimizedTeamPhotoResult>;
}

function normalizeMimeType(mime: string | undefined | null): string {
  const clean = (mime || '').trim().toLowerCase().split(';')[0].trim();
  if (clean === 'image/jpg' || clean === 'image/pjpeg') return 'image/jpeg';
  return clean;
}

function extractFileExtension(fileName: string | undefined | null): string {
  const clean = (fileName || '').trim().toLowerCase();
  const match = clean.match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

function sanitizeOriginalFilename(name: string | undefined | null): string {
  return (name || 'profile_photo')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 100);
}

/**
 * Synchronous validation of file presence, extension, MIME type, and 10 MB size ceiling.
 * Rejects BOTH unsupported extensions AND mismatched/unsupported MIME types.
 */
export function validateTeamPhotoFile(file: File | null | undefined): TeamPhotoValidationResult {
  if (!file) {
    return { valid: false, error: 'Please select a photograph to upload.' };
  }

  const ext = extractFileExtension(file.name);
  const normalizedMime = normalizeMimeType(file.type);
  const hasAllowedExtension = (ALLOWED_TEAM_PHOTO_EXTENSIONS as readonly string[]).includes(ext);
  const hasAllowedMime = (ALLOWED_TEAM_PHOTO_MIME_TYPES as readonly string[]).includes(normalizedMime);

  if (!hasAllowedExtension) {
    return {
      valid: false,
      error: `Unsupported file extension${ext ? ` (.${ext})` : ''}. Please upload a JPG, PNG, WebP, or AVIF photograph.`
    };
  }

  // If the browser/OS supplied a MIME type, it MUST be one of the permitted image MIME types.
  if (normalizedMime && !hasAllowedMime) {
    return {
      valid: false,
      error: `Invalid file type (${normalizedMime}). Please select an authentic JPG, PNG, WebP, or AVIF image.`
    };
  }

  if (file.size <= 0) {
    return { valid: false, error: 'The selected image file is empty (0 bytes).' };
  }

  if (file.size > MAX_TEAM_PHOTO_RAW_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      valid: false,
      error: `Image file is too large (${sizeMb} MB). Maximum allowed size is 10 MB.`
    };
  }

  return { valid: true, detectedExtension: ext };
}

/**
 * Inspects binary magic bytes to catch corrupted, truncated, or disguised non-image files
 * before attempting browser decode or Firebase Storage upload.
 */
export async function inspectTeamPhotoMagicBytes(
  file: Blob
): Promise<{ valid: boolean; detectedFormat?: 'jpeg' | 'png' | 'webp' | 'avif'; error?: string }> {
  try {
    const headerSlice = file.slice(0, 32);
    const buffer =
      typeof headerSlice.arrayBuffer === 'function'
        ? await headerSlice.arrayBuffer()
        : await new Response(headerSlice).arrayBuffer();
    const bytes = new Uint8Array(buffer);

    if (bytes.length < 12) {
      return {
        valid: false,
        error: 'The selected image file appears to be corrupted or truncated. Please choose a valid JPG, PNG, WebP, or AVIF image.'
      };
    }

    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { valid: true, detectedFormat: 'jpeg' };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return { valid: true, detectedFormat: 'png' };
    }

    // WebP: RIFF....WEBP
    if (
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50 // P
    ) {
      return { valid: true, detectedFormat: 'webp' };
    }

    // AVIF (ISO BMFF): bytes 4..7 == 'ftyp' and brand contains avif / avis / mif1 / msf1
    if (
      bytes[4] === 0x66 && // f
      bytes[5] === 0x74 && // t
      bytes[6] === 0x79 && // y
      bytes[7] === 0x70 // p
    ) {
      const brandWindow = String.fromCharCode(...Array.from(bytes.slice(8, Math.min(bytes.length, 32))));
      if (/avif|avis|mif1|msf1/i.test(brandWindow)) {
        return { valid: true, detectedFormat: 'avif' };
      }
    }

    return {
      valid: false,
      error: 'The selected file is corrupted or not a valid JPG, PNG, WebP, or AVIF image. Please choose another photograph.'
    };
  } catch {
    return {
      valid: false,
      error: 'Unable to read the selected image file. Please try selecting the photograph again.'
    };
  }
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (!img.naturalWidth || !img.naturalHeight) {
        reject(new Error('Image has invalid dimensions and appears corrupted.'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode image file. The file may be corrupted or damaged.'));
    };
    img.src = objectUrl;
  });
}

function renderResizedBlob(
  img: HTMLImageElement,
  maxDimension: number,
  preferredMime: string,
  quality: number
): Promise<{ blob: Blob; width: number; height: number; mime: string }> {
  return new Promise((resolve, reject) => {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      reject(new Error('Image has invalid dimensions.'));
      return;
    }

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('Browser image canvas is unavailable.'));
      return;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    canvas.toBlob(
      (blob) => {
        if (blob && blob.size > 0) {
          resolve({ blob, width: targetW, height: targetH, mime: blob.type || preferredMime });
          return;
        }
        // Fallback to JPEG if browser cannot encode WebP
        canvas.toBlob(
          (jpegBlob) => {
            if (!jpegBlob || jpegBlob.size <= 0) {
              reject(new Error('Failed to optimize photograph.'));
              return;
            }
            resolve({ blob: jpegBlob, width: targetW, height: targetH, mime: 'image/jpeg' });
          },
          'image/jpeg',
          quality
        );
      },
      preferredMime,
      quality
    );
  });
}

/**
 * Validates binary integrity, decodes, resizes and compresses a team photograph in-browser
 * while preserving natural aspect ratio.
 * Produces both a web-optimized display version (<= 1200px) and a fast thumbnail (<= 480px).
 */
export async function optimizeTeamPhotoForWeb(file: File): Promise<OptimizedTeamPhotoResult> {
  const validation = validateTeamPhotoFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid image file.');
  }

  const magicCheck = await inspectTeamPhotoMagicBytes(file);
  if (!magicCheck.valid) {
    throw new Error(magicCheck.error || 'Corrupted or unsupported image file.');
  }

  let img: HTMLImageElement | null = null;
  try {
    img = await loadImageElement(file);
  } catch (decodeErr: any) {
    // Only allow raw passthrough for genuine valid-header AVIF on browsers without native AVIF decode
    // (corrupted JPEGs, PNGs, WebPs, or fake AVIFs fail magic-byte or decode checks immediately).
    if (magicCheck.detectedFormat === 'avif' && file.size <= MAX_TEAM_PHOTO_RAW_BYTES) {
      return {
        displayBlob: file,
        thumbnailBlob: file,
        width: 800,
        height: 1000,
        outputMimeType: 'image/avif',
        extension: 'avif',
        originalBytes: file.size,
        optimizedBytes: file.size,
        thumbnailBytes: file.size
      };
    }
    throw new Error(
      decodeErr?.message ||
        'The selected image file is corrupted or cannot be decoded. Please upload a valid JPG, PNG, WebP, or AVIF photograph.'
    );
  }

  const preferredMime = 'image/webp';
  const displayVariant = await renderResizedBlob(img, DISPLAY_MAX_DIMENSION, preferredMime, 0.86);
  const thumbVariant = await renderResizedBlob(img, THUMBNAIL_MAX_DIMENSION, preferredMime, 0.8);

  const rawOutputMime = normalizeMimeType(displayVariant.mime || 'image/jpeg');
  const outputMimeType = (ALLOWED_TEAM_PHOTO_MIME_TYPES as readonly string[]).includes(rawOutputMime)
    ? rawOutputMime
    : 'image/jpeg';
  const extension = outputMimeType.includes('webp')
    ? 'webp'
    : outputMimeType.includes('png')
      ? 'png'
      : outputMimeType.includes('avif')
        ? 'avif'
        : 'jpg';

  return {
    displayBlob: displayVariant.blob,
    thumbnailBlob: thumbVariant.blob,
    width: displayVariant.width,
    height: displayVariant.height,
    outputMimeType,
    extension,
    originalBytes: file.size,
    optimizedBytes: displayVariant.blob.size,
    thumbnailBytes: thumbVariant.blob.size
  };
}

export interface TeamPhotoUnauthorizedDiagnostic {
  storagePath?: string;
  contentType?: string;
  authEmail?: string | null;
  authUid?: string | null;
  isAnonymous?: boolean;
  emailVerified?: boolean;
  claimRole?: string | null;
  rulesProbeStatus?: 'RULES_PUBLISHED' | 'RULES_NOT_PUBLISHED' | 'UNKNOWN';
  rulesProbeHttpStatus?: number | null;
}

/**
 * Probes an unauthenticated GET against a non-existent object under
 * `websiteContent/aboutUs/meetOurTeam/_rule_check/probe.jpg`.
 * - HTTP 404 => `allow read` evaluated TRUE, proving the team-photo rule IS published on the live bucket.
 * - HTTP 403 => `allow read` evaluated FALSE, proving `storage.rules` has NOT been published to Firebase Console yet.
 */
async function probeTeamPhotoRulesPublishedAsync(): Promise<{
  status: 'RULES_PUBLISHED' | 'RULES_NOT_PUBLISHED' | 'UNKNOWN';
  httpStatus: number | null;
}> {
  if (typeof fetch === 'undefined' || !FIREBASE_STORAGE_BUCKET) {
    return { status: 'UNKNOWN', httpStatus: null };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(
      FIREBASE_STORAGE_BUCKET
    )}/o/websiteContent%2FaboutUs%2FmeetOurTeam%2F_rule_check%2Fprobe.jpg`;
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      signal: controller?.signal
    });
    if (res.status === 404 || res.status === 200) {
      return { status: 'RULES_PUBLISHED', httpStatus: res.status };
    }
    if (res.status === 403) {
      return { status: 'RULES_NOT_PUBLISHED', httpStatus: 403 };
    }
    return { status: 'UNKNOWN', httpStatus: res.status };
  } catch {
    return { status: 'UNKNOWN', httpStatus: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Classifies Firebase Storage and network errors into clear, actionable Admin messages.
 */
export function formatTeamPhotoStorageError(
  err: any,
  diagnostic?: TeamPhotoUnauthorizedDiagnostic
): string {
  const code = String(err?.code || '').toLowerCase();
  const rawMessage = String(err?.message || '').trim();

  if (code === 'storage/unauthorized' || rawMessage.toLowerCase().includes('storage/unauthorized')) {
    if (diagnostic?.rulesProbeStatus === 'RULES_NOT_PUBLISHED') {
      return `Firebase Storage rules for "websiteContent/aboutUs/meetOurTeam" are NOT yet published on bucket "${FIREBASE_STORAGE_BUCKET}" (live rules check returned HTTP 403). Open Firebase Console → Storage → Rules for project "${FIREBASE_PROJECT_ID}", replace the rules with storage.rules, and click "Publish" (wait ~15 seconds), then click Retry Upload.`;
    }
    if (diagnostic?.isAnonymous) {
      return `Permission denied: your browser is currently signed into Firebase Auth as an anonymous session (UID: ${diagnostic.authUid || 'unknown'}) instead of an authorised Admin email. Sign out of the Admin CMS, sign back in with business@theunbound.in (or your @theunbound.in Admin account), and click Retry Upload.`;
    }
    if (diagnostic?.rulesProbeStatus === 'RULES_PUBLISHED') {
      const acct = diagnostic.authEmail || '(no email on token)';
      const claimInfo = diagnostic.claimRole ? ` | claim role: ${diagnostic.claimRole}` : '';
      return `Permission denied by Firebase Storage write rule for signed-in account "${acct}"${claimInfo} (path: ${diagnostic.storagePath || 'unknown'}, type: ${diagnostic.contentType || 'unknown'}). Sign in with an authorised @theunbound.in / @theunbound.com Admin account and click Retry Upload.`;
    }
    return `Permission denied while uploading to Firebase Storage (${FIREBASE_STORAGE_BUCKET}). Verify you are signed in with an authorised Admin account and that storage.rules allow websiteContent/aboutUs/meetOurTeam uploads.`;
  }
  if (code === 'storage/unauthenticated' || rawMessage.toLowerCase().includes('unauthenticated')) {
    return 'Your Admin session is not authenticated with Firebase Storage. Please sign out and sign back in, then retry the upload.';
  }
  if (code === 'storage/bucket-not-found') {
    return `Firebase Storage bucket "${FIREBASE_STORAGE_BUCKET}" was not found on project "${FIREBASE_PROJECT_ID}". Verify Firebase Storage is enabled in Firebase Console.`;
  }
  if (code === 'storage/quota-exceeded') {
    return 'Firebase Storage quota has been exceeded. Please free storage space or upgrade the Firebase plan before uploading.';
  }
  if (code === 'storage/canceled') {
    return 'Photograph upload was cancelled. Select a photograph or click Retry Upload to try again.';
  }
  if (
    code === 'storage/retry-limit-exceeded' ||
    code === 'storage/unknown' ||
    /network|offline|timeout|timed out|failed to fetch/i.test(rawMessage)
  ) {
    return 'Network error interrupted the photograph upload to Firebase Storage. Check your internet connection and click Retry Upload.';
  }

  return rawMessage || 'Photograph upload to Firebase Storage failed. Please click Retry Upload to try again.';
}

async function createDefaultFirebaseStorageAdapter(): Promise<TeamPhotoStorageAdapter> {
  // 1. Verify active Firebase Authentication before contacting Storage
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.uid) {
    throw new Error(
      'Your Admin session is not authenticated with Firebase. Please refresh or sign in again before uploading a photograph.'
    );
  }

  if (currentUser.isAnonymous) {
    throw new Error(
      `Your browser is signed into an anonymous Firebase session (UID: ${currentUser.uid}) rather than an authorised Admin account. Please sign out and sign back in with business@theunbound.in (or your @theunbound.in Admin account) before uploading.`
    );
  }

  // Refresh auth token if stale and read claims for clear diagnostics if Storage rejects
  let claimRole: string | null = null;
  try {
    await currentUser.getIdToken(false);
    const tokenRes = await currentUser.getIdTokenResult();
    if (typeof tokenRes?.claims?.role === 'string') {
      claimRole = tokenRes.claims.role;
    }
  } catch {
    try {
      await currentUser.getIdToken(true);
    } catch {
      throw new Error(
        'Your Firebase Admin sign-in token expired. Please sign out and sign back in, then retry the upload.'
      );
    }
  }

  // 2. Pre-flight bucket reachability check (fails fast on 404 / misconfiguration)
  const bucketProbe = await probeFirebaseStorageBucketAsync();
  if (bucketProbe.status === 'BUCKET_NOT_FOUND' || bucketProbe.status === 'MISCONFIGURED') {
    throw new Error(bucketProbe.detail);
  }

  // 3. Lazily initialize the Firebase Storage SDK singleton
  const [storageInstance, storageSdk] = await Promise.all([
    getFirebaseStorageAsync(),
    import('firebase/storage')
  ]);

  if (!storageInstance) {
    const cfgStatus = getFirebaseStorageConfigStatus();
    throw new Error(
      `Firebase Storage could not be initialized for bucket "${cfgStatus.storageBucket || 'unconfigured'}": ${cfgStatus.lastInitError || 'Check firebase-applet-config.json.'}`
    );
  }

  const { ref, uploadBytesResumable, getDownloadURL, deleteObject } = storageSdk;

  const buildDetailedError = async (
    err: any,
    storagePath: string,
    contentType: string
  ): Promise<Error> => {
    const code = String(err?.code || '').toLowerCase();
    const rawMsg = String(err?.message || '').toLowerCase();
    if (code === 'storage/unauthorized' || rawMsg.includes('storage/unauthorized')) {
      const rulesProbe = await probeTeamPhotoRulesPublishedAsync();
      const diag: TeamPhotoUnauthorizedDiagnostic = {
        storagePath,
        contentType,
        authEmail: currentUser.email,
        authUid: currentUser.uid,
        isAnonymous: currentUser.isAnonymous,
        emailVerified: currentUser.emailVerified,
        claimRole,
        rulesProbeStatus: rulesProbe.status,
        rulesProbeHttpStatus: rulesProbe.httpStatus
      };
      console.warn('[TeamPhotoStorage] storage/unauthorized diagnostic:', diag);
      return new Error(formatTeamPhotoStorageError(err, diag));
    }
    return new Error(formatTeamPhotoStorageError(err));
  };

  return {
    async uploadBlob({ storagePath, blob, contentType, customMetadata, onBytesProgress, signal }) {
      const storageRef = ref(storageInstance, storagePath);
      const totalBytesFallback = blob.size || 1;

      return new Promise<{ storagePath: string; downloadUrl: string }>((resolve, reject) => {
        let settled = false;
        let lastProgressAt = Date.now();

        const uploadTask = uploadBytesResumable(storageRef, blob, {
          contentType,
          cacheControl: 'public, max-age=31536000',
          customMetadata
        });

        const cleanupTimers = () => {
          clearInterval(stallInterval);
          if (signal) {
            signal.removeEventListener('abort', handleAbort);
          }
        };

        const rejectOnce = (err: unknown) => {
          if (settled) return;
          settled = true;
          cleanupTimers();
          reject(err);
        };

        const resolveOnce = (result: { storagePath: string; downloadUrl: string }) => {
          if (settled) return;
          settled = true;
          cleanupTimers();
          resolve(result);
        };

        const handleAbort = () => {
          try {
            uploadTask.cancel();
          } catch {
            // ignore cancel error
          }
          rejectOnce(new Error('Photograph upload was cancelled.'));
        };

        if (signal) {
          if (signal.aborted) {
            handleAbort();
            return;
          }
          signal.addEventListener('abort', handleAbort, { once: true });
        }

        const stallInterval = setInterval(() => {
          if (Date.now() - lastProgressAt > TEAM_PHOTO_UPLOAD_STALL_TIMEOUT_MS) {
            try {
              uploadTask.cancel();
            } catch {
              // ignore
            }
            rejectOnce(
              new Error(
                'Photograph upload timed out due to network interruption. Please check your connection and click Retry Upload.'
              )
            );
          }
        }, 3000);

        uploadTask.on(
          'state_changed',
          (snapshot) => {
            lastProgressAt = Date.now();
            const total = snapshot.totalBytes > 0 ? snapshot.totalBytes : totalBytesFallback;
            onBytesProgress?.(snapshot.bytesTransferred, total);
          },
          (error) => {
            void buildDetailedError(error, storagePath, contentType).then(rejectOnce);
          },
          async () => {
            try {
              const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
              if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl)) {
                rejectOnce(new Error('Firebase Storage did not return a valid download URL.'));
                return;
              }
              resolveOnce({ storagePath, downloadUrl });
            } catch (urlErr: any) {
              const detailedErr = await buildDetailedError(urlErr, storagePath, contentType);
              rejectOnce(detailedErr);
            }
          }
        );
      });
    },
    async deletePath(storagePath: string) {
      try {
        await deleteObject(ref(storageInstance, storagePath));
      } catch (err: any) {
        if (err?.code !== 'storage/object-not-found') {
          console.warn('[TeamPhotoStorage] Cleanup delete note:', storagePath, err?.code || err?.message);
        }
      }
    }
  };
}

/**
 * Validates, optimizes, and uploads a team member's photograph + thumbnail to Firebase Storage.
 * Stores files cleanly under: `websiteContent/aboutUs/meetOurTeam/{teamMemberId}/...`
 *
 * Only resolves AFTER Firebase Storage confirms upload completion AND returns real HTTPS download URLs.
 * Never falls back to Base64 data URLs or browser blob URLs.
 */
export async function uploadTeamMemberPhoto(
  file: File,
  teamMemberId: string,
  options?: UploadTeamPhotoOptions
): Promise<UploadedTeamPhotoResult> {
  const emitProgress = (
    percent: number,
    stage: TeamPhotoUploadStage,
    bytesTransferred: number,
    totalBytes: number,
    message: string
  ) => {
    options?.onProgress?.({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      stage,
      bytesTransferred,
      totalBytes,
      message
    });
  };

  emitProgress(5, 'validating', 0, file?.size || 0, 'Validating photograph format and size...');

  const validation = validateTeamPhotoFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || 'Please select a valid photograph.');
  }

  emitProgress(12, 'optimizing', 0, file.size, 'Preparing optimized portrait & thumbnail...');

  const optimized = options?.optimizer
    ? await options.optimizer(file)
    : await optimizeTeamPhotoForWeb(file);

  const safeId = teamMemberId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `member_${Date.now()}`;
  const timestamp = Date.now();
  const uniqueSuffix = Math.random().toString(36).slice(2, 8);
  const displayPath = `${TEAM_PHOTO_STORAGE_PREFIX}${safeId}/photo_${timestamp}_${uniqueSuffix}.${optimized.extension}`;
  const thumbPath = `${TEAM_PHOTO_STORAGE_PREFIX}${safeId}/thumb_${timestamp}_${uniqueSuffix}.${optimized.extension}`;

  const adapter = options?.storageAdapter || (await createDefaultFirebaseStorageAdapter());
  const uploaderUid = auth.currentUser?.uid || 'test-admin';
  const originalFileName = sanitizeOriginalFilename(file.name);

  const combinedTotalBytes = Math.max(1, optimized.optimizedBytes + optimized.thumbnailBytes);
  let displayTransferred = 0;
  let thumbTransferred = 0;

  const reportCombinedUploadProgress = () => {
    const transferred = displayTransferred + thumbTransferred;
    const ratio = Math.min(1, transferred / combinedTotalBytes);
    // Map byte transfer progress across 20% -> 92%
    const pct = 20 + ratio * 72;
    emitProgress(
      pct,
      'uploading',
      transferred,
      combinedTotalBytes,
      `Uploading to Firebase Storage (${Math.round(pct)}%)...`
    );
  };

  emitProgress(20, 'uploading', 0, combinedTotalBytes, 'Uploading photograph to Firebase Storage...');

  let uploadedDisplay: { storagePath: string; downloadUrl: string } | null = null;
  let uploadedThumb: { storagePath: string; downloadUrl: string } | null = null;

  try {
    uploadedDisplay = await adapter.uploadBlob({
      storagePath: displayPath,
      blob: optimized.displayBlob,
      contentType: optimized.outputMimeType,
      customMetadata: {
        teamMemberId: safeId,
        uploadedByUid: uploaderUid,
        assetKind: 'display',
        originalFileName
      },
      onBytesProgress: (transferred) => {
        displayTransferred = transferred;
        reportCombinedUploadProgress();
      },
      signal: options?.signal
    });

    uploadedThumb = await adapter.uploadBlob({
      storagePath: thumbPath,
      blob: optimized.thumbnailBlob,
      contentType: optimized.outputMimeType,
      customMetadata: {
        teamMemberId: safeId,
        uploadedByUid: uploaderUid,
        assetKind: 'thumbnail',
        originalFileName
      },
      onBytesProgress: (transferred) => {
        thumbTransferred = transferred;
        reportCombinedUploadProgress();
      },
      signal: options?.signal
    });
  } catch (uploadErr: any) {
    // Clean up orphaned display image if thumbnail upload failed
    if (uploadedDisplay?.storagePath && adapter.deletePath) {
      await adapter.deletePath(uploadedDisplay.storagePath).catch(() => {});
    }
    throw new Error(formatTeamPhotoStorageError(uploadErr));
  }

  emitProgress(96, 'finalizing', combinedTotalBytes, combinedTotalBytes, 'Verifying Firebase Storage URL...');

  if (!uploadedDisplay?.downloadUrl || !/^https?:\/\//i.test(uploadedDisplay.downloadUrl)) {
    throw new Error('Firebase Storage upload completed without a valid download URL.');
  }

  emitProgress(100, 'complete', combinedTotalBytes, combinedTotalBytes, 'Photograph uploaded to Firebase Storage.');

  return {
    imageStoragePath: uploadedDisplay.storagePath,
    imageUrl: uploadedDisplay.downloadUrl,
    thumbnailStoragePath: uploadedThumb?.storagePath || uploadedDisplay.storagePath,
    thumbnailUrl: uploadedThumb?.downloadUrl || uploadedDisplay.downloadUrl,
    imageWidth: optimized.width,
    imageHeight: optimized.height,
    originalBytes: optimized.originalBytes,
    optimizedBytes: optimized.optimizedBytes,
    thumbnailBytes: optimized.thumbnailBytes,
    storageProvider: 'firebase_storage',
    uploadedFileName: file.name,
    bucket: FIREBASE_STORAGE_BUCKET
  };
}

/**
 * Pure reference check verifying whether a storage path or URL is still used by
 * any other team member record.
 */
export function isTeamPhotoReferencedByOthers(
  targetPath: string | undefined,
  targetUrl: string | undefined,
  otherMembers: TeamMemberRecord[],
  excludeMemberId?: string
): boolean {
  const normalizedPath = (targetPath || '').trim();
  const normalizedUrl = (targetUrl || '').trim();
  if (!normalizedPath && !normalizedUrl) return false;

  return otherMembers.some((member) => {
    if (excludeMemberId && member.teamMemberId === excludeMemberId) return false;
    const paths = [member.imageStoragePath, member.thumbnailStoragePath].filter(Boolean);
    const urls = [member.imageUrl, member.thumbnailUrl].filter(Boolean);
    if (normalizedPath && paths.includes(normalizedPath)) return true;
    if (normalizedUrl && urls.includes(normalizedUrl)) return true;
    return false;
  });
}

/**
 * Checks whether a storage path is referenced in shared CMS `image_metadata` before deletion.
 */
async function isAssetReferencedInImageMetadata(storagePath: string): Promise<boolean> {
  if (!storagePath || storagePath.startsWith('inline/')) return false;
  try {
    const q = query(
      collection(db, 'image_metadata'),
      where('storagePath', '==', storagePath),
      limit(1)
    );
    const snap = await getDocs(q);
    return !snap.empty;
  } catch {
    // Fail safe: if we cannot verify shared CMS metadata, keep the asset intact.
    return true;
  }
}

export interface SafePhotoDeleteResult {
  deletedPaths: string[];
  preservedSharedPaths: string[];
}

/**
 * Safely deletes team member storage assets ONLY if they belong to the team gallery
 * storage prefix and are NOT shared by any other team member or CMS page/component.
 */
export async function deleteTeamPhotoAssetsIfUnreferenced(
  pathsToCheck: Array<{ storagePath?: string; url?: string }>,
  allMembers: TeamMemberRecord[],
  excludeMemberId?: string
): Promise<SafePhotoDeleteResult> {
  const deletedPaths: string[] = [];
  const preservedSharedPaths: string[] = [];

  const uniqueEntries = new Map<string, string | undefined>();
  for (const entry of pathsToCheck) {
    const p = (entry.storagePath || '').trim();
    if (p && !uniqueEntries.has(p)) {
      uniqueEntries.set(p, entry.url);
    }
  }

  if (uniqueEntries.size === 0) {
    return { deletedPaths, preservedSharedPaths };
  }

  const [storage, storageSdk] = await Promise.all([
    getFirebaseStorageAsync(),
    import('firebase/storage')
  ]);

  for (const [storagePath, url] of uniqueEntries.entries()) {
    // Only ever attempt deletion on dedicated team gallery storage paths
    if (!storagePath.startsWith(TEAM_PHOTO_STORAGE_PREFIX)) {
      preservedSharedPaths.push(storagePath);
      continue;
    }

    const usedByOtherMember = isTeamPhotoReferencedByOthers(
      storagePath,
      url,
      allMembers,
      excludeMemberId
    );
    if (usedByOtherMember) {
      preservedSharedPaths.push(storagePath);
      continue;
    }

    const usedInCmsMetadata = await isAssetReferencedInImageMetadata(storagePath);
    if (usedInCmsMetadata) {
      preservedSharedPaths.push(storagePath);
      continue;
    }

    if (!storage) {
      preservedSharedPaths.push(storagePath);
      continue;
    }

    try {
      await storageSdk.deleteObject(storageSdk.ref(storage, storagePath));
      deletedPaths.push(storagePath);
    } catch (err: any) {
      // Ignore object-not-found errors gracefully
      if (err?.code !== 'storage/object-not-found') {
        console.warn('[TeamPhotoStorage] Failed to delete storage asset:', storagePath, err?.code || err?.message);
      }
    }
  }

  return { deletedPaths, preservedSharedPaths };
}
