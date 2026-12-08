import { getFirebaseStorageAsync } from './firebase';
import { fileToDataUrl } from '../utils/imageUtils';

export interface StorageUploadResult {
  url: string;
  storagePath?: string;
  isFirebaseStorage: boolean;
  error?: string;
}

/**
 * Uploads an associated partner logo to Firebase Storage under partners/logos/.
 * Uses lazy-loaded Firebase Storage SDK (getFirebaseStorageAsync) so uploads persist
 * to Firebase Storage and firebase/storage remains off the initial critical path.
 * Falls back cleanly to a data URL only if Firebase Storage is offline/unavailable.
 */
export async function uploadPartnerLogo(
  file: File,
  partnerId: string
): Promise<StorageUploadResult> {
  if (!file) {
    throw new Error('No image file selected.');
  }

  // Validate file size (10MB max)
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Image file is too large. Please upload an image under 10MB.');
  }

  // Validate image mime type & extension
  if (!file.type.startsWith('image/') && !file.name.match(/\.(png|jpe?g|svg|webp|gif|avif)$/i)) {
    throw new Error('Invalid file type. Please upload a valid image file (PNG, SVG, JPG, WEBP).');
  }

  const cleanName = (file.name || 'logo.png').replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeId = partnerId ? partnerId.replace(/[^a-zA-Z0-9_-]/g, '_') : 'partner';
  const storagePath = `partners/logos/${safeId}_${Date.now()}_${cleanName}`;

  const storageInstance = await getFirebaseStorageAsync();
  if (storageInstance) {
    try {
      const { ref, uploadBytes, getDownloadURL } = await import('firebase/storage');
      const storageRef = ref(storageInstance, storagePath);
      const snapshot = await uploadBytes(storageRef, file, {
        contentType: file.type || 'image/png',
        cacheControl: 'public, max-age=31536000'
      });
      const downloadUrl = await getDownloadURL(snapshot.ref);

      return {
        url: downloadUrl,
        storagePath,
        isFirebaseStorage: true
      };
    } catch (storageError: any) {
      console.warn('[PartnerStorage] Firebase Storage direct upload note:', storageError?.message || storageError);
    }
  }

  // Offline/unavailable fallback to data URL (do not persist a phantom storagePath)
  try {
    const dataUrl = await fileToDataUrl(file);
    return {
      url: dataUrl,
      storagePath: '',
      isFirebaseStorage: false
    };
  } catch (err: any) {
    throw new Error(err?.message || 'Failed to process image file.');
  }
}

/**
 * Deletes an uploaded partner logo from Firebase Storage if it exists.
 */
export async function deletePartnerLogoFromStorage(storagePath?: string): Promise<boolean> {
  if (!storagePath || !storagePath.startsWith('partners/logos/')) return false;
  const storageInstance = await getFirebaseStorageAsync();
  if (!storageInstance) return false;

  try {
    const { ref, deleteObject } = await import('firebase/storage');
    const storageRef = ref(storageInstance, storagePath);
    await deleteObject(storageRef);
    return true;
  } catch (err: any) {
    if (err?.code === 'storage/object-not-found') {
      return true;
    }
    console.warn('[PartnerStorage] Could not delete partner logo from storage:', err?.message || err);
    return false;
  }
}
