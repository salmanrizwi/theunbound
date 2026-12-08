import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { ServiceItemTicketDocument, User } from '../../types';
import {
  fetchServiceItemTicketBlobAsync,
  formatTicketFileSize,
  getTicketFormatBadgeLabel,
  parseXlsxBlobForSafePreviewAsync
} from '../../services/serviceItemTicketService';
import { triggerBrowserFileDownload } from '../../services/bookingOrderStorageService';

interface ServiceItemTicketPreviewModalProps {
  ticket: ServiceItemTicketDocument | null;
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

export const ServiceItemTicketPreviewModal: React.FC<ServiceItemTicketPreviewModalProps> = ({
  ticket,
  currentUser,
  onClose
}) => {
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loadedBlob, setLoadedBlob] = useState<Blob | null>(null);
  const [imageZoom, setImageZoom] = useState<number>(100);
  const [sheets, setSheets] = useState<ParsedSheetTable[]>([]);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [retryCounter, setRetryCounter] = useState(0);

  // Close on Escape key
  useEffect(() => {
    if (!ticket) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ticket, onClose]);

  // Authenticated blob fetch & preview preparation (zero public Storage URLs)
  useEffect(() => {
    if (!ticket) {
      setObjectUrl(null);
      setLoadedBlob(null);
      setSheets([]);
      setError(null);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    const loadPreview = async () => {
      setLoading(true);
      setError(null);
      setObjectUrl(null);
      setLoadedBlob(null);
      setSheets([]);
      setActiveSheetIdx(0);
      setImageZoom(100);

      try {
        const res = await fetchServiceItemTicketBlobAsync(ticket, currentUser, 'PREVIEW');
        if (cancelled) return;
        if (!res.success || !res.blob) {
          setError(res.error || 'Could not load ticket preview.');
          setLoading(false);
          return;
        }

        setLoadedBlob(res.blob);
        const fmt = getTicketFormatBadgeLabel(ticket.fileExtension);
        if (fmt === 'XLSX') {
          const parsed = await parseXlsxBlobForSafePreviewAsync(res.blob);
          if (cancelled) return;
          setSheets(parsed.sheets);
        } else {
          createdUrl = URL.createObjectURL(res.blob);
          setObjectUrl(createdUrl);
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || 'Unable to render ticket preview. You can still download the original file.');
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
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [ticket, currentUser, retryCounter]);

  if (!ticket) return null;

  const formatLabel = getTicketFormatBadgeLabel(ticket.fileExtension);
  const activeSheet = sheets[activeSheetIdx] || null;

  const handleDownloadOriginal = async () => {
    setDownloading(true);
    try {
      let blob = loadedBlob;
      if (!blob) {
        const res = await fetchServiceItemTicketBlobAsync(ticket, currentUser, 'DOWNLOAD');
        if (!res.success || !res.blob) {
          setError(res.error || 'Download failed.');
          return;
        }
        blob = res.blob;
      } else {
        // Record download audit even when reusing loaded blob
        await fetchServiceItemTicketBlobAsync(ticket, currentUser, 'DOWNLOAD').catch(() => {});
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      triggerBrowserFileDownload(bytes, ticket.originalFilename, ticket.mimeType);
    } catch (err: any) {
      setError(err?.message || 'Failed to download original file.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ticket ${ticket.title}`}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden">
        {/* Sticky Modal Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-3">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                formatLabel === 'PDF'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : formatLabel === 'XLSX'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-sky-50 text-sky-700 border-sky-200'
              }`}
            >
              {formatLabel === 'PDF' ? (
                <FileText className="w-4 h-4" />
              ) : formatLabel === 'XLSX' ? (
                <FileSpreadsheet className="w-4 h-4" />
              ) : (
                <ImageIcon className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-black text-slate-900 truncate max-w-md">{ticket.title}</h3>
                <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-black uppercase">
                  {formatLabel}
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

          <div className="flex items-center gap-2 shrink-0">
            {formatLabel === 'JPG' && objectUrl && !loading && (
              <div className="hidden sm:flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setImageZoom(z => Math.max(50, z - 25))}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-700 cursor-pointer"
                  title="Zoom Out"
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
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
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
              <span>Download</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close ticket preview"
              className="p-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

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
              <p className="text-xs font-bold">Loading authenticated ticket preview...</p>
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-md mx-auto">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-black text-slate-800">Preview Unavailable</h4>
              <p className="text-xs text-slate-600 leading-relaxed">{error}</p>
              <div className="flex items-center gap-2 pt-1">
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
                  onClick={handleDownloadOriginal}
                  className="px-3.5 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Original</span>
                </button>
              </div>
            </div>
          ) : formatLabel === 'JPG' && objectUrl ? (
            <div className="flex-1 overflow-auto p-6 flex items-center justify-center">
              <img
                src={objectUrl}
                alt={ticket.title}
                loading="lazy"
                decoding="async"
                style={{
                  width: imageZoom === 100 ? 'auto' : `${imageZoom}%`,
                  maxWidth: imageZoom === 100 ? '100%' : 'none',
                  maxHeight: imageZoom === 100 ? '100%' : 'none'
                }}
                className="rounded-xl shadow-md bg-white border border-slate-200 object-contain select-none"
              />
            </div>
          ) : formatLabel === 'PDF' && objectUrl ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <iframe
                title={`PDF preview of ${ticket.originalFilename}`}
                src={`${objectUrl}#toolbar=1&navpanes=0&view=FitH`}
                className="w-full flex-1 border-0 bg-slate-200"
              />
              <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500 flex items-center justify-between gap-2 shrink-0">
                <span>Scroll smoothly inside the PDF viewer above. If your browser restricts inline PDF frames, download the original PDF.</span>
                <button
                  type="button"
                  onClick={handleDownloadOriginal}
                  className="text-[#008f77] font-bold hover:underline cursor-pointer shrink-0"
                >
                  Download Original PDF
                </button>
              </div>
            </div>
          ) : formatLabel === 'XLSX' ? (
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
                      {activeSheet.truncated ? ' (showing safe preview slice — download for full workbook)' : ''}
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
          ) : null}
        </div>
      </div>
    </div>
  );
};
