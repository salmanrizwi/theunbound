import { Booking, ServiceItemTicketDocument, User } from '../types';
import {
  DEFAULT_TICKET_UPLOAD_CONFIG,
  discardRecoverableServiceItemTicketDraftAsync,
  RecoverableTicketUploadDraft,
  retrySaveServiceItemTicketMetadataAsync,
  ServiceItemTicketServiceDeps,
  ServiceItemTicketUploadHandle,
  TicketFirebaseTaskState,
  TicketUploadErrorCategory,
  TicketUploadLifecycleState,
  uploadServiceItemTicketAsync
} from './serviceItemTicketService';

// ============================================================================
// NON-UNMOUNTING PER-SERVICE-ITEM UPLOAD STATE STORE
// ============================================================================
// Guarantees:
// 1. Upload tasks live outside React component trees — collapsing rows, toggling
//    itinerary days, or re-rendering the booking NEVER cancels active uploads.
// 2. Strictly scoped by `${bookingId}::${serviceItemId}` — multiple Service Items
//    upload concurrently without ever mixing progress, errors, or files.
// 3. Subscriptions notify ONLY the panel for the affected Service Item — zero
//    full-booking re-renders during progress ticks.
// 4. Preserves the original File object on Storage failure for single-click Retry,
//    and preserves RecoverableTicketUploadDraft on Firestore failure for idempotent
//    Retry Save Metadata without re-uploading binary bytes.
// ============================================================================

export interface TicketUploadTaskSnapshot {
  fileId: string;
  bookingId: string;
  serviceItemId: string;
  documentId?: string;
  filename: string;
  fileSize: number;
  bytesTransferred: number;
  totalBytes: number;
  percent: number;
  state: TicketUploadLifecycleState;
  taskState: TicketFirebaseTaskState;
  retryCount: number;
  maxRetries: number;
  lastProgressTimestamp: number;
  firebaseErrorCode?: string;
  errorCategory?: TicketUploadErrorCategory;
  errorMessage?: string;
  message: string;
  storagePath?: string;
  recoverableDraft?: RecoverableTicketUploadDraft;
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
  canRetryUpload: boolean;
  canRetryMetadata: boolean;
}

interface InternalTaskEntry {
  snapshot: TicketUploadTaskSnapshot;
  file: File | Blob;
  mimeType?: string;
  title?: string;
  description?: string;
  idempotencyKey: string;
  booking: Booking;
  user: User | null;
  deps: ServiceItemTicketServiceDeps;
  handle: ServiceItemTicketUploadHandle | null;
  onTicketPersisted?: (doc: ServiceItemTicketDocument) => void;
}

type ScopeListener = (snapshots: TicketUploadTaskSnapshot[]) => void;

const scopeTasks = new Map<string, InternalTaskEntry[]>();
const scopeListeners = new Map<string, Set<ScopeListener>>();

function makeScopeKey(bookingId: string, serviceItemId: string): string {
  return `${bookingId}::${serviceItemId}`;
}

function recomputeCapabilities(entry: InternalTaskEntry): TicketUploadTaskSnapshot {
  const s = entry.snapshot;
  const isUploading = s.state === 'UPLOADING';
  const isPaused = s.state === 'PAUSED';
  const isRetrying = s.state === 'RETRYING';
  const hasHandle = Boolean(entry.handle);
  const hasRecoverableMeta = Boolean(s.recoverableDraft?.uploadedAtStorage);

  return {
    ...s,
    canPause: isUploading && hasHandle,
    canResume: isPaused && hasHandle,
    canCancel: (isUploading || isPaused || isRetrying) && hasHandle,
    canRetryUpload: (s.state === 'FAILED' || s.state === 'CANCELLED') && !hasRecoverableMeta,
    canRetryMetadata: s.state === 'FAILED' && hasRecoverableMeta
  };
}

function emitScope(scopeKey: string): void {
  const listeners = scopeListeners.get(scopeKey);
  if (!listeners || listeners.size === 0) return;
  const entries = scopeTasks.get(scopeKey) || [];
  const snapshots = entries.map(e => recomputeCapabilities(e));
  listeners.forEach(listener => {
    try {
      listener(snapshots);
    } catch {
      // Isolate listener errors
    }
  });
}

function updateEntry(
  scopeKey: string,
  fileId: string,
  updater: (entry: InternalTaskEntry) => void
): InternalTaskEntry | null {
  const list = scopeTasks.get(scopeKey);
  if (!list) return null;
  const entry = list.find(e => e.snapshot.fileId === fileId);
  if (!entry) return null;
  updater(entry);
  entry.snapshot = recomputeCapabilities(entry);
  emitScope(scopeKey);
  return entry;
}

async function runUploadEntry(scopeKey: string, fileId: string): Promise<void> {
  const list = scopeTasks.get(scopeKey);
  const entry = list?.find(e => e.snapshot.fileId === fileId);
  if (!entry) return;

  const maxRetries =
    entry.deps.uploadConfig?.maxTransientRetries ?? DEFAULT_TICKET_UPLOAD_CONFIG.maxTransientRetries;

  updateEntry(scopeKey, fileId, e => {
    e.handle = null;
    e.snapshot = {
      ...e.snapshot,
      state: 'VALIDATING',
      taskState: 'idle',
      percent: 0,
      bytesTransferred: 0,
      totalBytes: e.snapshot.fileSize,
      maxRetries,
      lastProgressTimestamp: Date.now(),
      firebaseErrorCode: undefined,
      errorCategory: undefined,
      errorMessage: undefined,
      recoverableDraft: undefined,
      message: `Validating ${e.snapshot.filename}...`
    };
  });

  const result = await uploadServiceItemTicketAsync(
    {
      booking: entry.booking,
      serviceItemId: entry.snapshot.serviceItemId,
      file: entry.file,
      originalFilename: entry.snapshot.filename,
      mimeType: entry.mimeType,
      title: entry.title,
      description: entry.description,
      idempotencyKey: entry.idempotencyKey,
      onTaskReady: handle => {
        updateEntry(scopeKey, fileId, e => {
          e.handle = handle;
        });
      },
      onProgress: prog => {
        updateEntry(scopeKey, fileId, e => {
          const nextState: TicketUploadLifecycleState =
            prog.lifecycleState ||
            (prog.stage === 'VALIDATING'
              ? 'VALIDATING'
              : prog.stage === 'PAUSED'
              ? 'PAUSED'
              : prog.stage === 'RETRYING'
              ? 'RETRYING'
              : prog.stage === 'SAVING_METADATA'
              ? 'SAVING_METADATA'
              : prog.stage === 'COMPLETED'
              ? 'COMPLETED'
              : prog.stage === 'CANCELLED'
              ? 'CANCELLED'
              : prog.stage === 'FAILED'
              ? 'FAILED'
              : 'UPLOADING');

          e.snapshot = {
            ...e.snapshot,
            state: nextState,
            taskState: prog.taskState || e.snapshot.taskState,
            percent: prog.percent,
            bytesTransferred:
              prog.bytesTransferred !== undefined ? prog.bytesTransferred : e.snapshot.bytesTransferred,
            totalBytes: prog.totalBytes !== undefined ? prog.totalBytes : e.snapshot.totalBytes,
            retryCount: prog.retryCount !== undefined ? prog.retryCount : e.snapshot.retryCount,
            maxRetries: prog.maxRetries !== undefined ? prog.maxRetries : e.snapshot.maxRetries,
            lastProgressTimestamp: prog.lastProgressTimestamp || Date.now(),
            firebaseErrorCode: prog.firebaseErrorCode ?? e.snapshot.firebaseErrorCode,
            errorCategory: prog.errorCategory ?? e.snapshot.errorCategory,
            message: prog.message
          };
        });
      }
    },
    entry.user,
    entry.deps
  );

  if (result.success && result.document) {
    const persistedDoc = result.document;
    updateEntry(scopeKey, fileId, e => {
      e.handle = null;
      e.snapshot = {
        ...e.snapshot,
        documentId: persistedDoc.id,
        storagePath: persistedDoc.storagePath,
        state: 'COMPLETED',
        taskState: 'success',
        percent: 100,
        bytesTransferred: persistedDoc.fileSize,
        totalBytes: persistedDoc.fileSize,
        lastProgressTimestamp: Date.now(),
        firebaseErrorCode: undefined,
        errorCategory: undefined,
        errorMessage: undefined,
        recoverableDraft: undefined,
        message: 'Uploaded & saved permanently'
      };
    });
    entry.onTicketPersisted?.(persistedDoc);
    return;
  }

  const isCancelled = result.errorCode === 'CANCELLED' || result.errorCategory === 'CANCELLED';
  updateEntry(scopeKey, fileId, e => {
    e.handle = null;
    e.snapshot = {
      ...e.snapshot,
      documentId: result.recoverableDraft?.document.id || e.snapshot.documentId,
      storagePath: result.recoverableDraft?.document.storagePath || e.snapshot.storagePath,
      state: isCancelled ? 'CANCELLED' : 'FAILED',
      taskState: isCancelled ? 'canceled' : 'error',
      percent: result.recoverableDraft?.uploadedAtStorage ? 100 : e.snapshot.percent,
      lastProgressTimestamp: Date.now(),
      firebaseErrorCode: result.firebaseErrorCode,
      errorCategory: result.errorCategory,
      errorMessage: result.error || (isCancelled ? 'Upload cancelled.' : 'Upload failed.'),
      message: result.error || (isCancelled ? 'Upload cancelled.' : 'Upload failed.'),
      recoverableDraft: result.recoverableDraft
    };
  });
}

export const serviceItemTicketUploadStore = {
  getSnapshots(bookingId: string, serviceItemId: string): TicketUploadTaskSnapshot[] {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entries = scopeTasks.get(scopeKey) || [];
    return entries.map(e => recomputeCapabilities(e));
  },

  subscribe(bookingId: string, serviceItemId: string, listener: ScopeListener): () => void {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    let set = scopeListeners.get(scopeKey);
    if (!set) {
      set = new Set();
      scopeListeners.set(scopeKey, set);
    }
    set.add(listener);
    listener(this.getSnapshots(bookingId, serviceItemId));
    return () => {
      const current = scopeListeners.get(scopeKey);
      if (current) {
        current.delete(listener);
        if (current.size === 0) scopeListeners.delete(scopeKey);
      }
    };
  },

  enqueueFiles(params: {
    booking: Booking;
    serviceItemId: string;
    files: Array<{ file: File | Blob; filename: string; mimeType?: string; size?: number }>;
    title?: string;
    description?: string;
    user: User | null;
    deps?: ServiceItemTicketServiceDeps;
    onTicketPersisted?: (doc: ServiceItemTicketDocument) => void;
  }): Promise<void> {
    const scopeKey = makeScopeKey(params.booking.id, params.serviceItemId);
    const existing = scopeTasks.get(scopeKey) || [];
    const maxRetries =
      params.deps?.uploadConfig?.maxTransientRetries ??
      DEFAULT_TICKET_UPLOAD_CONFIG.maxTransientRetries;

    const createdEntries: InternalTaskEntry[] = params.files.map((item, idx) => {
      const now = Date.now();
      const fileSize = item.size ?? (item.file instanceof Blob ? item.file.size : 0);
      const fileId = `up-${now}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
      const lastModified = (item.file as File)?.lastModified ?? now;
      const idempotencyKey = `${params.booking.id}::${params.serviceItemId}::${item.filename}::${fileSize}::${lastModified}::${fileId}`;

      const entry: InternalTaskEntry = {
        snapshot: {
          fileId,
          bookingId: params.booking.id,
          serviceItemId: params.serviceItemId,
          filename: item.filename,
          fileSize,
          bytesTransferred: 0,
          totalBytes: fileSize,
          percent: 0,
          state: 'SELECTED',
          taskState: 'idle',
          retryCount: 0,
          maxRetries,
          lastProgressTimestamp: now,
          message: 'Selected — preparing upload...',
          canPause: false,
          canResume: false,
          canCancel: false,
          canRetryUpload: false,
          canRetryMetadata: false
        },
        file: item.file,
        mimeType: item.mimeType || (item.file instanceof Blob ? item.file.type : undefined),
        title: params.files.length === 1 ? params.title : undefined,
        description: params.description,
        idempotencyKey,
        booking: params.booking,
        user: params.user,
        deps: params.deps || {},
        handle: null,
        onTicketPersisted: params.onTicketPersisted
      };
      return entry;
    });

    scopeTasks.set(scopeKey, [...createdEntries, ...existing]);
    emitScope(scopeKey);

    // Run each file upload independently and concurrently; failure in one never interrupts siblings.
    return Promise.all(
      createdEntries.map(entry => runUploadEntry(scopeKey, entry.snapshot.fileId))
    ).then(() => undefined);
  },

  pauseTask(bookingId: string, serviceItemId: string, fileId: string): boolean {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry?.handle) return false;
    const ok = entry.handle.pause();
    if (ok) {
      updateEntry(scopeKey, fileId, e => {
        e.snapshot = {
          ...e.snapshot,
          state: 'PAUSED',
          taskState: 'paused',
          errorCategory: 'UPLOAD_PAUSED',
          message: `Upload paused (${e.snapshot.percent}%)`
        };
      });
    }
    return ok;
  },

  resumeTask(bookingId: string, serviceItemId: string, fileId: string): boolean {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry?.handle) return false;
    const ok = entry.handle.resume();
    if (ok) {
      updateEntry(scopeKey, fileId, e => {
        e.snapshot = {
          ...e.snapshot,
          state: 'UPLOADING',
          taskState: 'running',
          errorCategory: undefined,
          lastProgressTimestamp: Date.now(),
          message: `Resuming upload (${e.snapshot.percent}%)...`
        };
      });
    }
    return ok;
  },

  cancelTask(bookingId: string, serviceItemId: string, fileId: string): boolean {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry?.handle) return false;
    return entry.handle.cancel();
  },

  async retryUploadTask(
    bookingId: string,
    serviceItemId: string,
    fileId: string,
    latestBooking?: Booking,
    latestUser?: User | null
  ): Promise<void> {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry) return;
    if (latestBooking) entry.booking = latestBooking;
    if (latestUser !== undefined) entry.user = latestUser;
    await runUploadEntry(scopeKey, fileId);
  },

  async retryMetadataTask(
    bookingId: string,
    serviceItemId: string,
    fileId: string,
    latestBooking?: Booking,
    latestUser?: User | null
  ): Promise<boolean> {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry?.snapshot.recoverableDraft) return false;

    const booking = latestBooking || entry.booking;
    const user = latestUser !== undefined ? latestUser : entry.user;
    const draft = entry.snapshot.recoverableDraft;

    updateEntry(scopeKey, fileId, e => {
      e.snapshot = {
        ...e.snapshot,
        state: 'SAVING_METADATA',
        taskState: 'success',
        percent: 100,
        lastProgressTimestamp: Date.now(),
        errorMessage: undefined,
        message: 'Retrying Firestore metadata save (without re-uploading file)...'
      };
    });

    const res = await retrySaveServiceItemTicketMetadataAsync(draft, booking, user, entry.deps);
    if (res.success && res.document) {
      const persistedDoc = res.document;
      updateEntry(scopeKey, fileId, e => {
        e.snapshot = {
          ...e.snapshot,
          documentId: persistedDoc.id,
          storagePath: persistedDoc.storagePath,
          state: 'COMPLETED',
          taskState: 'success',
          percent: 100,
          lastProgressTimestamp: Date.now(),
          firebaseErrorCode: undefined,
          errorCategory: undefined,
          errorMessage: undefined,
          recoverableDraft: undefined,
          message: 'Metadata saved permanently'
        };
      });
      entry.onTicketPersisted?.(persistedDoc);
      return true;
    }

    updateEntry(scopeKey, fileId, e => {
      e.snapshot = {
        ...e.snapshot,
        state: 'FAILED',
        taskState: 'error',
        percent: 100,
        lastProgressTimestamp: Date.now(),
        firebaseErrorCode: res.firebaseErrorCode,
        errorCategory: res.errorCategory || 'METADATA_SAVE_FAILED',
        errorMessage: res.error || 'Metadata save failed.',
        message: res.error || 'Metadata save failed.',
        recoverableDraft: res.recoverableDraft || draft
      };
    });
    return false;
  },

  async discardPendingMetadataTask(
    bookingId: string,
    serviceItemId: string,
    fileId: string,
    latestUser?: User | null
  ): Promise<boolean> {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const entry = (scopeTasks.get(scopeKey) || []).find(e => e.snapshot.fileId === fileId);
    if (!entry?.snapshot.recoverableDraft) return false;
    const user = latestUser !== undefined ? latestUser : entry.user;

    const cleanupRes = await discardRecoverableServiceItemTicketDraftAsync(
      entry.snapshot.recoverableDraft,
      user,
      entry.deps
    );
    this.dismissTask(bookingId, serviceItemId, fileId);
    return cleanupRes.success;
  },

  dismissTask(bookingId: string, serviceItemId: string, fileId: string): void {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const list = scopeTasks.get(scopeKey) || [];
    const next = list.filter(e => e.snapshot.fileId !== fileId);
    if (next.length === 0) {
      scopeTasks.delete(scopeKey);
    } else {
      scopeTasks.set(scopeKey, next);
    }
    emitScope(scopeKey);
  },

  clearSettledTasks(bookingId: string, serviceItemId: string): void {
    const scopeKey = makeScopeKey(bookingId, serviceItemId);
    const list = scopeTasks.get(scopeKey) || [];
    const activeOnly = list.filter(
      e =>
        e.snapshot.state === 'SELECTED' ||
        e.snapshot.state === 'VALIDATING' ||
        e.snapshot.state === 'UPLOADING' ||
        e.snapshot.state === 'PAUSED' ||
        e.snapshot.state === 'RETRYING' ||
        e.snapshot.state === 'SAVING_METADATA' ||
        Boolean(e.snapshot.recoverableDraft)
    );
    if (activeOnly.length === 0) {
      scopeTasks.delete(scopeKey);
    } else {
      scopeTasks.set(scopeKey, activeOnly);
    }
    emitScope(scopeKey);
  },

  resetAll(): void {
    scopeTasks.forEach(list => {
      list.forEach(e => {
        try {
          e.handle?.cancel();
        } catch {
          // Ignore
        }
      });
    });
    scopeTasks.clear();
    scopeListeners.forEach(listeners => listeners.forEach(l => l([])));
  }
};
