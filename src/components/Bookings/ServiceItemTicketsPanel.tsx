import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { Booking, ServiceItemTicketDocument, User } from '../../types';
import { HydratedBookingServiceItem } from '../../services/bookingOperationsSyncService';
import { resolveServiceItemTicketPermissions } from '../../services/permissionEngine';
import {
  deleteServiceItemTicketAsync,
  evaluateServiceItemTicketEligibility,
  fetchServiceItemTicketBlobAsync,
  formatTicketFileSize,
  getTicketFormatDisplayLabel,
  renameServiceItemTicketAsync,
  replaceServiceItemTicketAsync,
  resolveTicketAttachmentKind,
  resolveTicketDownloadFilename,
  ServiceItemTicketUploadHandle
} from '../../services/serviceItemTicketService';
import {
  serviceItemTicketUploadStore,
  TicketUploadTaskSnapshot
} from '../../services/serviceItemTicketUploadStore';
import { triggerBrowserFileDownload } from '../../services/bookingOrderStorageService';
import { ServiceItemTicketPreviewModal } from './ServiceItemTicketPreviewModal';

interface ServiceItemTicketsPanelProps {
  booking: Booking;
  serviceItem: HydratedBookingServiceItem;
  currentUser: User | null;
  tickets: ServiceItemTicketDocument[];
  isLoadingTickets: boolean;
  onTicketUpserted: (doc: ServiceItemTicketDocument) => void;
  onTicketsRefreshRequested: () => void;
}

function getLifecycleBadgeStyle(state: TicketUploadTaskSnapshot['state']): {
  label: string;
  className: string;
} {
  switch (state) {
    case 'SELECTED':
      return { label: 'Selected', className: 'bg-slate-100 text-slate-700 border-slate-200' };
    case 'VALIDATING':
      return { label: 'Validating', className: 'bg-sky-50 text-sky-700 border-sky-200' };
    case 'UPLOADING':
      return { label: 'Uploading', className: 'bg-teal-50 text-teal-800 border-teal-200' };
    case 'PAUSED':
      return { label: 'Paused', className: 'bg-amber-50 text-amber-800 border-amber-200' };
    case 'RETRYING':
      return { label: 'Retrying', className: 'bg-amber-50 text-amber-800 border-amber-300' };
    case 'SAVING_METADATA':
      return { label: 'Saving Metadata', className: 'bg-indigo-50 text-indigo-800 border-indigo-200' };
    case 'COMPLETED':
      return { label: 'Completed', className: 'bg-emerald-50 text-emerald-800 border-emerald-200' };
    case 'CANCELLED':
      return { label: 'Cancelled', className: 'bg-slate-100 text-slate-600 border-slate-300' };
    case 'FAILED':
      return { label: 'Failed', className: 'bg-rose-50 text-rose-800 border-rose-200' };
  }
}

function formatReadableTimestamp(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

const ServiceItemTicketsPanelInner: React.FC<ServiceItemTicketsPanelProps> = ({
  booking,
  serviceItem,
  currentUser,
  tickets,
  isLoadingTickets,
  onTicketUpserted,
  onTicketsRefreshRequested
}) => {
  const perms = useMemo(() => resolveServiceItemTicketPermissions(currentUser, booking), [currentUser, booking]);
  const eligibility = useMemo(() => evaluateServiceItemTicketEligibility(serviceItem), [serviceItem]);

  const activeTickets = useMemo(
    () =>
      tickets
        .filter(t => t.serviceItemId === serviceItem.id && t.status === 'ACTIVE')
        .sort((a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime()),
    [tickets, serviceItem.id]
  );

  const replacedTickets = useMemo(
    () =>
      tickets
        .filter(t => t.serviceItemId === serviceItem.id && t.status === 'REPLACED')
        .sort((a, b) => new Date(b.replacedAt || b.uploadedAt || 0).getTime() - new Date(a.replacedAt || a.uploadedAt || 0).getTime()),
    [tickets, serviceItem.id]
  );

  const [showUploader, setShowUploader] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [optionalTitle, setOptionalTitle] = useState('');
  const [optionalDescription, setOptionalDescription] = useState('');
  const [uploadQueue, setUploadQueue] = useState<TicketUploadTaskSnapshot[]>(() =>
    serviceItemTicketUploadStore.getSnapshots(booking.id, serviceItem.id)
  );
  const [panelFeedback, setPanelFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showReplacedHistory, setShowReplacedHistory] = useState(false);

  // Action Modals / Inline States
  const [previewTicket, setPreviewTicket] = useState<ServiceItemTicketDocument | null>(null);
  const [downloadingDocId, setDownloadingDocId] = useState<string | null>(null);
  const [failedDownloadTarget, setFailedDownloadTarget] = useState<ServiceItemTicketDocument | null>(null);

  const [renamingTicket, setRenamingTicket] = useState<ServiceItemTicketDocument | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameDescription, setRenameDescription] = useState('');
  const [isSavingRename, setIsSavingRename] = useState(false);

  const [replacingTicket, setReplacingTicket] = useState<ServiceItemTicketDocument | null>(null);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceReason, setReplaceReason] = useState('');
  const [replaceProgress, setReplaceProgress] = useState<number>(0);
  const [replaceStatusMessage, setReplaceStatusMessage] = useState<string>('');
  const [isReplacing, setIsReplacing] = useState(false);
  const replaceHandleRef = useRef<ServiceItemTicketUploadHandle | null>(null);

  const [deletingTicket, setDeletingTicket] = useState<ServiceItemTicketDocument | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const onTicketUpsertedRef = useRef(onTicketUpserted);
  onTicketUpsertedRef.current = onTicketUpserted;

  // Subscribe ONLY to this Service Item's upload tasks so progress ticks NEVER re-render parent booking rows
  useEffect(() => {
    return serviceItemTicketUploadStore.subscribe(booking.id, serviceItem.id, snapshots => {
      setUploadQueue(snapshots);
    });
  }, [booking.id, serviceItem.id]);

  // Strictly internal only
  if (!perms.canView) return null;

  const isAnyUploadInFlight = uploadQueue.some(
    q =>
      q.state === 'SELECTED' ||
      q.state === 'VALIDATING' ||
      q.state === 'UPLOADING' ||
      q.state === 'PAUSED' ||
      q.state === 'RETRYING' ||
      q.state === 'SAVING_METADATA'
  );

  const hasSettledTasks = uploadQueue.some(
    q =>
      (q.state === 'COMPLETED' || q.state === 'FAILED' || q.state === 'CANCELLED') &&
      !q.recoverableDraft
  );

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    if (!eligibility.canUploadNew || !perms.canUpload) {
      setPanelFeedback({
        type: 'error',
        message: eligibility.reason || 'You do not have permission to upload tickets for this item.'
      });
      return;
    }

    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    setPanelFeedback(null);
    const titleForUpload = files.length === 1 ? optionalTitle.trim() : '';
    const descForUpload = optionalDescription.trim();

    let persistedInBatch = 0;
    await serviceItemTicketUploadStore.enqueueFiles({
      booking,
      serviceItemId: serviceItem.id,
      files: files.map(file => ({
        file,
        filename: file.name,
        mimeType: file.type,
        size: file.size
      })),
      title: titleForUpload || undefined,
      description: descForUpload || undefined,
      user: currentUser,
      onTicketPersisted: doc => {
        persistedInBatch += 1;
        onTicketUpsertedRef.current(doc);
      }
    });

    if (persistedInBatch > 0) {
      setOptionalTitle('');
      setOptionalDescription('');
      if (persistedInBatch === files.length) {
        setPanelFeedback({
          type: 'success',
          message: `Uploaded ${persistedInBatch} ticket${persistedInBatch === 1 ? '' : 's'} for "${serviceItem.productName}".`
        });
      }
    }
  };

  const handleRetryUpload = async (entry: TicketUploadTaskSnapshot) => {
    setPanelFeedback(null);
    await serviceItemTicketUploadStore.retryUploadTask(
      booking.id,
      serviceItem.id,
      entry.fileId,
      booking,
      currentUser
    );
  };

  const handleRetryRecoverableMetadata = async (entry: TicketUploadTaskSnapshot) => {
    setPanelFeedback(null);
    const ok = await serviceItemTicketUploadStore.retryMetadataTask(
      booking.id,
      serviceItem.id,
      entry.fileId,
      booking,
      currentUser
    );
    if (ok) {
      setPanelFeedback({
        type: 'success',
        message: `Saved metadata for "${entry.filename}" without re-uploading.`
      });
    }
  };

  const handleDiscardPendingMetadata = async (entry: TicketUploadTaskSnapshot) => {
    setPanelFeedback(null);
    await serviceItemTicketUploadStore.discardPendingMetadataTask(
      booking.id,
      serviceItem.id,
      entry.fileId,
      currentUser
    );
  };

  const handleDownloadTicket = async (ticket: ServiceItemTicketDocument, forceRefresh = false) => {
    setDownloadingDocId(ticket.id);
    setFailedDownloadTarget(null);
    setPanelFeedback(null);
    try {
      const res = await fetchServiceItemTicketBlobAsync(
        ticket,
        currentUser,
        'DOWNLOAD',
        {},
        {
          booking,
          expectedBookingId: booking.id,
          expectedServiceItemId: serviceItem.id,
          forceRefresh
        }
      );
      if (!res.success || !res.blob) {
        setFailedDownloadTarget(ticket);
        setPanelFeedback({
          type: 'error',
          message: res.error || 'Failed to download original attachment.'
        });
        return;
      }
      const bytes = new Uint8Array(await res.blob.arrayBuffer());
      const filename = res.filename || resolveTicketDownloadFilename(ticket);
      const mimeType = res.mimeType || res.blob.type || ticket.mimeType || 'application/octet-stream';
      const initiated = triggerBrowserFileDownload(bytes, filename, mimeType);
      if (!initiated) {
        setFailedDownloadTarget(ticket);
        setPanelFeedback({
          type: 'error',
          message: `Browser could not initiate the download for "${filename}". Please retry.`
        });
        return;
      }
      setPanelFeedback({
        type: 'success',
        message: `Download started for "${filename}".`
      });
    } catch (err: any) {
      setFailedDownloadTarget(ticket);
      setPanelFeedback({
        type: 'error',
        message: err?.message || 'Failed to download original attachment.'
      });
    } finally {
      setDownloadingDocId(null);
    }
  };

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingTicket || isSavingRename) return;
    setIsSavingRename(true);
    setPanelFeedback(null);
    try {
      const res = await renameServiceItemTicketAsync(
        {
          booking,
          existingDocument: renamingTicket,
          title: renameTitle,
          description: renameDescription
        },
        currentUser
      );
      if (res.success && res.document) {
        onTicketUpserted(res.document);
        setRenamingTicket(null);
        setPanelFeedback({ type: 'success', message: `Updated ticket title to "${res.document.title}".` });
      } else {
        setPanelFeedback({ type: 'error', message: res.error || 'Failed to update ticket details.' });
      }
    } finally {
      setIsSavingRename(false);
    }
  };

  const handleSubmitReplace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replacingTicket || !replaceFile || isReplacing) return;
    setIsReplacing(true);
    setReplaceProgress(0);
    setReplaceStatusMessage('Validating replacement file...');
    setPanelFeedback(null);
    try {
      const res = await replaceServiceItemTicketAsync(
        {
          booking,
          existingDocument: replacingTicket,
          file: replaceFile,
          originalFilename: replaceFile.name,
          mimeType: replaceFile.type,
          replaceReason: replaceReason.trim() || undefined,
          onTaskReady: handle => {
            replaceHandleRef.current = handle;
          },
          onProgress: prog => {
            setReplaceProgress(prog.percent);
            setReplaceStatusMessage(prog.message);
          }
        },
        currentUser
      );
      if (res.success && res.document) {
        if (res.previousDocument) onTicketUpserted(res.previousDocument);
        onTicketUpserted(res.document);
        setReplacingTicket(null);
        setReplaceFile(null);
        setReplaceReason('');
        setReplaceProgress(0);
        setReplaceStatusMessage('');
        setPanelFeedback({
          type: 'success',
          message: `Replaced ticket with v${res.document.version} ("${res.document.originalFilename}"). Previous version preserved in history.`
        });
      } else {
        setPanelFeedback({
          type: 'error',
          message: res.error || 'Failed to replace ticket. Previous file remains active.'
        });
      }
    } finally {
      replaceHandleRef.current = null;
      setIsReplacing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingTicket || isDeleting) return;
    setIsDeleting(true);
    setPanelFeedback(null);
    try {
      const res = await deleteServiceItemTicketAsync(
        {
          booking,
          existingDocument: deletingTicket,
          reason: deleteReason.trim() || undefined
        },
        currentUser
      );
      if (res.success && res.document) {
        onTicketUpserted(res.document);
        setDeletingTicket(null);
        setDeleteReason('');
        setPanelFeedback({
          type: 'success',
          message: `Deleted ticket "${res.document.title}". Sibling tickets were unaffected.`
        });
      } else {
        setPanelFeedback({ type: 'error', message: res.error || 'Failed to delete ticket.' });
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const renderFormatBadge = (ticket: ServiceItemTicketDocument) => {
    const kind = resolveTicketAttachmentKind(ticket);
    const label = getTicketFormatDisplayLabel(ticket);
    if (kind === 'PDF') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-black">
          <FileText className="w-3 h-3" />
          {label}
        </span>
      );
    }
    if (kind === 'XLSX') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-black">
          <FileSpreadsheet className="w-3 h-3" />
          {label}
        </span>
      );
    }
    if (kind === 'IMAGE') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-black">
          <ImageIcon className="w-3 h-3" />
          {label}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-black">
        <Paperclip className="w-3 h-3" />
        {label}
      </span>
    );
  };

  return (
    <div
      data-service-item-tickets-panel={serviceItem.id}
      className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden"
    >
      {/* Panel Header */}
      <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-xs font-black text-slate-900">
            <Paperclip className="w-3.5 h-3.5 text-[#008f77]" />
            <span>Tickets &amp; Attachments</span>
          </span>
          <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-black">
            {activeTickets.length} {activeTickets.length === 1 ? 'File' : 'Files'}
          </span>
          <span
            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
              eligibility.lifecycleState === 'CONFIRMED'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : eligibility.lifecycleState === 'CANCELLED'
                ? 'bg-rose-50 text-rose-800 border-rose-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            Service Status: {eligibility.statusBadgeLabel}
          </span>
          <span className="text-[10px] font-medium text-slate-500">
            Internal Only • Separate from Booking Vouchers
          </span>
        </div>

        <div className="flex items-center gap-2">
          {replacedTickets.length > 0 && (
            <button
              type="button"
              onClick={() => setShowReplacedHistory(v => !v)}
              className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-slate-400 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <History className="w-3 h-3" />
              <span>
                {showReplacedHistory ? 'Hide' : 'History'} ({replacedTickets.length})
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onTicketsRefreshRequested}
            className="p-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-600 cursor-pointer"
            title="Refresh tickets from Firestore"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingTickets ? 'animate-spin' : ''}`} />
          </button>

          {perms.canUpload && eligibility.canUploadNew && (
            <button
              id={`btn-upload-ticket-${serviceItem.id}`}
              type="button"
              onClick={() => setShowUploader(v => !v)}
              className="px-3 py-1.5 rounded-xl bg-[#008f77] hover:bg-[#00705d] text-white text-[11px] font-black inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{showUploader ? 'Hide Uploader' : '+ Upload Ticket'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="p-4 space-y-3">
        {/* Inline Feedback */}
        {panelFeedback && (
          <div
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
              panelFeedback.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {panelFeedback.type === 'error' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="break-words">{panelFeedback.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {panelFeedback.type === 'error' && failedDownloadTarget && (
                <button
                  type="button"
                  disabled={downloadingDocId === failedDownloadTarget.id}
                  onClick={() => handleDownloadTicket(failedDownloadTarget, true)}
                  className="px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry Download</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPanelFeedback(null);
                  setFailedDownloadTarget(null);
                }}
                className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Unconfirmed / Amended / Cancelled Notice */}
        {!eligibility.canUploadNew && (
          <div
            className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-start gap-2 ${
              eligibility.lifecycleState === 'CANCELLED'
                ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                : 'bg-amber-50/80 border-amber-200 text-amber-900'
            }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">{eligibility.reason}</p>
              {activeTickets.length > 0 && (
                <p className="text-[11px] opacity-85 mt-0.5">
                  {activeTickets.length} previously uploaded ticket{activeTickets.length === 1 ? '' : 's'}{' '}
                  remain preserved below for operational audit and reference.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Drag & Drop Multi-File Uploader */}
        {perms.canUpload && eligibility.canUploadNew && showUploader && (
          <div className="p-3.5 rounded-xl border border-teal-200 bg-teal-50/35 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  Title (Optional — defaults to filename)
                </label>
                <input
                  type="text"
                  maxLength={140}
                  value={optionalTitle}
                  onChange={e => setOptionalTitle(e.target.value)}
                  placeholder="e.g., QR Entry Pass – Adults (2 PAX)"
                  className="w-full px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-[#008f77]"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  Description / Operational Note (Optional)
                </label>
                <input
                  type="text"
                  maxLength={1000}
                  value={optionalDescription}
                  onChange={e => setOptionalDescription(e.target.value)}
                  placeholder="e.g., Timed entry 10:30 AM, show passport at Gate B"
                  className="w-full px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-[#008f77]"
                />
              </div>
            </div>

            <div
              onDragOver={e => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={e => {
                e.preventDefault();
                setIsDragOver(false);
                if (e.dataTransfer?.files?.length) {
                  handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                isDragOver
                  ? 'border-[#008f77] bg-teal-50'
                  : 'border-slate-300 bg-white hover:border-[#008f77]/70'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.pdf,.xlsx,image/jpeg,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                onChange={e => {
                  if (e.target.files?.length) {
                    handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <Upload className="w-6 h-6 text-[#008f77] mx-auto mb-1.5" />
              <p className="text-xs font-bold text-slate-800">
                Drag and drop ticket files here, or{' '}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-[#008f77] underline hover:text-[#00705d] cursor-pointer"
                >
                  browse your device
                </button>
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Supported formats: <strong>JPG / JPEG</strong>, <strong>PDF</strong>,{' '}
                <strong>XLSX</strong> • Multiple files allowed • Max 25 MB per file
              </p>
            </div>
          </div>
        )}

        {/* Active / Recent Upload Queue (Per-File Real Progress, Pause/Resume/Cancel, Retry & Metadata Recovery) */}
        {uploadQueue.length > 0 && (
          <div className="space-y-1.5" data-ticket-upload-queue={serviceItem.id}>
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                Upload Activity ({uploadQueue.length})
                {isAnyUploadInFlight ? ' • Active transfers stay running while you browse' : ''}
              </span>
              {hasSettledTasks && (
                <button
                  type="button"
                  onClick={() => serviceItemTicketUploadStore.clearSettledTasks(booking.id, serviceItem.id)}
                  className="text-[10px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Clear Completed / Failed
                </button>
              )}
            </div>
            {uploadQueue.map(entry => {
              const badge = getLifecycleBadgeStyle(entry.state);
              const isActiveProgress =
                entry.state === 'SELECTED' ||
                entry.state === 'VALIDATING' ||
                entry.state === 'UPLOADING' ||
                entry.state === 'PAUSED' ||
                entry.state === 'RETRYING' ||
                entry.state === 'SAVING_METADATA';

              return (
                <div
                  key={entry.fileId}
                  className={`px-3 py-2.5 rounded-xl border text-xs flex flex-col gap-1.5 ${
                    entry.state === 'FAILED'
                      ? 'bg-rose-50/75 border-rose-200'
                      : entry.state === 'COMPLETED'
                      ? 'bg-emerald-50/60 border-emerald-200'
                      : entry.state === 'PAUSED' || entry.state === 'RETRYING'
                      ? 'bg-amber-50/60 border-amber-200'
                      : entry.state === 'CANCELLED'
                      ? 'bg-slate-50 border-slate-300'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-2 flex-wrap">
                      {entry.state === 'UPLOADING' ||
                      entry.state === 'VALIDATING' ||
                      entry.state === 'RETRYING' ||
                      entry.state === 'SAVING_METADATA' ? (
                        <Loader2 className="w-3.5 h-3.5 text-[#008f77] animate-spin shrink-0" />
                      ) : entry.state === 'PAUSED' ? (
                        <Pause className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      ) : entry.state === 'COMPLETED' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : entry.state === 'CANCELLED' ? (
                        <Ban className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      )}

                      <span className="font-bold text-slate-800 truncate max-w-[240px]" title={entry.filename}>
                        {entry.filename}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {entry.state === 'UPLOADING' || entry.state === 'PAUSED'
                          ? `${formatTicketFileSize(entry.bytesTransferred)} / ${formatTicketFileSize(entry.totalBytes || entry.fileSize)}`
                          : formatTicketFileSize(entry.fileSize)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-black uppercase tracking-wider ${badge.className}`}
                      >
                        {entry.state === 'RETRYING' && entry.retryCount > 0
                          ? `Retrying (${entry.retryCount}/${entry.maxRetries})`
                          : badge.label}
                      </span>
                      {entry.firebaseErrorCode && entry.state === 'FAILED' && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-mono text-[9px] font-bold">
                          {entry.firebaseErrorCode}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {(entry.state === 'UPLOADING' || entry.state === 'PAUSED') && (
                        <span className="font-mono text-[11px] font-black text-slate-700 mr-1">
                          {entry.percent}%
                        </span>
                      )}

                      {entry.canPause && (
                        <button
                          type="button"
                          onClick={() =>
                            serviceItemTicketUploadStore.pauseTask(booking.id, serviceItem.id, entry.fileId)
                          }
                          className="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:border-amber-500 text-slate-700 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Pause upload"
                        >
                          <Pause className="w-3 h-3" />
                          Pause
                        </button>
                      )}

                      {entry.canResume && (
                        <button
                          type="button"
                          onClick={() =>
                            serviceItemTicketUploadStore.resumeTask(booking.id, serviceItem.id, entry.fileId)
                          }
                          className="px-2 py-0.5 rounded-lg bg-[#008f77] hover:bg-[#00705d] text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Resume upload"
                        >
                          <Play className="w-3 h-3" />
                          Resume
                        </button>
                      )}

                      {entry.canCancel && (
                        <button
                          type="button"
                          onClick={() =>
                            serviceItemTicketUploadStore.cancelTask(booking.id, serviceItem.id, entry.fileId)
                          }
                          className="px-2 py-0.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 text-rose-700 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Cancel upload"
                        >
                          <X className="w-3 h-3" />
                          Cancel
                        </button>
                      )}

                      {entry.canRetryUpload && (
                        <button
                          type="button"
                          onClick={() => handleRetryUpload(entry)}
                          className="px-2 py-0.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Retry uploading this file"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Retry Upload
                        </button>
                      )}

                      {entry.canRetryMetadata && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleRetryRecoverableMetadata(entry)}
                            className="px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            title="Retry saving Firestore metadata without re-uploading file"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry Save Metadata
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDiscardPendingMetadata(entry)}
                            className="px-2 py-0.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 text-rose-700 text-[10px] font-bold cursor-pointer"
                            title="Discard pending upload and remove uploaded file from Storage"
                          >
                            Discard
                          </button>
                        </>
                      )}

                      {!isActiveProgress && !entry.canRetryMetadata && (
                        <button
                          type="button"
                          onClick={() =>
                            serviceItemTicketUploadStore.dismissTask(booking.id, serviceItem.id, entry.fileId)
                          }
                          className="p-0.5 rounded hover:bg-black/5 text-slate-400 hover:text-slate-700 cursor-pointer"
                          title="Dismiss"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Real Storage Progress Bar (never fabricated) */}
                  {isActiveProgress && (
                    <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-150 ${
                          entry.state === 'PAUSED'
                            ? 'bg-amber-500'
                            : entry.state === 'SAVING_METADATA'
                            ? 'bg-indigo-600'
                            : 'bg-[#008f77]'
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, entry.percent))}%` }}
                      />
                    </div>
                  )}

                  {/* Status or Actionable Error Message */}
                  <p
                    className={`text-[11px] leading-snug break-words ${
                      entry.state === 'FAILED'
                        ? 'text-rose-800 font-semibold'
                        : entry.state === 'COMPLETED'
                        ? 'text-emerald-800 font-semibold'
                        : entry.state === 'PAUSED' || entry.state === 'RETRYING'
                        ? 'text-amber-900 font-medium'
                        : 'text-slate-600'
                    }`}
                  >
                    {entry.errorMessage || entry.message}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Uploaded Tickets List */}
        {isLoadingTickets && activeTickets.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#008f77]" />
            <span>Loading tickets for {serviceItem.productName}...</span>
          </div>
        ) : activeTickets.length === 0 ? (
          <div className="py-5 px-4 rounded-xl bg-slate-50/80 border border-dashed border-slate-200 text-center space-y-1.5">
            <p className="text-xs font-bold text-slate-600">
              No tickets uploaded for this service item yet.
            </p>
            <p className="text-[11px] text-slate-400">
              {eligibility.canUploadNew
                ? 'Upload one or more JPG, PDF, or XLSX supplier tickets, QR codes, entry passes, or manifest sheets.'
                : 'Once this service item is Supplier Confirmed, authorised staff can upload tickets here.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3">Title &amp; Filename</th>
                  <th className="py-2.5 px-2.5">Format</th>
                  <th className="py-2.5 px-2.5">Size</th>
                  <th className="py-2.5 px-2.5">Uploaded On</th>
                  <th className="py-2.5 px-2.5">Uploaded By</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeTickets.map(ticket => (
                  <tr key={ticket.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-2.5 px-3 align-top max-w-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-slate-900 break-words">{ticket.title}</span>
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[9px] font-mono font-bold text-slate-600">
                          v{ticket.version}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5" title={ticket.originalFilename}>
                        {ticket.originalFilename}
                      </div>
                      {ticket.description && (
                        <div className="text-[11px] text-slate-600 mt-1 line-clamp-2">
                          {ticket.description}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2.5 align-top whitespace-nowrap">
                      {renderFormatBadge(ticket)}
                    </td>
                    <td className="py-2.5 px-2.5 align-top whitespace-nowrap font-mono text-[11px] text-slate-600">
                      {formatTicketFileSize(ticket.fileSize)}
                    </td>
                    <td className="py-2.5 px-2.5 align-top whitespace-nowrap text-[11px] text-slate-600">
                      {formatReadableTimestamp(ticket.uploadedAt)}
                    </td>
                    <td className="py-2.5 px-2.5 align-top text-[11px] text-slate-700">
                      <span className="font-semibold block">{ticket.uploadedByName}</span>
                      <span className="text-[10px] text-slate-400">{ticket.uploadedByRole}</span>
                    </td>
                    <td className="py-2.5 px-3 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPreviewTicket(ticket)}
                          className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] hover:text-[#008f77] text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Preview attachment"
                          data-ticket-preview-btn={ticket.id}
                        >
                          <Eye className="w-3 h-3" />
                          <span>Preview</span>
                        </button>
                        <button
                          type="button"
                          disabled={downloadingDocId === ticket.id}
                          onClick={() => handleDownloadTicket(ticket)}
                          className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] hover:text-[#008f77] text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          title="Download Original File"
                          aria-label={`Download Original File ${ticket.originalFilename}`}
                          data-ticket-download-btn={ticket.id}
                        >
                          {downloadingDocId === ticket.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span className="hidden xl:inline">
                            {downloadingDocId === ticket.id ? 'Downloading...' : 'Download Original File'}
                          </span>
                        </button>
                        {perms.canEdit && (
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingTicket(ticket);
                              setRenameTitle(ticket.title);
                              setRenameDescription(ticket.description || '');
                            }}
                            className="p-1.5 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-slate-700 cursor-pointer"
                            title="Rename / Edit Title & Description"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {perms.canReplace && eligibility.canUploadNew && (
                          <button
                            type="button"
                            onClick={() => {
                              setReplacingTicket(ticket);
                              setReplaceFile(null);
                              setReplaceReason('');
                              setReplaceProgress(0);
                            }}
                            className="p-1.5 rounded-lg bg-white border border-slate-200 hover:border-amber-500 text-amber-700 cursor-pointer"
                            title="Replace File (preserves previous version in history)"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {perms.canDelete && (
                          <button
                            type="button"
                            onClick={() => {
                              setDeletingTicket(ticket);
                              setDeleteReason('');
                            }}
                            className="p-1.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 text-rose-600 cursor-pointer"
                            title="Delete Ticket"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Replaced Version History Drawer */}
        {showReplacedHistory && replacedTickets.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-amber-900 inline-flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Preserved Previous Ticket Versions ({replacedTickets.length})
              </span>
              <button
                type="button"
                onClick={() => setShowReplacedHistory(false)}
                className="text-[10px] font-bold text-amber-800 hover:underline cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="space-y-1.5">
              {replacedTickets.map(prev => (
                <div
                  key={prev.id}
                  className="px-3 py-2 rounded-lg bg-white border border-amber-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-mono font-bold text-[10px]">
                        v{prev.version}
                      </span>
                      {renderFormatBadge(prev)}
                      <span className="font-bold text-slate-800">{prev.title}</span>
                      <span className="text-slate-400">({prev.originalFilename})</span>
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Replaced on {formatReadableTimestamp(prev.replacedAt || prev.updatedAt)} by{' '}
                      {prev.replacedByName || prev.uploadedByName}
                      {prev.replaceReason ? ` • Reason: ${prev.replaceReason}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewTicket(prev)}
                      className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold text-[10px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      Preview
                    </button>
                    <button
                      type="button"
                      disabled={downloadingDocId === prev.id}
                      onClick={() => handleDownloadTicket(prev)}
                      className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      {downloadingDocId === prev.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Download className="w-3 h-3" />
                      )}
                      {downloadingDocId === prev.id ? 'Downloading...' : 'Download Original File'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Preview Modal */}
      <ServiceItemTicketPreviewModal
        ticket={previewTicket}
        booking={booking}
        expectedServiceItemId={serviceItem.id}
        currentUser={currentUser}
        onClose={() => setPreviewTicket(null)}
      />

      {/* Rename / Edit Modal */}
      {renamingTicket && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit ticket details"
        >
          <form
            onSubmit={handleSubmitRename}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden"
          >
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-black text-slate-900">Rename / Edit Ticket Details</h4>
              <button
                type="button"
                onClick={() => setRenamingTicket(null)}
                className="p-1 rounded-lg hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Ticket Title *
                </label>
                <input
                  type="text"
                  required
                  maxLength={140}
                  value={renameTitle}
                  onChange={e => setRenameTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#008f77]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Description / Notes (Optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={renameDescription}
                  onChange={e => setRenameDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#008f77]"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSavingRename}
                onClick={() => setRenamingTicket(null)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingRename || !renameTitle.trim()}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                {isSavingRename && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Details</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Replace File Modal */}
      {replacingTicket && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Replace ticket file"
        >
          <form
            onSubmit={handleSubmitReplace}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden"
          >
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-black text-slate-900">
                Replace Ticket (v{replacingTicket.version} → v{replacingTicket.version + 1})
              </h4>
              <button
                type="button"
                disabled={isReplacing}
                onClick={() => setReplacingTicket(null)}
                className="p-1 rounded-lg hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-600">
                Replacing <strong>{replacingTicket.title}</strong> ({replacingTicket.originalFilename}).
                The new file is uploaded first and verified before switching; the previous file is preserved in version history.
              </p>

              <div>
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept=".jpg,.jpeg,.pdf,.xlsx,image/jpeg,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={e => {
                    const picked = e.target.files?.[0] || null;
                    setReplaceFile(picked);
                  }}
                />
                <button
                  type="button"
                  disabled={isReplacing}
                  onClick={() => replaceInputRef.current?.click()}
                  className="w-full px-3.5 py-3 rounded-xl border-2 border-dashed border-slate-300 hover:border-[#008f77] bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  {replaceFile
                    ? `Selected: ${replaceFile.name} (${formatTicketFileSize(replaceFile.size)})`
                    : 'Choose replacement file (JPG, PDF, or XLSX)'}
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Replacement Reason (Optional)
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={replaceReason}
                  onChange={e => setReplaceReason(e.target.value)}
                  placeholder="e.g., Supplier reissued QR pass with updated entry slot"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#008f77]"
                />
              </div>

              {isReplacing && (
                <div className="space-y-1">
                  <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-[#008f77] transition-all"
                      style={{ width: `${Math.max(0, Math.min(100, replaceProgress))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>{replaceStatusMessage || `Uploading replacement (${replaceProgress}%)...`}</span>
                    <button
                      type="button"
                      onClick={() => replaceHandleRef.current?.cancel()}
                      className="text-rose-600 font-bold hover:underline cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={isReplacing}
                onClick={() => setReplacingTicket(null)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isReplacing || !replaceFile}
                className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                {isReplacing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Upload Replacement</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingTicket && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete ticket"
        >
          <div className="bg-white rounded-2xl border border-rose-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 bg-rose-50 border-b border-rose-200 flex items-center justify-between">
              <h4 className="text-sm font-black text-rose-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                Delete Service Ticket?
              </h4>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeletingTicket(null)}
                className="p-1 rounded-lg hover:bg-rose-100 text-rose-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-700 leading-relaxed">
                This will permanently remove <strong>{deletingTicket.title}</strong> (
                <span className="font-mono">{deletingTicket.originalFilename}</span>) from{' '}
                <strong>{serviceItem.productName}</strong>. All other tickets on this booking remain unaffected, and an audit log entry will be preserved.
              </p>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Deletion Reason (Optional)
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={deleteReason}
                  onChange={e => setDeleteReason(e.target.value)}
                  placeholder="e.g., Duplicate file uploaded"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-rose-500"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeletingTicket(null)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const ServiceItemTicketsPanel = React.memo(ServiceItemTicketsPanelInner);
