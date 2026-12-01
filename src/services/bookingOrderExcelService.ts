import * as XLSX from 'xlsx';
import {
  Booking,
  BookingOrder,
  BookingOrderItem,
  BookingOrderVersionSnapshot,
  CurrencyCode
} from '../types';
import { groupItemsByItineraryDay, sortItemsByQuotationSequence } from './supplierAllocationEngine';

// ============================================================================
// SUPPLIER BOOKING ORDER EXCEL (.XLSX) EXPORT ENGINE
// Generates genuine multi-sheet OOXML .xlsx spreadsheets using SheetJS (xlsx):
//   - Primary Sheet: "Booking Order" with exact operational + Supplier Nett Cost columns
//   - Secondary Sheet: "Order Overview" with Order Metadata & full unclipped Quotation Narrative
//   - Strictly contains Supplier Nett Cost ONLY (ZERO selling prices or internal margins)
// ============================================================================

export interface GeneratedExcelResult {
  filename: string;
  mimeType: string;
  version: number;
  arrayBuffer: ArrayBuffer;
  uint8Array: Uint8Array;
  base64: string;
  sizeBytes: number;
}

export const BOOKING_ORDER_EXCEL_HEADERS = [
  'S. No.',
  'Service Item ID',
  'Itinerary Day',
  'Activity',
  'Description',
  'Day-wise Narrative & Overview',
  'Activity Narrative & Overview',
  'Destination',
  'Hub',
  'Service Date',
  'Service Time',
  'Adults',
  'Children',
  'Infants',
  'Total PAX',
  'Vehicle Type',
  'Ticket Type',
  'Meeting Point',
  'Pickup Location',
  'Drop-off Location',
  'Inclusions',
  'Exclusions',
  'Operational Instructions',
  'Nett Price',
  'Quantity',
  'Total Nett Price',
  'Currency'
] as const;

function safeFileSegment(str?: string): string {
  return (str || 'BOOKING')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function currencyNumFmt(currency: CurrencyCode | string = 'USD'): string {
  const zeroDec = ['JPY', 'IDR', 'KRW', 'VND'].includes(String(currency || '').toUpperCase());
  return zeroDec ? '#,##0' : '#,##0.00';
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function generateBookingOrderExcel(
  order: BookingOrder,
  booking?: Booking | null,
  requestedVersion?: number
): GeneratedExcelResult {
  const versionEntry =
    requestedVersion !== undefined
      ? (order.versionHistory || []).find(v => v.version === requestedVersion)
      : undefined;

  const activeVersion = versionEntry ? versionEntry.version : (order.version || 1);
  const snap: BookingOrderVersionSnapshot = versionEntry
    ? versionEntry.snapshot
    : {
        supplierId: order.supplierId,
        supplierName: order.supplierName,
        supplierEmail: order.supplierEmail,
        supplierPhone: order.supplierPhone,
        supplierContactPerson: order.supplierContactPerson,
        allocationType: order.allocationType,
        supplierAllocationId: order.supplierAllocationId,
        currency: order.currency,
        totalNettPrice: order.totalNettPrice,
        consolidatedNettPrice: order.consolidatedNettPrice,
        consolidatedOriginalNettPrice: order.consolidatedOriginalNettPrice,
        consolidatedOriginalCurrency: order.consolidatedOriginalCurrency,
        fxSnapshot: order.fxSnapshot,
        useConsolidatedPrice: order.useConsolidatedPrice,
        isPendingSupplierCost: order.isPendingSupplierCost,
        quotationNarrativeOverview: order.quotationNarrativeOverview,
        specialOperationalNotes: order.specialOperationalNotes,
        supplierTermsNotes: order.supplierTermsNotes,
        amendmentNotice: order.amendmentNotice,
        items: order.items || []
      };

  const orderedItems = sortItemsByQuotationSequence(snap.items || []);
  const fxSnap = snap.fxSnapshot || order.fxSnapshot;
  const fxBasisSummary = fxSnap?.appliedRates
    ? Object.entries(fxSnap.appliedRates)
        .map(([pair, rate]) => `${pair} @ ${rate}`)
        .join(', ')
    : '';

  const currency = (snap.currency || order.currency || 'USD') as CurrencyCode;
  const bookingRef = order.bookingReference || booking?.bookingReference || 'BOOKING';
  const numFmt = currencyNumFmt(currency);

  const wb = XLSX.utils.book_new();

  // Sheet 1: Structured Activity & Supplier Nett Cost Matrix (strictly in original quotation sequence)
  const rows: any[][] = [[...BOOKING_ORDER_EXCEL_HEADERS]];

  orderedItems.forEach((it: BookingOrderItem, idx: number) => {
    const itemCur = it.currency || currency;
    const dayLabel = it.dayNumber ? `Day ${it.dayNumber}` : '';
    rows.push([
      idx + 1,
      it.serviceItemId || '',
      dayLabel,
      it.productName || '',
      it.productDescription || '',
      it.dayNarrativeOverview || '',
      [it.narrativeOverview, it.operationalOverview].filter(Boolean).join('\n\n'),
      it.destination || order.destination || '',
      it.cityHub || '',
      it.serviceDate || '',
      [it.serviceTime, it.reportingTime ? `Report: ${it.reportingTime}` : ''].filter(Boolean).join(' | '),
      Number(it.adults || 0),
      Number(it.children || 0),
      Number(it.infants || 0),
      Number(it.totalPax || 0),
      it.vehicleType
        ? `${it.vehicleType}${it.vehicleCount ? ` x${it.vehicleCount}` : ''}${it.vehicleSeaterCapacity ? ` (${it.vehicleSeaterCapacity} Seats)` : ''}`
        : '',
      it.ticketTierName || '',
      it.meetingPoint || '',
      it.pickupLocation || '',
      it.dropoffLocation || '',
      (it.inclusions || []).join('\n'),
      (it.exclusions || []).join('\n'),
      [it.operationalInstructions, it.orderItemNotes].filter(Boolean).join('\n'),
      it.isPendingSupplierCost ? 'Pending Supplier Cost' : Number(it.individualNettPrice || 0),
      Number(it.quantity || 1),
      it.isPendingSupplierCost ? 'Pending Supplier Cost' : Number(it.totalNettPrice || 0),
      itemCur
    ]);
  });

  // Totals Footer Row
  const totalRowIdx = rows.length + 1; // 1-indexed spreadsheet row
  const totalLabel = snap.useConsolidatedPrice
    ? 'CONSOLIDATED NETT TOTAL'
    : 'TOTAL SUPPLIER NETT COST';
  const totalVal = snap.isPendingSupplierCost
    ? 'Pending Supplier Cost'
    : Number(
        snap.useConsolidatedPrice && snap.consolidatedNettPrice !== undefined
          ? snap.consolidatedNettPrice
          : snap.totalNettPrice || 0
      );

  const footerRow = new Array(BOOKING_ORDER_EXCEL_HEADERS.length).fill('');
  footerRow[3] = totalLabel;
  footerRow[25] = totalVal;
  footerRow[26] = currency;
  rows.push(footerRow);

  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Explicit numeric/currency formatting for cost and count cells
  for (let r = 1; r <= orderedItems.length; r++) {
    const item = orderedItems[r - 1];
    const rowFmt = currencyNumFmt(item?.currency || currency);
    const cellAddr = (colIdx: number) => XLSX.utils.encode_cell({ r, c: colIdx });

    // Integer PAX & S.No & Qty columns (0, 11, 12, 13, 14, 24)
    [0, 11, 12, 13, 14, 24].forEach(c => {
      const cell = ws[cellAddr(c)];
      if (cell && typeof cell.v === 'number') {
        cell.t = 'n';
        cell.z = '#,##0';
      }
    });

    // Monetary Nett Price columns (23, 25) unless Pending Supplier Cost
    [23, 25].forEach(c => {
      const cell = ws[cellAddr(c)];
      if (cell && typeof cell.v === 'number') {
        cell.t = 'n';
        cell.z = rowFmt;
      }
    });
  }

  // Format total cost cell on footer row
  const totalCostCell = ws[XLSX.utils.encode_cell({ r: totalRowIdx - 1, c: 25 })];
  if (totalCostCell && typeof totalCostCell.v === 'number') {
    totalCostCell.t = 'n';
    totalCostCell.z = numFmt;
  }

  // Apply calculated column widths based on headers + wrapped multi-line limits
  ws['!cols'] = BOOKING_ORDER_EXCEL_HEADERS.map((hdr, colIdx) => {
    if (colIdx === 0) return { wch: 7 };
    if (colIdx === 1) return { wch: 20 };
    if (colIdx === 2) return { wch: 13 };
    if (colIdx === 3) return { wch: 30 };
    if (colIdx === 4 || colIdx === 5 || colIdx === 6) return { wch: 44 };
    if (colIdx === 20 || colIdx === 21 || colIdx === 22) return { wch: 36 };
    if (colIdx >= 11 && colIdx <= 14) return { wch: 11 };
    if (colIdx >= 23) return { wch: 18 };
    const maxDataLen = rows.reduce((m, row) => {
      const val = String(row[colIdx] ?? '');
      const firstLine = val.split('\n')[0] || '';
      return Math.max(m, firstLine.length);
    }, hdr.length);
    return { wch: Math.min(34, Math.max(hdr.length + 3, maxDataLen + 2)) };
  });

  // Frozen header row & AutoFilter on exact header/item range
  const lastDataRow = Math.max(1, orderedItems.length + 1);
  ws['!autofilter'] = {
    ref: `A1:${XLSX.utils.encode_col(BOOKING_ORDER_EXCEL_HEADERS.length - 1)}${lastDataRow}`
  };
  (ws as any)['!views'] = [{ state: 'frozen', ySplit: 1 }];

  XLSX.utils.book_append_sheet(wb, ws, 'Booking Order');

  // Sheet 2: Order Overview & Day-wise Narrative Breakdown (strictly per-day, never Journey-level fallback)
  const uniqueDayNarratives: Array<{ label: string; text: string }> = [];
  const seenDayKeys = new Set<string>();
  orderedItems.forEach(it => {
    if (!it.dayNarrativeOverview || !it.dayNarrativeOverview.trim()) return;
    const key = it.dayId || (it.dayNumber ? `day-${it.dayNumber}` : it.serviceItemId);
    if (seenDayKeys.has(key)) return;
    seenDayKeys.add(key);
    uniqueDayNarratives.push({
      label: it.dayNumber ? `Day ${it.dayNumber} Narrative & Overview` : `Day-wise Narrative (${it.productName})`,
      text: it.dayNarrativeOverview
    });
  });

  const dayGroups = groupItemsByItineraryDay(orderedItems, booking?.itineraryDays);
  const daySequenceSummaryRows: any[][] = dayGroups.map(g => [
    `${g.label} Services (${g.date || 'Date TBD'})`,
    g.items.map((it, idx) => `${idx + 1}. ${it.productName}`).join(' -> ')
  ]);

  const overviewRows: any[][] = [
    ['FIELD', 'VALUE'],
    ['Booking Order Number', order.orderNumber],
    ['Version', `v${activeVersion}`],
    ['Status', order.status],
    ['Booking Reference', bookingRef],
    ['Allocation Type', snap.allocationType || 'NONE'],
    ['Supplier Allocation ID', snap.supplierAllocationId || 'N/A'],
    ['Supplier Name', snap.supplierName || ''],
    ['Supplier Contact', snap.supplierContactPerson || ''],
    ['Supplier Email', snap.supplierEmail || ''],
    ['Supplier Phone', snap.supplierPhone || ''],
    ['Destination', order.destination || booking?.destination || ''],
    ['Travel Start Date', order.travelStartDate || booking?.travelStartDate || ''],
    ['Travel End Date', order.travelEndDate || booking?.travelEndDate || ''],
    ['Lead Traveller', order.leadTravelerName || booking?.customer?.leadTravelerName || ''],
    ['Currency', currency],
    ...(fxBasisSummary ? [['FX Conversion Basis', fxBasisSummary]] : []),
    ...(fxSnap?.fxSource && fxBasisSummary ? [['FX Source', `${fxSnap.fxSource} (${fxSnap.fxRateTimestamp})`]] : []),
    ['Total Supplier Nett Cost', snap.isPendingSupplierCost ? 'Pending Supplier Cost' : totalVal],
    ...daySequenceSummaryRows,
    ...uniqueDayNarratives.map(d => [d.label, d.text]),
    ...(snap.quotationNarrativeOverview ? [['Order Operational Summary', snap.quotationNarrativeOverview]] : []),
    ['Special Operational Notes', snap.specialOperationalNotes || ''],
    ['Supplier Notes & Terms', snap.supplierTermsNotes || ''],
    ['Amendment Notice', snap.amendmentNotice || '']
  ];
  const wsOverview = XLSX.utils.aoa_to_sheet(overviewRows);
  wsOverview['!cols'] = [{ wch: 36 }, { wch: 96 }];
  XLSX.utils.book_append_sheet(wb, wsOverview, 'Order Overview');

  const uint8 = new Uint8Array(
    XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
  );
  const arrayBuffer = uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength);
  const filename = `Booking_Order_${safeFileSegment(bookingRef)}_v${activeVersion}.xlsx`;

  return {
    filename,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    version: activeVersion,
    arrayBuffer,
    uint8Array: uint8,
    base64: uint8ToBase64(uint8),
    sizeBytes: uint8.byteLength
  };
}
