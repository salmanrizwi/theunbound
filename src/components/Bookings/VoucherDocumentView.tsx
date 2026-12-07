import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Booking, BookingItem, BookingVoucher } from '../../types';
import {
  Printer,
  Download,
  CheckCircle2,
  MapPin,
  Calendar,
  Clock,
  Users,
  Phone,
  ShieldCheck,
  AlertTriangle,
  ExternalLink,
  Car,
  Ticket,
  Building2,
  Loader2,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw
} from 'lucide-react';
import { AppDatabase } from '../../services/db';
import {
  ChronologicalDayGroup,
  formatPassengerBreakdown,
  formatReadableDate,
  groupBookingItemsByDay,
  hydrateBookingServiceItem,
  HydratedBookingServiceItem,
  resolveAuthoritativeDayNarrative,
  resolveVoucherActivityDisplayContent,
  sanitizeVerifiedGoogleMapsUrl,
  sortBookingItemsByItineraryOrder
} from '../../services/bookingOperationsSyncService';
import { RichTextRenderer } from '../common/RichTextRenderer';

const MIN_ZOOM = 60;
const MAX_ZOOM = 160;
const ZOOM_STEP = 10;
const BASE_SHEET_WIDTH_PX = 820;

interface VoucherDocumentViewProps {
  voucher: BookingVoucher;
  booking?: Booking | null;
  onClose?: () => void;
  onRegenerate?: () => void;
  isOutdated?: boolean;
  isModal?: boolean;
}

/**
 * Renders structured multi-paragraph & bullet-list text safely without raw HTML injection,
 * preserving paragraph breaks, line breaks, and list formatting identically to the PDF output.
 */
const FormattedVoucherText: React.FC<{ text: string }> = React.memo(({ text }) => {
  const blocks = useMemo(() => {
    const normalized = text.replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];
    return normalized
      .split(/\n{2,}/)
      .map(block => block.trim())
      .filter(Boolean);
  }, [text]);

  if (blocks.length === 0) return null;

  return (
    <div className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
      {blocks.map((block, bIdx) => {
        const lines = block
          .split('\n')
          .map(l => l.trimEnd())
          .filter(l => l.trim().length > 0);
        const isBulletBlock = lines.length > 0 && lines.every(l => /^[-•*]\s+/.test(l.trim()));
        const isNumberedBlock = lines.length > 0 && lines.every(l => /^\d+\.\s+/.test(l.trim()));

        if (isBulletBlock) {
          return (
            <ul key={bIdx} className="list-disc pl-4 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{line.trim().replace(/^[-•*]\s+/, '')}</li>
              ))}
            </ul>
          );
        }

        if (isNumberedBlock) {
          return (
            <ol key={bIdx} className="list-decimal pl-4 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{line.trim().replace(/^\d+\.\s+/, '')}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-line">
            {lines.join('\n')}
          </p>
        );
      })}
    </div>
  );
});

FormattedVoucherText.displayName = 'FormattedVoucherText';

export const VoucherDocumentView: React.FC<VoucherDocumentViewProps> = ({
  voucher,
  booking: propBooking,
  onClose,
  onRegenerate,
  isOutdated = false,
  isModal
}) => {
  const printRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const lastScrollTopRef = useRef<number>(0);
  const activeVoucherIdRef = useRef<string>(voucher.id);

  const db = AppDatabase.getInstance();
  const companyProfile = useMemo(() => db.getCentralCompanyProfile(), [db]);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [naturalSheetHeight, setNaturalSheetHeight] = useState<number>(0);

  const modalLayout = isModal ?? Boolean(onClose);

  const resolvedBooking = useMemo(() => {
    if (propBooking) return propBooking;
    if (voucher.bookingId) {
      return db.getBookingById(voucher.bookingId, db.getCurrentUser()) || null;
    }
    return null;
  }, [propBooking, voucher.bookingId, db]);

  const effectiveOutdated = isOutdated || Boolean(voucher.isOutdated);
  const isFrozenHistoricalVoucher = Boolean(
    effectiveOutdated || voucher.status === 'OUTDATED' || voucher.status === 'CANCELLED'
  );

  // For historical/outdated vouchers, isolate hydration to the frozen voucher snapshots
  // so subsequent booking reorders or day-moves NEVER alter previously issued vouchers.
  const effectiveBooking = useMemo<Booking | null>(() => {
    if (!isFrozenHistoricalVoucher) return resolvedBooking;
    const frozenItems = Array.isArray(voucher.serviceItemsSnapshot) && voucher.serviceItemsSnapshot.length > 0
      ? (voucher.serviceItemsSnapshot as BookingItem[])
      : resolvedBooking?.items || [];
    const frozenDays = Array.isArray(voucher.itineraryDaysSnapshot) && voucher.itineraryDaysSnapshot.length > 0
      ? voucher.itineraryDaysSnapshot
      : resolvedBooking?.itineraryDays;
    if (!resolvedBooking) return null;
    return {
      ...resolvedBooking,
      items: frozenItems,
      itineraryDays: frozenDays
    };
  }, [isFrozenHistoricalVoucher, resolvedBooking, voucher.serviceItemsSnapshot, voucher.itineraryDaysSnapshot]);

  // Hydrate authoritative services for Complete Voucher, Grouped Activity Voucher, or Single Activity Voucher
  const { confirmedItems, pendingItems, singleHydratedItem, groupedActivityItems } = useMemo(() => {
    const hasSnapshotItems = Array.isArray(voucher.serviceItemsSnapshot) && voucher.serviceItemsSnapshot.length > 0;

    if (voucher.isCompleteBookingVoucher) {
      const rawList: BookingItem[] =
        isFrozenHistoricalVoucher && hasSnapshotItems
          ? ((voucher.serviceItemsSnapshot || []) as BookingItem[])
          : resolvedBooking?.items && resolvedBooking.items.length > 0
          ? resolvedBooking.items
          : ((voucher.serviceItemsSnapshot || []) as BookingItem[]);
      const hydrated = rawList
        .filter(it => !it.isCancelled && it.operationalStatus !== 'Cancelled')
        .map(it => hydrateBookingServiceItem(it, effectiveBooking));
      return {
        confirmedItems: sortBookingItemsByItineraryOrder(
          hydrated.filter(it => it.isConfirmedForVoucher),
          effectiveBooking,
          voucher.itineraryDaysSnapshot
        ),
        pendingItems: sortBookingItemsByItineraryOrder(
          hydrated.filter(it => !it.isConfirmedForVoucher),
          effectiveBooking,
          voucher.itineraryDaysSnapshot
        ),
        singleHydratedItem: null as HydratedBookingServiceItem | null,
        groupedActivityItems: [] as HydratedBookingServiceItem[]
      };
    }

    if (Array.isArray(voucher.serviceItemsSnapshot) && voucher.serviceItemsSnapshot.length > 1) {
      const hydratedGroup = sortBookingItemsByItineraryOrder(
        voucher.serviceItemsSnapshot.map((snap: any) => {
          const matched = !isFrozenHistoricalVoucher
            ? resolvedBooking?.items?.find(it => it.id === (snap.itemId || snap.id))
            : undefined;
          return hydrateBookingServiceItem(matched || (snap as BookingItem), effectiveBooking);
        }),
        effectiveBooking,
        voucher.itineraryDaysSnapshot
      );
      return {
        confirmedItems: hydratedGroup,
        pendingItems: [] as HydratedBookingServiceItem[],
        singleHydratedItem: null as HydratedBookingServiceItem | null,
        groupedActivityItems: hydratedGroup
      };
    }

    if (isFrozenHistoricalVoucher && hasSnapshotItems) {
      const snapItem = voucher.serviceItemsSnapshot![0] as BookingItem;
      const h = hydrateBookingServiceItem(
        {
          ...snapItem,
          itineraryDayId: snapItem.itineraryDayId ?? voucher.itineraryDayId,
          dayId: snapItem.dayId ?? voucher.dayId,
          dayNumber: snapItem.dayNumber ?? voucher.dayNumber,
          dayTheme: snapItem.dayTheme ?? voucher.dayTheme
        },
        effectiveBooking
      );
      return {
        confirmedItems: [h],
        pendingItems: [] as HydratedBookingServiceItem[],
        singleHydratedItem: h,
        groupedActivityItems: [] as HydratedBookingServiceItem[]
      };
    }

    const rawItem = voucher.serviceItemId
      ? resolvedBooking?.items?.find(it => it.id === voucher.serviceItemId)
      : undefined;
    if (rawItem) {
      const frozenItemOverride: BookingItem = isFrozenHistoricalVoucher
        ? {
            ...rawItem,
            itineraryDayId: voucher.itineraryDayId ?? rawItem.itineraryDayId,
            dayId: voucher.dayId ?? rawItem.dayId,
            dayNumber: voucher.dayNumber ?? rawItem.dayNumber,
            daySequence: voucher.dayNumber ?? rawItem.daySequence,
            dayTheme: voucher.dayTheme ?? rawItem.dayTheme,
            serviceDate: voucher.serviceDate ?? rawItem.serviceDate
          }
        : rawItem;
      const h = hydrateBookingServiceItem(frozenItemOverride, effectiveBooking);
      return {
        confirmedItems: [h],
        pendingItems: [] as HydratedBookingServiceItem[],
        singleHydratedItem: h,
        groupedActivityItems: [] as HydratedBookingServiceItem[]
      };
    }

    return {
      confirmedItems: [] as HydratedBookingServiceItem[],
      pendingItems: [] as HydratedBookingServiceItem[],
      singleHydratedItem: null as HydratedBookingServiceItem | null,
      groupedActivityItems: [] as HydratedBookingServiceItem[]
    };
  }, [voucher, resolvedBooking, effectiveBooking, isFrozenHistoricalVoucher]);

  const dayGroups = useMemo(() => {
    if (!voucher.isCompleteBookingVoucher) return [];
    return groupBookingItemsByDay(
      confirmedItems,
      effectiveBooking?.travelStartDate,
      effectiveBooking,
      voucher.itineraryDaysSnapshot
    );
  }, [voucher.isCompleteBookingVoucher, voucher.itineraryDaysSnapshot, confirmedItems, effectiveBooking]);

  const pendingDayGroups = useMemo(() => {
    if (!voucher.isCompleteBookingVoucher || pendingItems.length === 0) return [];
    return groupBookingItemsByDay(
      pendingItems,
      effectiveBooking?.travelStartDate,
      effectiveBooking,
      voucher.itineraryDaysSnapshot
    );
  }, [voucher.isCompleteBookingVoucher, voucher.itineraryDaysSnapshot, pendingItems, effectiveBooking]);

  const groupedActivityDayGroups = useMemo(() => {
    if (voucher.isCompleteBookingVoucher || groupedActivityItems.length === 0) return [];
    return groupBookingItemsByDay(
      groupedActivityItems,
      effectiveBooking?.travelStartDate,
      effectiveBooking,
      voucher.itineraryDaysSnapshot
    );
  }, [voucher.isCompleteBookingVoucher, voucher.itineraryDaysSnapshot, groupedActivityItems, effectiveBooking]);

  const singleActivityDayGroups = useMemo(() => {
    if (voucher.isCompleteBookingVoucher || !singleHydratedItem) return [];
    return groupBookingItemsByDay(
      [singleHydratedItem],
      effectiveBooking?.travelStartDate,
      effectiveBooking,
      voucher.itineraryDaysSnapshot
    );
  }, [voucher.isCompleteBookingVoucher, voucher.itineraryDaysSnapshot, singleHydratedItem, effectiveBooking]);

  const fallbackActivityContent = useMemo(
    () => resolveVoucherActivityDisplayContent(null, voucher),
    [voucher]
  );

  const fallbackDayDisplay = useMemo(
    () =>
      resolveAuthoritativeDayNarrative({
        itineraryDayId: voucher.itineraryDayId,
        dayId: voucher.dayId,
        dayNumber: voucher.dayNumber ?? null,
        date: voucher.serviceDate,
        fallbackDestination: voucher.destination,
        fallbackHub: voucher.hub || voucher.city,
        fallbackTheme: voucher.dayTheme,
        booking: effectiveBooking,
        itineraryDaysSnapshot: voucher.itineraryDaysSnapshot,
        legacyFallbackTexts: [voucher.dayNarrativeOverview]
      }),
    [effectiveBooking, voucher]
  );

  // Measure unscaled sheet height cleanly only when zoom != 100% so scaled container height matches content exactly
  useEffect(() => {
    const el = printRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateHeight = () => {
      const h = Math.ceil(el.offsetHeight);
      if (h > 0) {
        setNaturalSheetHeight(prev => (Math.abs(prev - h) > 1 ? h : prev));
      }
    };
    updateHeight();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [voucher.id, zoomPercent]);

  // Preserve scroll position across background Firestore ticks; reset to top ONLY when switching to a different voucher
  useLayoutEffect(() => {
    const scroller = scrollViewportRef.current;
    if (!scroller) return;
    if (activeVoucherIdRef.current !== voucher.id) {
      activeVoucherIdRef.current = voucher.id;
      lastScrollTopRef.current = 0;
      scroller.scrollTop = 0;
      return;
    }
    if (Math.abs(scroller.scrollTop - lastScrollTopRef.current) > 2) {
      scroller.scrollTop = lastScrollTopRef.current;
    }
  });

  const handleViewportScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    lastScrollTopRef.current = e.currentTarget.scrollTop;
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomPercent(prev => Math.max(MIN_ZOOM, prev - ZOOM_STEP));
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoomPercent(prev => Math.min(MAX_ZOOM, prev + ZOOM_STEP));
  }, []);

  const handleZoomReset = useCallback(() => {
    setZoomPercent(100);
  }, []);

  const handleDownloadPdf = async () => {
    if (isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const { generateActivityVoucherPDF, generateCompleteVoucherPDF } = await import('../../services/bookingDocumentPdfService');
      if (voucher.isCompleteBookingVoucher && resolvedBooking) {
        const res = generateCompleteVoucherPDF(voucher, resolvedBooking, companyProfile);
        res.download();
      } else {
        const res = generateActivityVoucherPDF(voucher, resolvedBooking, companyProfile);
        res.download();
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const verifiedMapsUrl = sanitizeVerifiedGoogleMapsUrl(
    singleHydratedItem?.resolvedGoogleMapsUrl || voucher.googleMapsUrl
  );

  const renderServiceDetailCard = (item: HydratedBookingServiceItem, idxLabel: string, isPending: boolean) => {
    const itemMaps = sanitizeVerifiedGoogleMapsUrl(item.resolvedGoogleMapsUrl);
    const activityContent = resolveVoucherActivityDisplayContent(item);

    return (
      <div
        key={item.id || idxLabel}
        className={`rounded-2xl border p-4 space-y-3 ${
          isPending ? 'bg-amber-50/40 border-amber-200' : 'bg-white border-slate-200'
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-black font-mono shrink-0">
                {idxLabel}
              </span>
              <h4 className="text-sm font-black text-slate-900 break-words">{item.productName}</h4>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-bold shrink-0">
                {item.category}
              </span>
            </div>
            {(item.destination || item.hub) && (
              <p className="text-[11px] text-slate-500 mt-0.5">
                {[item.destination, item.hub].filter(Boolean).join(' • ')}
              </p>
            )}
          </div>
          <div className="text-right shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                isPending
                  ? 'bg-amber-100 text-amber-800 border border-amber-300'
                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              }`}
            >
              {isPending ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
              {isPending ? item.resolvedCanonicalAllocationStatus : 'Supplier Confirmed'}
            </span>
            {!isPending && item.supplierConfirmationRef && (
              <div className="text-[10px] font-mono font-bold text-[#008972] mt-0.5">
                Ref: {item.supplierConfirmationRef}
              </div>
            )}
          </div>
        </div>

        {/* Schedule & Passengers */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
            <div className="text-[10px] font-bold uppercase text-slate-400">Service Date</div>
            <div className="font-bold text-slate-900 mt-0.5">
              {item.resolvedServiceDate ? formatReadableDate(item.resolvedServiceDate) : 'Pending'}
            </div>
          </div>

          {item.isTicketedActivity ? (
            <div className="p-2.5 rounded-xl bg-teal-50/70 border border-teal-100">
              <div className="text-[10px] font-bold uppercase text-teal-700 flex items-center gap-1">
                <Ticket className="w-3 h-3" /> Ticket Entry Time
              </div>
              <div className="font-black text-teal-950 mt-0.5">
                {item.resolvedTicketEntryTime || item.resolvedStartTime || 'To Be Confirmed'}
                {item.resolvedTimeZone ? ` (${item.resolvedTimeZone})` : ''}
              </div>
            </div>
          ) : item.isTransportService ? (
            <div className="p-2.5 rounded-xl bg-teal-50/70 border border-teal-100">
              <div className="text-[10px] font-bold uppercase text-teal-700 flex items-center gap-1">
                <Clock className="w-3 h-3" /> Pickup Time
              </div>
              <div className="font-black text-teal-950 mt-0.5">
                {item.resolvedPickupTime || item.resolvedStartTime || 'To Be Confirmed'}
              </div>
            </div>
          ) : (
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <div className="text-[10px] font-bold uppercase text-slate-400">Start Time</div>
              <div className="font-bold text-slate-900 mt-0.5">
                {item.resolvedStartTime || 'As Scheduled'}
              </div>
            </div>
          )}

          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
            <div className="text-[10px] font-bold uppercase text-slate-400">Passengers</div>
            <div className="font-bold text-slate-900 mt-0.5">{item.resolvedPassengerBreakdown}</div>
          </div>
        </div>

        {/* Authoritative Activity-Specific Description ONLY (Daywise Narrative & Overview renders once at parent Itinerary Day level) */}
        {activityContent.description && (
          <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1.5">
              Description
            </span>
            <FormattedVoucherText text={activityContent.description} />
          </div>
        )}

        {/* TRANSPORT ONLY BLOCK */}
        {item.isTransportService && (item.vehicleType || item.resolvedPickupLocation || item.resolvedDropoffLocation) && (
          <div className="p-3 rounded-xl bg-teal-50/40 border border-teal-200/70 space-y-2 text-xs">
            <div className="text-[10px] font-black uppercase text-teal-800 flex items-center gap-1.5">
              <Car className="w-3.5 h-3.5" /> Vehicle &amp; Transfer Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-slate-800">
              {item.vehicleType && (
                <div><span className="text-slate-500">Vehicle:</span> <strong>{item.vehicleType}</strong></div>
              )}
              {item.vehicleSeaterCapacity && (
                <div><span className="text-slate-500">Capacity:</span> <strong>{item.vehicleSeaterCapacity} Seats</strong></div>
              )}
              {item.luggageCapacity && (
                <div><span className="text-slate-500">Luggage:</span> <strong>{item.luggageCapacity}</strong></div>
              )}
              {item.resolvedPickupLocation && (
                <div><span className="text-slate-500">Pickup:</span> <strong>{item.resolvedPickupLocation}</strong></div>
              )}
              {item.resolvedDropoffLocation && (
                <div><span className="text-slate-500">Drop-off:</span> <strong>{item.resolvedDropoffLocation}</strong></div>
              )}
              {item.routeDetails && (
                <div className="sm:col-span-3"><span className="text-slate-500">Route:</span> <strong>{item.routeDetails}</strong></div>
              )}
            </div>
          </div>
        )}

        {/* ACCOMMODATION ONLY BLOCK */}
        {item.isAccommodationService && item.serviceHotelDetails && (
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-slate-800">
            <div><span className="text-slate-500">Property:</span> <strong>{item.serviceHotelDetails.hotelName || item.productName}</strong></div>
            {item.serviceHotelDetails.roomType && (
              <div><span className="text-slate-500">Room:</span> <strong>{item.serviceHotelDetails.roomType}</strong></div>
            )}
            {item.serviceHotelDetails.mealPlan && (
              <div><span className="text-slate-500">Meal Plan:</span> <strong>{item.serviceHotelDetails.mealPlan}</strong></div>
            )}
            {item.serviceHotelDetails.checkInDate && (
              <div><span className="text-slate-500">Check-In:</span> <strong>{formatReadableDate(item.serviceHotelDetails.checkInDate)}</strong></div>
            )}
            {item.serviceHotelDetails.checkOutDate && (
              <div><span className="text-slate-500">Check-Out:</span> <strong>{formatReadableDate(item.serviceHotelDetails.checkOutDate)}</strong></div>
            )}
            {item.serviceHotelDetails.confirmationNumber && (
              <div><span className="text-slate-500">Hotel Ref:</span> <strong className="font-mono">{item.serviceHotelDetails.confirmationNumber}</strong></div>
            )}
          </div>
        )}

        {/* Meeting Point / Venue Address / Maps Link */}
        {!item.isTransportService && (item.resolvedMeetingPoint || item.resolvedAddress || itemMaps) && (
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1.5">
            {item.resolvedMeetingPoint && (
              <div><strong className="text-slate-900">Meeting Point:</strong> {item.resolvedMeetingPoint}</div>
            )}
            {item.resolvedAddress && (
              <div><strong className="text-slate-900">Address:</strong> {item.resolvedAddress}</div>
            )}
            {itemMaps && (
              <a
                href={itemMaps}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#008972] hover:underline font-bold"
              >
                <MapPin className="w-3.5 h-3.5" /> Open Verified Google Maps Location <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

        {/* Inclusions & Exclusions */}
        {(item.resolvedInclusions.length > 0 || item.resolvedExclusions.length > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {item.resolvedInclusions.length > 0 && (
              <div className="p-3 rounded-xl bg-emerald-50/40 border border-emerald-100">
                <div className="text-[10px] font-black uppercase text-emerald-800 mb-1">Inclusions</div>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
                  {item.resolvedInclusions.map((inc, i) => <li key={i}>{inc}</li>)}
                </ul>
              </div>
            )}
            {item.resolvedExclusions.length > 0 && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                <div className="text-[10px] font-black uppercase text-slate-600 mb-1">Exclusions</div>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                  {item.resolvedExclusions.map((exc, i) => <li key={i}>{exc}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        {item.resolvedImportantInstructions && (
          <div className="p-3 rounded-xl bg-teal-50/50 border border-teal-200/70 text-xs text-teal-950">
            <strong className="text-[10px] uppercase tracking-wider block text-[#008972] mb-0.5">Important Instructions</strong>
            <FormattedVoucherText text={item.resolvedImportantInstructions} />
          </div>
        )}
      </div>
    );
  };

  const isCustomZoom = zoomPercent !== 100;
  const zoomScale = zoomPercent / 100;

  const sheetNode = (
    <div
      ref={printRef}
      className="bg-white rounded-2xl border border-slate-200/90 shadow-md p-4 sm:p-7 md:p-8 space-y-6 text-slate-900 print:shadow-none print:border-none print:p-0"
    >
      {/* Brand Header */}
      <div className="rounded-2xl bg-[#0B1F2A] text-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b-4 border-[#008972]">
        <div>
          <div className="text-xl font-black tracking-tight flex items-center gap-2">
            <Building2 className="w-5 h-5 text-[#00C6A6]" />
            <span>{companyProfile.companyName || 'TheUnbound'}</span>
          </div>
          <p className="text-xs text-teal-200 mt-1">
            {voucher.isCompleteBookingVoucher
              ? 'Consolidated Multi-Service Travel Operations Voucher'
              : 'Official Activity & Experience Operational Voucher'}
          </p>
          <p className="text-[11px] text-slate-300 mt-2">
            Booking Ref: <strong className="font-mono text-white">#{voucher.bookingReference}</strong> • Issued:{' '}
            {formatReadableDate((voucher.issuedAt || '').slice(0, 10))}
          </p>
        </div>
        <div className="text-left sm:text-right space-y-1">
          <div className="text-xs font-black tracking-widest text-[#00C6A6] uppercase">
            {voucher.isCompleteBookingVoucher ? 'COMPLETE BOOKING VOUCHER' : 'ACTIVITY VOUCHER'}
          </div>
          <div className="text-sm font-black font-mono">
            {voucher.voucherNumber} (v{voucher.version || 1})
          </div>
          <div className="text-[11px] text-slate-300 uppercase">
            Status: {effectiveOutdated ? 'OUTDATED' : voucher.status}
          </div>
        </div>
      </div>

      {effectiveOutdated && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <strong className="block">Voucher Outdated</strong>
            <span>{voucher.outdatedReason || 'Booking service details changed after this voucher was issued. Reissue before customer dispatch.'}</span>
          </div>
        </div>
      )}

      {/* COMPLETE BOOKING VOUCHER VIEW */}
      {voucher.isCompleteBookingVoucher ? (() => {
        const renderedNarrativeDayKeys = new Set<string>();
        const renderParentDayBlock = (grp: ChronologicalDayGroup, isPendingSection: boolean) => {
          const shouldShowDayNarrative =
            Boolean(grp.dayNarrativeOverview) && !renderedNarrativeDayKeys.has(grp.dayKey);
          if (shouldShowDayNarrative) {
            renderedNarrativeDayKeys.add(grp.dayKey);
          }
          const locationToken = grp.hubName || grp.destinationName || '';
          const showDistinctTheme =
            Boolean(grp.dayTheme) &&
            grp.dayTheme!.trim().toLowerCase() !== locationToken.trim().toLowerCase();

          return (
            <div
              key={`${isPendingSection ? 'pending' : 'confirmed'}-${grp.dayKey}`}
              data-itinerary-day-id={grp.itineraryDayId || grp.dayKey}
              className="space-y-3"
            >
              <div className="px-4 py-2.5 rounded-xl bg-[#0B1F2A] text-white flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-black text-[#00C6A6] uppercase tracking-wider">
                    {grp.dayTitleLabel}
                  </span>
                  {showDistinctTheme && (
                    <span className="text-[11px] font-medium text-teal-100/90">
                      • {grp.dayTheme}
                    </span>
                  )}
                </div>
                <span className="font-semibold flex items-center gap-1.5 text-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-teal-300" />
                  {grp.displayDateLabel}
                </span>
              </div>

              {shouldShowDayNarrative && (
                <div
                  data-day-narrative-block="true"
                  className="p-4 rounded-xl bg-teal-50/45 border border-teal-200/80"
                >
                  <span className="text-[10px] font-black uppercase tracking-wider text-[#008972] block mb-1.5">
                    Daywise Narrative &amp; Overview
                  </span>
                  {grp.dayNarrativeHtml ? (
                    <RichTextRenderer
                      content={grp.dayNarrativeHtml}
                      className="text-xs text-slate-700 leading-relaxed"
                    />
                  ) : (
                    <FormattedVoucherText text={grp.dayNarrativeOverview} />
                  )}
                </div>
              )}

              <div className="space-y-3">
                {grp.items.map((it, idx) =>
                  renderServiceDetailCard(
                    it,
                    isPendingSection
                      ? `P${grp.dayNumber ?? '?'}-${idx + 1}`
                      : `D${grp.dayNumber ?? '?'}-${idx + 1}`,
                    isPendingSection
                  )
                )}
              </div>
            </div>
          );
        };

        return (
          <div className="space-y-6">
            {/* Booking Overview */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Lead Traveller</span>
                <strong className="text-slate-900 text-sm">{voucher.leadPaxName}</strong>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Travel Dates</span>
                <strong className="text-slate-900">
                  {resolvedBooking?.travelStartDate
                    ? `${formatReadableDate(resolvedBooking.travelStartDate)} - ${formatReadableDate(resolvedBooking.travelEndDate)}`
                    : formatReadableDate(voucher.serviceDate)}
                </strong>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Passengers</span>
                <strong className="text-slate-900">
                  {resolvedBooking?.travelers
                    ? formatPassengerBreakdown(
                        resolvedBooking.travelers.adults || 0,
                        resolvedBooking.travelers.children || 0,
                        resolvedBooking.travelers.infants || 0
                      )
                    : voucher.passengerBreakdown}
                </strong>
              </div>
            </div>

            {pendingItems.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>{pendingItems.length} Service(s) Pending Supplier Confirmation:</strong> Listed separately below. Confirmed services are grouped by itinerary day.
                </div>
              </div>
            )}

            {/* Day-Wise Authoritative Itinerary (Daywise Narrative & Overview once per day, Activities underneath) */}
            <div className="space-y-6">
              {dayGroups.map(grp => renderParentDayBlock(grp, false))}
            </div>

            {/* Separate Pending Services Section */}
            {pendingDayGroups.length > 0 && (
              <div className="space-y-4 pt-4 border-t border-amber-200">
                <h4 className="text-xs font-black uppercase tracking-wider text-amber-800 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4" /> Services Pending Supplier Confirmation (Not Yet Confirmed)
                </h4>
                <div className="space-y-5">
                  {pendingDayGroups.map(grp => renderParentDayBlock(grp, true))}
                </div>
              </div>
            )}
          </div>
        );
      })() : (
        /* INDIVIDUAL OR GROUPED ACTIVITY VOUCHER VIEW */
        <div className="space-y-5">
          {singleActivityDayGroups.length > 0 ? (
            <div className="space-y-5">
              {singleActivityDayGroups.map(grp => (
                <div
                  key={grp.dayKey}
                  data-itinerary-day-id={grp.itineraryDayId || grp.dayKey}
                  className="space-y-3"
                >
                  <div className="px-4 py-2.5 rounded-xl bg-[#0B1F2A] text-white flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-black text-[#00C6A6] uppercase tracking-wider">
                      {grp.dayTitleLabel}
                    </span>
                    <span className="font-semibold flex items-center gap-1.5 text-slate-200">
                      <Calendar className="w-3.5 h-3.5 text-teal-300" />
                      {grp.displayDateLabel}
                    </span>
                  </div>

                  {grp.dayNarrativeOverview && (
                    <div
                      data-day-narrative-block="true"
                      className="p-4 rounded-xl bg-teal-50/45 border border-teal-200/80"
                    >
                      <span className="text-[10px] font-black uppercase tracking-wider text-[#008972] block mb-1.5">
                        Daywise Narrative &amp; Overview
                      </span>
                      {grp.dayNarrativeHtml ? (
                        <RichTextRenderer
                          content={grp.dayNarrativeHtml}
                          className="text-xs text-slate-700 leading-relaxed"
                        />
                      ) : (
                        <FormattedVoucherText text={grp.dayNarrativeOverview} />
                      )}
                    </div>
                  )}

                  <div className="space-y-3">
                    {grp.items.map(it => renderServiceDetailCard(it, 'ACTIVITY', !it.isConfirmedForVoucher))}
                  </div>
                </div>
              ))}
            </div>
          ) : groupedActivityDayGroups.length > 0 ? (
            <div className="space-y-6">
              {groupedActivityDayGroups.map(grp => (
                <div
                  key={grp.dayKey}
                  data-itinerary-day-id={grp.itineraryDayId || grp.dayKey}
                  className="space-y-3"
                >
                  <div className="px-4 py-2.5 rounded-xl bg-[#0B1F2A] text-white flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-black text-[#00C6A6] uppercase tracking-wider">
                      {grp.dayTitleLabel}
                    </span>
                    <span className="font-semibold flex items-center gap-1.5 text-slate-200">
                      <Calendar className="w-3.5 h-3.5 text-teal-300" />
                      {grp.displayDateLabel}
                    </span>
                  </div>

                  {grp.dayNarrativeOverview && (
                    <div
                      data-day-narrative-block="true"
                      className="p-4 rounded-xl bg-teal-50/45 border border-teal-200/80"
                    >
                      <span className="text-[10px] font-black uppercase tracking-wider text-[#008972] block mb-1.5">
                        Daywise Narrative &amp; Overview
                      </span>
                      {grp.dayNarrativeHtml ? (
                        <RichTextRenderer
                          content={grp.dayNarrativeHtml}
                          className="text-xs text-slate-700 leading-relaxed"
                        />
                      ) : (
                        <FormattedVoucherText text={grp.dayNarrativeOverview} />
                      )}
                    </div>
                  )}

                  <div className="space-y-3">
                    {grp.items.map((it, idx) =>
                      renderServiceDetailCard(
                        it,
                        `D${grp.dayNumber ?? '?'}-${idx + 1}`,
                        !it.isConfirmedForVoucher
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              {(fallbackDayDisplay.dayNumber !== null || fallbackDayDisplay.dayNarrativeOverview) && (
                <div
                  data-itinerary-day-id={fallbackDayDisplay.itineraryDayId || fallbackDayDisplay.dayKey}
                  className="space-y-3"
                >
                  <div className="px-4 py-2.5 rounded-xl bg-[#0B1F2A] text-white flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-black text-[#00C6A6] uppercase tracking-wider">
                      {fallbackDayDisplay.dayTitleLabel}
                    </span>
                    <span className="font-semibold flex items-center gap-1.5 text-slate-200">
                      <Calendar className="w-3.5 h-3.5 text-teal-300" />
                      {fallbackDayDisplay.displayDateLabel}
                    </span>
                  </div>

                  {fallbackDayDisplay.dayNarrativeOverview && (
                    <div
                      data-day-narrative-block="true"
                      className="p-4 rounded-xl bg-teal-50/45 border border-teal-200/80"
                    >
                      <span className="text-[10px] font-black uppercase tracking-wider text-[#008972] block mb-1.5">
                        Daywise Narrative &amp; Overview
                      </span>
                      {fallbackDayDisplay.dayNarrativeHtml ? (
                        <RichTextRenderer
                          content={fallbackDayDisplay.dayNarrativeHtml}
                          className="text-xs text-slate-700 leading-relaxed"
                        />
                      ) : (
                        <FormattedVoucherText text={fallbackDayDisplay.dayNarrativeOverview} />
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-2xl bg-teal-50/70 border border-teal-200">
                  <span className="text-[10px] font-bold uppercase text-teal-700 block">Service Date</span>
                  <strong className="text-slate-900">{formatReadableDate(voucher.serviceDate)}</strong>
                </div>
                <div className="p-3 rounded-2xl bg-teal-50/70 border border-teal-200">
                  <span className="text-[10px] font-bold uppercase text-teal-700 block">Entry / Start Time</span>
                  <strong className="text-slate-900">{voucher.ticketEntryTime || voucher.startTime || voucher.serviceTime || 'TBD'}</strong>
                </div>
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Passengers</span>
                  <strong className="text-slate-900">{voucher.passengerBreakdown}</strong>
                </div>
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Confirmation Ref</span>
                  <strong className="font-mono text-[#008972]">{voucher.supplierConfirmationRef || 'Pending'}</strong>
                </div>
              </div>

              {fallbackActivityContent.description && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1.5">
                    Description
                  </span>
                  <FormattedVoucherText text={fallbackActivityContent.description} />
                </div>
              )}

              {(voucher.meetingPoint || voucher.address || verifiedMapsUrl) && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                  {voucher.meetingPoint && <div><strong>Meeting Point:</strong> {voucher.meetingPoint}</div>}
                  {voucher.address && <div><strong>Venue Address:</strong> {voucher.address}</div>}
                  {verifiedMapsUrl && (
                    <a href={verifiedMapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[#008972] font-bold hover:underline">
                      <MapPin className="w-3.5 h-3.5" /> Open Verified Google Maps Link <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Operational Support & Footer */}
      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="flex items-start gap-2">
          <Phone className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
          <div>
            <div className="text-[10px] font-black uppercase text-slate-400">24/7 Emergency Support</div>
            <div className="font-bold text-slate-900">{voucher.emergencyContact || companyProfile.phone}</div>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
          <div>
            <div className="text-[10px] font-black uppercase text-slate-400">Lead Traveller &amp; Manifest</div>
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-slate-500" />
              {voucher.leadPaxName} ({voucher.totalPax} Guest{voucher.totalPax === 1 ? '' : 's'})
            </div>
          </div>
        </div>
      </div>

      {voucher.termsAndConditions && (
        <p className="text-[11px] text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
          <strong className="text-slate-700">Terms:</strong> {voucher.termsAndConditions}
        </p>
      )}
    </div>
  );

  return (
    <div
      data-voucher-viewer-root="true"
      className={`bg-white border border-slate-200 shadow-2xl flex flex-col min-h-0 overflow-hidden print:shadow-none print:border-none print:h-auto print:overflow-visible ${
        modalLayout
          ? 'h-full w-full rounded-2xl sm:rounded-3xl'
          : 'rounded-3xl max-h-[82vh]'
      }`}
    >
      {/* Fixed Non-Scrolling Viewer Toolbar */}
      <div className="shrink-0 bg-white text-slate-800 px-3 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 z-10 print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-slate-900 text-[#00C6A6] flex items-center justify-center font-black text-xs shrink-0">
            TUB
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h3 className="text-xs sm:text-sm font-black text-slate-900 truncate">
                {voucher.isCompleteBookingVoucher ? 'COMPLETE BOOKING VOUCHER' : 'ACTIVITY VOUCHER'}
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-teal-50 text-[#008972] border border-teal-200 shrink-0">
                v{voucher.version || 1}
              </span>
              {effectiveOutdated && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-50 text-amber-800 border border-amber-300 flex items-center gap-1 shrink-0">
                  <AlertTriangle className="w-3 h-3 text-amber-600" /> Outdated
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 truncate">
              Voucher: <strong className="font-mono text-slate-700">{voucher.voucherNumber}</strong> • Booking:{' '}
              <strong className="text-slate-700">{voucher.bookingReference}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Accessible Zoom Controls */}
          <div
            className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5"
            role="group"
            aria-label="Voucher zoom controls"
          >
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={zoomPercent <= MIN_ZOOM}
              className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-40 transition-colors cursor-pointer"
              title="Zoom Out"
              aria-label="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleZoomReset}
              className="px-2 py-1 text-[11px] font-bold font-mono text-slate-700 hover:bg-white rounded-lg transition-colors cursor-pointer min-w-[3.2rem] text-center"
              title="Reset to Fit Width (100%)"
              aria-label="Reset zoom to fit width"
            >
              {zoomPercent === 100 ? 'Fit' : `${zoomPercent}%`}
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={zoomPercent >= MAX_ZOOM}
              className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-40 transition-colors cursor-pointer"
              title="Zoom In"
              aria-label="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            {isCustomZoom && (
              <button
                type="button"
                onClick={handleZoomReset}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
                title="Reset Zoom"
                aria-label="Reset Zoom"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
          </div>

          {effectiveOutdated && onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
            >
              Regenerate
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={isDownloadingPdf}
            className="px-3 sm:px-4 py-1.5 rounded-xl bg-[#008972] hover:bg-[#007360] text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-60"
          >
            {isDownloadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span className="hidden xs:inline">Download PDF</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
            title="Print Voucher"
          >
            <Printer className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Print</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Close Voucher Preview"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Dedicated Single Scroll Viewport — No Nested Competing Scroll Containers */}
      <div
        ref={scrollViewportRef}
        onScroll={handleViewportScroll}
        data-voucher-scroll-viewport="true"
        className="flex-1 min-h-0 overflow-y-auto overflow-x-auto overscroll-contain [overflow-anchor:none] bg-slate-100/90 px-2.5 sm:px-6 py-4 sm:py-6 print:overflow-visible print:bg-white print:p-0"
      >
        {isCustomZoom ? (
          <div
            className="mx-auto print:w-auto print:h-auto"
            style={{
              width: `${Math.round(BASE_SHEET_WIDTH_PX * zoomScale)}px`,
              height: naturalSheetHeight > 0 ? `${Math.round(naturalSheetHeight * zoomScale)}px` : 'auto'
            }}
          >
            <div
              className="origin-top-left print:transform-none print:w-full"
              style={{
                width: `${BASE_SHEET_WIDTH_PX}px`,
                transform: `scale(${zoomScale})`
              }}
            >
              {sheetNode}
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[820px] print:max-w-none">
            {sheetNode}
          </div>
        )}
      </div>
    </div>
  );
};

interface VoucherPreviewModalProps {
  voucher: BookingVoucher;
  booking?: Booking | null;
  isOutdated?: boolean;
  onClose: () => void;
  onRegenerate?: () => void;
}

/**
 * Stable, fixed-viewport modal shell for viewing vouchers across all Admin CMS & Portal entry points.
 * Eliminates flex-center overflow inversion, nested scroll containers, and background scroll chaining.
 */
export const VoucherPreviewModal: React.FC<VoucherPreviewModalProps> = ({
  voucher,
  booking,
  isOutdated,
  onClose,
  onRegenerate
}) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Lock background page scroll strictly once on mount and restore cleanly on unmount
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Voucher Preview ${voucher.voucherNumber}`}
      onClick={e => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex flex-col overflow-hidden p-2 sm:p-4 md:p-6 print:static print:bg-white print:p-0"
    >
      <div className="mx-auto w-full max-w-5xl h-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] md:max-h-[calc(100dvh-3rem)] flex flex-col min-h-0 print:max-w-none print:max-h-none print:h-auto">
        <VoucherDocumentView
          voucher={voucher}
          booking={booking}
          isOutdated={isOutdated}
          onClose={onClose}
          onRegenerate={onRegenerate}
          isModal={true}
        />
      </div>
    </div>
  );
};
