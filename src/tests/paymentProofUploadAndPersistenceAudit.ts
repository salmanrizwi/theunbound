/**
 * ============================================================================
 * THEUNBOUND — PAYMENT PROOF UPLOAD, PERSISTENCE & VERIFICATION AUDIT SUITE
 * ============================================================================
 * Tests A–F + Firebase Storage & Firestore Security Rules Static Audit.
 * Run: npx tsx src/tests/paymentProofUploadAndPersistenceAudit.ts
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';

// Polyfill localStorage for Node.js execution of AppDatabase tests
if (typeof (globalThis as any).localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    get length() {
      return store.size;
    }
  };
}

import { AppDatabase } from '../services/db';
import {
  attachAdditionalPaymentProof,
  buildPaymentProofStoragePath,
  fetchAuthorizedPaymentProofBlob,
  loadBookingPaymentProofDocuments,
  MAX_PAYMENT_PROOF_SIZE_BYTES,
  PaymentProofBinaryAdapter,
  PaymentProofBookingSyncAdapter,
  PaymentProofMetadataAdapter,
  PaymentProofServiceAdapters,
  replacePaymentProofDocument,
  resolvePaymentProofPermissions,
  retryRecoverablePaymentProofDraft,
  safelyCleanupOrphanedPaymentProofStorage,
  uploadNewPaymentWithProof,
  validatePaymentProofFile,
  verifyBookingPaymentWithProofAudit
} from '../services/paymentProofService';
import { Booking, BookingPaymentProofDocument, User } from '../types';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` -> ${detail}` : ''}`);
  }
}

// ============================================================================
// REAL BINARY FIXTURES WITH VALID MAGIC BYTES
// ============================================================================

function makePdfBytes(tag = 'TEST'): Uint8Array {
  const text = `%PDF-1.4\n% TheUnbound Remittance Slip ${tag}\n1 0 obj<<>>endobj\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

function makeJpegBytes(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

function makePngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
  ]);
}

function makeWebpBytes(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20
  ]);
}

function makeHeicBytes(): Uint8Array {
  return new Uint8Array([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x68, 0x65, 0x69, 0x63, // heic
    0x00, 0x00, 0x00, 0x00
  ]);
}

// ============================================================================
// DETERMINISTIC IN-MEMORY FIREBASE STORAGE + FIRESTORE HARNESS
// ============================================================================

interface HarnessState {
  storageObjects: Map<string, { bytes: Uint8Array; mimeType: string; metadata: Record<string, string> }>;
  firestoreProofs: Map<string, Map<string, BookingPaymentProofDocument>>;
  uploadCallCount: number;
  failNextStorageCode: string | null;
  failNextMetadataOnce: boolean;
  failNextBookingSyncOnce: boolean;
  failNextVerifyOnce: boolean;
  delayStorageMs: number;
}

function createHarness(): {
  state: HarnessState;
  adapters: PaymentProofServiceAdapters;
} {
  const db = AppDatabase.getInstance();
  const state: HarnessState = {
    storageObjects: new Map(),
    firestoreProofs: new Map(),
    uploadCallCount: 0,
    failNextStorageCode: null,
    failNextMetadataOnce: false,
    failNextBookingSyncOnce: false,
    failNextVerifyOnce: false,
    delayStorageMs: 0
  };

  const binary: PaymentProofBinaryAdapter = {
    async uploadFile({ storagePath, bytes, mimeType, customMetadata, onProgress }) {
      state.uploadCallCount++;
      if (state.delayStorageMs > 0) {
        await new Promise(r => setTimeout(r, state.delayStorageMs));
      }
      if (state.failNextStorageCode) {
        const code = state.failNextStorageCode;
        state.failNextStorageCode = null;
        const err: any = new Error(`Simulated Firebase Storage failure (${code})`);
        err.code = code;
        throw err;
      }
      onProgress?.(45, Math.floor(bytes.byteLength / 2), bytes.byteLength);
      onProgress?.(100, bytes.byteLength, bytes.byteLength);
      state.storageObjects.set(storagePath, {
        bytes: new Uint8Array(bytes),
        mimeType,
        metadata: { ...customMetadata }
      });
      return {
        storagePath,
        fileSize: bytes.byteLength
      };
    },
    async downloadBlob(storagePath) {
      const clean = storagePath.replace(/^storage:\/\//i, '');
      const obj = state.storageObjects.get(clean);
      if (!obj) {
        const err: any = new Error(`Storage object not found at ${clean}`);
        err.code = 'storage/object-not-found';
        throw err;
      }
      return new Blob([obj.bytes.slice().buffer as ArrayBuffer], { type: obj.mimeType });
    },
    async deleteFile(storagePath) {
      const clean = storagePath.replace(/^storage:\/\//i, '');
      state.storageObjects.delete(clean);
    }
  };

  const metadata: PaymentProofMetadataAdapter = {
    async saveMetadata(docRecord) {
      if (state.failNextMetadataOnce) {
        state.failNextMetadataOnce = false;
        throw new Error('Simulated Firestore payment_proofs write failure');
      }
      if (!state.firestoreProofs.has(docRecord.bookingId)) {
        state.firestoreProofs.set(docRecord.bookingId, new Map());
      }
      state.firestoreProofs.get(docRecord.bookingId)!.set(docRecord.proofId, { ...docRecord });
      db.upsertPaymentProofDocumentLocal({ ...docRecord });
    },
    async updateMetadata(bookingId, proofId, patch) {
      const col = state.firestoreProofs.get(bookingId);
      const existing = col?.get(proofId);
      if (!existing) throw new Error(`Proof metadata ${proofId} not found`);
      const updated = { ...existing, ...patch } as BookingPaymentProofDocument;
      col!.set(proofId, updated);
      db.upsertPaymentProofDocumentLocal(updated);
    },
    async listByBooking(bookingId) {
      const col = state.firestoreProofs.get(bookingId);
      const list = col ? Array.from(col.values()).map(d => ({ ...d })) : [];
      db.mergePaymentProofDocumentsLocal(bookingId, list);
      return list;
    },
    async countStoragePathReferences(bookingId, storagePath, excludeProofId) {
      const col = state.firestoreProofs.get(bookingId);
      if (!col) return 0;
      const clean = storagePath.replace(/^storage:\/\//i, '');
      return Array.from(col.values()).filter(
        d => d.proofId !== excludeProofId && d.storagePath.replace(/^storage:\/\//i, '') === clean
      ).length;
    }
  };

  const bookingSync: PaymentProofBookingSyncAdapter = {
    async addPaymentTransaction(bookingId, paymentPayload, user) {
      if (state.failNextBookingSyncOnce) {
        state.failNextBookingSyncOnce = false;
        return { ok: false, error: 'Simulated Firestore booking doc update rejection' };
      }
      return db.addBookingPaymentTrancheAsync(bookingId, paymentPayload, user);
    },
    async syncPaymentProofSummary(bookingId, paymentId, patch, user) {
      if (state.failNextBookingSyncOnce) {
        state.failNextBookingSyncOnce = false;
        return { ok: false, error: 'Simulated Firestore booking summary sync failure' };
      }
      return db.syncBookingPaymentProofSummaryAsync(bookingId, paymentId, patch, user);
    },
    async verifyPaymentTransaction(bookingId, paymentId, status, notes, user) {
      if (state.failNextVerifyOnce) {
        state.failNextVerifyOnce = false;
        return { ok: false, error: 'Simulated Firestore verification write timeout' };
      }
      return db.verifyBookingPaymentAsync(bookingId, paymentId, status, notes, user);
    }
  };

  return { state, adapters: { binary, metadata, bookingSync } };
}

// ============================================================================
// TEST USERS & BOOKING FIXTURE
// ============================================================================

const adminUser: User = {
  id: 'usr-admin-business',
  name: 'TheUnbound Admin',
  email: 'business@theunbound.in',
  role: 'ADMIN',
  userType: 'ADMIN',
  approvalStatus: 'APPROVED',
  status: 'ACTIVE'
} as unknown as User;

const b2bAgentUser: User = {
  id: 'usr-b2b-agent-1',
  name: 'External Travel Agent',
  email: 'agent@partneragency.in',
  role: 'AGENT',
  userType: 'B2B_AGENT',
  approvalStatus: 'APPROVED',
  status: 'ACTIVE'
} as unknown as User;

function seedMultiTrancheBooking(bookingId: string): Booking {
  const db = AppDatabase.getInstance();
  const now = new Date().toISOString();
  const booking: Booking = {
    id: bookingId,
    bookingReference: `TU-TEST-${bookingId.slice(-6).toUpperCase()}`,
    status: 'NEW',
    paymentStatus: 'PENDING_PAYMENT',
    currency: 'INR',
    totalAmount: 165000,
    original_selling_price: 165000,
    current_selling_price: 165000,
    amountPaid: 0,
    paidAmount: 0,
    balanceDue: 165000,
    pendingPaymentAmount: 165000,
    createdAt: now,
    updatedAt: now,
    travelStartDate: '2026-10-15',
    travelEndDate: '2026-10-22',
    paxCount: 4,
    customer: {
      leadTravelerName: 'Aarav Sharma',
      email: 'aarav@example.com',
      phone: '+91-9800000000',
      nationality: 'Indian'
    },
    items: [],
    passengers: [],
    paymentProofs: [],
    paymentSchedule: {
      scheduleId: `sched_${bookingId}`,
      currency: 'INR',
      totalAmount: 165000,
      installments: [
        {
          id: 'tranche_advance',
          sequence: 1,
          title: 'Advance Deposit',
          dueDate: '2026-08-01',
          amount: 50000,
          paidAmount: 0,
          remainingAmount: 50000,
          status: 'PENDING'
        },
        {
          id: 'tranche_second',
          sequence: 2,
          title: 'Second Instalment',
          dueDate: '2026-09-01',
          amount: 75000,
          paidAmount: 0,
          remainingAmount: 75000,
          status: 'PENDING'
        },
        {
          id: 'tranche_final',
          sequence: 3,
          title: 'Final Payment',
          dueDate: '2026-10-01',
          amount: 40000,
          paidAmount: 0,
          remainingAmount: 40000,
          status: 'PENDING'
        }
      ],
      createdAt: now,
      updatedAt: now
    } as any
  } as unknown as Booking;

  db.saveBooking(booking, adminUser);
  return db.getBookingById(bookingId, adminUser)!;
}

// ============================================================================
// RUNNER
// ============================================================================

async function runTests() {
  const db = AppDatabase.getInstance();
  console.log('\n====================================================================');
  console.log('THEUNBOUND — PAYMENT PROOF UPLOAD & PERSISTENCE AUDIT SUITE (A–F)');
  console.log('====================================================================\n');

  // --------------------------------------------------------------------------
  // TEST A: SINGLE PDF PAYMENT PROOF
  // --------------------------------------------------------------------------
  console.log('TEST A — Single PDF Payment Proof (Upload, Persistence, Reload, Download)');
  {
    const { state, adapters } = createHarness();
    const bookingId = `bkg_test_a_${Date.now()}`;
    const booking = seedMultiTrancheBooking(bookingId);
    const stages: string[] = [];

    const res = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Advance Deposit',
        paymentScheduleId: booking.paymentSchedule?.scheduleId,
        trancheId: 'tranche_advance',
        trancheTitle: 'Advance Deposit',
        paymentDate: '2026-07-20',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'HDFC-UTR-990011',
        file: makePdfBytes('ADVANCE'),
        originalFileName: 'HDFC Wire Advice #1.pdf',
        mimeType: 'application/pdf',
        onProgress: p => stages.push(p.stage)
      },
      adapters
    );

    assert(res.success === true, 'PDF upload succeeded end-to-end');
    assert(Boolean(res.proof?.storagePath), 'Deterministic Storage path persisted');
    assert(
      /^bookings\/[^/]+\/payments\/[^/]+\/proofs\/[^/]+\/.+\.pdf$/.test(res.proof?.storagePath || ''),
      'Storage path matches bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{fileName}',
      res.proof?.storagePath
    );
    assert(state.storageObjects.has(res.proof!.storagePath), 'Binary PDF object exists in Firebase Storage');
    assert(stages.includes('UPLOADING_STORAGE') && stages.includes('SAVING_METADATA') && stages.includes('COMPLETED'), 'Upload lifecycle progressed through Storage -> Metadata -> Completed');

    // Verify ZERO Base64 / blob: in Booking record
    const savedBooking = db.getBookingById(bookingId, adminUser)!;
    const savedPayment = savedBooking.paymentProofs?.[0];
    assert(Boolean(savedPayment), 'Booking paymentProofs contains the new payment record');
    assert(
      !String(savedPayment?.proofFileUrl || '').startsWith('data:') &&
        !String(savedPayment?.proofFileUrl || '').startsWith('blob:'),
      'Booking Firestore record contains ZERO Base64 or blob: URLs',
      savedPayment?.proofFileUrl
    );
    assert(savedPayment?.storagePath === res.proof?.storagePath, 'Booking payment pointer references Storage path');
    assert(savedPayment?.verificationStatus === 'PENDING_VERIFICATION', 'Uploaded proof defaults to PENDING_VERIFICATION (not auto-verified)');
    assert(savedBooking.amountPaid === 0, 'Uploading proof does NOT mutate verified paid amount');

    // Simulate hard page refresh (clear local cache mirror, re-hydrate from Firestore)
    db.clearPaymentProofDocumentsCache(bookingId);
    assert(db.getPaymentProofDocumentsLocal(bookingId).length === 0, 'Local proof cache cleared to simulate page reload');
    const hydrated = await loadBookingPaymentProofDocuments(bookingId, adapters);
    assert(hydrated.length === 1 && hydrated[0].proofId === res.proof!.proofId, 'Proof metadata persists and hydrates cleanly after refresh');

    // Authorized preview / download
    const downloaded = await fetchAuthorizedPaymentProofBlob(
      { booking: savedBooking, user: adminUser, storagePath: hydrated[0].storagePath },
      adapters
    );
    const downloadedHeader = new TextDecoder().decode(new Uint8Array(await downloaded.blob.arrayBuffer()).slice(0, 5));
    assert(downloadedHeader === '%PDF-', 'Authorized download returns original intact PDF binary');
  }

  // --------------------------------------------------------------------------
  // TEST B: IMAGE PAYMENT PROOFS (JPG, PNG, WebP, HEIC)
  // --------------------------------------------------------------------------
  console.log('\nTEST B — Image Payment Proofs (JPG, PNG, WebP, HEIC)');
  {
    const { state, adapters } = createHarness();
    const bookingId = `bkg_test_b_${Date.now()}`;
    const booking = seedMultiTrancheBooking(bookingId);

    const imageCases = [
      { name: 'slip_jpg.jpg', mime: 'image/jpeg', bytes: makeJpegBytes(), ext: 'jpg' },
      { name: 'slip_png.png', mime: 'image/png', bytes: makePngBytes(), ext: 'png' },
      { name: 'slip_webp.webp', mime: 'image/webp', bytes: makeWebpBytes(), ext: 'webp' },
      { name: 'slip_iphone.heic', mime: 'image/heic', bytes: makeHeicBytes(), ext: 'heic' }
    ];

    for (let i = 0; i < imageCases.length; i++) {
      const c = imageCases[i];
      const latestBooking = db.getBookingById(bookingId, adminUser)!;
      const r = await uploadNewPaymentWithProof(
        {
          booking: latestBooking,
          user: adminUser,
          amount: 10000 + i * 1000,
          currency: 'INR',
          trancheLabel: `Image Tranche ${i + 1}`,
          paymentDate: '2026-07-21',
          paymentMethod: 'BANK_TRANSFER',
          transactionRef: `IMG-REF-${i + 1}`,
          file: c.bytes,
          originalFileName: c.name,
          mimeType: c.mime
        },
        adapters
      );
      assert(r.success && r.proof?.fileExtension === c.ext, `${c.ext.toUpperCase()} proof validated, uploaded, and persisted`);
      assert(state.storageObjects.has(r.proof!.storagePath), `${c.ext.toUpperCase()} binary stored in Firebase Storage`);
    }

    const allDocs = await loadBookingPaymentProofDocuments(bookingId, adapters);
    assert(allDocs.length === 4, 'All 4 image format proofs persisted in bookings/{bookingId}/payment_proofs');
  }

  // --------------------------------------------------------------------------
  // TEST C: MULTI-TRANCHE ASSOCIATION (3 TRANCHES ISOLATION & PERSISTENCE)
  // --------------------------------------------------------------------------
  console.log('\nTEST C — Multi-Tranche Association (₹50,000 + ₹75,000 + ₹40,000)');
  {
    const { adapters } = createHarness();
    const bookingId = `bkg_test_c_${Date.now()}`;
    seedMultiTrancheBooking(bookingId);

    const tranches = [
      { id: 'tranche_advance', title: 'Advance Deposit', amount: 50000, ref: 'UTR-ADV-50K', file: 'advance_50k.pdf' },
      { id: 'tranche_second', title: 'Second Instalment', amount: 75000, ref: 'UTR-SEC-75K', file: 'second_75k.pdf' },
      { id: 'tranche_final', title: 'Final Payment', amount: 40000, ref: 'UTR-FIN-40K', file: 'final_40k.pdf' }
    ];

    const createdPaymentIds: string[] = [];
    for (const t of tranches) {
      const currentBooking = db.getBookingById(bookingId, adminUser)!;
      const r = await uploadNewPaymentWithProof(
        {
          booking: currentBooking,
          user: adminUser,
          amount: t.amount,
          currency: 'INR',
          trancheLabel: t.title,
          paymentScheduleId: currentBooking.paymentSchedule?.scheduleId,
          trancheId: t.id,
          trancheTitle: t.title,
          paymentDate: '2026-07-22',
          paymentMethod: 'WIRE_TRANSFER',
          transactionRef: t.ref,
          file: makePdfBytes(t.ref),
          originalFileName: t.file,
          mimeType: 'application/pdf'
        },
        adapters
      );
      assert(r.success && r.proof?.trancheId === t.id, `Uploaded proof bound strictly to ${t.title} (${t.id})`);
      createdPaymentIds.push(r.payment!.id);
    }

    // Verify ONLY Tranche 1 and confirm Tranche 2 & 3 remain untouched
    const bBeforeVerify = db.getBookingById(bookingId, adminUser)!;
    const docsBefore = await loadBookingPaymentProofDocuments(bookingId, adapters);
    const verifyTranche1 = await verifyBookingPaymentWithProofAudit(
      {
        booking: bBeforeVerify,
        payment: bBeforeVerify.paymentProofs![0],
        activeProofs: docsBefore,
        status: 'VERIFIED',
        notes: 'Advance ₹50,000 cleared in HDFC account',
        user: adminUser
      },
      adapters
    );
    assert(verifyTranche1.success === true, 'Verified Tranche 1 successfully');

    // Clear cache and reload
    db.clearPaymentProofDocumentsCache(bookingId);
    const reloadedDocs = await loadBookingPaymentProofDocuments(bookingId, adapters);
    const reloadedBooking = db.getBookingById(bookingId, adminUser)!;

    assert(reloadedDocs.length === 3, 'All 3 tranche proofs persist after reload');
    const doc1 = reloadedDocs.find(d => d.trancheId === 'tranche_advance')!;
    const doc2 = reloadedDocs.find(d => d.trancheId === 'tranche_second')!;
    const doc3 = reloadedDocs.find(d => d.trancheId === 'tranche_final')!;
    assert(
      doc1.paymentId === createdPaymentIds[0] &&
        doc2.paymentId === createdPaymentIds[1] &&
        doc3.paymentId === createdPaymentIds[2],
      'Each proof remains bound to its exact paymentId & trancheId with zero cross-tranche contamination'
    );
    assert(doc1.verificationStatus === 'VERIFIED', 'Tranche 1 proof marked VERIFIED');
    assert(
      doc2.verificationStatus === 'PENDING_VERIFICATION' && doc3.verificationStatus === 'PENDING_VERIFICATION',
      'Tranche 2 and Tranche 3 proofs remain PENDING_VERIFICATION without disturbance'
    );
    assert(reloadedBooking.amountPaid === 50000 && reloadedBooking.balanceDue === 115000, 'Booking verified paid ledger equals ₹50,000 and balance ₹115,000');
  }

  // --------------------------------------------------------------------------
  // TEST D: MULTIPLE PROOFS ATTACHED TO A SINGLE PAYMENT TRANSACTION
  // --------------------------------------------------------------------------
  console.log('\nTEST D — Multiple Proofs Attached to a Single Payment Transaction');
  {
    const { adapters } = createHarness();
    const bookingId = `bkg_test_d_${Date.now()}`;
    const booking = seedMultiTrancheBooking(bookingId);

    const first = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Advance Deposit',
        trancheId: 'tranche_advance',
        paymentDate: '2026-07-23',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'MULTI-PROOF-001',
        file: makePdfBytes('SLIP_1'),
        originalFileName: 'bank_swift_page1.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(first.success === true, 'Initial proof uploaded for payment');

    const latestBooking = db.getBookingById(bookingId, adminUser)!;
    const second = await attachAdditionalPaymentProof(
      {
        booking: latestBooking,
        payment: first.payment!,
        user: adminUser,
        file: makePngBytes(),
        originalFileName: 'neft_confirmation_screenshot.png',
        mimeType: 'image/png'
      },
      adapters
    );
    assert(second.success === true, 'Second proof attached to same paymentId');

    const docs = (await loadBookingPaymentProofDocuments(bookingId, adapters)).filter(
      d => d.paymentId === first.payment!.id && d.isCurrent
    );
    assert(docs.length === 2, 'Both proofs are independently persisted and retrieved for the same paymentId');
    assert(
      db.getBookingById(bookingId, adminUser)!.paymentProofs![0].proofCount === 2,
      'Booking payment summary proofCount updated to 2'
    );
  }

  // --------------------------------------------------------------------------
  // TEST E: FAILURE, VALIDATION & RECOVERY SCENARIOS
  // --------------------------------------------------------------------------
  console.log('\nTEST E — Failure, Validation, Recovery & Safe Orphan Cleanup');
  {
    const { state, adapters } = createHarness();
    const bookingId = `bkg_test_e_${Date.now()}`;
    const booking = seedMultiTrancheBooking(bookingId);

    // 1. Unsupported extension
    const badExt = await validatePaymentProofFile({
      file: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      originalFileName: 'malware.exe',
      mimeType: 'application/octet-stream'
    });
    assert(!badExt.valid && badExt.errorCategory === 'UNSUPPORTED_FORMAT', 'Unsupported file extension rejected with UNSUPPORTED_FORMAT');

    // 2. Disguised/corrupted file (claims .pdf but wrong magic bytes)
    const fakePdf = await validatePaymentProofFile({
      file: new TextEncoder().encode('<html>not a pdf</html>'),
      originalFileName: 'fake_receipt.pdf',
      mimeType: 'application/pdf'
    });
    assert(!fakePdf.valid && fakePdf.errorCategory === 'CORRUPTED_FILE', 'Disguised PDF failing magic-byte check rejected with CORRUPTED_FILE');

    // 3. Oversized file (> 15 MB)
    const oversized = await validatePaymentProofFile({
      file: new Uint8Array(MAX_PAYMENT_PROOF_SIZE_BYTES + 1024),
      originalFileName: 'huge_scan.pdf',
      mimeType: 'application/pdf'
    });
    assert(!oversized.valid && oversized.errorCategory === 'FILE_TOO_LARGE', 'Oversized >15 MB file rejected with FILE_TOO_LARGE');

    // 4. Storage permission denied -> zero ghost record in booking
    state.failNextStorageCode = 'storage/unauthorized';
    const permErr = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 25000,
        currency: 'INR',
        trancheLabel: 'Perm Test',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'PERM-FAIL-01',
        file: makePdfBytes('PERM'),
        originalFileName: 'perm_test.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(!permErr.success && permErr.errorCategory === 'PERMISSION_DENIED', 'Storage unauthorized mapped to PERMISSION_DENIED');
    assert((db.getBookingById(bookingId, adminUser)!.paymentProofs || []).length === 0, 'Failed Storage upload leaves ZERO ghost payment records');

    // 5. Network failure
    state.failNextStorageCode = 'storage/network-offline';
    const netErr = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 25000,
        currency: 'INR',
        trancheLabel: 'Net Test',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'NET-FAIL-01',
        file: makePdfBytes('NET'),
        originalFileName: 'net_test.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(!netErr.success && netErr.errorCategory === 'NETWORK_FAILURE', 'Offline Storage error mapped to NETWORK_FAILURE');

    // 6. Storage succeeds -> Firestore metadata fails -> recoverable draft -> retry succeeds WITHOUT re-uploading!
    const uploadsBefore = state.uploadCallCount;
    state.failNextMetadataOnce = true;
    const metaFail = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Recoverable Tranche',
        trancheId: 'tranche_advance',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'RECOVER-META-01',
        file: makePdfBytes('RECOVER'),
        originalFileName: 'recoverable_slip.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(
      !metaFail.success &&
        metaFail.errorCategory === 'METADATA_SAVE_FAILED' &&
        Boolean(metaFail.recoverableDraft),
      'Firestore metadata failure returns RecoverablePaymentProofDraft while retaining Storage object'
    );
    assert(state.uploadCallCount === uploadsBefore + 1, 'Storage upload executed once');

    const retried = await retryRecoverablePaymentProofDraft(metaFail.recoverableDraft!, adminUser, adapters);
    assert(retried.success === true, 'Retry persisted metadata and attached payment cleanly');
    assert(state.uploadCallCount === uploadsBefore + 1, 'Retry did NOT re-upload binary to Firebase Storage');
    assert(db.getBookingById(bookingId, adminUser)!.paymentProofs?.length === 1, 'Exactly one payment record created (zero duplicates)');

    // 7. Duplicate submission guard (idempotent replay)
    const replay = await uploadNewPaymentWithProof(
      {
        booking: db.getBookingById(bookingId, adminUser)!,
        user: adminUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Recoverable Tranche',
        trancheId: 'tranche_advance',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'RECOVER-META-01',
        file: makePdfBytes('RECOVER'),
        originalFileName: 'recoverable_slip.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(replay.success && replay.idempotentReplay === true, 'Duplicate submission replayed idempotently without creating duplicate records');

    // 8. Concurrent duplicate submission in-flight blocked
    state.delayStorageMs = 40;
    const inflight1Promise = uploadNewPaymentWithProof(
      {
        booking: db.getBookingById(bookingId, adminUser)!,
        user: adminUser,
        amount: 12000,
        currency: 'INR',
        trancheLabel: 'Inflight Test',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'INFLIGHT-99',
        file: makePdfBytes('INFLIGHT'),
        originalFileName: 'inflight.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    const inflight2 = await uploadNewPaymentWithProof(
      {
        booking: db.getBookingById(bookingId, adminUser)!,
        user: adminUser,
        amount: 12000,
        currency: 'INR',
        trancheLabel: 'Inflight Test',
        paymentDate: '2026-07-24',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'INFLIGHT-99',
        file: makePdfBytes('INFLIGHT'),
        originalFileName: 'inflight.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    await inflight1Promise;
    state.delayStorageMs = 0;
    assert(!inflight2.success && inflight2.errorCategory === 'DUPLICATE_SUBMISSION', 'Concurrent duplicate upload blocked with DUPLICATE_SUBMISSION');

    // 9. Replacement upload failure leaves existing v1 proof intact
    const existingPayment = db.getBookingById(bookingId, adminUser)!.paymentProofs![0];
    const existingProof = (await loadBookingPaymentProofDocuments(bookingId, adapters)).find(
      d => d.paymentId === existingPayment.id && d.isCurrent
    )!;
    state.failNextStorageCode = 'storage/retry-limit-exceeded';
    const repFail = await replacePaymentProofDocument(
      {
        booking: db.getBookingById(bookingId, adminUser)!,
        payment: existingPayment,
        previousProof: existingProof,
        user: adminUser,
        file: makePdfBytes('REP_FAIL'),
        originalFileName: 'replacement_v2.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(!repFail.success, 'Failed replacement returns error');
    const afterRepFail = (await loadBookingPaymentProofDocuments(bookingId, adapters)).find(
      d => d.proofId === existingProof.proofId
    )!;
    assert(afterRepFail.isCurrent === true && state.storageObjects.has(existingProof.storagePath), 'Failed replacement leaves existing v1 proof 100% intact');

    // 10. Safe orphan cleanup refuses referenced file, deletes verified unreferenced orphan
    const refCleanup = await safelyCleanupOrphanedPaymentProofStorage(
      { booking: db.getBookingById(bookingId, adminUser)!, storagePath: existingProof.storagePath, user: adminUser },
      adapters
    );
    assert(!refCleanup.deleted && state.storageObjects.has(existingProof.storagePath), 'Safe orphan cleanup refuses to delete referenced Storage file');

    const orphanPath = buildPaymentProofStoragePath({
      bookingId,
      paymentId: 'pay_orphan',
      proofId: 'prf_orphan',
      originalFileName: 'orphan.pdf'
    });
    state.storageObjects.set(orphanPath, { bytes: makePdfBytes('ORPHAN'), mimeType: 'application/pdf', metadata: {} });
    const orphanCleanup = await safelyCleanupOrphanedPaymentProofStorage(
      { booking: db.getBookingById(bookingId, adminUser)!, storagePath: orphanPath, user: adminUser },
      adapters
    );
    assert(orphanCleanup.deleted && !state.storageObjects.has(orphanPath), 'Safe orphan cleanup removes verified unreferenced Storage object');
  }

  // --------------------------------------------------------------------------
  // TEST F: VERIFICATION WORKFLOW, REJECTION PRESERVATION & VERSIONED REPLACEMENT
  // --------------------------------------------------------------------------
  console.log('\nTEST F — Verification Workflow, RBAC, Rejection Preservation & Versioned Replacement');
  {
    const { state, adapters } = createHarness();
    const bookingId = `bkg_test_f_${Date.now()}`;
    const booking = seedMultiTrancheBooking(bookingId);

    // 1. Unauthorized external B2B Agent blocked
    const agentPerms = resolvePaymentProofPermissions(b2bAgentUser, booking);
    assert(!agentPerms.canView && !agentPerms.canUpload && !agentPerms.canVerify, 'External B2B Agent denied view/upload/verify permissions');

    const unauthUpload = await uploadNewPaymentWithProof(
      {
        booking,
        user: b2bAgentUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Unauthorized',
        paymentDate: '2026-07-25',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'UNAUTH-01',
        file: makePdfBytes('UNAUTH'),
        originalFileName: 'unauth.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(!unauthUpload.success && unauthUpload.errorCategory === 'PERMISSION_DENIED', 'External user upload rejected by RBAC');

    // 2. Admin uploads v1 proof
    const v1Res = await uploadNewPaymentWithProof(
      {
        booking,
        user: adminUser,
        amount: 50000,
        currency: 'INR',
        trancheLabel: 'Advance Deposit',
        trancheId: 'tranche_advance',
        paymentDate: '2026-07-25',
        paymentMethod: 'WIRE_TRANSFER',
        transactionRef: 'VER-FLOW-01',
        file: makePdfBytes('V1_BLURRY'),
        originalFileName: 'slip_v1_blurry.pdf',
        mimeType: 'application/pdf'
      },
      adapters
    );
    assert(v1Res.success === true, 'v1 proof uploaded');
    assert(db.getBookingById(bookingId, adminUser)!.amountPaid === 0, 'Unverified v1 proof does NOT credit paid ledger');

    // 3. Reject without reason blocked
    const b1 = db.getBookingById(bookingId, adminUser)!;
    const docs1 = await loadBookingPaymentProofDocuments(bookingId, adapters);
    const badReject = await verifyBookingPaymentWithProofAudit(
      {
        booking: b1,
        payment: b1.paymentProofs![0],
        activeProofs: docs1,
        status: 'REJECTED',
        notes: 'no',
        user: adminUser
      },
      adapters
    );
    assert(!badReject.success && badReject.errorCategory === 'VALIDATION_FAILED', 'Rejecting proof without clear reason is blocked');

    // 4. Reject with valid reason preserves document & history
    const goodReject = await verifyBookingPaymentWithProofAudit(
      {
        booking: b1,
        payment: b1.paymentProofs![0],
        activeProofs: docs1,
        status: 'REJECTED',
        notes: 'Bank UTR number is cropped and unreadable on page 1',
        user: adminUser
      },
      adapters
    );
    assert(goodReject.success === true, 'Proof rejected with clear reason');
    assert(state.storageObjects.has(v1Res.proof!.storagePath), 'Rejected v1 proof binary preserved in Firebase Storage (never deleted)');
    const docsAfterReject = await loadBookingPaymentProofDocuments(bookingId, adapters);
    assert(
      docsAfterReject[0].verificationStatus === 'REJECTED' &&
        docsAfterReject[0].rejectionReason?.includes('UTR number'),
      'Rejected proof metadata retains REJECTED status and rejectionReason'
    );

    // 5. Upload versioned replacement v2 -> preserves v1 in history, sets v2 as current
    const b2 = db.getBookingById(bookingId, adminUser)!;
    const v2Res = await replacePaymentProofDocument(
      {
        booking: b2,
        payment: b2.paymentProofs![0],
        previousProof: docsAfterReject[0],
        user: adminUser,
        file: makePdfBytes('V2_CLEAR'),
        originalFileName: 'slip_v2_clear_swift.pdf',
        mimeType: 'application/pdf',
        replaceReason: 'Uploaded full uncropped SWIFT MT103 PDF'
      },
      adapters
    );
    assert(v2Res.success && v2Res.proof?.documentVersion === 2, 'Replacement proof uploaded as v2');

    const docsAfterV2 = await loadBookingPaymentProofDocuments(bookingId, adapters);
    const oldV1 = docsAfterV2.find(d => d.proofId === v1Res.proof!.proofId)!;
    const newV2 = docsAfterV2.find(d => d.proofId === v2Res.proof!.proofId)!;
    assert(
      oldV1.isCurrent === false &&
        oldV1.replacedByProofId === newV2.proofId &&
        state.storageObjects.has(oldV1.storagePath),
      'v1 marked non-current with replacedByProofId while preserving v1 file & history'
    );
    assert(
      newV2.isCurrent === true &&
        newV2.verificationStatus === 'PENDING_VERIFICATION' &&
        newV2.replacesProofId === oldV1.proofId,
      'v2 is active current proof with PENDING_VERIFICATION status'
    );

    // 6. Simulated Firestore failure during verification does NOT mutate ledger
    state.failNextVerifyOnce = true;
    const b3 = db.getBookingById(bookingId, adminUser)!;
    const failVerify = await verifyBookingPaymentWithProofAudit(
      {
        booking: b3,
        payment: b3.paymentProofs![0],
        activeProofs: docsAfterV2,
        status: 'VERIFIED',
        notes: 'Cleared in bank',
        user: adminUser
      },
      adapters
    );
    assert(!failVerify.success && db.getBookingById(bookingId, adminUser)!.amountPaid === 0, 'Failed verification leaves payment ledger untouched');

    // 7. Successful verification updates ledger & v2 proof status
    const okVerify = await verifyBookingPaymentWithProofAudit(
      {
        booking: db.getBookingById(bookingId, adminUser)!,
        payment: db.getBookingById(bookingId, adminUser)!.paymentProofs![0],
        activeProofs: docsAfterV2,
        status: 'VERIFIED',
        notes: 'Confirmed ₹50,000 settled via SWIFT MT103',
        user: adminUser
      },
      adapters
    );
    assert(okVerify.success === true, 'v2 proof verified successfully');
    const finalBooking = db.getBookingById(bookingId, adminUser)!;
    assert(
      finalBooking.amountPaid === 50000 && finalBooking.paymentStatus === 'PARTIALLY_PAID',
      'Verified payment updates booking amountPaid (₹50,000) and paymentStatus (PARTIALLY_PAID)'
    );
    const finalDocs = await loadBookingPaymentProofDocuments(bookingId, adapters);
    assert(
      finalDocs.find(d => d.proofId === newV2.proofId)?.verificationStatus === 'VERIFIED',
      'v2 metadata document marked VERIFIED'
    );
  }

  // --------------------------------------------------------------------------
  // SECURITY RULES STATIC AUDIT
  // --------------------------------------------------------------------------
  console.log('\nSECURITY RULES AUDIT — storage.rules & firestore.rules');
  {
    const storageRules = fs.readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf8');
    const firestoreRules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

    assert(
      storageRules.includes('match /bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{fileName}'),
      'storage.rules defines dedicated match block for bookings/{bookingId}/payments/{paymentId}/proofs/{proofId}/{fileName}'
    );
    assert(
      storageRules.includes('request.resource.size <= 15 * 1024 * 1024') &&
        storageRules.includes('isValidPaymentProofMime()') &&
        storageRules.includes('isValidPaymentProofFilename(fileName)'),
      'storage.rules enforces 15 MB size limit, MIME allowlist, and extension validation'
    );
    assert(
      storageRules.includes('allow update: if false; // Disallow in-place overwrite so replaced/rejected remittance slips remain immutable'),
      'storage.rules disallows in-place overwrite on payment proofs'
    );
    assert(
      storageRules.includes('request.resource.metadata.uploadedByUid == request.auth.uid'),
      'storage.rules enforces uploader UID ownership metadata binding'
    );

    assert(
      firestoreRules.includes('match /payment_proofs/{proofId}'),
      'firestore.rules defines bookings/{bookingId}/payment_proofs/{proofId} subcollection'
    );
    assert(
      firestoreRules.includes('isValidBookingPaymentProofDocument(request.resource.data, bookingId, proofId)') &&
        firestoreRules.includes('canVerifyBookingPaymentProofs()') &&
        firestoreRules.includes("!data.downloadUrl.matches('^data:.*')") &&
        firestoreRules.includes("data.storagePath.matches('^bookings/[^/]+/passengers/payment_[^/]+/documents/[^/]+/.+$')"),
      'firestore.rules validates schema, blocks Base64 data URIs, accepts canonical & compat booking Storage paths, and separates verification rights'
    );
  }

  console.log('\n====================================================================');
  console.log(`AUDIT RESULT: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
