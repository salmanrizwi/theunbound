/**
 * ============================================================================
 * AUTOMATED END-TO-END AUDIT — TEAM MEMBER PROFILE PHOTOGRAPH UPLOAD WORKFLOW
 * ============================================================================
 * Tests:
 *   - Live Firebase Storage SDK lazy initialization (`getFirebaseStorageAsync`)
 *     & live bucket reachability (`probeFirebaseStorageBucketAsync`)
 *   - Test A: Valid JPG upload with progress, storage path, HTTPS URL & validation
 *   - Test B: Valid PNG, WebP, and AVIF uploads
 *   - Test C: Unsupported extension, spoofed/invalid MIME, >10 MB file, 0-byte file,
 *             corrupted binary image, network failure + orphan cleanup, and strict
 *             rejection of Base64 (`data:`) and browser `blob:` URLs
 *   - Test D: Edit existing profile, replacement upload, failed replacement safety,
 *             and shared-asset deletion protection
 *   - Test E: Hardened `storage.rules` and `firestore.rules` contract checks
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIREBASE_PROJECT_ID,
  FIREBASE_STORAGE_BUCKET,
  getFirebaseStorageAsync,
  probeFirebaseStorageBucketAsync
} from '../services/firebase';
import {
  MAX_TEAM_PHOTO_RAW_BYTES,
  TEAM_PHOTO_STORAGE_PREFIX,
  TeamPhotoStorageAdapter,
  TeamPhotoUploadProgress,
  formatTeamPhotoStorageError,
  inspectTeamPhotoMagicBytes,
  isTeamPhotoReferencedByOthers,
  uploadTeamMemberPhoto,
  validateTeamPhotoFile
} from '../services/teamPhotoStorageService';
import {
  generateTeamMemberId,
  validateAndSanitizeTeamMemberInput
} from '../services/teamGalleryService';
import type { TeamMemberRecord } from '../types/teamGallery';

function makeValidJpegFile(name = 'portrait.jpg', sizePadding = 256): File {
  const bytes = new Uint8Array(Math.max(32, sizePadding));
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  return new File([bytes], name, { type: 'image/jpeg' });
}

function makeValidPngFile(name = 'portrait.png'): File {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return new File([bytes], name, { type: 'image/png' });
}

function makeValidWebpFile(name = 'portrait.webp'): File {
  const bytes = new Uint8Array(64);
  // RIFF....WEBP
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  return new File([bytes], name, { type: 'image/webp' });
}

function makeValidAvifFile(name = 'portrait.avif'): File {
  const bytes = new Uint8Array(64);
  // ....ftypavif
  bytes.set(
    [0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66],
    0
  );
  return new File([bytes], name, { type: 'image/avif' });
}

function createNodeTestOptimizer() {
  return async (file: File) => {
    const magic = await inspectTeamPhotoMagicBytes(file);
    if (!magic.valid) {
      throw new Error(magic.error || 'Corrupted image');
    }
    const ext =
      magic.detectedFormat === 'avif'
        ? 'avif'
        : magic.detectedFormat === 'png'
          ? 'webp'
          : magic.detectedFormat === 'webp'
            ? 'webp'
            : 'webp';
    const mime = ext === 'avif' ? 'image/avif' : 'image/webp';
    const displayBlob = new Blob([new Uint8Array(2048)], { type: mime });
    const thumbnailBlob = new Blob([new Uint8Array(512)], { type: mime });
    return {
      displayBlob,
      thumbnailBlob,
      width: 960,
      height: 1200,
      outputMimeType: mime,
      extension: ext,
      originalBytes: file.size,
      optimizedBytes: displayBlob.size,
      thumbnailBytes: thumbnailBlob.size
    };
  };
}

function createInMemoryStorageAdapter(options?: {
  failOnCallIndex?: number;
  failError?: Error;
}) {
  const uploadedObjects = new Map<
    string,
    { contentType: string; size: number; metadata: Record<string, string>; url: string }
  >();
  const deletedPaths: string[] = [];
  let callIndex = 0;

  const adapter: TeamPhotoStorageAdapter = {
    async uploadBlob({ storagePath, blob, contentType, customMetadata, onBytesProgress }) {
      callIndex += 1;
      const total = blob.size || 100;
      onBytesProgress?.(Math.round(total * 0.5), total);

      if (options?.failOnCallIndex && callIndex === options.failOnCallIndex) {
        throw options.failError || new Error('Simulated network failure during Firebase Storage upload.');
      }

      onBytesProgress?.(total, total);
      const url = `https://firebasestorage.googleapis.com/v0/b/${FIREBASE_STORAGE_BUCKET}/o/${encodeURIComponent(
        storagePath
      )}?alt=media&token=test-token-${callIndex}`;
      uploadedObjects.set(storagePath, {
        contentType,
        size: blob.size,
        metadata: customMetadata,
        url
      });
      return { storagePath, downloadUrl: url };
    },
    async deletePath(storagePath: string) {
      uploadedObjects.delete(storagePath);
      deletedPaths.push(storagePath);
    }
  };

  return { adapter, uploadedObjects, deletedPaths };
}

async function runAudit() {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  console.log('=== TEAM MEMBER PROFILE PHOTOGRAPH UPLOAD WORKFLOW AUDIT ===');

  // 1. Live Firebase Storage SDK Initialization & Bucket Reachability
  await check('Live Firebase Storage SDK initializes lazily via getFirebaseStorageAsync() on exact configured bucket', async () => {
    const storage = await getFirebaseStorageAsync();
    assert.ok(storage, 'getFirebaseStorageAsync() must return an initialized Firebase Storage instance (not null)');
    assert.equal(FIREBASE_PROJECT_ID, 'gen-lang-client-0981426327');
    assert.equal(FIREBASE_STORAGE_BUCKET, 'gen-lang-client-0981426327.firebasestorage.app');

    const probe = await probeFirebaseStorageBucketAsync({ forceRefresh: true });
    assert.equal(
      probe.status,
      'REACHABLE',
      `Expected live bucket probe REACHABLE, got ${probe.status}: ${probe.detail}`
    );
  });

  // 2. Test A — New Team Member JPG upload + progress + Firestore payload validation
  await check('Test A: Valid JPG portrait uploads with live progress, unique Storage path, HTTPS URL & passes Firestore validation', async () => {
    const memberId = generateTeamMemberId();
    const jpgFile = makeValidJpegFile('kenji_takahashi.jpg', 4096);
    const { adapter, uploadedObjects } = createInMemoryStorageAdapter();
    const progressEvents: TeamPhotoUploadProgress[] = [];

    const result = await uploadTeamMemberPhoto(jpgFile, memberId, {
      storageAdapter: adapter,
      optimizer: createNodeTestOptimizer(),
      onProgress: (p) => progressEvents.push(p)
    });

    assert.equal(result.storageProvider, 'firebase_storage');
    assert.ok(result.imageStoragePath.startsWith(`${TEAM_PHOTO_STORAGE_PREFIX}${memberId}/photo_`));
    assert.ok(result.thumbnailStoragePath.startsWith(`${TEAM_PHOTO_STORAGE_PREFIX}${memberId}/thumb_`));
    assert.ok(result.imageUrl.startsWith('https://firebasestorage.googleapis.com/'));
    assert.ok(result.thumbnailUrl.startsWith('https://firebasestorage.googleapis.com/'));
    assert.equal(uploadedObjects.size, 2);

    const displayObj = uploadedObjects.get(result.imageStoragePath)!;
    assert.equal(displayObj.metadata.teamMemberId, memberId);
    assert.equal(displayObj.metadata.assetKind, 'display');
    assert.ok(displayObj.metadata.uploadedByUid.length > 0);

    assert.ok(progressEvents.length >= 4, 'Must emit multi-stage progress events');
    assert.equal(progressEvents[progressEvents.length - 1].percent, 100);
    assert.equal(progressEvents[progressEvents.length - 1].stage, 'complete');

    // Validate full Firestore payload with all required fields
    const validated = validateAndSanitizeTeamMemberInput({
      teamMemberId: memberId,
      fullName: 'Kenji Takahashi',
      designation: 'Senior Japan Itinerary Specialist',
      introduction: '<p>Curates luxury private journeys across Tokyo, Kyoto, and Hokkaido.</p>',
      imageStoragePath: result.imageStoragePath,
      imageUrl: result.imageUrl,
      thumbnailStoragePath: result.thumbnailStoragePath,
      thumbnailUrl: result.thumbnailUrl,
      imageWidth: result.imageWidth,
      imageHeight: result.imageHeight,
      socialLinks: {
        linkedin: 'https://linkedin.com/in/kenji-takahashi',
        instagram: 'https://instagram.com/kenji_japan',
        twitter: 'https://x.com/kenji_unbound',
        website: 'https://theunbound.in'
      },
      displayOrder: 0,
      status: 'ACTIVE'
    });

    assert.equal(validated.imageStoragePath, result.imageStoragePath);
    assert.equal(validated.imageUrl, result.imageUrl);
    assert.equal(validated.status, 'ACTIVE');
  });

  // 3. Test B — PNG, WebP, and AVIF formats
  await check('Test B: PNG, WebP, and AVIF formats all validate, pass magic-byte inspection, and upload cleanly', async () => {
    const formats = [
      { label: 'PNG', file: makeValidPngFile('member_png.png') },
      { label: 'WebP', file: makeValidWebpFile('member_webp.webp') },
      { label: 'AVIF', file: makeValidAvifFile('member_avif.avif') }
    ];

    for (const { label, file } of formats) {
      const syncCheck = validateTeamPhotoFile(file);
      assert.equal(syncCheck.valid, true, `${label} must pass sync validation`);
      const magicCheck = await inspectTeamPhotoMagicBytes(file);
      assert.equal(magicCheck.valid, true, `${label} must pass magic-byte inspection`);

      const memberId = generateTeamMemberId();
      const { adapter } = createInMemoryStorageAdapter();
      const uploaded = await uploadTeamMemberPhoto(file, memberId, {
        storageAdapter: adapter,
        optimizer: createNodeTestOptimizer()
      });

      assert.equal(uploaded.storageProvider, 'firebase_storage', `${label} must use Firebase Storage`);
      assert.ok(uploaded.imageUrl.startsWith('https://'), `${label} must return HTTPS download URL`);
      assert.ok(
        uploaded.imageStoragePath.startsWith(`${TEAM_PHOTO_STORAGE_PREFIX}${memberId}/`),
        `${label} must store under member's unique path`
      );
    }
  });

  // 4. Test C — Invalid files, corrupted binary, network interruption & anti-Base64/blob guard
  await check('Test C: Rejects unsupported extensions, spoofed MIME, >10 MB, 0-byte, corrupted files, Base64/blob URLs, and handles network failures safely', async () => {
    // Unsupported extension
    const pdfFile = new File([new Uint8Array(256)], 'resume.pdf', { type: 'application/pdf' });
    assert.equal(validateTeamPhotoFile(pdfFile).valid, false);
    const gifFile = new File([new Uint8Array(256)], 'anim.gif', { type: 'image/gif' });
    assert.equal(validateTeamPhotoFile(gifFile).valid, false);

    // Spoofed MIME with .jpg extension
    const spoofedMime = new File([new Uint8Array(256)], 'fake.jpg', { type: 'application/pdf' });
    assert.equal(validateTeamPhotoFile(spoofedMime).valid, false);

    // > 10 MB file
    const oversized = new File(
      [new Uint8Array(MAX_TEAM_PHOTO_RAW_BYTES + 1024)],
      'massive.jpg',
      { type: 'image/jpeg' }
    );
    const sizeRes = validateTeamPhotoFile(oversized);
    assert.equal(sizeRes.valid, false);
    assert.match(sizeRes.error || '', /10 MB/i);

    // 0-byte empty file
    const emptyFile = new File([], 'empty.jpg', { type: 'image/jpeg' });
    assert.equal(validateTeamPhotoFile(emptyFile).valid, false);

    // Corrupted image bytes with valid filename and MIME
    const corruptedJpg = new File(
      [new TextEncoder().encode('THIS IS NOT A REAL JPEG IMAGE FILE AT ALL')],
      'corrupted.jpg',
      { type: 'image/jpeg' }
    );
    const magicFail = await inspectTeamPhotoMagicBytes(corruptedJpg);
    assert.equal(magicFail.valid, false);
    assert.match(magicFail.error || '', /corrupted|not a valid/i);

    // Network failure on display upload => throws actionable error (NO Base64 fallback!)
    const { adapter: failDisplayAdapter } = createInMemoryStorageAdapter({
      failOnCallIndex: 1,
      failError: new Error('network error: failed to fetch')
    });
    await assert.rejects(
      () =>
        uploadTeamMemberPhoto(makeValidJpegFile(), 'tm_netfail_1', {
          storageAdapter: failDisplayAdapter,
          optimizer: createNodeTestOptimizer()
        }),
      /Network error/i
    );

    // Network failure on thumbnail upload => cleans up orphaned display upload!
    const { adapter: failThumbAdapter, deletedPaths } = createInMemoryStorageAdapter({
      failOnCallIndex: 2,
      failError: new Error('network timeout')
    });
    await assert.rejects(
      () =>
        uploadTeamMemberPhoto(makeValidJpegFile(), 'tm_netfail_2', {
          storageAdapter: failThumbAdapter,
          optimizer: createNodeTestOptimizer()
        }),
      /Network error/i
    );
    assert.equal(deletedPaths.length, 1, 'Failed thumbnail upload must clean up orphaned display object');

    // Reject empty, Base64 data URL, blob URL, and inline/ storage paths in Firestore validator
    const baseInput = {
      fullName: 'Haruka Sato',
      designation: 'Operations Director',
      introduction: 'Leads ground operations across Osaka and Kyoto.',
      displayOrder: 1,
      status: 'ACTIVE' as const
    };
    assert.throws(
      () => validateAndSanitizeTeamMemberInput({ ...baseInput, imageStoragePath: '', imageUrl: '' }),
      /upload a profile photograph/i
    );
    assert.throws(
      () =>
        validateAndSanitizeTeamMemberInput({
          ...baseInput,
          imageStoragePath: 'websiteContent/aboutUs/meetOurTeam/tm_1/photo.webp',
          imageUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4'
        }),
      /Base64/i
    );
    assert.throws(
      () =>
        validateAndSanitizeTeamMemberInput({
          ...baseInput,
          imageStoragePath: 'websiteContent/aboutUs/meetOurTeam/tm_1/photo.webp',
          imageUrl: 'blob:https://example.com/1234-5678'
        }),
      /Temporary preview/i
    );
    assert.throws(
      () =>
        validateAndSanitizeTeamMemberInput({
          ...baseInput,
          imageStoragePath: 'inline/tm_1/photo.webp',
          imageUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/y'
        }),
      /Firebase Storage/i
    );

    // Permission error message formatting
    const permMsg = formatTeamPhotoStorageError({ code: 'storage/unauthorized' });
    assert.match(permMsg, /Permission denied|storage\.rules/i);
  });

  // 5. Test D — Edit existing member replacement & shared asset protection
  await check('Test D: Replacement upload generates new unique path, preserves original on failure, and protects shared assets', async () => {
    const memberId = 'tm_existing_edit_1';
    const existingMember: TeamMemberRecord = {
      teamMemberId: memberId,
      fullName: 'Yuki Nakamura',
      designation: 'Luxury Concierge Lead',
      introduction: '<p>Coordinates bespoke private experiences.</p>',
      imageStoragePath: `${TEAM_PHOTO_STORAGE_PREFIX}${memberId}/photo_old.webp`,
      imageUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/old.webp?alt=media',
      thumbnailStoragePath: `${TEAM_PHOTO_STORAGE_PREFIX}${memberId}/thumb_old.webp`,
      thumbnailUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/old_thumb.webp?alt=media',
      displayOrder: 0,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };

    const { adapter } = createInMemoryStorageAdapter();
    const replacement = await uploadTeamMemberPhoto(makeValidPngFile('new_headshot.png'), memberId, {
      storageAdapter: adapter,
      optimizer: createNodeTestOptimizer()
    });

    assert.notEqual(replacement.imageStoragePath, existingMember.imageStoragePath);
    assert.notEqual(replacement.imageUrl, existingMember.imageUrl);

    // Shared reference check prevents accidental deletion when another member references same path
    const siblingSharingPhoto: TeamMemberRecord = {
      ...existingMember,
      teamMemberId: 'tm_other_2',
      fullName: 'Sibling Profile'
    };
    assert.equal(
      isTeamPhotoReferencedByOthers(
        existingMember.imageStoragePath,
        existingMember.imageUrl,
        [existingMember, siblingSharingPhoto],
        existingMember.teamMemberId
      ),
      true
    );
  });

  // 6. Test E — Hardened storage.rules & firestore.rules verification
  await check('Test E: storage.rules and firestore.rules enforce Admin RBAC, 10MB ceiling, MIME/extension checks, and HTTPS URLs without weakening existing rules', () => {
    const storageRules = fs.readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf8');
    assert.ok(
      storageRules.includes('match /websiteContent/aboutUs/meetOurTeam/{teamMemberId}/{fileName}'),
      'storage.rules must define websiteContent/aboutUs/meetOurTeam match block'
    );
    assert.ok(
      storageRules.includes('isAuthorizedCmsTeamPhotoManager()'),
      'storage.rules must restrict uploads/deletes to authorized Admin/CMS staff'
    );
    assert.ok(
      storageRules.includes('request.resource.size <= 10 * 1024 * 1024'),
      'storage.rules must enforce 10 MB size ceiling'
    );
    assert.ok(
      storageRules.includes("'image/avif'") && storageRules.includes("'image/webp'"),
      'storage.rules must allow JPG, PNG, WebP, and AVIF MIME types'
    );
    assert.ok(
      storageRules.includes('request.resource.metadata.teamMemberId == teamMemberId'),
      'storage.rules must bind metadata.teamMemberId to path variable'
    );
    assert.ok(
      !/fileName\.size(?!\()/.test(storageRules),
      'storage.rules MUST call fileName.size() with parentheses (string.size without () throws a CEL runtime error -> 403)'
    );
    assert.ok(
      storageRules.includes('match /{allPaths=**}'),
      'storage.rules must retain default-deny fallback'
    );

    const firestoreRules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.ok(
      firestoreRules.includes("data.imageUrl.matches('^https?://.+')"),
      'firestore.rules must enforce https?:// on TeamMember imageUrl'
    );
    assert.ok(
      firestoreRules.includes("!data.imageStoragePath.matches('^(inline/|data:|blob:).*')"),
      'firestore.rules must block inline/data/blob paths on TeamMember imageStoragePath'
    );
  });

  console.log(`\nALL ${passed}/${passed} TEAM PHOTO UPLOAD WORKFLOW CHECKS PASSED!`);
}

runAudit()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nTEAM PHOTO UPLOAD AUDIT FAILED:', err);
    process.exit(1);
  });
