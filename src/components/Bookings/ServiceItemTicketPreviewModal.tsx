import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { Booking, ServiceItemTicketDocument, User } from '../../types';
import {
  fetchServiceItemTicketBlobAsync,
  formatTicketFileSize,
  getTicketFormatDisplayLabel,
  parseXlsxBlobForSafePreviewAsync,
  recordServiceItemTicketDownloadAudit,
  resolveTicketAttachmentKind,
  resolveTicketDownloadFilename,
  TicketAttachmentPreviewKind
} from '../../services/serviceItemTicketService';
import { triggerBrowserFileDownload } from '../../services/bookingOrderStorageService';

interface ServiceItemTicketPreviewModalProps {
  ticket: ServiceItemTicketDocument | null;
  booking?: Booking | null;
  expectedServiceItemId?: string;
  currentUser: User | null;
  onClose: () => void;
}

interface ParsedSheetTable {
  name: string;
  rows: string[][];
  totalRows: number;
  totalCols: number;
  truncated: boolean;
}

// Lazy singleton loader for pdfjs-dist so PDF worker stays off the initial bundle critical path
let pdfJsModulePromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function loadPdfJsAsync(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfJsModulePromise) {
    pdfJsModulePromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    ])
      .then(([pdfjs, workerUrlMod]) => {
        const workerSrc = (workerUrlMod as { default?: string }).default;
        if (workerSrc && pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
        }
        return pdfjs;
      })
      .catch(err => {
        pdfJsModulePromise = null;
        throw err;
      });
  }
  return pdfJsModulePromise;
}

export const ServiceItemTicketPreviewModal: React.FC<ServiceItemTicketPreviewModalProps> = ({
  ticket,
  booking,
  expectedServiceItemId,
  currentUser,
  onClose
}) => {
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadFeedback, setDownloadFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [previewKind, setPreviewKind] = useState<TicketAttachmentPreviewKind>('UNSUPPORTED');
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [loadedOriginal, setLoadedOriginal] = useState<{
    bytes: Uint8Array;
    mimeType: string;
    filename: string;
  } | null>(null);

  // Image zoom state
  const [imageZoom, setImageZoom] = useState<number>(100);

  // PDF canvas state (works reliably inside cross-origin & nested iframes)
  const [pdfPageCount, setPdfPageCount] = useState<number>(0);
  const [pdfCurrentPage, setPdfCurrentPage] = useState<number>(1);
  const [pdfZoom, setPdfZoom] = useState<number>(100);
  const [pdfRenderingPage, setPdfRenderingPage] = useState<boolean>(false);
  const [pdfRenderError, setPdfRenderError] = useState<string | null>(null);
  const pdfDocRef = useRef<any>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfRenderTaskRef = useRef<any>(null);

  // XLSX state
  const [sheets, setSheets] = useState<ParsedSheetTable[]>([]);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [retryCounter, setRetryCounter] = useState(0);

  // Stable refs so unrelated parent re-renders do not tear down an active preview retrieval
  const ticketRef = useRef(ticket);
  ticketRef.current = ticket;
  const bookingRef = useRef(booking);
  bookingRef.current = booking;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const expectedServiceItemIdRef = useRef(expectedServiceItemId);
  expectedServiceItemIdRef.current = expectedServiceItemId;

  const ticketId = ticket?.id || '';
  const ticketBookingId = ticket?.bookingId || '';
  const ticketServiceItemId = ticket?.serviceItemId || '';
  const ticketStoragePath = ticket?.storagePath || '';
  const currentUserId = currentUser?.id || '';
  const activeBookingId = booking?.id || '';

  // Close on Escape key
  useEffect(() => {
    if (!ticketId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ticketId, onClose]);

  const cleanupPdfDoc = useCallback(() => {
    if (pdfRenderTaskRef.current) {
      try {
        pdfRenderTaskRef.current.cancel();
      } catch {
        // Ignore cancel cleanup errors
      }
      pdfRenderTaskRef.current = null;
    }
    if (pdfDocRef.current) {
      try {
        pdfDocRef.current.destroy();
      } catch {
        // Ignore destroy cleanup errors
      }
      pdfDocRef.current = null;
    }
  }, []);

  // Authoritative authenticated retrieval & format-specific preview preparation
  useEffect(() => {
    const activeTicket = ticketRef.current;
    if (!activeTicket || !ticketId) {
      cleanupPdfDoc();
      setObjectUrl(null);
      setLoadedOriginal(null);
      setSheets([]);
      setPdfPageCount(0);
      setPdfCurrentPage(1);
      setError(null);
      setPdfRenderError(null);
      setDownloadFeedback(null);
      setImageLoadError(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    const loadPreview = async () => {
      cleanupPdfDoc();
      setLoading(true);
      setError(null);
      setPdfRenderError(null);
      setDownloadFeedback(null);
      setImageLoadError(false);
      setObjectUrl(null);
      setLoadedOriginal(null);
      setSheets([]);
      setActiveSheetIdx(0);
      setImageZoom(100);
      setPdfZoom(100);
      setPdfPageCount(0);
      setPdfCurrentPage(1);

      const initialKind = resolveTicketAttachmentKind(activeTicket);
      setPreviewKind(initialKind);

      try {
        const res = await fetchServiceItemTicketBlobAsync(
          activeTicket,
          currentUserRef.current,
          'PREVIEW',
          {},
          {
            booking: bookingRef.current || undefined,
            expectedBookingId: bookingRef.current?.id || activeTicket.bookingId,
            expectedServiceItemId: expectedServiceItemIdRef.current || activeTicket.serviceItemId,
            forceRefresh: retryCounter > 0
          }
        );
        if (cancelled) return;

        if (!res.success || !res.blob) {
          setError(res.error || 'Could not retrieve this attachment from Firebase Storage.');
          setLoading(false);
          return;
        }

        const bytes = new Uint8Array(await res.blob.arrayBuffer());
        if (cancelled) return;

        const resolvedMime = res.mimeType || res.blob.type || activeTicket.mimeType || 'application/octet-stream';
        const resolvedFilename = res.filename || resolveTicketDownloadFilename(activeTicket);

        setLoadedOriginal({
          bytes,
          mimeType: resolvedMime,
          filename: resolvedFilename
        });

        const detectedKind = resolveTicketAttachmentKind(
          {
            fileExtension: activeTicket.fileExtension,
            originalFilename: resolvedFilename,
            mimeType: resolvedMime
          },
          bytes
        );
        setPreviewKind(detectedKind);

        if (detectedKind === 'XLSX') {
          const parsed = await parseXlsxBlobForSafePreviewAsync(
            new Blob([bytes.slice().buffer as ArrayBuffer], { type: resolvedMime })
          );
          if (cancelled) return;
          setSheets(parsed.sheets);
        } else if (detectedKind === 'IMAGE') {
          createdUrl = URL.createObjectURL(
            new Blob([bytes.slice().buffer as ArrayBuffer], { type: resolvedMime })
          );
          setObjectUrl(createdUrl);
        } else if (detectedKind === 'PDF') {
          const pdfjs = await loadPdfJsAsync();
          if (cancelled) return;
          const loadingTask = pdfjs.getDocument({
            data: bytes.slice(),
            useSystemFonts: true
          });
          const pdfDoc = await loadingTask.promise;
          if (cancelled) {
            pdfDoc.destroy().catch(() => {});
            return;
          }
          pdfDocRef.current = pdfDoc;
          setPdfPageCount(pdfDoc.numPages || 1);
          setPdfCurrentPage(1);
        } else {
          // Unsupported preview format: bytes remain verified and ready for Download Original File
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(
            err?.message ||
              'Unable to render attachment preview. You can still use Download Original File below.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadPreview();

    return () => {
      cancelled = true;
      cleanupPdfDoc();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [
    ticketId,
    ticketBookingId,
    ticketServiceItemId,
    ticketStoragePath,
    currentUserId,
    activeBookingId,
    retryCounter,
    cleanupPdfDoc
  ]);

  // Render active PDF page onto HiDPI canvas whenever page or zoom changes
  useEffect(() => {
    if (previewKind !== 'PDF' || loading || error || !pdfDocRef.current || pdfPageCount <= 0) {
      return;
    }

    let cancelled = false;
    const renderCurrentPdfPage = async () => {
      const canvas = pdfCanvasRef.current;
      const pdfDoc = pdfDocRef.current;
      if (!canvas || !pdfDoc) return;

      if (pdfRenderTaskRef.current) {
        try {
          pdfRenderTaskRef.current.cancel();
        } catch {
          // Ignore cancel cleanup errors
        }
        pdfRenderTaskRef.current = null;
      }

      setPdfRenderingPage(true);
      setPdfRenderError(null);

      try {
        const clampedPage = Math.max(1, Math.min(pdfPageCount, pdfCurrentPage));
        const page = await pdfDoc.getPage(clampedPage);
        if (cancelled) return;

        const baseScale = 1.35 * (pdfZoom / 100);
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        const viewport = page.getViewport({ scale: baseScale });
        const outputViewport = page.getViewport({ scale: baseScale * dpr });

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Browser canvas context unavailable for PDF preview.');
        }

        canvas.width = Math.floor(outputViewport.width);
        canvas.height = Math.floor(outputViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({
          canvasContext: ctx,
          viewport: outputViewport
        });
        pdfRenderTaskRef.current = renderTask;
        await renderTask.promise;
        if (!cancelled) {
          pdfRenderTaskRef.current = null;
        }
      } catch (err: any) {
        if (cancelled || err?.name === 'RenderingCancelledException') return;
        setPdfRenderError(
          err?.message || 'Unable to render this PDF page. Use Download Original File to open it locally.'
        );
      } finally {
        if (!cancelled) {
          setPdfRenderingPage(false);
        }
      }
    };

    renderCurrentPdfPage();

    return () => {
      cancelled = true;
      if (pdfRenderTaskRef.current) {
        try {
          pdfRenderTaskRef.current.cancel();
        } catch {
          // Ignore
        }
        pdfRenderTaskRef.current = null;
      }
    };
  }, [previewKind, loading, error, pdfPageCount, pdfCurrentPage, pdfZoom]);

  if (!ticket) return null;

  const formatDisplayLabel = getTicketFormatDisplayLabel(ticket);
  const activeSheet = sheets[activeSheetIdx] || null;

  const handleDownloadOriginal = async () => {
    setDownloading(true);
    setDownloadFeedback(null);
    try {
      let bytesToDownload: Uint8Array;
      let downloadFilename: string;
      let downloadMimeType: string;

      if (loadedOriginal && loadedOriginal.bytes.byteLength > 0) {
        // Reuse already-verified original bytes without firing a duplicate network download
        bytesToDownload = loadedOriginal.bytes;
        downloadFilename = loadedOriginal.filename;
        downloadMimeType = loadedOriginal.mimeType;
        recordServiceItemTicketDownloadAudit(ticket, currentUser);
      } else {
        const res = await fetchServiceItemTicketBlobAsync(
          ticket,
          currentUser,
          'DOWNLOAD',
          {},
          {
            booking: booking || undefined,
            expectedBookingId: booking?.id || ticket.bookingId,
            expectedServiceItemId: expectedServiceItemId || ticket.serviceItemId,
            forceRefresh: true
          }
        );
        if (!res.success || !res.blob) {
          setDownloadFeedback({
            type: 'error',
            message: res.error || 'Failed to retrieve the original file from Firebase Storage.'
          });
          return;
        }
        bytesToDownload = new Uint8Array(await res.blob.arrayBuffer());
        downloadFilename = res.filename || resolveTicketDownloadFilename(ticket);
        downloadMimeType = res.mimeType || res.blob.type || ticket.mimeType || 'application/octet-stream';
        setLoadedOriginal({
          bytes: bytesToDownload,
          mimeType: downloadMimeType,
          filename: downloadFilename
        });
      }

      const initiated = triggerBrowserFileDownload(bytesToDownload, downloadFilename, downloadMimeType);
      if (!initiated) {
        setDownloadFeedback({
          type: 'error',
          message: 'Browser could not initiate the file download. Please retry.'
        });
        return;
      }

      setDownloadFeedback({
        type: 'success',
        message: `Download started for "${downloadFilename}".`
      });
    } catch (err: any) {
      setDownloadFeedback({
        type: 'error',
        message: err?.message || 'Failed to download original file.'
      });
    } finally {
      setDownloading(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview attachment ${ticket.title}`}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl h-[90vh] flex flex-col overflow-hidden">
        {/* Sticky Modal Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-3">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                previewKind === 'PDF'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : previewKind === 'XLSX'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : previewKind === 'IMAGE'
                  ? 'bg-sky-50 text-sky-700 border-sky-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {previewKind === 'PDF' ? (
                <FileText className="w-4 h-4" />
              ) : previewKind === 'XLSX' ? (
                <FileSpreadsheet className="w-4 h-4" />
              ) : previewKind === 'IMAGE' ? (
                <ImageIcon className="w-4 h-4" />
              ) : (
                <FileIcon className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-black text-slate-900 truncate max-w-[220px] sm:max-w-md">
                  {ticket.title}
                </h3>
                <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-black uppercase">
                  {formatDisplayLabel}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-mono font-bold">
                  v{ticket.version}
                </span>
                {ticket.status === 'REPLACED' && (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                    Previous Version (Replaced)
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 truncate mt-0.5">
                {ticket.originalFilename} • {formatTicketFileSize(ticket.fileSize)} • Uploaded by{' '}
                {ticket.uploadedByName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {/* Image Zoom Controls */}
            {previewKind === 'IMAGE' && objectUrl && !loading && !imageLoadError && (
              <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setImageZoom(z => Math.max(50, z - 25))}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-700 cursor-pointer"
                  title="Zoom Out"
                  aria-label="Zoom out image"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom(100)}
                  className="px-1.5 text-[11px] font-mono font-bold text-slate-700 hover:text-[#008f77] cursor-pointer"
                  title="Reset Zoom"
                >
                  {imageZoom}%
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom(z => Math.min(250, z + 25))}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-700 cursor-pointer"
                  title="Zoom In"
                  aria-label="Zoom in image"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* PDF Page Navigation & Zoom Controls */}
            {previewKind === 'PDF' && pdfPageCount > 0 && !loading && !error && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1">
                  <button
                    type="button"
                    disabled={pdfCurrentPage <= 1 || pdfRenderingPage}
                    onClick={() => setPdfCurrentPage(p => Math.max(1, p - 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 disabled:opacity-35 text-slate-700 cursor-pointer"
                    title="Previous Page"
                    aria-label="Previous PDF page"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-1.5 text-[11px] font-mono font-bold text-slate-700 whitespace-nowrap">
                    Page {pdfCurrentPage} / {pdfPageCount}
                  </span>
                  <button
                    type="button"
                    disabled={pdfCurrentPage >= pdfPageCount || pdfRenderingPage}
                    onClick={() => setPdfCurrentPage(p => Math.min(pdfPageCount, p + 1))}
                    className="p-1 rounded-lg hover:bg-slate-100 disabled:opacity-35 text-slate-700 cursor-pointer"
                    title="Next Page"
                    aria-label="Next PDF page"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1">
                  <button
                    type="button"
                    onClick={() => setPdfZoom(z => Math.max(50, z - 25))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-700 cursor-pointer"
                    title="Zoom Out PDF"
                    aria-label="Zoom out PDF"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfZoom(100)}
                    className="px-1.5 text-[11px] font-mono font-bold text-slate-700 hover:text-[#008f77] cursor-pointer"
                    title="Reset PDF Zoom"
                  >
                    {pdfZoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfZoom(z => Math.min(250, z + 25))}
                    className="p-1 rounded-lg hover:bg-slate-100 text-slate-700 cursor-pointer"
                    title="Zoom In PDF"
                    aria-label="Zoom in PDF"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={downloading}
              onClick={handleDownloadOriginal}
              className="px-3 py-1.5 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {downloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>{downloading ? 'Downloading...' : 'Download Original File'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close attachment preview"
              className="p-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Download Action Feedback Banner (never obscures active preview) */}
        {downloadFeedback && (
          <div
            className={`px-5 py-2 border-b text-xs font-bold flex items-center justify-between gap-2 shrink-0 ${
              downloadFeedback.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {downloadFeedback.type === 'error' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="break-words">{downloadFeedback.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {downloadFeedback.type === 'error' && (
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleDownloadOriginal}
                  className="px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-bold cursor-pointer"
                >
                  Retry Download
                </button>
              )}
              <button
                type="button"
                onClick={() => setDownloadFeedback(null)}
                className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
                aria-label="Dismiss download message"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Optional Description Banner */}
        {ticket.description && (
          <div className="px-5 py-2 bg-teal-50/60 border-b border-teal-100 text-xs text-slate-700 shrink-0">
            <span className="font-bold text-teal-900 mr-1.5">Notes:</span>
            <span>{ticket.description}</span>
          </div>
        )}

        {/* Main Scrollable Preview Body */}
        <div className="flex-1 min-h-0 bg-slate-100/90 overflow-auto flex flex-col">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-slate-500">
              <Loader2 className="w-8 h-8 text-[#008f77] animate-spin" />
              <p className="text-xs font-bold">Loading authenticated attachment preview...</p>
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-lg mx-auto">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-black text-slate-800">Preview Unavailable</h4>
              <p className="text-xs text-slate-600 leading-relaxed break-words">{error}</p>
              <div className="flex items-center justify-center flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setRetryCounter(c => c + 1)}
                  className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Preview</span>
                </button>
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleDownloadOriginal}
                  className="px-3.5 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  {downloading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Download Original File</span>
                </button>
              </div>
            </div>
          ) : previewKind === 'IMAGE' && objectUrl && !imageLoadError ? (
            <div className="flex-1 overflow-auto p-4 sm:p-6 flex items-center justify-center">
              <img
                src={objectUrl}
                alt={ticket.title}
                decoding="async"
                onError={() => setImageLoadError(true)}
                style={{
                  width: imageZoom === 100 ? 'auto' : `${imageZoom}%`,
                  maxWidth: imageZoom === 100 ? '100%' : 'none',
                  maxHeight: imageZoom === 100 ? '100%' : 'none'
                }}
                className="rounded-xl shadow-md bg-white border border-slate-200 object-contain select-none"
              />
            </div>
          ) : previewKind === 'IMAGE' && imageLoadError ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-md mx-auto">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-black text-slate-800">Unable to Display Image</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                This browser could not render the image preview for &ldquo;{ticket.originalFilename}&rdquo;.
                You can download the original file directly.
              </p>
              <button
                type="button"
                disabled={downloading}
                onClick={handleDownloadOriginal}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Original File</span>
              </button>
            </div>
          ) : previewKind === 'PDF' && pdfPageCount > 0 ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-auto p-4 sm:p-6 flex flex-col items-center justify-start gap-3">
                {pdfRenderError ? (
                  <div className="my-auto flex flex-col items-center justify-center gap-3 p-6 text-center max-w-md bg-white rounded-2xl border border-rose-200 shadow-xs">
                    <AlertTriangle className="w-6 h-6 text-rose-600" />
                    <p className="text-xs font-bold text-slate-800">{pdfRenderError}</p>
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={handleDownloadOriginal}
                      className="px-3.5 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Original File</span>
                    </button>
                  </div>
                ) : (
                  <div className="relative inline-block bg-white rounded-lg shadow-lg border border-slate-200 overflow-hidden">
                    {pdfRenderingPage && (
                      <div className="absolute inset-0 bg-white/70 flex items-center justify-center z-10">
                        <Loader2 className="w-6 h-6 text-[#008f77] animate-spin" />
                      </div>
                    )}
                    <canvas
                      ref={pdfCanvasRef}
                      aria-label={`PDF page ${pdfCurrentPage} of ${pdfPageCount} for ${ticket.originalFilename}`}
                      className="block"
                    />
                  </div>
                )}
              </div>
              <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <span>
                  Viewing page <strong>{pdfCurrentPage}</strong> of <strong>{pdfPageCount}</strong> at{' '}
                  <strong>{pdfZoom}%</strong> zoom. Original file bytes are preserved unmodified.
                </span>
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleDownloadOriginal}
                  className="text-[#008f77] font-bold hover:underline cursor-pointer shrink-0"
                >
                  Download Original File
                </button>
              </div>
            </div>
          ) : previewKind === 'XLSX' ? (
            <div className="flex-1 min-h-0 flex flex-col bg-white">
              {/* Sheet Tabs */}
              {sheets.length > 0 && (
                <div className="px-4 pt-3 pb-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap shrink-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {sheets.map((sh, idx) => (
                      <button
                        key={sh.name}
                        type="button"
                        onClick={() => setActiveSheetIdx(idx)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                          idx === activeSheetIdx
                            ? 'bg-[#008f77] text-white border-[#008f77]'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-[#008f77]'
                        }`}
                      >
                        {sh.name}
                      </button>
                    ))}
                  </div>
                  {activeSheet && (
                    <span className="text-[11px] text-slate-500 font-medium">
                      {activeSheet.totalRows} row{activeSheet.totalRows === 1 ? '' : 's'} ×{' '}
                      {activeSheet.totalCols} col{activeSheet.totalCols === 1 ? '' : 's'}
                      {activeSheet.truncated
                        ? ' (showing safe preview slice — download original file for full workbook)'
                        : ''}
                    </span>
                  )}
                </div>
              )}

              {/* Read-Only Table Preview */}
              {activeSheet && activeSheet.rows.length > 0 ? (
                <div className="flex-1 overflow-auto">
                  <table className="w-full border-collapse text-xs text-left">
                    <tbody>
                      {activeSheet.rows.map((row, rowIdx) => (
                        <tr
                          key={rowIdx}
                          className={
                            rowIdx === 0
                              ? 'bg-slate-100 font-bold text-slate-900 sticky top-0 z-10'
                              : rowIdx % 2 === 0
                              ? 'bg-white'
                              : 'bg-slate-50/50'
                          }
                        >
                          <td className="px-2.5 py-1.5 border border-slate-200 text-[10px] font-mono text-slate-400 bg-slate-50 select-none w-10 text-right">
                            {rowIdx + 1}
                          </td>
                          {Array.from({ length: Math.max(activeSheet.totalCols, row.length, 1) })
                            .slice(0, 40)
                            .map((_, colIdx) => (
                              <td
                                key={colIdx}
                                className="px-3 py-1.5 border border-slate-200 text-slate-800 whitespace-pre-wrap max-w-xs align-top"
                              >
                                {row[colIdx] ?? ''}
                              </td>
                            ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 text-slate-500">
                  <FileSpreadsheet className="w-8 h-8 text-slate-300" />
                  <p className="text-xs font-bold">This worksheet is empty.</p>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-md mx-auto">
              <div className="w-12 h-12 rounded-2xl bg-slate-200/80 border border-slate-300 flex items-center justify-center text-slate-600">
                <FileIcon className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-black text-slate-800">
                Direct Preview Unavailable for .{formatDisplayLabel.toLowerCase()} Files
              </h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                In-browser preview is not supported for &ldquo;{ticket.originalFilename}&rdquo;.
                Your original file is intact in Firebase Storage and ready to download.
              </p>
              <button
                type="button"
                disabled={downloading}
                onClick={handleDownloadOriginal}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                {downloading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>Download Original File</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
