/// <reference types="vite/client" />
import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  getFirestore, 
  initializeFirestore, 
  persistentLocalCache,
  persistentSingleTabManager,
  memoryLocalCache,
  setLogLevel,
  doc,
  getDocFromServer
} from 'firebase/firestore';
import { 
  getAuth, 
  initializeAuth, 
  browserLocalPersistence, 
  browserSessionPersistence, 
  indexedDBLocalPersistence,
  inMemoryPersistence,
  browserPopupRedirectResolver,
  GoogleAuthProvider 
} from 'firebase/auth';
import firebaseConfigJson from '../../firebase-applet-config.json';

const metaEnv = (import.meta as unknown as { env?: Record<string, string> }).env || {};

// Silence noisy internal network/offline status warnings from @firebase/firestore
try {
  setLogLevel('silent');
} catch (e) {
  // Ignore if already set or unsupported in environment
}

const firebaseConfig = {
  apiKey: firebaseConfigJson.apiKey || metaEnv.VITE_FIREBASE_API_KEY,
  authDomain: firebaseConfigJson.authDomain || metaEnv.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: firebaseConfigJson.projectId || metaEnv.VITE_FIREBASE_PROJECT_ID,
  storageBucket: firebaseConfigJson.storageBucket || metaEnv.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: firebaseConfigJson.messagingSenderId || metaEnv.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: firebaseConfigJson.appId || metaEnv.VITE_FIREBASE_APP_ID,
};

// Authoritative Firebase Project, Database & Storage Identifiers
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId || 'gen-lang-client-0981426327';
export const FIRESTORE_DATABASE_ID = (firebaseConfigJson as any).firestoreDatabaseId || 'ai-studio-theunbounddmctra-384adde8-26cf-49a7-8158-336473069762';
export const FIREBASE_STORAGE_BUCKET = String(firebaseConfig.storageBucket || '')
  .replace(/^gs:\/\//i, '')
  .trim();

// Initialize Firebase App singleton (strictly one app instance across the runtime)
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export interface FirebaseStorageConfigStatus {
  configured: boolean;
  projectId: string;
  storageBucket: string;
  bucketMatchesProject: boolean;
  appCount: number;
  initialized: boolean;
  lastInitError: string | null;
}

export interface FirebaseStorageBucketProbeResult {
  status: 'REACHABLE' | 'BUCKET_NOT_FOUND' | 'MISCONFIGURED' | 'NETWORK_ERROR';
  httpStatus: number | null;
  bucket: string;
  projectId: string;
  checkedAt: number;
  detail: string;
  firebaseErrorCode?: string;
}

// Lazy-loaded Firebase Storage singleton so @firebase/storage stays off the initial critical path
let storageInstance: any = null;
let storageInitPromise: Promise<any> | null = null;
let lastStorageInitError: string | null = null;
let cachedBucketProbe: FirebaseStorageBucketProbeResult | null = null;
const BUCKET_PROBE_POSITIVE_TTL_MS = 5 * 60 * 1000; // 5 min cache when reachable
const BUCKET_PROBE_NEGATIVE_TTL_MS = 15 * 1000; // 15s cache on 404 so enabling bucket in Console is picked up rapidly

export function getFirebaseStorageConfigStatus(): FirebaseStorageConfigStatus {
  const bucket = FIREBASE_STORAGE_BUCKET;
  const projectId = FIREBASE_PROJECT_ID;
  const bucketMatchesProject =
    Boolean(bucket) &&
    Boolean(projectId) &&
    (bucket === `${projectId}.firebasestorage.app` ||
      bucket === `${projectId}.appspot.com` ||
      bucket.startsWith(`${projectId}.`));

  return {
    configured: Boolean(bucket),
    projectId,
    storageBucket: bucket,
    bucketMatchesProject,
    appCount: getApps().length,
    initialized: Boolean(storageInstance),
    lastInitError: lastStorageInitError
  };
}

export async function getFirebaseStorageAsync(): Promise<any> {
  if (storageInstance) return storageInstance;
  if (!FIREBASE_STORAGE_BUCKET) {
    lastStorageInitError = 'Firebase storageBucket is empty or missing in firebase-applet-config.json.';
    return null;
  }
  if (!storageInitPromise) {
    storageInitPromise = import('firebase/storage')
      .then(({ getStorage }) => {
        try {
          const bucketUrl = `gs://${FIREBASE_STORAGE_BUCKET}`;
          const instance = getStorage(app, bucketUrl);
          // Bound SDK internal retry loops so fatal transport/CORS errors surface promptly
          // instead of silently retrying for the SDK default 10 minutes at 0 bytes transferred.
          try {
            instance.maxUploadRetryTime = 60 * 1000;
            instance.maxOperationRetryTime = 30 * 1000;
          } catch {
            // Read-only in some environments; safe to ignore
          }
          storageInstance = instance;
          lastStorageInitError = null;
          return storageInstance;
        } catch (err: any) {
          lastStorageInitError = err?.message || 'Failed to initialize Firebase Storage SDK.';
          storageInitPromise = null;
          return null;
        }
      })
      .catch((err: any) => {
        lastStorageInitError = err?.message || 'Failed to load firebase/storage module.';
        storageInitPromise = null;
        return null;
      });
  }
  return storageInitPromise;
}

/**
 * Lightweight pre-flight probe against Firebase Storage REST endpoint to detect
 * unprovisioned / missing buckets (HTTP 404) immediately before uploadBytesResumable
 * enters a CORS preflight failure + 10-minute silent SDK retry loop.
 * - HTTP 200 / 401 / 403 => bucket EXISTS and is reachable (rules/auth apply on actual upload).
 * - HTTP 404 => bucket does NOT exist on the Firebase project (`storage/bucket-not-found`).
 */
export async function probeFirebaseStorageBucketAsync(options?: {
  forceRefresh?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FirebaseStorageBucketProbeResult> {
  const bucket = FIREBASE_STORAGE_BUCKET;
  const projectId = FIREBASE_PROJECT_ID;
  const now = Date.now();

  if (!bucket) {
    return {
      status: 'MISCONFIGURED',
      httpStatus: null,
      bucket: '',
      projectId,
      checkedAt: now,
      firebaseErrorCode: 'storage/bucket-not-found',
      detail: 'Firebase Storage bucket is not configured in firebase-applet-config.json.'
    };
  }

  if (!options?.forceRefresh && cachedBucketProbe && cachedBucketProbe.bucket === bucket) {
    const ttl =
      cachedBucketProbe.status === 'REACHABLE'
        ? BUCKET_PROBE_POSITIVE_TTL_MS
        : BUCKET_PROBE_NEGATIVE_TTL_MS;
    if (now - cachedBucketProbe.checkedAt < ttl) {
      return cachedBucketProbe;
    }
  }

  const fetchFn = options?.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchFn) {
    return {
      status: 'NETWORK_ERROR',
      httpStatus: null,
      bucket,
      projectId,
      checkedAt: now,
      detail: 'Fetch API unavailable to probe Firebase Storage bucket.'
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const probeUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?maxResults=1`;
    const res = await fetchFn(probeUrl, {
      method: 'GET',
      credentials: 'omit',
      signal: controller?.signal
    });

    if (res.status === 404) {
      const result: FirebaseStorageBucketProbeResult = {
        status: 'BUCKET_NOT_FOUND',
        httpStatus: 404,
        bucket,
        projectId,
        checkedAt: Date.now(),
        firebaseErrorCode: 'storage/bucket-not-found',
        detail: `Firebase Storage bucket "${bucket}" returned HTTP 404 (Not Found) on project "${projectId}". Enable Firebase Storage in Firebase Console for this project and deploy storage.rules.`
      };
      cachedBucketProbe = result;
      return result;
    }

    if (res.status === 200 || res.status === 401 || res.status === 403) {
      const result: FirebaseStorageBucketProbeResult = {
        status: 'REACHABLE',
        httpStatus: res.status,
        bucket,
        projectId,
        checkedAt: Date.now(),
        detail: `Firebase Storage bucket "${bucket}" is active and reachable (HTTP ${res.status}).`
      };
      cachedBucketProbe = result;
      return result;
    }

    const result: FirebaseStorageBucketProbeResult = {
      status: 'NETWORK_ERROR',
      httpStatus: res.status,
      bucket,
      projectId,
      checkedAt: Date.now(),
      detail: `Firebase Storage bucket probe returned unexpected HTTP ${res.status}.`
    };
    return result;
  } catch (err: any) {
    return {
      status: 'NETWORK_ERROR',
      httpStatus: null,
      bucket,
      projectId,
      checkedAt: Date.now(),
      detail: err?.name === 'AbortError'
        ? `Firebase Storage bucket probe timed out after ${Math.round(timeoutMs / 1000)}s.`
        : (err?.message || 'Network error while checking Firebase Storage bucket availability.')
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function resetFirebaseStorageBucketProbeCache(): void {
  cachedBucketProbe = null;
}

export function getFirebaseStorage() {
  return storageInstance;
}

export const storage = storageInstance;

// Initialize Firestore with in-memory cache and auto long-polling to prevent QuotaExceededError and WebStorage locks
const customDatabaseId = FIRESTORE_DATABASE_ID;
const dbTargetId = customDatabaseId && customDatabaseId !== '(default)' ? customDatabaseId : undefined;

let firestoreInstance;
try {
  firestoreInstance = initializeFirestore(
    app,
    {
      experimentalAutoDetectLongPolling: true,
      localCache: memoryLocalCache()
    },
    dbTargetId
  );
} catch (e) {
  // If already initialized or during hot reloads, fallback to getFirestore
  try {
    firestoreInstance = dbTargetId ? getFirestore(app, dbTargetId) : getFirestore(app);
  } catch (fallbackErr) {
    console.warn('[FIREBASE] Firestore fallback init notice:', fallbackErr);
    firestoreInstance = dbTargetId ? getFirestore(app, dbTargetId) : getFirestore(app);
  }
}

export const db = firestoreInstance;

// Initialize Auth with multi-tier persistence cascade and popupRedirectResolver
let authInstance;
try {
  if (typeof window !== 'undefined') {
    authInstance = initializeAuth(app, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
        inMemoryPersistence
      ],
      popupRedirectResolver: browserPopupRedirectResolver
    });
  } else {
    authInstance = getAuth(app);
  }
} catch (authInitErr) {
  // If auth was already initialized by another module, reuse getAuth instance
  authInstance = getAuth(app);
}

export const auth = authInstance;

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn("[Firebase Connection] Client is offline or Firestore is unreachable. Please verify network connectivity or Firebase configuration.");
      return false;
    }
    return true;
  }
}


