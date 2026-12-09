import { getFirebaseStorageAsync } from './firebase';
import { BookingOrderDocumentArtifact } from '../types';

export interface BookingOrderUploadResult {
  artifact: BookingOrderDocumentArtifact;
  uploadedToCloud: boolean;
  error?: string;
}

/**
 * Uploads a generated Booking Order artifact (PDF or XLSX) to Firebase Storage under:
 *   bookings/{bookingId}/booking-orders/{orderId}/{filename}
 * Returns clean metadata and falls back transparently to LOCAL_DOWNLOAD if offline.
 */
export async function uploadBookingOrderArtifact(params: {
  bookingId: string;
  orderId: string;
  version: number;
  format: 'PDF' | 'XLSX';
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  actorId: string;
  actorName: string;
}): Promise<BookingOrderUploadResult> {
  const { bookingId, orderId, version, format, filename, mimeType, bytes, actorId, actorName } = params;
  const safeBookingId = (bookingId || 'booking').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeOrderId = (orderId || 'order').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeFilename = (filename || `Booking_Order.${format.toLowerCase()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `bookings/${safeBookingId}/booking-orders/${safeOrderId}/${safeFilename}`;
  const now = new Date().toISOString();

  const storageInstance = await getFirebaseStorageAsync();
  if (storageInstance) {
    try {
      const { ref, uploadBytes, getDownloadURL } = await import('firebase/storage');
      const storageRef = ref(storageInstance, storagePath);
      const snapshot = await uploadBytes(storageRef, bytes, {
        contentType: mimeType,
        customMetadata: {
          bookingId: safeBookingId,
          orderId: safeOrderId,
          version: String(version),
          format
        }
      });
      const downloadUrl = await getDownloadURL(snapshot.ref);
      return {
        uploadedToCloud: true,
        artifact: {
          id: `bodoc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          format,
          version,
          filename: safeFilename,
          mimeType,
          sizeBytes: bytes.byteLength,
          storagePath,
          downloadUrl,
          storageBackend: 'FIREBASE_STORAGE',
          generatedAt: now,
          generatedBy: actorId,
          generatedByName: actorName
        }
      };
    } catch (err: any) {
      return {
        uploadedToCloud: false,
        error: err?.message || 'Cloud storage upload unavailable; local browser download remains active.',
        artifact: {
          id: `bodoc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          format,
          version,
          filename: safeFilename,
          mimeType,
          sizeBytes: bytes.byteLength,
          storagePath,
          storageBackend: 'LOCAL_DOWNLOAD',
          generatedAt: now,
          generatedBy: actorId,
          generatedByName: actorName
        }
      };
    }
  }

  return {
    uploadedToCloud: false,
    artifact: {
      id: `bodoc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      format,
      version,
      filename: safeFilename,
      mimeType,
      sizeBytes: bytes.byteLength,
      storagePath,
      storageBackend: 'LOCAL_DOWNLOAD',
      generatedAt: now,
      generatedBy: actorId,
      generatedByName: actorName
    }
  };
}

/**
 * Triggers a clean browser file download via Blob ObjectURL + anchor click (no window.open).
 * Returns true if the browser download trigger was initiated successfully.
 */
export function triggerBrowserFileDownload(bytes: Uint8Array, filename: string, mimeType: string): boolean {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  if (!bytes || bytes.byteLength <= 0) {
    return false;
  }
  const normalizedBytes = new Uint8Array(bytes.byteLength);
  normalizedBytes.set(bytes);
  const blob = new Blob([normalizedBytes.buffer], { type: mimeType || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || 'download';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
    return true;
  } finally {
    // Keep the Blob URL alive long enough for large multi-MB downloads and iframe download managers
    // to finish reading the stream before revoking memory.
    setTimeout(() => {
      try {
        if (anchor.parentNode) {
          anchor.parentNode.removeChild(anchor);
        }
      } catch {
        // Ignore DOM detachment cleanup errors
      }
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors
      }
    }, 30_000);
  }
}

