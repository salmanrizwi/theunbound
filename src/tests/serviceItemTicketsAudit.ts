/**
 * Automated Acceptance & Security Audit Suite:
 * Booking Management — Multiple Ticket Uploads for Each Confirmed Service & Product
 *
 * Covers all 16 acceptance test cases:
 *  TC1  Single PDF ticket upload against confirmed Service Item
 *  TC2  Multiple PDF tickets against the same Service Item
 *  TC3  Mixed formats (JPG, PDF, XLSX) against the same Service Item + safe XLSX preview
 *  TC4  Multi-Service-Item isolation within the same booking
 *  TC5  Persistence across page refresh / cache clear & booking reopen
 *  TC6  Persistence across logout / re-login
 *  TC7  Ticket attachment preserved after reordering Service Item within day
 *  TC8  Ticket attachment preserved after moving Service Item to another itinerary day
 *  TC9  Rename / edit Title & Description persists & records audit
 *  TC10 Authenticated Preview & Download returns exact original unmodified bytes (no public URLs)
 *  TC11 Replace ticket preserves previous version & Storage file with version history
 *  TC12 Delete single ticket removes only selected ticket, preserves siblings & audit record
 *  TC13 Strict validation rejects unsupported, 0-byte, oversized, spoofed, and corrupted files
 *  TC14 2-phase failure handling: Storage fail, Firestore fail + orphan rollback, & metadata retry
 *  TC15 Confirmation guard & lifecycle preservation (Unconfirmed / Amended / Cancelled)
 *  TC16 RBAC (Admin vs Team Member vs B2B Agent vs Buyer), sanitizer isolation, deduplication & voucher separation
 */

import fs from 'fs';
import path from 'path';
import * as XLSX from 'xlsx';
import { Booking, ServiceItemTicketDocument, User } from '../types';
import { AppDatabase } from '../services/db';
import {
  FIREBASE_PROJECT_ID,
  FIREBASE_STORAGE_BUCKET,
  getFirebaseStorageConfigStatus,
  probeFirebaseStorageBucketAsync,
  resetFirebaseStorageBucketProbeCache
} from '../services/firebase';
import {
  buildServiceItemTicketStorageLocation,
  buildServiceItemTicketStoragePath,
  ClassifiedTicketUploadError,
  classifyFirebaseStorageError,
  clearSessionTicketBinaryCache,
  deleteServiceItemTicketAsync,
  discardRecoverableServiceItemTicketDraftAsync,
  evaluateServiceItemTicketEligibility,
  fetchServiceItemTicketBlobAsync,
  getTicketFormatDisplayLabel,
  listBookingServiceItemTicketsAsync,
  listServiceItemTicketsAsync,
  MAX_SERVICE_ITEM_TICKET_SIZE_BYTES,
  normalizeTicketStoragePath,
  parseXlsxBlobForSafePreviewAsync,
  renameServiceItemTicketAsync,
  replaceServiceItemTicketAsync,
  resolveTicketAttachmentKind,
  resolveTicketDownloadFilename,
  retrySaveServiceItemTicketMetadataAsync,
  sanitizeTicketFilename,
  ServiceItemTicketBinaryAdapter,
  ServiceItemTicketMetadataAdapter,
  ServiceItemTicketServiceDeps,
  ServiceItemTicketUploadHandle,
  ServiceItemTicketUploadProgress,
  uploadMultipleServiceItemTicketsAsync,
  uploadServiceItemTicketAsync,
  validateDownloadedTicketBytes,
  validateServiceItemTicketFileAsync
} from '../services/serviceItemTicketService';
import { serviceItemTicketUploadStore } from '../services/serviceItemTicketUploadStore';
import {
  applyBookingServiceItemArrangement,
  moveServiceItemToDay,
  reorderServiceItemWithinDay
} from '../services/bookingOperationsSyncService';
import { sanitizeBookingForAgent } from '../utils/customerQuoteSanitizer';
import {
  canUserAccessBookingForTickets,
  resolveServiceItemTicketPermissions
} from '../services/permissionEngine';
import {
  buildSafeContentDispositionHeader,
  evaluateServiceItemTicketAuthorization,
  normalizeAndValidateTicketStoragePath,
  validateRetrievedTicketPayload
} from '../../server/serviceItemTicketAuthService';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (!condition) {
    failed += 1;
    console.error(`  [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runCase(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  } catch (err: any) {
    if (!String(err?.message || '').startsWith('Assertion failed:')) {
      failed += 1;
    }
    console.error(`[FAIL] ${name}: ${err?.message || err}`);
  }
}

// ----------------------------------------------------------------------------
// REAL VALID BINARY PAYLOAD FACTORIES (JPEG, PDF, XLSX)
// ----------------------------------------------------------------------------

function makeValidPdfBytes(label: string): Uint8Array {
  const content = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${label}\n%%EOF\n`;
  return new TextEncoder().encode(content);
}

function makeValidJpegBytes(seedByte = 0x42): Uint8Array {
  // Minimal valid JPEG SOI + APP0 + payload + EOI
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, seedByte, 0xff, 0xd9
  ]);
}

function makeValidXlsxBytes(sheetName: string, rows: any[][]): Uint8Array {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(out);
}

function bytesToBlob(bytes: Uint8Array, mimeType: string): Blob {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeType });
}

function uint8Equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ----------------------------------------------------------------------------
// IN-MEMORY AUTHORITATIVE STORAGE + FIRESTORE SIMULATOR FOR DETERMINISTIC TESTS
// ----------------------------------------------------------------------------

class SimulatedTicketInfra {
  public storageObjects = new Map<string, { bytes: Uint8Array; mimeType: string; metadata: Record<string, string> }>();
  public firestoreDocs = new Map<string, ServiceItemTicketDocument>(); // key: `${bookingId}/${docId}`
  public failNextStorageUpload: string | null = null;
  public failNextFirestoreCreateCount = 0;
  public failNextFirestoreCreate: string | null = null;
  public failNextStorageDelete: string | null = null;
  public storageUploadCount = 0;
  public firestoreCreateCount = 0;

  public getDeps(): ServiceItemTicketServiceDeps {
    const self = this;

    const binaryAdapter: ServiceItemTicketBinaryAdapter = {
      async uploadFile({ storagePath, bytes, mimeType, customMetadata, onProgress }) {
        self.storageUploadCount += 1;
        onProgress?.(30);
        if (self.failNextStorageUpload) {
          const msg = self.failNextStorageUpload;
          self.failNextStorageUpload = null;
          throw new Error(msg);
        }
        onProgress?.(100);
        self.storageObjects.set(storagePath, {
          bytes: bytes.slice(),
          mimeType,
          metadata: { ...customMetadata }
        });
        return { storagePath, fileSize: bytes.byteLength };
      },
      async downloadBlob(storagePath, mimeType) {
        const obj = self.storageObjects.get(storagePath);
        if (!obj) throw new Error(`Storage object not found: ${storagePath}`);
        return new Blob([obj.bytes.slice().buffer as ArrayBuffer], { type: obj.mimeType || mimeType });
      },
      async deleteFile(storagePath) {
        if (self.failNextStorageDelete) {
          const msg = self.failNextStorageDelete;
          self.failNextStorageDelete = null;
          throw new Error(msg);
        }
        self.storageObjects.delete(storagePath);
      }
    };

    const metadataAdapter: ServiceItemTicketMetadataAdapter = {
      async createMetadata(docRecord) {
        self.firestoreCreateCount += 1;
        if (self.failNextFirestoreCreateCount > 0) {
          self.failNextFirestoreCreateCount -= 1;
          throw new Error(self.failNextFirestoreCreate || 'Simulated Firestore unavailable');
        }
        if (self.failNextFirestoreCreate) {
          const msg = self.failNextFirestoreCreate;
          self.failNextFirestoreCreate = null;
          throw new Error(msg);
        }
        // Assert zero Base64 / binary fields ever written to Firestore
        const serialized = JSON.stringify(docRecord);
        if (serialized.includes('dataBase64') || serialized.includes('data:application/pdf') || serialized.includes('data:image/')) {
          throw new Error('SECURITY VIOLATION: Raw file bytes/Base64 detected in Firestore metadata!');
        }
        const clone: ServiceItemTicketDocument = JSON.parse(serialized);
        self.firestoreDocs.set(`${docRecord.bookingId}/${docRecord.id}`, clone);
        AppDatabase.getInstance().upsertServiceItemTicketDocumentLocal(clone);
      },
      async updateMetadata(bookingId, documentId, patch) {
        const key = `${bookingId}/${documentId}`;
        const existing = self.firestoreDocs.get(key);
        if (!existing) throw new Error(`Firestore ticket doc not found: ${key}`);
        const updated: ServiceItemTicketDocument = { ...existing, ...patch };
        self.firestoreDocs.set(key, updated);
        AppDatabase.getInstance().upsertServiceItemTicketDocumentLocal(updated);
      },
      async listByBooking(bookingId) {
        const out: ServiceItemTicketDocument[] = [];
        self.firestoreDocs.forEach(doc => {
          if (doc.bookingId === bookingId) out.push({ ...doc });
        });
        AppDatabase.getInstance().mergeServiceItemTicketDocumentsLocal(bookingId, out);
        return out;
      },
      async listByServiceItem(bookingId, serviceItemId) {
        const out: ServiceItemTicketDocument[] = [];
        self.firestoreDocs.forEach(doc => {
          if (doc.bookingId === bookingId && doc.serviceItemId === serviceItemId) {
            out.push({ ...doc });
          }
        });
        return out;
      }
    };

    return { binaryAdapter, metadataAdapter };
  }
}

// ----------------------------------------------------------------------------
// TEST USERS & FIXTURE BOOKING
// ----------------------------------------------------------------------------

const adminUser: User = {
  id: 'usr-admin-1',
  name: 'Operations Admin',
  displayName: 'Operations Admin',
  email: 'business@theunbound.in',
  role: 'ADMIN',
  userType: 'ADMIN',
  approvalStatus: 'APPROVED'
} as User;

const teamMemberNoDelete: User = {
  id: 'usr-team-1',
  name: 'Tokyo Ops Coordinator',
  displayName: 'Tokyo Ops Coordinator',
  email: 'ops@theunbound.in',
  role: 'TEAM_MEMBER',
  userType: 'TEAM_MEMBER',
  approvalStatus: 'APPROVED',
  permissions: {
    bookingOperations: {
      view_service_item_tickets: true,
      upload_service_item_tickets: true,
      edit_service_item_tickets: true,
      replace_service_item_tickets: true,
      delete_service_item_tickets: false
    }
  } as any
} as User;

const b2bAgentUser: User = {
  id: 'usr-agent-1',
  name: 'Apex Travel Agency',
  email: 'agent@apextravel.com',
  role: 'B2B_AGENT',
  userType: 'B2B_AGENT',
  approvalStatus: 'APPROVED'
} as User;

const buyerUser: User = {
  id: 'usr-buyer-1',
  name: 'Direct Buyer',
  email: 'buyer@example.com',
  role: 'BUYER',
  userType: 'BUYER',
  approvalStatus: 'APPROVED'
} as User;

function createFixtureBooking(): Booking {
  const now = new Date().toISOString();
  return {
    id: 'bk-tickets-audit-001',
    bookingReference: 'UB-2026-TKT01',
    status: 'CONFIRMED',
    currency: 'USD',
    totalAmount: 1850,
    createdAt: now,
    updatedAt: now,
    customer: {
      leadTravelerName: 'Aarav Mehta',
      email: 'aarav@example.com',
      phone: '+91-9810000001'
    },
    itineraryDays: [
      {
        dayId: 'day-tokyo-1',
        itineraryDayId: 'day-tokyo-1',
        dayNumber: 1,
        date: '2026-06-10',
        destinationName: 'Japan',
        hubName: 'Tokyo',
        dayTheme: 'Shibuya & Digital Art',
        narrative: 'Day 1 Tokyo arrival and iconic urban exploration.'
      },
      {
        dayId: 'day-osaka-2',
        itineraryDayId: 'day-osaka-2',
        dayNumber: 2,
        date: '2026-06-11',
        destinationName: 'Japan',
        hubName: 'Osaka',
        dayTheme: 'Osaka Heritage & Food',
        narrative: 'Day 2 Osaka castle and culinary street walk.'
      }
    ],
    items: [
      {
        id: 'svc-shibuya-kart',
        quotationItemId: 'qitem-101',
        productId: 'prod-kart',
        productName: 'Shibuya Go-Kart Experience',
        category: 'ACTIVITY',
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        itemSequence: 1,
        serviceDate: '2026-06-10',
        adults: 2,
        children: 0,
        totalPax: 2,
        currency: 'USD',
        sellingPrice: 320,
        totalSellingPrice: 320,
        netPrice: 240,
        supplierId: 'sup-tokyo-1',
        supplierName: 'Tokyo Experience DMC',
        supplierAllocationStatus: 'Supplier Confirmed',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'TK-KART-8891',
        operationalStatus: 'Confirmed'
      },
      {
        id: 'svc-teamlab-planets',
        quotationItemId: 'qitem-102',
        productId: 'prod-teamlab',
        productName: 'TeamLab Planets',
        category: 'ACTIVITY',
        itineraryDayId: 'day-tokyo-1',
        dayId: 'day-tokyo-1',
        dayNumber: 1,
        daySequence: 1,
        itemSequence: 2,
        serviceDate: '2026-06-10',
        adults: 2,
        children: 0,
        totalPax: 2,
        currency: 'USD',
        sellingPrice: 180,
        totalSellingPrice: 180,
        netPrice: 130,
        supplierId: 'sup-tokyo-1',
        supplierName: 'Tokyo Experience DMC',
        supplierAllocationStatus: 'Supplier Confirmed',
        supplierConfirmationStatus: 'Confirmed',
        supplierConfirmationRef: 'TLP-4412',
        operationalStatus: 'Confirmed'
      },
      {
        id: 'svc-osaka-pending',
        quotationItemId: 'qitem-103',
        productId: 'prod-osaka-castle',
        productName: 'Osaka Castle Private Tour',
        category: 'TOUR',
        itineraryDayId: 'day-osaka-2',
        dayId: 'day-osaka-2',
        dayNumber: 2,
        daySequence: 2,
        itemSequence: 1,
        serviceDate: '2026-06-11',
        adults: 2,
        children: 0,
        totalPax: 2,
        currency: 'USD',
        sellingPrice: 450,
        totalSellingPrice: 450,
        netPrice: 340,
        supplierId: 'sup-osaka-1',
        supplierName: 'Kansai Guides Co',
        supplierAllocationStatus: 'Sent to Supplier',
        supplierConfirmationStatus: 'Pending',
        operationalStatus: 'Pending'
      }
    ]
  } as unknown as Booking;
}

// ----------------------------------------------------------------------------
// EXECUTE ALL 16 ACCEPTANCE TEST CASES
// ----------------------------------------------------------------------------

async function main() {
  console.log('========================================================================');
  console.log('SERVICE ITEM TICKETS & ATTACHMENTS — 16-POINT ACCEPTANCE AUDIT');
  console.log('========================================================================');

  const infra = new SimulatedTicketInfra();
  const deps = infra.getDeps();
  let booking = createFixtureBooking();
  const pdf1Bytes = makeValidPdfBytes('Shibuya-Ticket-1');
  const pdf2Bytes = makeValidPdfBytes('Shibuya-Ticket-2');
  const jpg1Bytes = makeValidJpegBytes(0x77);
  const xlsx1Bytes = makeValidXlsxBytes('Guest Manifest', [
    ['Passenger Name', 'Slot', 'QR Code Ref'],
    ['Aarav Mehta', '10:30 AM', 'SHIB-001'],
    ['Diya Mehta', '10:30 AM', 'SHIB-002']
  ]);

  let tc1Doc!: ServiceItemTicketDocument;
  let tc2Doc!: ServiceItemTicketDocument;
  let tc3JpgDoc!: ServiceItemTicketDocument;
  let tc3XlsxDoc!: ServiceItemTicketDocument;
  let teamlabDoc!: ServiceItemTicketDocument;

  // TC1: Single PDF ticket upload against confirmed Service Item
  await runCase('TC1: Upload single PDF ticket against confirmed Service Item', async () => {
    const res = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'shibuya_kart_ticket_1.pdf',
        mimeType: 'application/pdf',
        title: 'Shibuya Kart Confirmation PDF',
        description: 'Present QR code 15 mins prior to slot'
      },
      adminUser,
      deps
    );
    assert(res.success && Boolean(res.document), `Upload failed: ${res.error}`);
    tc1Doc = res.document!;
    const expectedPrefix = `bookings/${booking.id}/serviceItems/svc-shibuya-kart/tickets/${tc1Doc.id}/`;
    assert(tc1Doc.storagePath.startsWith(expectedPrefix), `Unexpected storage path: ${tc1Doc.storagePath}`);
    assert(tc1Doc.serviceItemId === 'svc-shibuya-kart', 'Must link strictly by serviceItemId');
    assert(tc1Doc.quotationItemId === 'qitem-101', 'Must preserve quotationItemId');
    assert(tc1Doc.itineraryDayId === 'day-tokyo-1', 'Must preserve itineraryDayId');
    assert(tc1Doc.fileExtension === 'pdf' && tc1Doc.mimeType === 'application/pdf', 'PDF metadata mismatch');
    assert(tc1Doc.version === 1 && tc1Doc.status === 'ACTIVE', 'Initial version must be 1 ACTIVE');
    assert(infra.storageObjects.has(tc1Doc.storagePath), 'Binary must exist in Firebase Storage');
    assert(infra.firestoreDocs.has(`${booking.id}/${tc1Doc.id}`), 'Metadata must exist in Firestore');
  });

  // TC2: Multiple PDF tickets uploaded against same Service Item
  await runCase('TC2: Upload multiple PDF tickets against same Service Item', async () => {
    const res = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf2Bytes, 'application/pdf'),
        originalFilename: 'shibuya_kart_ticket_2.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      deps
    );
    assert(res.success && Boolean(res.document), `Second PDF upload failed: ${res.error}`);
    tc2Doc = res.document!;
    assert(tc2Doc.id !== tc1Doc.id, 'Each uploaded ticket must have a unique documentId');
    assert(tc2Doc.title === 'shibuya kart ticket 2', `Default title derivation mismatch: ${tc2Doc.title}`);
    const list = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(list.length === 2, `Expected 2 PDF tickets, got ${list.length}`);
  });

  // TC3: Mixed file formats (JPG + PDF + XLSX) on same Service Item + safe XLSX preview
  await runCase('TC3: Upload mixed formats (JPG + XLSX) simultaneously alongside PDFs + XLSX preview', async () => {
    const results = await uploadMultipleServiceItemTicketsAsync(
      [
        {
          file: bytesToBlob(jpg1Bytes, 'image/jpeg'),
          originalFilename: 'shibuya_qr_pass.jpg',
          mimeType: 'image/jpeg',
          title: 'QR Entry Pass Photo'
        },
        {
          file: bytesToBlob(xlsx1Bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
          originalFilename: 'shibuya_pax_manifest.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          title: 'Passenger Manifest Sheet'
        }
      ],
      booking,
      'svc-shibuya-kart',
      adminUser,
      deps
    );
    assert(results.every(r => r.success && r.document), 'All mixed-format uploads must succeed');
    tc3JpgDoc = results[0].document!;
    tc3XlsxDoc = results[1].document!;
    assert(tc3JpgDoc.fileExtension === 'jpg' && tc3JpgDoc.mimeType === 'image/jpeg', 'JPG format check');
    assert(
      tc3XlsxDoc.fileExtension === 'xlsx' &&
        tc3XlsxDoc.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'XLSX format check'
    );

    const list = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(list.length === 4, `Expected 4 tickets (2 PDF + 1 JPG + 1 XLSX), got ${list.length}`);

    // Verify safe XLSX preview parser
    const dl = await fetchServiceItemTicketBlobAsync(tc3XlsxDoc, adminUser, 'PREVIEW', deps);
    assert(dl.success && Boolean(dl.blob), 'XLSX preview download failed');
    const parsed = await parseXlsxBlobForSafePreviewAsync(dl.blob!);
    assert(parsed.sheets.length === 1 && parsed.sheets[0].name === 'Guest Manifest', 'XLSX sheet name mismatch');
    assert(parsed.sheets[0].rows[1][0] === 'Aarav Mehta', 'XLSX cell content mismatch');
  });

  // TC4: Multiple Service Items in same booking maintain isolated ticket lists
  await runCase('TC4: Multiple Service Items in same booking maintain strict isolation', async () => {
    const res = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-teamlab-planets',
        file: bytesToBlob(makeValidPdfBytes('TeamLab-Entry'), 'application/pdf'),
        originalFilename: 'teamlab_planets_entry.pdf',
        mimeType: 'application/pdf',
        title: 'TeamLab Timed Entry Pass'
      },
      adminUser,
      deps
    );
    assert(res.success && Boolean(res.document), 'TeamLab ticket upload failed');
    teamlabDoc = res.document!;

    const kartTickets = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    const teamlabTickets = await listServiceItemTicketsAsync(booking.id, 'svc-teamlab-planets', adminUser, deps);
    assert(kartTickets.length === 4, `Shibuya Kart must have 4 tickets, got ${kartTickets.length}`);
    assert(teamlabTickets.length === 1, `TeamLab must have 1 ticket, got ${teamlabTickets.length}`);
    assert(teamlabTickets[0].id === teamlabDoc.id, 'TeamLab ticket ID mismatch');
    assert(kartTickets.every(t => t.serviceItemId === 'svc-shibuya-kart'), 'No cross-item leakage allowed');
  });

  // TC5: Persistence across page refresh & booking reopen (clear local memory cache -> reload from Firestore)
  await runCase('TC5: Persistence across page refresh & booking reopen', async () => {
    AppDatabase.getInstance().clearServiceItemTicketDocumentsCache();
    clearSessionTicketBinaryCache();
    assert(
      AppDatabase.getInstance().getServiceItemTicketDocumentsLocal(booking.id).length === 0,
      'Local memory cache must be empty before reload'
    );
    const reloaded = await listBookingServiceItemTicketsAsync(booking.id, adminUser, deps);
    assert(reloaded.length === 5, `Expected 5 persisted tickets after refresh, got ${reloaded.length}`);
  });

  // TC6: Persistence across logout & re-login (another authorized internal user)
  await runCase('TC6: Persistence across logout & re-login as authorized staff', async () => {
    AppDatabase.getInstance().clearServiceItemTicketDocumentsCache();
    clearSessionTicketBinaryCache();
    const reloadedAsTeam = await listBookingServiceItemTicketsAsync(booking.id, teamMemberNoDelete, deps);
    assert(reloadedAsTeam.length === 5, 'Re-logged authorized staff must retrieve all 5 tickets');
    const blobRes = await fetchServiceItemTicketBlobAsync(tc1Doc, teamMemberNoDelete, 'DOWNLOAD', deps);
    assert(blobRes.success && Boolean(blobRes.blob), 'Binary download after re-login failed');
    const downloadedBytes = new Uint8Array(await blobRes.blob!.arrayBuffer());
    assert(uint8Equal(downloadedBytes, pdf1Bytes), 'Downloaded bytes after re-login must match original exactly');
  });

  // TC7: Reordering Service Item within Day 1 keeps tickets linked by immutable serviceItemId
  await runCase('TC7: Reordering Service Item within day keeps all tickets attached', async () => {
    const reordered = reorderServiceItemWithinDay(booking.items || [], 'svc-teamlab-planets', 'UP', booking);
    assert(reordered.changed, 'Expected TeamLab to move up above Shibuya Kart');
    const applied = applyBookingServiceItemArrangement(booking, reordered.items, adminUser);
    assert(applied.success && Boolean(applied.updatedBooking), 'Expected applyBookingServiceItemArrangement to succeed');
    booking = applied.updatedBooking!;

    const kartAfter = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    const teamlabAfter = await listServiceItemTicketsAsync(booking.id, 'svc-teamlab-planets', adminUser, deps);
    assert(kartAfter.length === 4, 'Shibuya Kart tickets must stay attached after reorder');
    assert(teamlabAfter.length === 1 && teamlabAfter[0].id === teamlabDoc.id, 'TeamLab ticket must stay attached after reorder');
  });

  // TC8: Moving Service Item from Day 1 to Day 2 keeps all tickets attached
  await runCase('TC8: Moving Service Item across itinerary days preserves all tickets', async () => {
    const moved = moveServiceItemToDay(booking.items || [], 'svc-shibuya-kart', 'day-osaka-2', booking);
    assert(moved.changed, 'Expected Shibuya Kart to move to Day 2');
    const applied = applyBookingServiceItemArrangement(booking, moved.items, adminUser);
    assert(applied.success && Boolean(applied.updatedBooking), 'Expected applyBookingServiceItemArrangement to succeed');
    booking = applied.updatedBooking!;
    const movedItem = (booking.items || []).find(i => i.id === 'svc-shibuya-kart');
    assert(movedItem?.itineraryDayId === 'day-osaka-2', 'Item must now reside on Day 2');

    const kartAfterMove = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(kartAfterMove.length === 4, 'All 4 Shibuya Kart tickets must remain linked after moving to Day 2');
  });

  // TC9: Rename / Edit Title & Description persists
  await runCase('TC9: Rename & edit ticket Title and Description persists', async () => {
    const res = await renameServiceItemTicketAsync(
      {
        booking,
        existingDocument: tc1Doc,
        title: 'Shibuya Kart – Updated VIP Pass',
        description: 'Meet at Shibuya Crossing Exit 8 with passport'
      },
      adminUser,
      deps
    );
    assert(res.success && Boolean(res.document), `Rename failed: ${res.error}`);
    tc1Doc = res.document!;
    const fetched = (await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps)).find(
      d => d.id === tc1Doc.id
    );
    assert(fetched?.title === 'Shibuya Kart – Updated VIP Pass', 'Renamed title did not persist');
    assert(fetched?.description === 'Meet at Shibuya Crossing Exit 8 with passport', 'Updated description did not persist');
  });

  // TC10: Authenticated Preview & Download preserves exact unmodified binary bytes (JPG, PDF, XLSX)
  await runCase('TC10: Preview & Download returns exact original bytes across PDF, JPG, and XLSX', async () => {
    const pdfDl = await fetchServiceItemTicketBlobAsync(tc1Doc, adminUser, 'DOWNLOAD', deps);
    const jpgDl = await fetchServiceItemTicketBlobAsync(tc3JpgDoc, adminUser, 'PREVIEW', deps);
    const xlsxDl = await fetchServiceItemTicketBlobAsync(tc3XlsxDoc, adminUser, 'DOWNLOAD', deps);
    assert(pdfDl.success && jpgDl.success && xlsxDl.success, 'All authenticated blob downloads must succeed');
    assert(uint8Equal(new Uint8Array(await pdfDl.blob!.arrayBuffer()), pdf1Bytes), 'PDF bytes mismatch');
    assert(uint8Equal(new Uint8Array(await jpgDl.blob!.arrayBuffer()), jpg1Bytes), 'JPG bytes mismatch');
    assert(uint8Equal(new Uint8Array(await xlsxDl.blob!.arrayBuffer()), xlsx1Bytes), 'XLSX bytes mismatch');
    assert(!('publicUrl' in tc1Doc) && !('downloadUrl' in tc1Doc), 'Must never store public Storage URLs');
  });

  // TC11: Replace ticket preserves previous version & Storage file
  await runCase('TC11: Replace ticket creates v2, marks v1 REPLACED, and preserves v1 Storage file', async () => {
    const v2Bytes = makeValidPdfBytes('Shibuya-Ticket-1-REISSUED-V2');
    const res = await replaceServiceItemTicketAsync(
      {
        booking,
        existingDocument: tc1Doc,
        file: bytesToBlob(v2Bytes, 'application/pdf'),
        originalFilename: 'shibuya_kart_ticket_1_v2.pdf',
        mimeType: 'application/pdf',
        replaceReason: 'Supplier reissued updated QR pass'
      },
      adminUser,
      deps
    );
    assert(res.success && Boolean(res.document) && Boolean(res.previousDocument), `Replace failed: ${res.error}`);
    const v2Doc = res.document!;
    const v1Archived = res.previousDocument!;
    assert(v2Doc.version === 2 && v2Doc.status === 'ACTIVE', 'New doc must be v2 ACTIVE');
    assert(v2Doc.replacesDocumentId === tc1Doc.id, 'v2 must link back to v1');
    assert(v1Archived.status === 'REPLACED' && v1Archived.replacedByDocumentId === v2Doc.id, 'v1 must be marked REPLACED');
    assert(v2Doc.storagePath !== tc1Doc.storagePath, 'Replacement must NEVER overwrite original Storage path');
    assert(infra.storageObjects.has(tc1Doc.storagePath), 'Previous v1 Storage file MUST remain preserved');
    assert(infra.storageObjects.has(v2Doc.storagePath), 'New v2 Storage file must exist');

    // Active count remains 4; including replaced shows 5
    const activeOnly = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    const withHistory = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps, {
      includeReplaced: true
    });
    assert(activeOnly.length === 4, `Active count should remain 4, got ${activeOnly.length}`);
    assert(withHistory.length === 5, `With replaced history should be 5, got ${withHistory.length}`);
    tc1Doc = v2Doc;
  });

  // TC12: Deleting one ticket removes ONLY that ticket, leaving siblings & audit intact
  await runCase('TC12: Delete single ticket removes only selected doc and preserves sibling tickets & audit', async () => {
    const delRes = await deleteServiceItemTicketAsync(
      {
        booking,
        existingDocument: tc2Doc,
        reason: 'Duplicate upload removed'
      },
      adminUser,
      deps
    );
    assert(delRes.success && delRes.document?.status === 'DELETED', `Delete failed: ${delRes.error}`);
    assert(!infra.storageObjects.has(tc2Doc.storagePath), 'Deleted ticket binary must be removed from Storage');
    assert(infra.storageObjects.has(tc1Doc.storagePath), 'Sibling v2 PDF binary must remain untouched');
    assert(infra.storageObjects.has(tc3JpgDoc.storagePath), 'Sibling JPG binary must remain untouched');
    assert(infra.storageObjects.has(teamlabDoc.storagePath), 'Other Service Item ticket binary must remain untouched');

    const activeAfterDel = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(activeAfterDel.length === 3, `Expected 3 active Shibuya Kart tickets after delete, got ${activeAfterDel.length}`);
    const deletedMetaStillInFirestore = infra.firestoreDocs.get(`${booking.id}/${tc2Doc.id}`);
    assert(deletedMetaStillInFirestore?.status === 'DELETED', 'Audit/soft-deleted metadata record must be preserved');
  });

  // TC13: Strict file validation rejects unsupported, 0-byte, oversized, spoofed, & corrupted files
  await runCase('TC13: Strict validation rejects unsupported, empty, oversized, spoofed & corrupted files', async () => {
    // Unsupported extension (.exe, .html, .png, .docx)
    const exeCheck = await validateServiceItemTicketFileAsync({
      file: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
      originalFilename: 'payload.exe',
      mimeType: 'application/x-msdownload'
    });
    assert(!exeCheck.valid, 'Must reject .exe');

    const pngCheck = await validateServiceItemTicketFileAsync({
      file: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      originalFilename: 'ticket.png',
      mimeType: 'image/png'
    });
    assert(!pngCheck.valid, 'Must reject unsupported .png');

    // Empty 0-byte file
    const emptyCheck = await validateServiceItemTicketFileAsync({
      file: new Uint8Array([]),
      originalFilename: 'empty.pdf',
      mimeType: 'application/pdf'
    });
    assert(!emptyCheck.valid, 'Must reject 0-byte file');

    // Spoofed PDF (HTML script renamed to .pdf)
    const spoofedPdf = await validateServiceItemTicketFileAsync({
      file: new TextEncoder().encode('<script>alert(1)</script>'),
      originalFilename: 'malicious.pdf',
      mimeType: 'application/pdf'
    });
    assert(!spoofedPdf.valid, 'Must reject HTML spoofed as .pdf');

    // Spoofed JPEG (plain text renamed to .jpg)
    const spoofedJpg = await validateServiceItemTicketFileAsync({
      file: new TextEncoder().encode('not-a-jpeg'),
      originalFilename: 'fake.jpg',
      mimeType: 'image/jpeg'
    });
    assert(!spoofedJpg.valid, 'Must reject corrupted/spoofed .jpg');

    // Corrupted XLSX (fake PK zip header without valid workbook XML)
    const corruptedXlsx = await validateServiceItemTicketFileAsync({
      file: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff, 0xff]),
      originalFilename: 'broken.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    assert(!corruptedXlsx.valid, 'Must reject corrupted .xlsx');

    // MIME vs extension mismatch
    const mimeMismatch = await validateServiceItemTicketFileAsync({
      file: pdf1Bytes,
      originalFilename: 'ticket.pdf',
      mimeType: 'image/jpeg'
    });
    assert(!mimeMismatch.valid, 'Must reject MIME vs extension mismatch');

    // Oversized file (>25 MB)
    const oversized = new Uint8Array(MAX_SERVICE_ITEM_TICKET_SIZE_BYTES + 16);
    oversized.set(pdf1Bytes, 0);
    const sizeCheck = await validateServiceItemTicketFileAsync({
      file: oversized,
      originalFilename: 'huge.pdf',
      mimeType: 'application/pdf'
    });
    assert(!sizeCheck.valid, 'Must reject file exceeding 25 MB ceiling');
  });

  // TC14: 2-phase failure atomicity (Storage fail -> zero Firestore; Firestore fail -> idempotent auto-retry, recoverable pending-metadata retry without re-uploading, and explicit orphan discard)
  await runCase('TC14: 2-phase failure handling supports idempotent recovery without re-uploading & explicit discard', async () => {
    const fastDeps: ServiceItemTicketServiceDeps = {
      ...deps,
      uploadConfig: { maxTransientRetries: 0, retryBaseDelayMs: 20, metadataAutoRetryAttempts: 1 }
    };

    // 14a. Storage upload fails -> ZERO Firestore writes
    const prevFirestoreCount = infra.firestoreCreateCount;
    infra.failNextStorageUpload = 'Simulated network timeout during Storage upload';
    const failStorageRes = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'storage_fail.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      fastDeps
    );
    assert(!failStorageRes.success, 'Must fail when Storage fails');
    assert(infra.firestoreCreateCount === prevFirestoreCount, 'Zero Firestore writes allowed if Storage fails');

    // 14b. Storage succeeds, transient Firestore fails once -> automatic idempotent retry succeeds without re-uploading!
    const storageUploadsBeforeAutoRetry = infra.storageUploadCount;
    infra.failNextFirestoreCreate = 'Transient Firestore write glitch';
    const autoRecoverRes = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'auto_recover_meta.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      fastDeps
    );
    assert(autoRecoverRes.success && Boolean(autoRecoverRes.document), 'Single transient Firestore error must auto-recover idempotently');
    assert(infra.storageUploadCount === storageUploadsBeforeAutoRetry + 1, 'Storage file must NOT be re-uploaded during metadata retry');

    // 14c. Storage succeeds, persistent Firestore failure -> returns recoverableDraft without re-uploading, manual retry persists exact documentId!
    const storageUploadsBeforeRecover = infra.storageUploadCount;
    infra.failNextFirestoreCreateCount = 2; // Fail initial + 1 auto-retry
    infra.failNextFirestoreCreate = 'Simulated Firestore offline';
    const recoverInit = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'recover_test.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      fastDeps
    );
    infra.failNextFirestoreCreate = null;
    assert(!recoverInit.success && recoverInit.errorCode === 'METADATA_SAVE_FAILED', 'Must report METADATA_SAVE_FAILED');
    assert(Boolean(recoverInit.recoverableDraft?.uploadedAtStorage), 'Must preserve uploaded Storage file as recoverableDraft');
    assert(infra.storageObjects.has(recoverInit.recoverableDraft!.document.storagePath), 'Uploaded file must remain in Storage for metadata recovery');

    const retryRes = await retrySaveServiceItemTicketMetadataAsync(
      recoverInit.recoverableDraft!,
      booking,
      adminUser,
      fastDeps
    );
    assert(retryRes.success && retryRes.document?.id === recoverInit.recoverableDraft!.document.id, 'Retry must persist exact same documentId');
    assert(infra.storageUploadCount === storageUploadsBeforeRecover + 1, 'Manual metadata retry must NOT re-upload binary to Storage');

    // 14d. Explicit discard cleans up unlinked Storage object cleanly
    infra.failNextFirestoreCreateCount = 2;
    infra.failNextFirestoreCreate = 'Simulated Firestore offline 2';
    const discardInit = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'discard_test.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      fastDeps
    );
    infra.failNextFirestoreCreate = null;
    assert(!discardInit.success && Boolean(discardInit.recoverableDraft), 'Must expose recoverableDraft before discard');
    const discardPath = discardInit.recoverableDraft!.document.storagePath;
    assert(infra.storageObjects.has(discardPath), 'Storage object must exist prior to discard');
    const discardRes = await discardRecoverableServiceItemTicketDraftAsync(discardInit.recoverableDraft!, adminUser, fastDeps);
    assert(discardRes.success && discardRes.orphanCleanedUp, 'Explicit discard must remove unlinked Storage file');
    assert(!infra.storageObjects.has(discardPath), 'Zero orphan file may remain after explicit discard');
  });

  // TC15: Confirmation guard & lifecycle preservation (Unconfirmed / Amended / Cancelled)
  await runCase('TC15: Unconfirmed items block upload; Amended/Cancelled items preserve existing tickets', async () => {
    const pendingRes = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-osaka-pending',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'osaka_unconfirmed.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      deps
    );
    assert(!pendingRes.success && pendingRes.errorCode === 'ITEM_NOT_CONFIRMED', 'Unconfirmed item must block upload');

    // Now simulate confirmed TeamLab item being amended -> new upload blocked, existing ticket preserved!
    const amendedBooking: Booking = {
      ...booking,
      items: (booking.items || []).map(it =>
        it.id === 'svc-teamlab-planets'
          ? { ...it, supplierAllocationStatus: 'Amendment Required', supplierConfirmationStatus: 'Supplier Reconfirmation Required' }
          : it
      )
    };
    const amendedItem = (amendedBooking.items || []).find(i => i.id === 'svc-teamlab-planets')!;
    const amendedElig = evaluateServiceItemTicketEligibility(amendedItem);
    assert(amendedElig.lifecycleState === 'AMENDED' && !amendedElig.canUploadNew, 'Amended item must block new upload');

    const amendedUploadRes = await uploadServiceItemTicketAsync(
      {
        booking: amendedBooking,
        serviceItemId: 'svc-teamlab-planets',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'blocked_while_amended.pdf',
        mimeType: 'application/pdf'
      },
      adminUser,
      deps
    );
    assert(!amendedUploadRes.success && amendedUploadRes.errorCode === 'ITEM_NOT_CONFIRMED', 'Amended item upload must be blocked');
    const preservedTickets = await listServiceItemTicketsAsync(booking.id, 'svc-teamlab-planets', adminUser, deps);
    assert(preservedTickets.length === 1 && preservedTickets[0].id === teamlabDoc.id, 'Existing ticket MUST be preserved when item is amended');

    // Simulate item cancelled -> existing ticket still preserved read-only
    const cancelledElig = evaluateServiceItemTicketEligibility({ ...amendedItem, isCancelled: true, operationalStatus: 'Cancelled' });
    assert(cancelledElig.lifecycleState === 'CANCELLED' && !cancelledElig.canUploadNew, 'Cancelled item must show CANCELLED and block new uploads');
  });

  // TC16: RBAC, B2B Agent/Buyer denial, Sanitizer isolation, Simultaneous Deduplication & Voucher Separation
  await runCase('TC16: RBAC enforcement, B2B Agent denial, sanitizer stripping, deduplication & path format', async () => {
    // Permission matrix checks
    const adminPerms = resolveServiceItemTicketPermissions(adminUser);
    const teamPerms = resolveServiceItemTicketPermissions(teamMemberNoDelete);
    const agentPerms = resolveServiceItemTicketPermissions(b2bAgentUser);
    const buyerPerms = resolveServiceItemTicketPermissions(buyerUser);

    assert(adminPerms.canView && adminPerms.canUpload && adminPerms.canDelete, 'Admin must have full access');
    assert(teamPerms.canView && teamPerms.canUpload && teamPerms.canReplace && !teamPerms.canDelete, 'Team member without delete perm must not delete');
    assert(!agentPerms.canView && !agentPerms.canUpload && !agentPerms.canDelete, 'B2B Agent must have ZERO ticket access');
    assert(!buyerPerms.canView && !buyerPerms.canUpload && !buyerPerms.canDelete, 'Buyer must have ZERO ticket access');

    // B2B Agent service-layer denials
    const agentList = await listBookingServiceItemTicketsAsync(booking.id, b2bAgentUser, deps);
    assert(agentList.length === 0, 'B2B Agent list query must return empty');
    const agentUpload = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'agent_attempt.pdf',
        mimeType: 'application/pdf'
      },
      b2bAgentUser,
      deps
    );
    assert(!agentUpload.success && agentUpload.errorCode === 'PERMISSION_DENIED', 'B2B Agent upload must be denied');
    const agentDownload = await fetchServiceItemTicketBlobAsync(tc1Doc, b2bAgentUser, 'DOWNLOAD', deps);
    assert(!agentDownload.success && agentDownload.errorCode === 'PERMISSION_DENIED', 'B2B Agent download must be denied');

    // Team Member without delete permission cannot delete
    const teamDel = await deleteServiceItemTicketAsync(
      { booking, existingDocument: tc1Doc },
      teamMemberNoDelete,
      deps
    );
    assert(!teamDel.success && teamDel.errorCode === 'PERMISSION_DENIED', 'Team Member without delete permission must be denied');

    // Sanitizer strips any internal ticket fields from B2B Agent booking payload
    const pollutedBooking: any = {
      ...booking,
      serviceItemTickets: [tc1Doc],
      items: (booking.items || []).map(it => ({ ...it, tickets: [tc1Doc], ticketDocumentIds: [tc1Doc.id] }))
    };
    const sanitized = sanitizeBookingForAgent(pollutedBooking) as any;
    assert(sanitized.serviceItemTickets === undefined, 'Sanitizer must strip booking-level serviceItemTickets');
    assert(
      sanitized.items.every((it: any) => it.tickets === undefined && it.ticketDocumentIds === undefined),
      'Sanitizer must strip item-level ticket references'
    );

    // Simultaneous double-click deduplication with shared idempotencyKey
    const uploadsBefore = infra.storageUploadCount;
    const sharedKey = 'dedupe-double-click-key-001';
    const [r1, r2] = await Promise.all([
      uploadServiceItemTicketAsync(
        {
          booking,
          serviceItemId: 'svc-shibuya-kart',
          file: bytesToBlob(pdf1Bytes, 'application/pdf'),
          originalFilename: 'double_click_guard.pdf',
          mimeType: 'application/pdf',
          idempotencyKey: sharedKey
        },
        adminUser,
        deps
      ),
      uploadServiceItemTicketAsync(
        {
          booking,
          serviceItemId: 'svc-shibuya-kart',
          file: bytesToBlob(pdf1Bytes, 'application/pdf'),
          originalFilename: 'double_click_guard.pdf',
          mimeType: 'application/pdf',
          idempotencyKey: sharedKey
        },
        adminUser,
        deps
      )
    ]);
    assert(r1.success && r2.success && r1.document?.id === r2.document?.id, 'Concurrent duplicate submission must coalesce to one document');
    assert(infra.storageUploadCount === uploadsBefore + 1, 'Storage upload must execute exactly once on concurrent double-click');

    // Verify canonical Storage path builder sanitizes dangerous filenames
    const safePath = buildServiceItemTicketStoragePath({
      bookingId: 'bk-1',
      serviceItemId: 'svc-1',
      documentId: 'doc-1',
      originalFilename: '../../etc/passwd/my ticket (final).pdf'
    });
    assert(
      safePath === 'bookings/bk-1/serviceItems/svc-1/tickets/doc-1/my_ticket_final.pdf',
      `Path traversal sanitization failed: ${safePath}`
    );
  });

  // TC17: Firebase Storage configuration & live bucket probe verification (detects HTTP 404 immediately, zero 12s stall)
  await runCase('TC17: Firebase Storage config validation & live bucket reachability probe', async () => {
    const cfg = getFirebaseStorageConfigStatus();
    assert(cfg.configured, 'storageBucket must be configured');
    assert(cfg.projectId === 'gen-lang-client-0981426327', `Expected projectId gen-lang-client-0981426327, got ${cfg.projectId}`);
    assert(cfg.storageBucket === `${FIREBASE_PROJECT_ID}.firebasestorage.app`, `Unexpected bucket: ${cfg.storageBucket}`);
    assert(cfg.bucketMatchesProject, 'storageBucket must match projectId');
    assert(cfg.appCount === 1, `Expected singleton Firebase app (1), got ${cfg.appCount}`);

    // Probe simulated HTTP 401/403/200 -> REACHABLE
    resetFirebaseStorageBucketProbeCache();
    const reachableProbe = await probeFirebaseStorageBucketAsync({
      forceRefresh: true,
      fetchImpl: (async () => ({ status: 403 } as Response)) as typeof fetch
    });
    assert(reachableProbe.status === 'REACHABLE' && reachableProbe.httpStatus === 403, 'HTTP 403 must classify bucket as REACHABLE');

    // Probe live production bucket URL and measure response latency (< 5s, never 12s stall)
    resetFirebaseStorageBucketProbeCache();
    const probeStart = Date.now();
    const liveProbe = await probeFirebaseStorageBucketAsync({ forceRefresh: true, timeoutMs: 5000 });
    const probeElapsedMs = Date.now() - probeStart;
    console.log(
      `  [LIVE PROBE] bucket=${FIREBASE_STORAGE_BUCKET} status=${liveProbe.status} httpStatus=${liveProbe.httpStatus} elapsedMs=${probeElapsedMs}`
    );
    assert(probeElapsedMs < 5000, `Bucket probe must resolve rapidly (<5s), took ${probeElapsedMs}ms`);
    assert(
      liveProbe.status === 'BUCKET_NOT_FOUND' || liveProbe.status === 'REACHABLE',
      `Live bucket probe returned unexpected status: ${liveProbe.status} (${liveProbe.detail})`
    );
    if (liveProbe.status === 'BUCKET_NOT_FOUND') {
      assert(liveProbe.httpStatus === 404 && liveProbe.firebaseErrorCode === 'storage/bucket-not-found', 'HTTP 404 must classify as storage/bucket-not-found');
    }
  });

  // TC18: Permanent error classification fails fast on attempt 1 with ZERO retries
  await runCase('TC18: Permanent errors (bucket-not-found, unauthenticated, unauthorized, quota-exceeded) never auto-retry', async () => {
    const permanentCodes: Array<{ code: string; expectedCategory: string }> = [
      { code: 'storage/bucket-not-found', expectedCategory: 'BUCKET_NOT_CONFIGURED' },
      { code: 'storage/unauthenticated', expectedCategory: 'AUTH_REQUIRED' },
      { code: 'storage/unauthorized', expectedCategory: 'PERMISSION_DENIED' },
      { code: 'storage/quota-exceeded', expectedCategory: 'UPLOAD_FAILED' }
    ];

    for (const tc of permanentCodes) {
      let attempts = 0;
      const permAdapter: ServiceItemTicketBinaryAdapter = {
        async uploadFile() {
          attempts += 1;
          const err: any = new Error(`Firebase error ${tc.code}`);
          err.code = tc.code;
          throw err;
        },
        downloadBlob: deps.binaryAdapter!.downloadBlob,
        deleteFile: deps.binaryAdapter!.deleteFile
      };

      const res = await uploadServiceItemTicketAsync(
        {
          booking,
          serviceItemId: 'svc-shibuya-kart',
          file: bytesToBlob(pdf1Bytes, 'application/pdf'),
          originalFilename: `perm_${tc.code.replace('/', '_')}.pdf`,
          mimeType: 'application/pdf'
        },
        adminUser,
        {
          binaryAdapter: permAdapter,
          metadataAdapter: deps.metadataAdapter,
          uploadConfig: { maxTransientRetries: 3, retryBaseDelayMs: 10 }
        }
      );

      assert(!res.success, `${tc.code} must fail`);
      assert(attempts === 1, `${tc.code} must execute ONLY 1 attempt (zero retries), ran ${attempts}`);
      assert(res.errorCategory === tc.expectedCategory, `${tc.code} expected category ${tc.expectedCategory}, got ${res.errorCategory}`);
      assert(res.firebaseErrorCode === tc.code, `Must surface exact Firebase error code ${tc.code}`);
      assert(res.isRetryable === false, `${tc.code} must be marked non-retryable`);
    }
  });

  // TC19: Transient network failure recovers via exponential backoff on the exact same storagePath & documentId
  await runCase('TC19: Transient network failures retry with exponential backoff and preserve storagePath/documentId', async () => {
    const attemptedPaths: string[] = [];
    const stagesSeen: string[] = [];
    let attemptCount = 0;

    const flakyAdapter: ServiceItemTicketBinaryAdapter = {
      async uploadFile({ storagePath, bytes, mimeType, customMetadata, onTransferProgress }) {
        attemptCount += 1;
        attemptedPaths.push(storagePath);
        if (attemptCount <= 2) {
          throw new ClassifiedTicketUploadError({
            category: 'NETWORK_UNAVAILABLE',
            firebaseErrorCode: 'storage/network-offline',
            isRetryable: true,
            message: 'Transient network reset'
          });
        }
        onTransferProgress?.({ bytesTransferred: Math.floor(bytes.byteLength / 2), totalBytes: bytes.byteLength, percent: 50, taskState: 'running' });
        onTransferProgress?.({ bytesTransferred: bytes.byteLength, totalBytes: bytes.byteLength, percent: 100, taskState: 'success' });
        infra.storageObjects.set(storagePath, { bytes: bytes.slice(), mimeType, metadata: { ...customMetadata } });
        return { storagePath, fileSize: bytes.byteLength };
      },
      downloadBlob: deps.binaryAdapter!.downloadBlob,
      deleteFile: deps.binaryAdapter!.deleteFile
    };

    const res = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'transient_backoff_ok.pdf',
        mimeType: 'application/pdf',
        onProgress: p => stagesSeen.push(p.stage)
      },
      adminUser,
      {
        binaryAdapter: flakyAdapter,
        metadataAdapter: deps.metadataAdapter,
        uploadConfig: { maxTransientRetries: 2, retryBaseDelayMs: 25 }
      }
    );

    assert(res.success && Boolean(res.document), 'Upload must succeed after transient backoff retries');
    assert(attemptCount === 3, `Expected 3 total attempts (1 initial + 2 retries), got ${attemptCount}`);
    assert(new Set(attemptedPaths).size === 1, 'All retry attempts must target the exact same storagePath (idempotent)');
    assert(stagesSeen.includes('RETRYING'), 'Progress stream must report RETRYING state');
    assert(res.retryCount === 2, `Expected retryCount=2, got ${res.retryCount}`);
  });

  // TC20: Large chunked 5 MB PDF reports REAL byte progress (never fabricated) and completes cleanly
  await runCase('TC20: Large 5 MB PDF streams real byte-level progress without fake jumps', async () => {
    const fiveMbBytes = new Uint8Array(5 * 1024 * 1024);
    fiveMbBytes.set(pdf1Bytes, 0);
    const observedProgress: ServiceItemTicketUploadProgress[] = [];

    const chunkedAdapter: ServiceItemTicketBinaryAdapter = {
      async uploadFile({ storagePath, bytes, mimeType, customMetadata, onTransferProgress }) {
        const chunks = [0, 0.12, 0.37, 0.68, 0.91, 1.0];
        for (const frac of chunks) {
          const transferred = Math.round(bytes.byteLength * frac);
          const pct = Math.round((transferred / bytes.byteLength) * 100);
          onTransferProgress?.({
            bytesTransferred: transferred,
            totalBytes: bytes.byteLength,
            percent: pct,
            taskState: frac === 1 ? 'success' : 'running'
          });
          await new Promise(r => setTimeout(r, 10));
        }
        infra.storageObjects.set(storagePath, { bytes: bytes.slice(), mimeType, metadata: { ...customMetadata } });
        return { storagePath, fileSize: bytes.byteLength };
      },
      downloadBlob: deps.binaryAdapter!.downloadBlob,
      deleteFile: deps.binaryAdapter!.deleteFile
    };

    const res = await uploadServiceItemTicketAsync(
      {
        booking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(fiveMbBytes, 'application/pdf'),
        originalFilename: 'large_5mb_manifest.pdf',
        mimeType: 'application/pdf',
        onProgress: p => observedProgress.push(p)
      },
      adminUser,
      { binaryAdapter: chunkedAdapter, metadataAdapter: deps.metadataAdapter }
    );

    assert(res.success && res.document?.fileSize === 5 * 1024 * 1024, '5 MB PDF must upload and persist exact size');
    const uploadTicks = observedProgress.filter(p => p.stage === 'UPLOADING_STORAGE');
    const percents = uploadTicks.map(t => t.percent);
    assert(percents.includes(0) && percents.includes(12) && percents.includes(37) && percents.includes(68) && percents.includes(91) && percents.includes(100), `Expected exact real percents [0,12,37,68,91,100], got ${percents.join(',')}`);
    // Confirm VALIDATING never emitted synthetic 5% or 12%
    const validatingTicks = observedProgress.filter(p => p.stage === 'VALIDATING');
    assert(validatingTicks.every(t => t.percent === 0), 'VALIDATING stage must report 0% real transfer progress');
  });

  // TC21: Pause, Resume & Cancel controls on active resumable upload tasks via serviceItemTicketUploadStore
  await runCase('TC21: Pause, Resume & Cancel controls work independently without triggering false stalls', async () => {
    serviceItemTicketUploadStore.resetAll();

    let releaseTask!: () => void;
    let taskPaused = false;
    let taskCancelled = false;

    const controllableAdapter: ServiceItemTicketBinaryAdapter = {
      uploadFile({ storagePath, bytes, mimeType, customMetadata, onTransferProgress, onTaskReady }) {
        return new Promise((resolve, reject) => {
          let state: 'running' | 'paused' | 'canceled' | 'success' = 'running';
          const handle: ServiceItemTicketUploadHandle = {
            pause() {
              if (state !== 'running') return false;
              state = 'paused';
              taskPaused = true;
              onTransferProgress?.({
                bytesTransferred: Math.floor(bytes.byteLength * 0.4),
                totalBytes: bytes.byteLength,
                percent: 40,
                taskState: 'paused'
              });
              return true;
            },
            resume() {
              if (state !== 'paused') return false;
              state = 'running';
              taskPaused = false;
              onTransferProgress?.({
                bytesTransferred: Math.floor(bytes.byteLength * 0.75),
                totalBytes: bytes.byteLength,
                percent: 75,
                taskState: 'running'
              });
              return true;
            },
            cancel() {
              state = 'canceled';
              taskCancelled = true;
              const err: any = new Error('User cancelled');
              err.code = 'storage/canceled';
              reject(err);
              return true;
            },
            getTaskState() {
              return state;
            }
          };
          onTaskReady?.(handle);
          onTransferProgress?.({
            bytesTransferred: Math.floor(bytes.byteLength * 0.4),
            totalBytes: bytes.byteLength,
            percent: 40,
            taskState: 'running'
          });
          releaseTask = () => {
            if (state === 'canceled') return;
            state = 'success';
            onTransferProgress?.({
              bytesTransferred: bytes.byteLength,
              totalBytes: bytes.byteLength,
              percent: 100,
              taskState: 'success'
            });
            infra.storageObjects.set(storagePath, { bytes: bytes.slice(), mimeType, metadata: { ...customMetadata } });
            resolve({ storagePath, fileSize: bytes.byteLength });
          };
        });
      },
      downloadBlob: deps.binaryAdapter!.downloadBlob,
      deleteFile: deps.binaryAdapter!.deleteFile
    };

    // 21a: Pause -> Resume -> Complete
    const uploadPromise = serviceItemTicketUploadStore.enqueueFiles({
      booking,
      serviceItemId: 'svc-shibuya-kart',
      files: [{ file: bytesToBlob(pdf1Bytes, 'application/pdf'), filename: 'pause_resume_ticket.pdf', mimeType: 'application/pdf' }],
      user: adminUser,
      deps: { binaryAdapter: controllableAdapter, metadataAdapter: deps.metadataAdapter }
    });

    await new Promise(r => setTimeout(r, 30));
    let snaps = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    assert(snaps.length === 1 && snaps[0].state === 'UPLOADING' && snaps[0].canPause, 'Active upload must expose Pause control');

    const pausedOk = serviceItemTicketUploadStore.pauseTask(booking.id, 'svc-shibuya-kart', snaps[0].fileId);
    assert(pausedOk && taskPaused, 'pauseTask must pause active upload');
    snaps = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    assert(snaps[0].state === 'PAUSED' && snaps[0].canResume && snaps[0].percent === 40, 'Paused state must preserve 40% progress and expose Resume');

    const resumedOk = serviceItemTicketUploadStore.resumeTask(booking.id, 'svc-shibuya-kart', snaps[0].fileId);
    assert(resumedOk && !taskPaused, 'resumeTask must resume paused upload');
    releaseTask();
    await uploadPromise;

    snaps = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    assert(snaps[0].state === 'COMPLETED' && snaps[0].percent === 100, 'Resumed upload must finish cleanly at 100%');

    // 21b: Cancel active upload -> transitions cleanly to CANCELLED with zero Firestore writes
    serviceItemTicketUploadStore.resetAll();
    const firestoreBeforeCancel = infra.firestoreCreateCount;
    const cancelPromise = serviceItemTicketUploadStore.enqueueFiles({
      booking,
      serviceItemId: 'svc-shibuya-kart',
      files: [{ file: bytesToBlob(pdf1Bytes, 'application/pdf'), filename: 'cancel_ticket.pdf', mimeType: 'application/pdf' }],
      user: adminUser,
      deps: { binaryAdapter: controllableAdapter, metadataAdapter: deps.metadataAdapter }
    });
    await new Promise(r => setTimeout(r, 30));
    snaps = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    const cancelledOk = serviceItemTicketUploadStore.cancelTask(booking.id, 'svc-shibuya-kart', snaps[0].fileId);
    await cancelPromise;
    snaps = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    assert(cancelledOk && taskCancelled && snaps[0].state === 'CANCELLED', 'Cancelled upload must settle cleanly in CANCELLED state');
    assert(infra.firestoreCreateCount === firestoreBeforeCancel, 'Cancelled upload must NOT write Firestore metadata');
  });

  // TC22 & TC23: Multi-file partial failure isolation, preserved File retry, Multi-Service-Item isolation & UI unmount survival
  await runCase('TC22 & TC23: Multi-file failure isolation, File-preserved Retry, Multi-Item isolation & unmount survival', async () => {
    serviceItemTicketUploadStore.resetAll();

    let failOnceFilename = 'fail_then_succeed.jpg';
    const selectiveAdapter: ServiceItemTicketBinaryAdapter = {
      async uploadFile({ storagePath, bytes, mimeType, customMetadata, onTransferProgress }) {
        await new Promise(r => setTimeout(r, 20));
        if (failOnceFilename && storagePath.includes(failOnceFilename)) {
          failOnceFilename = '';
          const err: any = new Error('Simulated single-file failure');
          err.code = 'storage/unauthorized';
          throw err;
        }
        onTransferProgress?.({ bytesTransferred: bytes.byteLength, totalBytes: bytes.byteLength, percent: 100, taskState: 'success' });
        infra.storageObjects.set(storagePath, { bytes: bytes.slice(), mimeType, metadata: { ...customMetadata } });
        return { storagePath, fileSize: bytes.byteLength };
      },
      downloadBlob: deps.binaryAdapter!.downloadBlob,
      deleteFile: deps.binaryAdapter!.deleteFile
    };

    const tc22JpgBytes = makeValidJpegBytes(0x77);
    const tc22XlsxBytes = makeValidXlsxBytes('Manifest', [['Guest', 'Slot'], ['Aarav Mehta', '10:30 AM']]);

    // Simulate panel unmounting (unsubscribe) while upload is running
    const unsubItemA = serviceItemTicketUploadStore.subscribe(booking.id, 'svc-shibuya-kart', () => {});
    const batchA = serviceItemTicketUploadStore.enqueueFiles({
      booking,
      serviceItemId: 'svc-shibuya-kart',
      files: [
        { file: bytesToBlob(pdf1Bytes, 'application/pdf'), filename: 'sibling_ok.pdf', mimeType: 'application/pdf' },
        { file: bytesToBlob(tc22JpgBytes, 'image/jpeg'), filename: 'fail_then_succeed.jpg', mimeType: 'image/jpeg' },
        { file: bytesToBlob(tc22XlsxBytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), filename: 'sibling_ok.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
      ],
      user: adminUser,
      deps: { binaryAdapter: selectiveAdapter, metadataAdapter: deps.metadataAdapter }
    });

    // Concurrently upload on Service Item B
    const batchB = serviceItemTicketUploadStore.enqueueFiles({
      booking,
      serviceItemId: 'svc-teamlab-planets',
      files: [{ file: bytesToBlob(pdf2Bytes, 'application/pdf'), filename: 'teamlab_isolated.pdf', mimeType: 'application/pdf' }],
      user: adminUser,
      deps: { binaryAdapter: selectiveAdapter, metadataAdapter: deps.metadataAdapter }
    });

    // Unsubscribe mid-flight (simulating collapsing the row in DeskServiceItemsSection)
    unsubItemA();

    await Promise.all([batchA, batchB]);

    const snapsA = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    const snapsB = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-teamlab-planets');

    assert(snapsA.length === 3, 'Item A must hold all 3 file entries even after unmount');
    assert(snapsB.length === 1 && snapsB[0].state === 'COMPLETED', 'Item B state must remain strictly isolated from Item A');

    const failedEntry = snapsA.find(s => s.filename === 'fail_then_succeed.jpg')!;
    const okPdf = snapsA.find(s => s.filename === 'sibling_ok.pdf')!;
    const okXlsx = snapsA.find(s => s.filename === 'sibling_ok.xlsx')!;

    assert(okPdf.state === 'COMPLETED' && okXlsx.state === 'COMPLETED', 'Sibling files must complete unaffected when one file fails');
    assert(failedEntry.state === 'FAILED' && failedEntry.canRetryUpload && failedEntry.firebaseErrorCode === 'storage/unauthorized', 'Failed file must preserve File and expose Retry Upload + error code');

    // Single-click Retry Upload using preserved File reference
    await serviceItemTicketUploadStore.retryUploadTask(booking.id, 'svc-shibuya-kart', failedEntry.fileId, booking, adminUser);
    const snapsAAfterRetry = serviceItemTicketUploadStore.getSnapshots(booking.id, 'svc-shibuya-kart');
    const retriedEntry = snapsAAfterRetry.find(s => s.fileId === failedEntry.fileId)!;
    assert(retriedEntry.state === 'COMPLETED', 'Retrying failed file using preserved File must succeed');

    serviceItemTicketUploadStore.resetAll();
  });

  // TC24: Hardened storage.rules structural security verification (zero blanket read/delete on service item tickets)
  await runCase('TC24: storage.rules enforces internal staff RBAC, immutable versions & zero blanket permissions', async () => {
    const rulesPath = path.resolve(process.cwd(), 'storage.rules');
    const rulesText = fs.readFileSync(rulesPath, 'utf8');
    const ticketBlockStart = rulesText.indexOf('match /bookings/{bookingId}/serviceItems/{serviceItemId}/tickets/{docId}/{fileName}');
    assert(ticketBlockStart !== -1, 'storage.rules must contain serviceItems tickets match block');
    const ticketBlock = rulesText.slice(ticketBlockStart, rulesText.indexOf('match /{allPaths=**}', ticketBlockStart));

    assert(!ticketBlock.includes('allow read: if isAuthenticated();'), 'storage.rules MUST NOT allow blanket read to all authenticated users');
    assert(!ticketBlock.includes('allow delete: if isAuthenticated();'), 'storage.rules MUST NOT allow blanket delete to all authenticated users');
    assert(ticketBlock.includes('isAuthorizedInternalTicketStaff(bookingId)'), 'storage.rules must enforce booking-aware internal staff authorization');
    assert(ticketBlock.includes('allow update: if false;'), 'storage.rules must forbid in-place overwrites to preserve ticket versions');
    assert(ticketBlock.includes('isValidServiceItemTicketMime()'), 'storage.rules must enforce strict MIME allowlist');
    assert(ticketBlock.includes('isValidTicketFilename(fileName)'), 'storage.rules must enforce allowed filename extensions');
    assert(ticketBlock.includes('25 * 1024 * 1024'), 'storage.rules must enforce 25 MB ceiling');
    assert(rulesText.includes("'B2B_AGENT'") && rulesText.includes("'BUYER'"), 'storage.rules must explicitly exclude external B2B_AGENT and BUYER roles');
    assert(rulesText.includes('isBookingAllowedByClaims(bookingId)'), 'storage.rules must enforce booking-scope claim restrictions when present');

    const classified = classifyFirebaseStorageError({ code: 'storage/bucket-not-found', message: 'Not Found' });
    assert(classified.category === 'BUCKET_NOT_CONFIGURED' && !classified.isRetryable, 'Classifier must treat bucket-not-found as permanent config error');
  });

  // TC25: Path segment vs customMetadata exact parity (prevents storage/unauthorized when IDs contain special characters)
  await runCase('TC25: Storage path segments and customMetadata IDs match verbatim even with special-char IDs', async () => {
    const specialBooking: Booking = {
      ...booking,
      id: 'bk.2026:tokyo/01',
      items: [
        {
          ...booking.items[0],
          id: 'svc.item:go kart #1'
        }
      ]
    };

    let capturedPath = '';
    let capturedMeta: Record<string, string> = {};
    const spyAdapter: ServiceItemTicketBinaryAdapter = {
      async uploadFile({ storagePath, bytes, mimeType, customMetadata, onTransferProgress }) {
        capturedPath = storagePath;
        capturedMeta = { ...customMetadata };
        onTransferProgress?.({ bytesTransferred: bytes.byteLength, totalBytes: bytes.byteLength, percent: 100, taskState: 'success' });
        infra.storageObjects.set(storagePath, { bytes: bytes.slice(), mimeType, metadata: { ...customMetadata } });
        return { storagePath, fileSize: bytes.byteLength };
      },
      downloadBlob: deps.binaryAdapter!.downloadBlob,
      deleteFile: deps.binaryAdapter!.deleteFile
    };

    const res = await uploadServiceItemTicketAsync(
      {
        booking: specialBooking,
        serviceItemId: 'svc.item:go kart #1',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: '  Weird Ticket (Final) #2.PDF  ',
        mimeType: 'application/pdf'
      },
      adminUser,
      { binaryAdapter: spyAdapter, metadataAdapter: deps.metadataAdapter }
    );

    assert(res.success && Boolean(res.document), 'Upload with special-char IDs must succeed');
    // Parse exact path variables as Firebase Storage Rules captures them
    const match = capturedPath.match(/^bookings\/([^/]+)\/serviceItems\/([^/]+)\/tickets\/([^/]+)\/([^/]+)$/);
    assert(Boolean(match), `Storage path must match expected template, got: ${capturedPath}`);
    const [, pathBookingId, pathServiceItemId, pathDocId, pathFileName] = match!;
    assert(capturedMeta.bookingId === pathBookingId, `customMetadata.bookingId (${capturedMeta.bookingId}) must equal path bookingId (${pathBookingId})`);
    assert(capturedMeta.serviceItemId === pathServiceItemId, `customMetadata.serviceItemId (${capturedMeta.serviceItemId}) must equal path serviceItemId (${pathServiceItemId})`);
    assert(capturedMeta.documentId === pathDocId, `customMetadata.documentId (${capturedMeta.documentId}) must equal path docId (${pathDocId})`);
    assert(/^[a-zA-Z0-9_-]+$/.test(pathBookingId) && /^[a-zA-Z0-9_-]+$/.test(pathServiceItemId), 'Sanitized path segments must pass isValidPathId regex');
    assert(/^[^/\\]+\.(jpg|jpeg|pdf|xlsx)$/i.test(pathFileName), `Sanitized filename must pass isValidTicketFilename regex, got: ${pathFileName}`);

    const longName = sanitizeTicketFilename(`${'a'.repeat(160)}.xlsx`, 'xlsx');
    assert(longName.endsWith('.xlsx') && longName.length <= 120, `Long filename must preserve .xlsx extension and stay <=120 chars, got: ${longName}`);
    const loc = buildServiceItemTicketStorageLocation({
      bookingId: 'bk.2026:tokyo/01',
      serviceItemId: 'svc.item:go kart #1',
      documentId: 'doc_1',
      originalFilename: 'pass.JPEG',
      enforcedExtension: 'jpeg'
    });
    assert(loc.safeFilename.endsWith('.jpeg'), 'buildServiceItemTicketStorageLocation must enforce lowercase extension');
  });

  // TC26: Authoritative Server-Side RBAC & Booking Scope Evaluator (does NOT rely solely on hardcoded emails)
  await runCase('TC26: Server ticket authorization enforces Firestore role, approval, granular permissions & booking assignment scope', async () => {
    const sampleBookingDoc = {
      id: booking.id,
      assignedTeamMemberId: 'usr-team-assigned',
      assignedTeamMemberEmailSnapshot: 'assigned.ops@partner-dmc.io',
      items: booking.items
    };

    // 26a: Super Admin (business@theunbound.in) -> authorized + Storage rules compatible
    const superRes = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'uid-super-1',
        email: 'business@theunbound.in',
        displayName: 'Super Admin',
        emailVerified: true,
        claims: { uid: 'uid-super-1', sub: 'uid-super-1', aud: 'gen-lang-client-0981426327' } as any
      },
      userDoc: { id: 'uid-super-1', role: 'SUPER_ADMIN', approvalStatus: 'APPROVED' },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart',
      file: { filename: 'ticket.pdf', mimeType: 'application/pdf', fileSize: 1024 }
    });
    assert(superRes.authorized && superRes.httpStatus === 200, 'Super Admin must be authorized');
    assert(superRes.storageRuleCompatibility.expectedToPassDeployedRules, 'Super Admin must be compatible with deployed storage.rules');

    // 26b: Non-corporate Admin (authoritative Firestore role ADMIN) -> authorized by server; flags missing custom claim vs passing with claim
    const nonCorpNoClaim = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'uid-noncorp-admin',
        email: 'ops.lead@external-partner.io',
        displayName: 'Partner Admin',
        emailVerified: true,
        claims: { uid: 'uid-noncorp-admin', sub: 'uid-noncorp-admin' } as any
      },
      userDoc: { id: 'uid-noncorp-admin', role: 'ADMIN', approvalStatus: 'APPROVED' },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart',
      file: { filename: 'ticket.jpg', mimeType: 'image/jpeg', fileSize: 2048 }
    });
    assert(nonCorpNoClaim.authorized, 'Non-corporate Firestore ADMIN must be authorized by server RBAC');
    assert(nonCorpNoClaim.storageRuleCompatibility.requiresCustomClaimsForStorageRules, 'Must diagnose custom-claim requirement for non-corporate Storage Rules access');

    const nonCorpWithClaim = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'uid-noncorp-admin',
        email: 'ops.lead@external-partner.io',
        displayName: 'Partner Admin',
        emailVerified: true,
        claims: { uid: 'uid-noncorp-admin', sub: 'uid-noncorp-admin', role: 'ADMIN' } as any
      },
      userDoc: { id: 'uid-noncorp-admin', role: 'ADMIN', approvalStatus: 'APPROVED' },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart',
      file: { filename: 'ticket.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileSize: 4096 }
    });
    assert(nonCorpWithClaim.authorized && nonCorpWithClaim.storageRuleCompatibility.expectedToPassDeployedRules, 'Non-corporate ADMIN with role claim must pass both server RBAC and Storage Rules');

    // 26c: Admin with explicitly revoked upload_service_item_tickets -> DENIED
    const revokedAdminRes = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'uid-admin-revoked',
        email: 'restricted.admin@theunbound.in',
        displayName: 'Restricted Admin',
        emailVerified: true,
        claims: { uid: 'uid-admin-revoked', sub: 'uid-admin-revoked', role: 'ADMIN' } as any
      },
      userDoc: {
        id: 'uid-admin-revoked',
        role: 'ADMIN',
        approvalStatus: 'APPROVED',
        permissions: { bookingOperations: { upload_service_item_tickets: false } }
      },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart'
    });
    assert(!revokedAdminRes.authorized && revokedAdminRes.httpStatus === 403 && revokedAdminRes.errorCode === 'TICKET_PERMISSION_REVOKED', 'Admin with revoked ticket upload permission must be denied 403');

    // 26d: Team Member with assigned_bookings_only=true -> ALLOWED on assigned booking, DENIED on unassigned booking
    const assignedTeamRes = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'usr-team-assigned',
        email: 'assigned.ops@partner-dmc.io',
        displayName: 'Assigned Ops',
        emailVerified: true,
        claims: { uid: 'usr-team-assigned', sub: 'usr-team-assigned', role: 'TEAM_MEMBER' } as any
      },
      userDoc: {
        id: 'usr-team-assigned',
        role: 'TEAM_MEMBER',
        approvalStatus: 'APPROVED',
        permissions: { bookingOperations: { upload_service_item_tickets: true, assigned_bookings_only: true } }
      },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart'
    });
    assert(assignedTeamRes.authorized && assignedTeamRes.bookingAccess.assignedMatch, 'Restricted Team Member must be allowed on assigned booking');

    const unassignedTeamRes = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'usr-team-other',
        email: 'other.ops@theunbound.in',
        displayName: 'Other Ops',
        emailVerified: true,
        claims: { uid: 'usr-team-other', sub: 'usr-team-other', role: 'TEAM_MEMBER' } as any
      },
      userDoc: {
        id: 'usr-team-other',
        role: 'TEAM_MEMBER',
        approvalStatus: 'APPROVED',
        permissions: { bookingOperations: { upload_service_item_tickets: true, assigned_bookings_only: true } }
      },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-shibuya-kart'
    });
    assert(!unassignedTeamRes.authorized && unassignedTeamRes.httpStatus === 403 && unassignedTeamRes.errorCode === 'BOOKING_ACCESS_RESTRICTED', 'Restricted Team Member must be denied on unassigned booking');

    // 26e: B2B Agent & Buyer -> STRICTLY DENIED 403
    for (const extRole of ['B2B_AGENT', 'BUYER'] as const) {
      const extRes = evaluateServiceItemTicketAuthorization({
        action: 'UPLOAD',
        token: {
          uid: `uid-${extRole.toLowerCase()}`,
          email: `${extRole.toLowerCase()}@agency.com`,
          displayName: extRole,
          emailVerified: true,
          claims: { uid: `uid-${extRole.toLowerCase()}`, sub: `uid-${extRole.toLowerCase()}`, role: extRole } as any
        },
        userDoc: { id: `uid-${extRole.toLowerCase()}`, role: extRole, approvalStatus: 'APPROVED' },
        bookingDoc: sampleBookingDoc,
        bookingId: booking.id,
        serviceItemId: 'svc-shibuya-kart'
      });
      assert(!extRes.authorized && extRes.httpStatus === 403 && extRes.errorCode === 'EXTERNAL_ROLE_DENIED', `${extRole} must be denied 403`);
    }

    // 26f: Unconfirmed Service Item -> DENIED 400
    const unconfRes = evaluateServiceItemTicketAuthorization({
      action: 'UPLOAD',
      token: {
        uid: 'uid-super-1',
        email: 'business@theunbound.in',
        displayName: 'Super Admin',
        emailVerified: true,
        claims: { uid: 'uid-super-1', sub: 'uid-super-1' } as any
      },
      userDoc: { id: 'uid-super-1', role: 'SUPER_ADMIN', approvalStatus: 'APPROVED' },
      bookingDoc: sampleBookingDoc,
      bookingId: booking.id,
      serviceItemId: 'svc-osaka-pending'
    });
    assert(!unconfRes.authorized && unconfRes.httpStatus === 400 && unconfRes.errorCode === 'SERVICE_ITEM_NOT_CONFIRMED', 'Unconfirmed service item must be rejected 400');
  });

  // TC27: Client permissionEngine enforces booking-level assignment scope and explicit ADMIN revocations
  await runCase('TC27: Client permissionEngine enforces booking assignment restrictions and explicit ADMIN permission revocations', async () => {
    const scopedBooking: Booking = {
      ...booking,
      assignedTeamMemberId: 'usr-team-assigned',
      assignedTeamMemberEmailSnapshot: 'assigned@theunbound.in'
    };

    const assignedTeamUser: User = {
      ...teamMemberNoDelete,
      id: 'usr-team-assigned',
      email: 'assigned@theunbound.in',
      permissions: {
        ...teamMemberNoDelete.permissions,
        bookingOperations: {
          ...(teamMemberNoDelete.permissions?.bookingOperations || {}),
          view_service_item_tickets: true,
          upload_service_item_tickets: true,
          assigned_bookings_only: true
        }
      }
    };

    const unassignedTeamUser: User = {
      ...assignedTeamUser,
      id: 'usr-team-other',
      email: 'other@theunbound.in'
    };

    const restrictedAdminUser: User = {
      ...adminUser,
      id: 'usr-admin-restricted',
      email: 'ops.admin@partner.io',
      role: 'ADMIN',
      permissions: {
        bookingOperations: {
          view_service_item_tickets: true,
          upload_service_item_tickets: false,
          delete_service_item_tickets: false
        }
      }
    };

    assert(canUserAccessBookingForTickets(assignedTeamUser, scopedBooking).allowed, 'Assigned team member must pass booking access check');
    assert(!canUserAccessBookingForTickets(unassignedTeamUser, scopedBooking).allowed, 'Unassigned team member must be denied booking access');
    assert(resolveServiceItemTicketPermissions(assignedTeamUser, scopedBooking).canUpload, 'Assigned team member can upload');
    assert(!resolveServiceItemTicketPermissions(unassignedTeamUser, scopedBooking).canUpload, 'Unassigned team member cannot upload');
    assert(!resolveServiceItemTicketPermissions(restrictedAdminUser, scopedBooking).canUpload, 'Regular ADMIN with revoked upload_service_item_tickets cannot upload');
    assert(resolveServiceItemTicketPermissions(restrictedAdminUser, scopedBooking).canView, 'Regular ADMIN retains explicitly enabled view permission');

    const deniedUpload = await uploadServiceItemTicketAsync(
      {
        booking: scopedBooking,
        serviceItemId: 'svc-shibuya-kart',
        file: bytesToBlob(pdf1Bytes, 'application/pdf'),
        originalFilename: 'blocked_unassigned.pdf',
        mimeType: 'application/pdf'
      },
      unassignedTeamUser,
      deps
    );
    assert(!deniedUpload.success && deniedUpload.errorCode === 'PERMISSION_DENIED', 'Upload service must reject unassigned restricted team member');
  });

  // --------------------------------------------------------------------------
  // TC28: Format Classification, Original Filename Preservation & Path Confinement
  // --------------------------------------------------------------------------
  await runCase('TC28: Format classification (PDF/Images/XLSX/Unsupported), filename preservation & server path confinement', async () => {
    assert(resolveTicketAttachmentKind({ fileExtension: 'pdf' }) === 'PDF', 'PDF extension resolves to PDF');
    assert(resolveTicketAttachmentKind({ fileExtension: 'jpg' }) === 'IMAGE', 'JPG extension resolves to IMAGE');
    assert(resolveTicketAttachmentKind({ fileExtension: 'jpeg' }) === 'IMAGE', 'JPEG extension resolves to IMAGE');
    assert(resolveTicketAttachmentKind({ fileExtension: 'png' as any }) === 'IMAGE', 'PNG extension resolves to IMAGE');
    assert(resolveTicketAttachmentKind({ fileExtension: 'webp' as any }) === 'IMAGE', 'WebP extension resolves to IMAGE');
    assert(resolveTicketAttachmentKind({ fileExtension: 'xlsx' }) === 'XLSX', 'XLSX extension resolves to XLSX');
    assert(
      resolveTicketAttachmentKind({ fileExtension: '' as any, originalFilename: 'Ticket_Without_Ext_Field.PDF', mimeType: 'application/pdf' }) === 'PDF',
      'Missing fileExtension falls back to originalFilename/mimeType (never blindly JPG)'
    );
    assert(
      resolveTicketAttachmentKind({ fileExtension: 'docx' as any, originalFilename: 'instructions.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as any }) === 'UNSUPPORTED',
      'Unsupported preview formats classify cleanly as UNSUPPORTED (never misrendered as JPG)'
    );
    assert(getTicketFormatDisplayLabel({ fileExtension: 'png' as any }) === 'PNG', 'PNG displays PNG badge');
    assert(
      resolveTicketDownloadFilename({ originalFilename: 'TeamLab_Entry_Pass.pdf', fileExtension: 'pdf', id: 'doc1' }) === 'TeamLab_Entry_Pass.pdf',
      'Original filename and extension preserved verbatim'
    );
    assert(
      resolveTicketDownloadFilename({ originalFilename: 'Shinkansen_QR', fileExtension: 'pdf', id: 'doc2' }) === 'Shinkansen_QR.pdf',
      'Missing extension appended from authoritative metadata without altering name'
    );

    // Server path confinement checks
    const validPath = normalizeAndValidateTicketStoragePath(
      `bookings/${booking.id}/serviceItems/svc-1/tickets/doc-1/pass.pdf`,
      booking.id,
      FIREBASE_STORAGE_BUCKET
    );
    assert(validPath.valid && validPath.storagePath === `bookings/${booking.id}/serviceItems/svc-1/tickets/doc-1/pass.pdf`, 'Valid booking-scoped path accepted');

    const gsPath = normalizeAndValidateTicketStoragePath(
      `gs://${FIREBASE_STORAGE_BUCKET}/bookings/${booking.id}/serviceItems/svc-1/tickets/doc-1/pass.pdf`,
      booking.id,
      FIREBASE_STORAGE_BUCKET
    );
    assert(gsPath.valid && gsPath.storagePath === `bookings/${booking.id}/serviceItems/svc-1/tickets/doc-1/pass.pdf`, 'gs:// path normalized cleanly');

    const traversalPath = normalizeAndValidateTicketStoragePath(
      `bookings/${booking.id}/../other-booking/serviceItems/svc-1/tickets/doc-1/secret.pdf`,
      booking.id
    );
    assert(!traversalPath.valid, 'Path traversal with .. must be rejected');

    const crossBookingPath = normalizeAndValidateTicketStoragePath(
      `bookings/other-booking-999/serviceItems/svc-1/tickets/doc-1/secret.pdf`,
      booking.id
    );
    assert(!crossBookingPath.valid, 'Cross-booking Storage path must be rejected');

    const externalUrlPath = normalizeAndValidateTicketStoragePath(
      'https://evil.example.com/fake.pdf',
      booking.id
    );
    assert(!externalUrlPath.valid, 'External HTTP URL must never be accepted as Storage path');

    const dispHeader = buildSafeContentDispositionHeader('DOWNLOAD', 'Tokyo Pass (Adults) v1.pdf', 'pdf');
    assert(dispHeader.startsWith('attachment; filename="Tokyo Pass (Adults) v1.pdf"'), 'Content-Disposition header preserves filename for download');
    assert(
      !buildSafeContentDispositionHeader('DOWNLOAD', 'bad\r\nX-Injected: 1.pdf', 'pdf').includes('\r') &&
        !buildSafeContentDispositionHeader('DOWNLOAD', 'bad\r\nX-Injected: 1.pdf', 'pdf').includes('\n'),
      'Content-Disposition strips CRLF header injection characters'
    );
  });

  // --------------------------------------------------------------------------
  // TC29: Ownership Enforcement on Preview & Download (Cross-Booking / Cross-Item / Restricted Staff)
  // --------------------------------------------------------------------------
  await runCase('TC29: Preview & Download enforce booking/service-item ownership and assigned-booking RBAC', async () => {
    const activeTicket = (await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps))[0];
    assert(Boolean(activeTicket), 'Expected an active ticket on svc-shibuya-kart');

    // Correct booking + service item succeeds for both PREVIEW and DOWNLOAD
    const okPreview = await fetchServiceItemTicketBlobAsync(activeTicket, adminUser, 'PREVIEW', deps, {
      booking,
      expectedBookingId: booking.id,
      expectedServiceItemId: 'svc-shibuya-kart'
    });
    assert(okPreview.success && Boolean(okPreview.blob) && Boolean(okPreview.filename), 'Authorized preview succeeds with verified blob and filename');

    const okDownload = await fetchServiceItemTicketBlobAsync(activeTicket, adminUser, 'DOWNLOAD', deps, {
      booking,
      expectedBookingId: booking.id,
      expectedServiceItemId: 'svc-shibuya-kart'
    });
    assert(okDownload.success && Boolean(okDownload.blob) && okDownload.filename === activeTicket.originalFilename, 'Authorized download succeeds with original filename');

    // Cross-booking manipulation rejected
    const crossBookingRes = await fetchServiceItemTicketBlobAsync(activeTicket, adminUser, 'DOWNLOAD', deps, {
      expectedBookingId: 'bkg-completely-different-999'
    });
    assert(!crossBookingRes.success && crossBookingRes.errorCode === 'BOOKING_MISMATCH', 'Cross-booking document access must be rejected');

    // Cross-service-item manipulation rejected
    const crossItemRes = await fetchServiceItemTicketBlobAsync(activeTicket, adminUser, 'PREVIEW', deps, {
      booking,
      expectedBookingId: booking.id,
      expectedServiceItemId: 'svc-teamlab-planets'
    });
    assert(!crossItemRes.success && crossItemRes.errorCode === 'SERVICE_ITEM_MISMATCH', 'Cross-service-item document access must be rejected');

    // Restricted unassigned Team Member denied even with valid ticket metadata
    const unassignedRestrictedBooking: Booking = {
      ...booking,
      assignedTeamMemberId: 'usr-assigned-only-999',
      assignedTeamMemberEmailSnapshot: 'assigned999@theunbound.in'
    };
    const restrictedTeamMember: User = {
      ...teamMemberNoDelete,
      id: 'usr-unassigned-team',
      email: 'unassigned@theunbound.in',
      permissions: {
        ...teamMemberNoDelete.permissions,
        bookingOperations: {
          ...(teamMemberNoDelete.permissions?.bookingOperations || {}),
          view_service_item_tickets: true,
          assigned_bookings_only: true
        }
      }
    };
    const deniedRestricted = await fetchServiceItemTicketBlobAsync(activeTicket, restrictedTeamMember, 'DOWNLOAD', deps, {
      booking: unassignedRestrictedBooking
    });
    assert(!deniedRestricted.success && deniedRestricted.errorCode === 'PERMISSION_DENIED', 'Unassigned restricted team member must be denied download');
  });

  // --------------------------------------------------------------------------
  // TC30: Failure Handling (Missing Object, Invalid Path, HTML Error Page, Network, Missing Metadata)
  // --------------------------------------------------------------------------
  await runCase('TC30: Retrieval failure handling (missing object, invalid path, HTML error page, network, missing metadata)', async () => {
    const sampleTicket = (await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps))[0];
    assert(Boolean(sampleTicket), 'Expected sample ticket');
    const baseBinaryAdapter = deps.binaryAdapter!;

    // 1. Missing Firestore metadata
    const missingMeta = await fetchServiceItemTicketBlobAsync(null as any, adminUser, 'PREVIEW', deps);
    assert(!missingMeta.success && missingMeta.errorCode === 'METADATA_NOT_FOUND', 'Missing metadata returns METADATA_NOT_FOUND');

    // 2. Invalid Storage path (external URL / traversal)
    const badPathTicket: ServiceItemTicketDocument = {
      ...sampleTicket,
      storagePath: 'https://firebasestorage.googleapis.com/expired-token-url'
    };
    const badPathRes = await fetchServiceItemTicketBlobAsync(badPathTicket, adminUser, 'DOWNLOAD', deps);
    assert(!badPathRes.success && badPathRes.errorCode === 'INVALID_STORAGE_PATH', 'HTTP URL in storagePath rejected with INVALID_STORAGE_PATH');

    // 3. Missing Storage object (storage/object-not-found)
    const missingObjAdapter: ServiceItemTicketBinaryAdapter = {
      ...baseBinaryAdapter,
      async downloadBlob() {
        const e: any = new Error('Object does not exist');
        e.code = 'storage/object-not-found';
        throw e;
      }
    };
    const missingObjRes = await fetchServiceItemTicketBlobAsync(sampleTicket, adminUser, 'DOWNLOAD', {
      ...deps,
      binaryAdapter: missingObjAdapter
    });
    assert(!missingObjRes.success && missingObjRes.errorCode === 'OBJECT_NOT_FOUND', 'Missing Storage object returns OBJECT_NOT_FOUND');
    assert(Boolean(missingObjRes.error?.includes(sampleTicket.id)), 'Missing Storage object error reports exact attachment ID');

    // 4. HTML error page disguised as PDF must NEVER be returned as a valid download
    const htmlErrorBytes = new TextEncoder().encode('<!DOCTYPE html><html><body>404 Not Found</body></html>');
    assert(!validateDownloadedTicketBytes(htmlErrorBytes, 'application/pdf').valid, 'Client payload validator rejects HTML disguised as PDF');
    assert(!validateRetrievedTicketPayload(htmlErrorBytes, 'text/html', 'application/pdf').valid, 'Server payload validator rejects HTML error page');
    assert(!validateRetrievedTicketPayload(new Uint8Array(0), 'application/pdf', 'application/pdf').valid, 'Server payload validator rejects 0-byte payload');

    const htmlReturningAdapter: ServiceItemTicketBinaryAdapter = {
      ...baseBinaryAdapter,
      async downloadBlob() {
        return new Blob([htmlErrorBytes], { type: 'application/pdf' });
      }
    };
    const htmlRes = await fetchServiceItemTicketBlobAsync(sampleTicket, adminUser, 'DOWNLOAD', {
      ...deps,
      binaryAdapter: htmlReturningAdapter
    });
    assert(!htmlRes.success && htmlRes.errorCode === 'INVALID_FILE_PAYLOAD', 'HTML error page disguised as PDF is rejected before download');

    // 5. Network interruption is classified as retryable NETWORK_UNAVAILABLE
    const offlineAdapter: ServiceItemTicketBinaryAdapter = {
      ...baseBinaryAdapter,
      async downloadBlob() {
        const e: any = new Error('Failed to fetch due to network reset');
        e.code = 'storage/network-offline';
        throw e;
      }
    };
    const offlineRes = await fetchServiceItemTicketBlobAsync(sampleTicket, adminUser, 'PREVIEW', {
      ...deps,
      binaryAdapter: offlineAdapter
    });
    assert(!offlineRes.success && offlineRes.errorCode === 'NETWORK_UNAVAILABLE' && offlineRes.isRetryable === true, 'Network interruption returns retryable NETWORK_UNAVAILABLE');

    // 6. Verify failures never deleted or corrupted existing ticket metadata
    const stillPresent = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(stillPresent.some(t => t.id === sampleTicket.id && t.status === 'ACTIVE'), 'Retrieval failures never delete or corrupt attachment metadata');
  });

  // --------------------------------------------------------------------------
  // TC31: Persistence Across Cache Clear + Multi-Attachment Exact Byte Isolation
  // --------------------------------------------------------------------------
  await runCase('TC31: Post-refresh cache clear and multi-attachment exact byte isolation', async () => {
    const itemTickets = await listServiceItemTicketsAsync(booking.id, 'svc-shibuya-kart', adminUser, deps);
    assert(itemTickets.length >= 2, 'Expected multiple attachments on svc-shibuya-kart');

    // Simulate browser refresh by clearing in-memory binary cache
    clearSessionTicketBinaryCache();

    const retrievedById = new Map<string, Uint8Array>();
    for (const t of itemTickets) {
      const prevRes = await fetchServiceItemTicketBlobAsync(t, adminUser, 'PREVIEW', deps, {
        booking,
        expectedBookingId: booking.id,
        expectedServiceItemId: 'svc-shibuya-kart'
      });
      const dlRes = await fetchServiceItemTicketBlobAsync(t, adminUser, 'DOWNLOAD', deps, {
        booking,
        expectedBookingId: booking.id,
        expectedServiceItemId: 'svc-shibuya-kart'
      });
      assert(prevRes.success && Boolean(prevRes.blob), `Post-refresh preview failed for ${t.id}`);
      assert(dlRes.success && Boolean(dlRes.blob), `Post-refresh download failed for ${t.id}`);
      const prevBytes = new Uint8Array(await prevRes.blob!.arrayBuffer());
      const dlBytes = new Uint8Array(await dlRes.blob!.arrayBuffer());
      assert(uint8Equal(prevBytes, dlBytes), `Preview and Download bytes must match identically for ${t.id}`);
      const storedObj = infra.storageObjects.get(t.storagePath);
      assert(Boolean(storedObj), `Expected stored binary in simulator for ${t.storagePath}`);
      assert(uint8Equal(dlBytes, storedObj!.bytes), `Downloaded bytes must match original Storage bytes for ${t.id}`);
      retrievedById.set(t.id, dlBytes);
    }

    // Confirm distinct attachments returned distinct original payloads (no cross-contamination)
    const [first, second] = itemTickets;
    assert(
      !uint8Equal(retrievedById.get(first.id)!, retrievedById.get(second.id)!),
      'Distinct attachments on the same service item must return their own unique original bytes'
    );

    // Verify normalizeTicketStoragePath handles storage:// prefix cleanly
    const norm = normalizeTicketStoragePath(`storage://bookings/${booking.id}/serviceItems/svc-shibuya-kart/tickets/t1/pass.pdf`, booking.id);
    assert(norm.valid && norm.storagePath === `bookings/${booking.id}/serviceItems/svc-shibuya-kart/tickets/t1/pass.pdf`, 'storage:// prefix normalized cleanly');
  });

  console.log('========================================================================');
  console.log(`SERVICE ITEM TICKETS AUDIT COMPLETE: ${passed} passed, ${failed} failed`);
  console.log('========================================================================');
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal audit error:', err);
  process.exit(1);
});
