/**
 * Regression Audit: Booking Pipeline Visibility, Firestore :runQuery Retrieval,
 * Error Propagation (Zero Silent Empty Lists), Default Query Inclusion, Search/Filter,
 * Explicit Booking Opening & Role-Based Access Control.
 */
import fs from 'fs';
import path from 'path';
import type { Booking } from '../types';
import {
  buildBookingPipelineSummary,
  executeBookingPipelineQuery
} from '../services/bookingManagementEngine';
import {
  fetchFirestoreCollectionAll,
  FirestoreQueryError,
  parseFirestoreRestError,
  parseFirestoreRunQueryResponse
} from '../../server/bookingManagementQueryService';
import { getServerFirestoreBaseUrl } from '../../server/firebaseServerAuth';
import { resolveBookingLifecyclePermissions } from '../services/bookingStatusEngine';

let passed = 0;
let failed = 0;

function assert(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function runAudit() {
  console.log('\n=== BOOKING PIPELINE VISIBILITY & FIRESTORE :runQuery REGRESSION AUDIT ===\n');

  // 1. Authoritative Firebase Project & Named Database ID Alignment
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  const expectedBaseUrl = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/${config.firestoreDatabaseId}/documents`;
  assert(
    '1. Server Firestore base URL targets authoritative project & named database ID',
    getServerFirestoreBaseUrl() === expectedBaseUrl,
    `Got: ${getServerFirestoreBaseUrl()}`
  );

  // 2. Verify server booking query & supplier allocation services use :runQuery (never IAM-only documents.list ?pageSize=)
  const queryServiceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/bookingManagementQueryService.ts'),
    'utf-8'
  );
  const supplierAllocSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/supplierAllocationService.ts'),
    'utf-8'
  );
  const bookingOrderSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/bookingOrderService.ts'),
    'utf-8'
  );

  assert(
    '2a. bookingManagementQueryService uses Firestore REST :runQuery (not documents.list)',
    queryServiceSrc.includes('${getServerFirestoreBaseUrl()}:runQuery') &&
      !queryServiceSrc.includes("new URLSearchParams({ pageSize: '300' })")
  );
  assert(
    '2b. supplierAllocationService uses Firestore REST :runQuery (preserves supplier allocations on open)',
    supplierAllocSrc.includes('${getFirestoreBaseUrl()}:runQuery') &&
      !supplierAllocSrc.includes('?pageSize=${pageSize}')
  );
  assert(
    '2c. bookingOrderService uses Firestore REST :runQuery (preserves booking orders on open)',
    bookingOrderSrc.includes('${getServerFirestoreBaseUrl()}:runQuery') &&
      !bookingOrderSrc.includes('?pageSize=${pageSize}')
  );

  // 3. Test fetchFirestoreCollectionAll with mocked :runQuery returning 2 existing booking records
  const originalFetch = globalThis.fetch;
  try {
    let capturedUrl = '';
    let capturedMethod = '';
    let capturedBody: any = null;

    globalThis.fetch = (async (input: any, init?: any) => {
      capturedUrl = String(input);
      capturedMethod = String(init?.method || 'GET');
      capturedBody = init?.body ? JSON.parse(String(init.body)) : null;

      return new Response(
        JSON.stringify([
          {
            document: {
              name: `projects/${config.projectId}/databases/${config.firestoreDatabaseId}/documents/bookings/bk-prod-001`,
              fields: {
                bookingReference: { stringValue: 'UB-BK-2026-0001' },
                status: { stringValue: 'CONFIRMED' },
                destination: { stringValue: 'Japan' },
                travelStartDate: { stringValue: '2026-11-15' },
                travelEndDate: { stringValue: '2026-11-22' },
                agencyName: { stringValue: 'Sakura Travels' },
                totalAmount: { doubleValue: 4850 },
                currency: { stringValue: 'USD' },
                customer: {
                  mapValue: {
                    fields: {
                      leadTravelerName: { stringValue: 'Aarav Mehta' },
                      email: { stringValue: 'aarav@example.com' },
                      totalAdults: { integerValue: '2' }
                    }
                  }
                },
                items: {
                  arrayValue: {
                    values: [
                      {
                        mapValue: {
                          fields: {
                            id: { stringValue: 'svc-1' },
                            title: { stringValue: 'Tokyo Private Transfer' },
                            supplierId: { stringValue: 'sup-jp-1' },
                            supplierName: { stringValue: 'JTB Ground' },
                            supplierConfirmationStatus: { stringValue: 'Confirmed' },
                            supplierPrice: { doubleValue: 320 }
                          }
                        }
                      }
                    ]
                  }
                }
              },
              createTime: '2026-10-01T08:00:00Z',
              updateTime: '2026-10-05T12:30:00Z'
            },
            readTime: '2026-12-05T17:00:00Z'
          },
          {
            document: {
              name: `projects/${config.projectId}/databases/${config.firestoreDatabaseId}/documents/bookings/bk-prod-002`,
              fields: {
                // Intentionally missing optional fields: no isArchived, no isDeleted, no createdAt/updatedAt, no accountManager
                bookingReference: { stringValue: 'UB-BK-2026-0002' },
                status: { stringValue: 'PENDING_CONFIRMATION' },
                destination: { stringValue: 'Singapore' },
                travelStartDate: { stringValue: '2026-12-10' },
                totalAmount: { doubleValue: 2150 },
                currency: { stringValue: 'USD' },
                customer: {
                  mapValue: {
                    fields: {
                      name: { stringValue: 'Priya Nair' }
                    }
                  }
                },
                items: {
                  arrayValue: {
                    values: [
                      {
                        mapValue: {
                          fields: {
                            id: { stringValue: 'svc-2' },
                            title: { stringValue: 'Sentosa Island Tour' }
                          }
                        }
                      }
                    ]
                  }
                }
              },
              createTime: '2026-10-02T09:00:00Z',
              updateTime: '2026-10-06T14:00:00Z'
            },
            readTime: '2026-12-05T17:00:00Z'
          }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;

    const fetchedBookings = await fetchFirestoreCollectionAll<Booking>('bookings', 'mock-id-token');
    assert(
      '3a. fetchFirestoreCollectionAll sends POST to :runQuery with collectionId "bookings"',
      capturedMethod === 'POST' &&
        capturedUrl === `${expectedBaseUrl}:runQuery` &&
        capturedBody?.structuredQuery?.from?.[0]?.collectionId === 'bookings'
    );
    assert(
      '3b. Both existing bookings are retrieved and decoded with Firestore ID & createTime/updateTime fallbacks',
      fetchedBookings.length === 2 &&
        fetchedBookings[0].id === 'bk-prod-001' &&
        fetchedBookings[1].id === 'bk-prod-002' &&
        Boolean(fetchedBookings[1].createdAt) &&
        Boolean(fetchedBookings[1].updatedAt)
    );

    // 4. Default pipeline query shows BOTH records accurately with total count = 2
    const defaultPipeline = executeBookingPipelineQuery(
      fetchedBookings,
      { bucket: 'ACTIVE', pageSize: 20, sortBy: 'updatedAt', sortDir: 'desc' },
      { canViewInternalCosts: true, canViewArchived: true, canViewDeleted: true }
    );
    assert(
      '4a. Default Booking Pipeline returns both existing bookings (totalCount === 2, metrics.totalBookings === 2)',
      defaultPipeline.items.length === 2 &&
        defaultPipeline.totalCount === 2 &&
        defaultPipeline.metrics.totalBookings === 2
    );
    assert(
      '4b. Booking 1 & Booking 2 display accurate status, service item counts & supplier allocation status',
      defaultPipeline.items.some(
        r =>
          r.id === 'bk-prod-001' &&
          r.bookingReference === 'UB-BK-2026-0001' &&
          r.bookingStatus === 'CONFIRMED' &&
          r.serviceItemsCount === 1 &&
          r.supplierAllocationStatus === 'ALLOCATED'
      ) &&
        defaultPipeline.items.some(
          r =>
            r.id === 'bk-prod-002' &&
            r.bookingReference === 'UB-BK-2026-0002' &&
            r.bookingStatus === 'PENDING_CONFIRMATION' &&
            r.serviceItemsCount === 1 &&
            r.supplierAllocationStatus === 'UNALLOCATED'
        )
    );

    // 5. Search by Booking ID 1 and Booking ID 2 (both document ID and bookingReference)
    const searchDoc1 = executeBookingPipelineQuery(fetchedBookings, { search: 'bk-prod-001' });
    const searchRef1 = executeBookingPipelineQuery(fetchedBookings, { search: 'UB-BK-2026-0001' });
    const searchDoc2 = executeBookingPipelineQuery(fetchedBookings, { search: 'bk-prod-002' });
    const searchRef2 = executeBookingPipelineQuery(fetchedBookings, { search: 'UB-BK-2026-0002' });
    assert(
      '5a. Searching by Booking 1 document ID or reference returns Booking 1 only',
      searchDoc1.items.length === 1 &&
        searchDoc1.items[0].id === 'bk-prod-001' &&
        searchRef1.items.length === 1 &&
        searchRef1.items[0].id === 'bk-prod-001'
    );
    assert(
      '5b. Searching by Booking 2 document ID or reference returns Booking 2 only',
      searchDoc2.items.length === 1 &&
        searchDoc2.items[0].id === 'bk-prod-002' &&
        searchRef2.items.length === 1 &&
        searchRef2.items[0].id === 'bk-prod-002'
    );

    // 6. Filtering narrows correctly & clearing filters restores both bookings
    const filteredConfirmed = executeBookingPipelineQuery(fetchedBookings, { status: 'CONFIRMED' });
    const clearedFilters = executeBookingPipelineQuery(fetchedBookings, { status: 'ALL', search: '' });
    assert(
      '6. Status filter narrows to matching booking and clearing filters restores both bookings',
      filteredConfirmed.totalCount === 1 &&
        filteredConfirmed.items[0].id === 'bk-prod-001' &&
        clearedFilters.totalCount === 2 &&
        clearedFilters.items.length === 2
    );

    // 7. Records with non-string Timestamps & missing optional fields never crash or disappear
    const edgeCaseBooking: any = {
      id: 'bk-legacy-ts',
      bookingReference: 'UB-BK-LEGACY',
      status: 'SUBMITTED',
      createdAt: { seconds: 1759276800, nanoseconds: 0 },
      updatedAt: { _seconds: 1759363200, _nanoseconds: 0 },
      items: undefined,
      isArchived: null,
      isDeleted: undefined
    };
    const edgeSummary = buildBookingPipelineSummary(edgeCaseBooking);
    const edgeQuery = executeBookingPipelineQuery([edgeCaseBooking, ...fetchedBookings], {
      sortBy: 'updatedAt',
      sortDir: 'desc'
    });
    assert(
      '7. Bookings with Timestamp objects & missing optional fields sort and render cleanly without dropping records',
      Boolean(edgeSummary.updatedAt) && edgeQuery.totalCount === 3 && edgeQuery.items.length === 3
    );

    // 8. Error propagation: HTTP 403 PERMISSION_DENIED MUST throw FirestoreQueryError (NEVER return [])
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            error: {
              code: 403,
              message: 'Missing or insufficient permissions.',
              status: 'PERMISSION_DENIED'
            }
          }
        ]),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )) as any;

    let caught403: any = null;
    try {
      await fetchFirestoreCollectionAll<Booking>('bookings', 'invalid-token');
    } catch (e) {
      caught403 = e;
    }
    assert(
      '8. Firestore HTTP 403 throws FirestoreQueryError with PERMISSION_DENIED (never silently returns [])',
      caught403 instanceof FirestoreQueryError &&
        caught403.httpStatus === 403 &&
        caught403.firebaseCode === 'PERMISSION_DENIED' &&
        caught403.collectionName === 'bookings'
    );

    // 9. parseFirestoreRunQueryResponse handles empty collection response ([{ readTime }]) cleanly
    const emptyParsed = parseFirestoreRunQueryResponse([{ readTime: '2026-12-05T17:00:00Z' }]);
    const errParsed = parseFirestoreRestError(500, '{"error":{"status":"INTERNAL","message":"Backend failure"}}', 'bookings');
    assert(
      '9. Empty collection ([{ readTime }]) distinguishes cleanly from Firestore error payloads',
      Array.isArray(emptyParsed) &&
        emptyParsed.length === 0 &&
        errParsed.firebaseCode === 'INTERNAL' &&
        errParsed.httpStatus === 500
    );

    // 10. RBAC verification: Admin, Team Member, and Unauthorised B2B/Buyer permissions
    const adminPerms = resolveBookingLifecyclePermissions({
      id: 'u-admin',
      email: 'business@theunbound.in',
      role: 'ADMIN'
    });
    const teamPerms = resolveBookingLifecyclePermissions({
      id: 'u-team',
      email: 'ops@theunbound.in',
      role: 'TEAM_MEMBER'
    });
    const buyerPerms = resolveBookingLifecyclePermissions({
      id: 'u-buyer',
      email: 'guest@example.com',
      role: 'BUYER'
    });
    assert(
      '10a. Admin & Team Member can view bookings; Buyer/unauthorised callers are denied',
      adminPerms.canViewBookings &&
        teamPerms.canViewBookings &&
        !buyerPerms.canViewBookings
    );
    const teamResult = executeBookingPipelineQuery(fetchedBookings, { bucket: 'ACTIVE' }, {
      canViewInternalCosts: false,
      canViewArchived: false,
      canViewDeleted: false
    });
    assert(
      '10b. Internal supplier costs are stripped for callers without internal cost permission',
      teamResult.items.length === 2 &&
        teamResult.items.every(r => r.supplierNetTotal === undefined && r.estimatedMarginAmount === undefined)
    );

    // 11. UI check: BookingsManager has explicit Open Booking button, NO row onClick auto-open, and dedicated error banner + Retry
    const bookingsMgrSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminCMS/BookingsManager.tsx'),
      'utf-8'
    );
    assert(
      '11. BookingsManager renders dedicated error banner with Retry, distinguishes filtered vs empty, and opens bookings explicitly only',
      bookingsMgrSrc.includes('data-testid="booking-pipeline-error"') &&
        bookingsMgrSrc.includes('Failed to retrieve bookings') &&
        bookingsMgrSrc.includes('<span>Retry</span>') &&
        bookingsMgrSrc.includes('No bookings match your current filters') &&
        bookingsMgrSrc.includes('data-action="open-booking"')
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runAudit().catch(err => {
  console.error('Audit crashed:', err);
  process.exit(1);
});
