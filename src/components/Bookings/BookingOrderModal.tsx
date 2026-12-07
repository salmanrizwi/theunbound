import React, { useEffect, useMemo, useState } from 'react';
import {
  Booking,
  BookingOrder,
  BookingOrderItem,
  BookingOrderStatus,
  BookingOrderVersionSnapshot,
  CurrencyCode,
  Supplier,
  User
} from '../../types';
import { AppDatabase } from '../../services/db';
import {
  buildBookingOrderEmailContent,
  buildDraftBookingOrder,
  convertBookingOrderCurrencyWithCentralFx,
  formatOrderMoney,
  recalculateBookingOrderCommercials,
  roundOrderMoney
} from '../../services/bookingOrderEngine';
import { groupItemsByItineraryDay, sortItemsByQuotationSequence } from '../../services/supplierAllocationEngine';
import { resolveAuthoritativeDayNarrative } from '../../services/bookingOperationsSyncService';
import {
  triggerBrowserFileDownload,
  uploadBookingOrderArtifact
} from '../../services/bookingOrderStorageService';
import {
  dispatchBookingOrderEmailViaApiAsync,
  recordBookingOrderDocumentViaApiAsync,
  saveBookingOrderViaApiAsync,
  updateBookingOrderStatusViaApiAsync
} from '../../services/bookingOrderApiService';
import { resolveBookingOrderPermissions } from '../../services/permissionEngine';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  Mail,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  X,
  XCircle
} from 'lucide-react';

type ModalTab = 'EDIT' | 'PREVIEW' | 'HISTORY' | 'EMAIL';

interface BookingOrderModalProps {
  isOpen: boolean;
  booking: Booking;
  existingOrder?: BookingOrder | null;
  selectedItemIds?: string[];
  initialCurrency?: CurrencyCode;
  currentUser: User | null;
  initialTab?: ModalTab;
  onClose: () => void;
  onSaved: (order: BookingOrder) => void;
}

const CURRENCY_OPTIONS: CurrencyCode[] = ['USD', 'EUR', 'GBP', 'JPY', 'INR', 'THB', 'SGD', 'AED', 'AUD'];

function uint8ToBase64Client(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export const BookingOrderModal: React.FC<BookingOrderModalProps> = ({
  isOpen,
  booking,
  existingOrder = null,
  selectedItemIds = [],
  initialCurrency,
  currentUser,
  initialTab = 'EDIT',
  onClose,
  onSaved
}) => {
  const db = AppDatabase.getInstance();
  const perms = useMemo(() => resolveBookingOrderPermissions(currentUser), [currentUser]);
  const companyProfile = useMemo(() => db.getCentralCompanyProfile(), [db]);
  const suppliers = useMemo(
    () => db.getSuppliers().filter((s: Supplier) => s.status !== 'ARCHIVED'),
    [db]
  );

  const [activeTab, setActiveTab] = useState<ModalTab>(initialTab);
  const [draft, setDraft] = useState<BookingOrder | null>(null);
  const [duplicateWarnings, setDuplicateWarnings] = useState<string[]>([]);
  const [editReason, setEditReason] = useState('');
  const [previewVersionNum, setPreviewVersionNum] = useState<number | undefined>(undefined);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning'; message: string; retryCurrency?: CurrencyCode } | null>(null);

  // Confirm / Cancel dialog state (inline, no window.confirm)
  const [showConfirmPanel, setShowConfirmPanel] = useState(false);
  const [confirmRefInput, setConfirmRefInput] = useState('');
  const [showCancelPanel, setShowCancelPanel] = useState(false);
  const [cancelReasonInput, setCancelReasonInput] = useState('');

  // Email Composer State
  const [emailTo, setEmailTo] = useState('');
  const [emailCc, setEmailCc] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailCoverNote, setEmailCoverNote] = useState('');
  const [attachPdf, setAttachPdf] = useState(true);
  const [attachExcel, setAttachExcel] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setFeedback(null);
    setEditReason('');
    setShowConfirmPanel(false);
    setShowCancelPanel(false);

    if (existingOrder) {
      const copy = recalculateBookingOrderCommercials(JSON.parse(JSON.stringify(existingOrder)));
      setDraft(copy);
      setDuplicateWarnings([]);
      setPreviewVersionNum(copy.version || 1);
      setConfirmRefInput(copy.supplierConfirmationRef || '');
      const emailModel = buildBookingOrderEmailContent(copy, booking, companyProfile);
      setEmailTo(copy.supplierEmail || '');
      setEmailSubject(emailModel.defaultSubject);
      setEmailCoverNote('');
    } else {
      const existingList = db.getBookingOrdersForBooking(booking.id, currentUser);
      const allocations = db.getBookingConsolidatedAllocations(booking.id);
      const built = buildDraftBookingOrder({
        booking,
        serviceItemIds: selectedItemIds,
        existingOrders: existingList,
        allocations,
        products: db.getProducts(),
        hotels: db.getHotels(),
        suppliers,
        user: currentUser,
        targetCurrency: initialCurrency
      });
      if (!built.ok || !built.draft) {
        setDraft(null);
        setFeedback({ type: 'error', message: built.error || 'Could not initialize Booking Order draft.' });
        return;
      }
      setDraft(built.draft);
      setDuplicateWarnings(built.warnings);
      setPreviewVersionNum(built.draft.version || 1);
      const emailModel = buildBookingOrderEmailContent(built.draft, booking, companyProfile);
      setEmailTo(built.draft.supplierEmail || '');
      setEmailSubject(emailModel.defaultSubject);
      setEmailCoverNote('');
    }
  }, [isOpen, existingOrder?.id, booking.id, selectedItemIds.join(','), initialTab, initialCurrency]);

  const emailModelPreview = useMemo(() => {
    if (!draft) return null;
    const base = buildBookingOrderEmailContent(draft, booking, companyProfile);
    if (!emailCoverNote.trim()) return base;
    const escapedNote = emailCoverNote
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
    const banner = `<div style="max-width:960px;margin:0 auto 12px auto;padding:12px 16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;color:#0f172a;">${escapedNote}</div>`;
    return {
      ...base,
      htmlBody: `${banner}${base.htmlBody}`,
      textBody: `${emailCoverNote.trim()}\n\n${base.textBody}`
    };
  }, [draft, booking, companyProfile, emailCoverNote]);

  const inspectedSnapshot: BookingOrderVersionSnapshot | null = useMemo(() => {
    if (!draft) return null;
    if (previewVersionNum !== undefined && previewVersionNum !== draft.version) {
      const found = (draft.versionHistory || []).find(v => v.version === previewVersionNum);
      if (found) return found.snapshot;
    }
    return {
      supplierId: draft.supplierId,
      supplierName: draft.supplierName,
      supplierEmail: draft.supplierEmail,
      supplierPhone: draft.supplierPhone,
      supplierContactPerson: draft.supplierContactPerson,
      allocationType: draft.allocationType,
      supplierAllocationId: draft.supplierAllocationId,
      currency: draft.currency,
      totalNettPrice: draft.totalNettPrice,
      consolidatedNettPrice: draft.consolidatedNettPrice,
      consolidatedOriginalNettPrice: draft.consolidatedOriginalNettPrice,
      consolidatedOriginalCurrency: draft.consolidatedOriginalCurrency,
      fxSnapshot: draft.fxSnapshot,
      useConsolidatedPrice: draft.useConsolidatedPrice,
      isPendingSupplierCost: draft.isPendingSupplierCost,
      quotationNarrativeOverview: draft.quotationNarrativeOverview,
      specialOperationalNotes: draft.specialOperationalNotes,
      supplierTermsNotes: draft.supplierTermsNotes,
      amendmentNotice: draft.amendmentNotice,
      items: sortItemsByQuotationSequence(draft.items || [])
    };
  }, [draft, previewVersionNum]);

  if (!isOpen) return null;

  const isPersistedOrder = Boolean(draft && db.getBookingOrderById(draft.id, currentUser));
  const alreadySentCurrentVersion = Boolean(
    draft?.emailHistory?.some(
      e => e.version === (draft.version || 1) && (e.status === 'SENT' || e.status === 'ACCEPTED_RELAY')
    )
  );

  const updateDraftField = <K extends keyof BookingOrder>(key: K, val: BookingOrder[K]) => {
    setDraft(prev => {
      if (!prev) return prev;
      const next: BookingOrder = { ...prev, [key]: val };
      if (key === 'consolidatedNettPrice' && typeof val === 'number') {
        next.consolidatedOriginalNettPrice = roundOrderMoney(val, prev.currency);
        next.consolidatedOriginalCurrency = prev.currency;
      }
      return recalculateBookingOrderCommercials(next);
    });
  };

  // Convert Booking Order currency strictly through Central FX Engine (NEVER re-labels raw amounts)
  const handleOrderCurrencyChange = (nextCurrency: CurrencyCode) => {
    if (!draft) return;
    if (nextCurrency === draft.currency) return;
    const conv = convertBookingOrderCurrencyWithCentralFx(draft, nextCurrency);
    if (!conv.ok || !conv.order) {
      setFeedback({
        type: 'error',
        message: conv.error || `Cannot convert Booking Order to ${nextCurrency}: approved FX rate unavailable.`,
        retryCurrency: nextCurrency
      });
      return;
    }
    setDraft(conv.order);
    const rateEntries = Object.entries(conv.order.fxSnapshot?.appliedRates || {});
    setFeedback({
      type: 'success',
      message:
        rateEntries.length > 0
          ? `Converted Booking Order to ${nextCurrency} via central FX engine (${rateEntries.map(([p, r]) => `${p} @ ${r}`).join(', ')}).`
          : `Restored Booking Order currency to ${nextCurrency}.`
    });
  };

  const updateOrderItem = (serviceItemId: string, patch: Partial<BookingOrderItem>) => {
    setDraft(prev => {
      if (!prev) return prev;
      const nextItems = (prev.items || []).map(it => {
        if (it.serviceItemId !== serviceItemId) return it;
        const merged = { ...it, ...patch };
        if (
          patch.adults !== undefined ||
          patch.children !== undefined ||
          patch.infants !== undefined
        ) {
          merged.totalPax =
            Math.max(0, Number(merged.adults || 0)) +
            Math.max(0, Number(merged.children || 0)) +
            Math.max(0, Number(merged.infants || 0));
        }
        // If Admin explicitly edits line unit price or qty, re-anchor originalNettPrice in active currency
        // so future currency conversions convert cleanly from the edited value without snapping back
        if (patch.individualNettPrice !== undefined || patch.quantity !== undefined) {
          const qty = Math.max(1, Number(merged.quantity || 1));
          const unit = Math.max(0, Number(merged.individualNettPrice || 0));
          merged.originalNettPrice = roundOrderMoney(unit * qty, prev.currency);
          merged.originalCurrency = prev.currency;
          merged.appliedFxRate = 1;
          merged.fxSource = 'MANUAL_ORDER_OVERRIDE';
        }
        return merged;
      });
      return recalculateBookingOrderCommercials({ ...prev, items: nextItems });
    });
  };

  const handleSelectSupplier = (supId: string) => {
    const sup = suppliers.find(s => s.id === supId);
    setDraft(prev => {
      if (!prev) return prev;
      if (!sup) {
        return { ...prev, supplierId: undefined };
      }
      const nextEmail = (sup as any).primaryContact?.email || sup.email || prev.supplierEmail || '';
      setEmailTo(nextEmail);
      return {
        ...prev,
        supplierId: sup.id,
        supplierName: sup.name,
        supplierEmail: nextEmail,
        supplierPhone: (sup as any).primaryContact?.phone || sup.phone || prev.supplierPhone,
        supplierContactPerson: (sup as any).primaryContact?.name || sup.contactPerson || prev.supplierContactPerson
      };
    });
  };

  const ensureSavedBeforeExport = async (): Promise<BookingOrder | null> => {
    if (!draft) return null;
    const savedLocal = db.getBookingOrderById(draft.id, currentUser);
    if (savedLocal && draft.versionHistory && draft.versionHistory.length > 0) {
      return draft;
    }
    const res = await saveBookingOrderViaApiAsync({
      order: { ...draft, status: draft.status === 'DRAFT' ? 'GENERATED' : draft.status },
      user: currentUser,
      editReason: editReason.trim() || 'Generated Supplier Booking Order',
      targetStatus: draft.status === 'DRAFT' ? 'GENERATED' : draft.status
    });
    if (!res.ok || !res.order) {
      setFeedback({ type: 'error', message: res.error || 'Failed to save Booking Order prior to export.' });
      return null;
    }
    setDraft(res.order);
    onSaved(res.order);
    return res.order;
  };

  const handleSaveOrder = async (explicitStatus?: BookingOrderStatus) => {
    if (!draft) return;
    setBusyAction('SAVE');
    setFeedback(null);
    try {
      const res = await saveBookingOrderViaApiAsync({
        order: draft,
        user: currentUser,
        editReason: editReason.trim() || undefined,
        targetStatus: explicitStatus
      });
      if (!res.ok || !res.order) {
        setFeedback({ type: 'error', message: res.error || 'Failed to save Booking Order.' });
        return;
      }
      setDraft(res.order);
      setPreviewVersionNum(res.order.version);
      setEditReason('');
      onSaved(res.order);
      if (res.changed === false) {
        setFeedback({
          type: 'warning',
          message: `No changes detected. Booking Order remains at v${res.order.version}.`
        });
      } else if (res.versionIncremented) {
        setFeedback({
          type: 'success',
          message: `Saved revision v${res.order.version} (${(res.changeSummary || []).join('; ')}).`
        });
      } else {
        setFeedback({
          type: 'success',
          message: `Booking Order ${res.order.orderNumber} (v${res.order.version}) saved.`
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportPdf = async (versionOverride?: number) => {
    if (!draft) return;
    setBusyAction('PDF');
    setFeedback(null);
    try {
      const activeOrder = await ensureSavedBeforeExport();
      if (!activeOrder) return;
      const targetVer = versionOverride ?? previewVersionNum ?? activeOrder.version;
      const { generateBookingOrderPDF } = await import('../../services/bookingDocumentPdfService');
      const pdfRes = generateBookingOrderPDF(activeOrder, booking, companyProfile, targetVer);
      const bytes = pdfRes.toUint8Array();
      triggerBrowserFileDownload(bytes, pdfRes.filename, 'application/pdf');

      const uploadRes = await uploadBookingOrderArtifact({
        bookingId: booking.id,
        orderId: activeOrder.id,
        version: targetVer,
        format: 'PDF',
        filename: pdfRes.filename,
        mimeType: 'application/pdf',
        bytes,
        actorId: currentUser?.id || 'ops',
        actorName: currentUser?.displayName || currentUser?.name || 'Operations'
      });

      const docSync = await recordBookingOrderDocumentViaApiAsync({
        orderId: activeOrder.id,
        artifact: uploadRes.artifact,
        user: currentUser
      });
      if (docSync.order) {
        setDraft(docSync.order);
        onSaved(docSync.order);
      }
      setFeedback({
        type: 'success',
        message: `Downloaded ${pdfRes.filename} (${pdfRes.pageCount} page${pdfRes.pageCount === 1 ? '' : 's'}).`
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportExcel = async (versionOverride?: number) => {
    if (!draft) return;
    setBusyAction('XLSX');
    setFeedback(null);
    try {
      const activeOrder = await ensureSavedBeforeExport();
      if (!activeOrder) return;
      const targetVer = versionOverride ?? previewVersionNum ?? activeOrder.version;
      const { generateBookingOrderExcel } = await import('../../services/bookingOrderExcelService');
      const xlsxRes = generateBookingOrderExcel(activeOrder, booking, targetVer);
      triggerBrowserFileDownload(xlsxRes.uint8Array, xlsxRes.filename, xlsxRes.mimeType);

      const uploadRes = await uploadBookingOrderArtifact({
        bookingId: booking.id,
        orderId: activeOrder.id,
        version: targetVer,
        format: 'XLSX',
        filename: xlsxRes.filename,
        mimeType: xlsxRes.mimeType,
        bytes: xlsxRes.uint8Array,
        actorId: currentUser?.id || 'ops',
        actorName: currentUser?.displayName || currentUser?.name || 'Operations'
      });

      const docSync = await recordBookingOrderDocumentViaApiAsync({
        orderId: activeOrder.id,
        artifact: uploadRes.artifact,
        user: currentUser
      });
      if (docSync.order) {
        setDraft(docSync.order);
        onSaved(docSync.order);
      }
      setFeedback({
        type: 'success',
        message: `Downloaded ${xlsxRes.filename} (${Math.round(xlsxRes.sizeBytes / 1024)} KB).`
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendEmail = async () => {
    if (!draft || !emailModelPreview) return;
    const cleanTo = emailTo.trim();
    if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
      setFeedback({ type: 'error', message: 'Enter a valid supplier recipient email address.' });
      return;
    }
    if (!emailSubject.trim()) {
      setFeedback({ type: 'error', message: 'Email subject cannot be empty.' });
      return;
    }

    setBusyAction('EMAIL');
    setFeedback(null);
    try {
      const activeOrder = await ensureSavedBeforeExport();
      if (!activeOrder) return;

      const attachments: Array<{ filename: string; mimeType: string; contentBase64: string }> = [];
      const attachedFormats: Array<'PDF' | 'XLSX'> = [];

      if (attachPdf) {
        const { generateBookingOrderPDF } = await import('../../services/bookingDocumentPdfService');
        const pdfRes = generateBookingOrderPDF(activeOrder, booking, companyProfile, activeOrder.version);
        attachments.push({
          filename: pdfRes.filename,
          mimeType: 'application/pdf',
          contentBase64: uint8ToBase64Client(pdfRes.toUint8Array())
        });
        attachedFormats.push('PDF');
      }
      if (attachExcel) {
        const { generateBookingOrderExcel } = await import('../../services/bookingOrderExcelService');
        const xlsxRes = generateBookingOrderExcel(activeOrder, booking, activeOrder.version);
        attachments.push({
          filename: xlsxRes.filename,
          mimeType: xlsxRes.mimeType,
          contentBase64: xlsxRes.base64
        });
        attachedFormats.push('XLSX');
      }

      const ccList = emailCc
        .split(',')
        .map(c => c.trim())
        .filter(c => c.includes('@'));

      const dispatchRes = await dispatchBookingOrderEmailViaApiAsync({
        order: activeOrder,
        to: cleanTo,
        cc: ccList,
        subject: emailSubject.trim(),
        htmlBody: emailModelPreview.htmlBody,
        textBody: emailModelPreview.textBody,
        attachments,
        attachedFormats,
        user: currentUser,
        idempotencyKey: `bo-email-${activeOrder.id}-v${activeOrder.version}-${Date.now()}`
      });

      if (dispatchRes.order) {
        setDraft(dispatchRes.order);
        onSaved(dispatchRes.order);
      }

      if (!dispatchRes.ok) {
        setFeedback({
          type: 'error',
          message: `Email delivery failed: ${dispatchRes.error || 'Provider rejected request'}. Booking Order status preserved.`
        });
        return;
      }

      setFeedback({
        type: 'success',
        message: `Booking Order emailed to ${cleanTo}${attachedFormats.length ? ` with ${attachedFormats.join(' + ')} attached` : ''}.`
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmOrder = async () => {
    if (!draft) return;
    setBusyAction('CONFIRM');
    setFeedback(null);
    try {
      const activeOrder = await ensureSavedBeforeExport();
      if (!activeOrder) return;
      const res = await updateBookingOrderStatusViaApiAsync({
        orderId: activeOrder.id,
        status: 'CONFIRMED',
        supplierConfirmationRef: confirmRefInput.trim() || undefined,
        user: currentUser
      });
      if (!res.ok || !res.order) {
        setFeedback({ type: 'error', message: res.error || 'Failed to mark Booking Order confirmed.' });
        return;
      }
      setDraft(res.order);
      setShowConfirmPanel(false);
      onSaved(res.order);
      setFeedback({ type: 'success', message: `Booking Order ${res.order.orderNumber} marked CONFIRMED.` });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelOrder = async () => {
    if (!draft) return;
    setBusyAction('CANCEL');
    setFeedback(null);
    try {
      const activeOrder = await ensureSavedBeforeExport();
      if (!activeOrder) return;
      const res = await updateBookingOrderStatusViaApiAsync({
        orderId: activeOrder.id,
        status: 'CANCELLED',
        reason: cancelReasonInput.trim() || 'Cancelled by Operations Desk',
        user: currentUser
      });
      if (!res.ok || !res.order) {
        setFeedback({ type: 'error', message: res.error || 'Failed to cancel Booking Order.' });
        return;
      }
      setDraft(res.order);
      setShowCancelPanel(false);
      onSaved(res.order);
      setFeedback({ type: 'success', message: `Booking Order ${res.order.orderNumber} cancelled.` });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-6xl w-full shadow-2xl border border-slate-200 max-h-[94vh] flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-6 py-4 bg-slate-900 text-white border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-widest text-[#00C6A6]">
                Supplier Dispatch Order
              </span>
              {draft && (
                <>
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-white/10 text-white">
                    {draft.orderNumber} • v{draft.version || 1}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                    {String(draft.status).replace(/_/g, ' ')}
                  </span>
                  {draft.allocationType !== 'NONE' && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-500/20 text-teal-200 border border-teal-400/30">
                      {draft.allocationType}
                      {draft.supplierAllocationId ? ` • ${draft.supplierAllocationId}` : ''}
                    </span>
                  )}
                </>
              )}
            </div>
            <h3 className="text-base font-black text-white mt-0.5">
              Booking #{booking.bookingReference} — {draft?.supplierName || 'Supplier Booking Order'}
            </h3>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer self-start sm:self-center"
            aria-label="Close Booking Order modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'EDIT' as ModalTab, label: 'Edit & Operational Specs', icon: Edit3 },
              { id: 'PREVIEW' as ModalTab, label: 'Document Preview', icon: Eye },
              { id: 'HISTORY' as ModalTab, label: `Versions & Audit (${draft?.versionHistory?.length || 0})`, icon: History },
              { id: 'EMAIL' as ModalTab, label: 'Email Supplier', icon: Mail }
            ].map(tab => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#008f77] text-white shadow-xs'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
            <ShieldCheck className="w-3.5 h-3.5 text-[#008f77]" />
            <span>Supplier Nett Cost Only • Customer Prices &amp; Margins Excluded</span>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {feedback && (
            <div
              className={`px-4 py-3 rounded-2xl border text-xs font-bold flex items-center justify-between gap-3 ${
                feedback.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : feedback.type === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedback.type === 'error' || feedback.type === 'warning' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                )}
                <span>{feedback.message}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {feedback.retryCurrency && (
                  <button
                    type="button"
                    onClick={() => handleOrderCurrencyChange(feedback.retryCurrency!)}
                    className="px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry FX</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFeedback(null)}
                  className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {(draft?.isOutdated || existingOrder?.isOutdated) && (
            <div className="px-4 py-3 rounded-2xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-black">Previously Issued Order Preserved — Revision Available</div>
                  <p className="text-[11px] text-amber-900 mt-0.5 leading-relaxed">
                    {draft?.outdatedReason ||
                      existingOrder?.outdatedReason ||
                      'Day-Wise Narrative & Overview was updated on this booking after this order was issued.'}
                  </p>
                </div>
              </div>
              {perms.canEdit && draft && (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(prev => {
                      if (!prev) return prev;
                      const syncedItems = (prev.items || []).map(it => {
                        const resolved = resolveAuthoritativeDayNarrative({
                          itineraryDayId: it.itineraryDayId,
                          dayId: it.dayId,
                          dayNumber: it.dayNumber ?? null,
                          date: it.serviceDate,
                          fallbackDestination: it.destination,
                          fallbackHub: it.cityHub,
                          fallbackTheme: it.dayTheme,
                          booking
                        });
                        const nextIt: BookingOrderItem = { ...it };
                        if (resolved.dayNarrativeOverview) {
                          nextIt.dayNarrativeOverview = resolved.dayNarrativeOverview;
                        } else {
                          delete nextIt.dayNarrativeOverview;
                        }
                        if (resolved.dayNarrativeHtml) {
                          nextIt.dayNarrativeOverviewHtml = resolved.dayNarrativeHtml;
                        } else {
                          delete nextIt.dayNarrativeOverviewHtml;
                        }
                        return nextIt;
                      });
                      return {
                        ...prev,
                        items: syncedItems,
                        isOutdated: false,
                        outdatedReason: undefined
                      };
                    });
                    setEditReason(prev => prev || 'Synced updated booking Day-Wise Narrative & Overview into revised Booking Order');
                    setFeedback({
                      type: 'success',
                      message: 'Loaded latest Day-Wise Narrative & Overview into this draft. Save Changes to issue a revised version while keeping previous versions in history.'
                    });
                  }}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Load Updated Day Narratives</span>
                </button>
              )}
            </div>
          )}

          {duplicateWarnings.length > 0 && (
            <div className="px-4 py-3 rounded-2xl border border-amber-300 bg-amber-50 text-amber-900 text-xs space-y-1">
              <div className="font-black flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Order Allocation &amp; Cost Review Notices</span>
              </div>
              {duplicateWarnings.map((w, i) => (
                <p key={i} className="text-[11px] leading-relaxed">• {w}</p>
              ))}
            </div>
          )}

          {draft && activeTab === 'EDIT' && (
            <div className="space-y-5">
              {/* Order-Level Isolation & Commercial Mode */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="lg:col-span-2 bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-[#008f77]" />
                      <span>Supplier Dispatch Recipient</span>
                    </h4>
                    <span className="text-[10px] text-slate-500 font-medium">
                      Edits customize this Order without changing Booking or Quotation records
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-500">Select Master Supplier</label>
                      <select
                        value={draft.supplierId || ''}
                        onChange={e => handleSelectSupplier(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 font-bold text-slate-800 mt-1"
                      >
                        <option value="">-- Custom / Unlinked Supplier --</option>
                        {suppliers.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.city || s.destination || 'Global'})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-500">Supplier Name *</label>
                      <input
                        type="text"
                        value={draft.supplierName}
                        onChange={e => updateDraftField('supplierName', e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 font-bold text-slate-900 mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-500">Supplier Email</label>
                      <input
                        type="email"
                        value={draft.supplierEmail || ''}
                        onChange={e => {
                          updateDraftField('supplierEmail', e.target.value);
                          setEmailTo(e.target.value);
                        }}
                        placeholder="reservations@supplier.com"
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Contact Person</label>
                        <input
                          type="text"
                          value={draft.supplierContactPerson || ''}
                          onChange={e => updateDraftField('supplierContactPerson', e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Phone</label>
                        <input
                          type="text"
                          value={draft.supplierPhone || ''}
                          onChange={e => updateDraftField('supplierPhone', e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Supplier Nett Commercial Box */}
                <div className="bg-slate-900 text-white rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider text-[#00C6A6]">
                      Supplier Nett Cost
                    </span>
                    <select
                      aria-label="Order Currency"
                      value={draft.currency}
                      onChange={e => handleOrderCurrencyChange(e.target.value as CurrencyCode)}
                      className="px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs font-mono font-bold text-white cursor-pointer"
                    >
                      {CURRENCY_OPTIONS.map(c => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>

                  <div className="font-mono text-2xl font-black text-white">
                    {draft.isPendingSupplierCost
                      ? 'Pending Supplier Cost'
                      : formatOrderMoney(draft.totalNettPrice, draft.currency)}
                  </div>

                  {draft.fxSnapshot && Object.keys(draft.fxSnapshot.appliedRates || {}).length > 0 && (
                    <div className="text-[10px] font-mono text-teal-300 bg-slate-800/80 rounded-lg px-2.5 py-1.5 border border-slate-700">
                      Central FX:{' '}
                      {Object.entries(draft.fxSnapshot.appliedRates)
                        .map(([pair, rate]) => `${pair} @ ${rate}`)
                        .join(' • ')}
                    </div>
                  )}

                  {draft.allocationType === 'CONSOLIDATED' && (
                    <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.useConsolidatedPrice)}
                        onChange={e => updateDraftField('useConsolidatedPrice', e.target.checked)}
                        className="rounded text-[#00C6A6]"
                      />
                      <span>Use Consolidated Supplier Nett Total</span>
                    </label>
                  )}

                  {draft.useConsolidatedPrice && (
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-400 block">
                        Consolidated Nett Amount ({draft.currency})
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={draft.consolidatedNettPrice ?? 0}
                        onChange={e => updateDraftField('consolidatedNettPrice', Number(e.target.value) || 0)}
                        className="w-full px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 font-mono text-sm font-bold text-white mt-1"
                      />
                    </div>
                  )}

                  <div className="text-[10px] text-slate-400 pt-1 border-t border-slate-800">
                    {draft.items.length} Service Item(s) • Allocation: {draft.allocationType}
                  </div>
                </div>
              </div>

              {/* Optional Order-Level Operational Summary (Never auto-filled with Journey Narrative) */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Order-Level Operational Summary (Optional)
                  </label>
                  <span className="text-[10px] text-slate-500 font-semibold">
                    Day-wise Narratives are managed per activity below • Never leaks Journey overview
                  </span>
                </div>
                <textarea
                  rows={2}
                  value={draft.quotationNarrativeOverview || ''}
                  onChange={e => updateDraftField('quotationNarrativeOverview', e.target.value)}
                  placeholder="Optional order-level dispatch summary for supplier (individual Day-wise Narratives appear on each activity below)..."
                  className="w-full px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[#008f77]"
                />
              </div>

              {/* Order Line Items (grouped strictly by itinerary day & original quotation sequence) */}
              <div className="space-y-4">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-[#008f77]" />
                  <span>Included Activities &amp; Specifications ({draft.items.length}) • Day-Wise Quotation Sequence</span>
                </h4>

                {groupItemsByItineraryDay(draft.items || [], booking.itineraryDays).map(group => (
                  <div key={group.groupKey} className="space-y-3">
                    <div
                      className={`px-3.5 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                        group.isUnassigned
                          ? 'bg-amber-50 border-amber-200'
                          : 'bg-teal-50/70 border-teal-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded font-black text-[10px] uppercase tracking-wider ${
                            group.isUnassigned ? 'bg-amber-700 text-white' : 'bg-slate-900 text-white'
                          }`}
                        >
                          {group.label}
                        </span>
                        {group.date && <span className="text-xs font-bold text-slate-700">{group.date}</span>}
                        {group.hubName && <span className="text-xs text-slate-600">• {group.hubName}</span>}
                        {group.theme && <span className="text-[11px] font-bold text-teal-800">{group.theme}</span>}
                      </div>
                      <span className="text-[10px] font-bold uppercase text-slate-600">
                        {group.items.length} Service{group.items.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    {group.items.map((it, withinIdx) => (
                      <div key={it.serviceItemId} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] font-bold">
                                {it.dayItemSequence ?? withinIdx + 1}.
                              </span>
                              {it.dayNumber !== undefined && (
                                <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 text-[10px] font-black uppercase border border-teal-200">
                                  Day {it.dayNumber}{it.dayTheme ? ` • ${it.dayTheme}` : ''}
                                </span>
                              )}
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold uppercase border border-slate-200">
                            {it.categoryLabel}
                          </span>
                          {it.ticketTierName && (
                            <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 text-[10px] font-bold border border-indigo-200">
                              Tier: {it.ticketTierName}
                            </span>
                          )}
                          <span className="font-mono text-[10px] text-slate-400">{it.serviceItemId}</span>
                        </div>
                        <div className="text-sm font-black text-slate-900 mt-1">{it.productName}</div>
                      </div>

                      <div className="text-right font-mono">
                        <span className="text-[10px] font-sans uppercase font-bold text-slate-400 block">
                          Line Nett Total
                        </span>
                        <span className={`text-sm font-black ${it.isPendingSupplierCost ? 'text-amber-700' : 'text-[#008f77]'}`}>
                          {it.isPendingSupplierCost
                            ? 'Pending Supplier Cost'
                            : formatOrderMoney(it.totalNettPrice, it.currency)}
                        </span>
                        {!it.isPendingSupplierCost &&
                          it.originalCurrency &&
                          it.originalCurrency !== it.currency &&
                          typeof it.originalNettPrice === 'number' && (
                            <span className="text-[10px] text-slate-400 block">
                              Orig: {formatOrderMoney(it.originalNettPrice, it.originalCurrency)}
                              {it.appliedFxRate ? ` @ ${it.appliedFxRate}` : ''}
                            </span>
                          )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Service Date</label>
                        <input
                          type="date"
                          value={(it.serviceDate || '').slice(0, 10)}
                          onChange={e => updateOrderItem(it.serviceItemId, { serviceDate: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Service Time</label>
                        <input
                          type="text"
                          value={it.serviceTime || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { serviceTime: e.target.value })}
                          placeholder="e.g. 09:00"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Reporting Time</label>
                        <input
                          type="text"
                          value={it.reportingTime || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { reportingTime: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Adults / Child / Inf</label>
                        <div className="grid grid-cols-3 gap-1 mt-1">
                          <input
                            type="number"
                            min={0}
                            aria-label="Adults"
                            value={it.adults}
                            onChange={e => updateOrderItem(it.serviceItemId, { adults: Math.max(0, Number(e.target.value) || 0) })}
                            className="px-1.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-center"
                          />
                          <input
                            type="number"
                            min={0}
                            aria-label="Children"
                            value={it.children}
                            onChange={e => updateOrderItem(it.serviceItemId, { children: Math.max(0, Number(e.target.value) || 0) })}
                            className="px-1.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-center"
                          />
                          <input
                            type="number"
                            min={0}
                            aria-label="Infants"
                            value={it.infants}
                            onChange={e => updateOrderItem(it.serviceItemId, { infants: Math.max(0, Number(e.target.value) || 0) })}
                            className="px-1.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-center"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Individual Nett ({it.currency})</label>
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          value={it.individualNettPrice}
                          onChange={e =>
                            updateOrderItem(it.serviceItemId, {
                              individualNettPrice: Math.max(0, Number(e.target.value) || 0)
                            })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono font-bold mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Quantity</label>
                        <input
                          type="number"
                          min={1}
                          value={it.quantity}
                          onChange={e =>
                            updateOrderItem(it.serviceItemId, {
                              quantity: Math.max(1, Number(e.target.value) || 1)
                            })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono font-bold mt-1"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Meeting Point</label>
                        <input
                          type="text"
                          value={it.meetingPoint || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { meetingPoint: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Pickup Location</label>
                        <input
                          type="text"
                          value={it.pickupLocation || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { pickupLocation: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Drop-off Location</label>
                        <input
                          type="text"
                          value={it.dropoffLocation || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { dropoffLocation: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                    </div>

                    {it.categoryId === 'TRANSFER' && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                        <div>
                          <label className="text-[10px] font-bold uppercase text-slate-500">Vehicle Type</label>
                          <input
                            type="text"
                            value={it.vehicleType || ''}
                            onChange={e => updateOrderItem(it.serviceItemId, { vehicleType: e.target.value })}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-slate-500">Vehicle Count</label>
                          <input
                            type="number"
                            min={1}
                            value={it.vehicleCount ?? ''}
                            onChange={e =>
                              updateOrderItem(it.serviceItemId, {
                                vehicleCount: e.target.value ? Math.max(1, Number(e.target.value)) : undefined
                              })
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-slate-500">Luggage Capacity</label>
                          <input
                            type="text"
                            value={it.luggageCapacity || ''}
                            onChange={e => updateOrderItem(it.serviceItemId, { luggageCapacity: e.target.value })}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                          />
                        </div>
                      </div>
                    )}

                    {/* Individual Day-wise Narrative & Overview (Synchronised from Quotation Itinerary Day) */}
                    <div className="bg-teal-50/50 border border-teal-200 rounded-xl p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[10px] font-black uppercase tracking-wider text-teal-900">
                          {it.dayNumber ? `Day ${it.dayNumber} — Narrative & Overview` : 'Day-wise Narrative & Overview'}
                        </label>
                        <span className="text-[10px] text-teal-700 font-medium">
                          Sourced from itinerary day • Edits stay isolated to this Booking Order
                        </span>
                      </div>
                      <textarea
                        rows={3}
                        value={it.dayNarrativeOverview || ''}
                        onChange={e => updateOrderItem(it.serviceItemId, { dayNarrativeOverview: e.target.value })}
                        placeholder={
                          it.dayNumber
                            ? `No Narrative & Overview entered for Day ${it.dayNumber} in the quotation.`
                            : 'No Day-wise Narrative & Overview linked to this activity.'
                        }
                        className="w-full px-3 py-2 rounded-lg bg-white border border-teal-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[#008f77]"
                      />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Activity Description</label>
                        <textarea
                          rows={2}
                          value={it.productDescription || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { productDescription: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold uppercase text-slate-500">Operational Instructions &amp; Item Notes</label>
                        <textarea
                          rows={2}
                          value={it.operationalInstructions || ''}
                          onChange={e => updateOrderItem(it.serviceItemId, { operationalInstructions: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mt-1"
                        />
                      </div>
                    </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>

              {/* Order Notes & Version Reason */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200 text-xs">
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Special Operational Notes</label>
                  <textarea
                    rows={2}
                    value={draft.specialOperationalNotes || ''}
                    onChange={e => updateDraftField('specialOperationalNotes', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Supplier Terms &amp; Confirmation Instructions</label>
                  <textarea
                    rows={2}
                    value={draft.supplierTermsNotes || ''}
                    onChange={e => updateDraftField('supplierTermsNotes', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                  />
                </div>
                {isPersistedOrder && (
                  <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-500">
                        Revision / Edit Reason (Recorded on Version History)
                      </label>
                      <input
                        type="text"
                        value={editReason}
                        onChange={e => setEditReason(e.target.value)}
                        placeholder="e.g., Adjusted pickup timing & negotiated nett rate"
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold uppercase text-slate-500">
                        Supplier Amendment Notice Banner (Optional)
                      </label>
                      <input
                        type="text"
                        value={draft.amendmentNotice || ''}
                        onChange={e => updateDraftField('amendmentNotice', e.target.value)}
                        placeholder="Highlighted notice on revised PDF/Email"
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Inline Status Transition Actions */}
              {isPersistedOrder && draft.status !== 'CANCELLED' && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                  <div className="flex items-center gap-2 flex-wrap">
                    {perms.canConfirm && draft.status !== 'CONFIRMED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowConfirmPanel(p => !p);
                          setShowCancelPanel(false);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Mark Supplier Confirmed</span>
                      </button>
                    )}
                    {perms.canCancel && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowCancelPanel(p => !p);
                          setShowConfirmPanel(false);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Cancel Booking Order</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {showConfirmPanel && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-end gap-3 text-xs">
                  <div className="flex-1">
                    <label className="text-[10px] font-bold uppercase text-emerald-900">
                      Supplier Confirmation Reference
                    </label>
                    <input
                      type="text"
                      value={confirmRefInput}
                      onChange={e => setConfirmRefInput(e.target.value)}
                      placeholder="e.g., SUP-CONF-88921"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-emerald-300 font-mono mt-1"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowConfirmPanel(false)}
                      className="px-3 py-2 rounded-xl bg-white border border-emerald-200 text-slate-600 font-bold cursor-pointer"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleConfirmOrder}
                      className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                    >
                      Confirm Booking Order
                    </button>
                  </div>
                </div>
              )}

              {showCancelPanel && (
                <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-end gap-3 text-xs">
                  <div className="flex-1">
                    <label className="text-[10px] font-bold uppercase text-rose-900">
                      Cancellation Reason *
                    </label>
                    <input
                      type="text"
                      value={cancelReasonInput}
                      onChange={e => setCancelReasonInput(e.target.value)}
                      placeholder="Reason for cancelling this Supplier Booking Order..."
                      className="w-full px-3 py-2 rounded-xl bg-white border border-rose-300 mt-1"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCancelPanel(false)}
                      className="px-3 py-2 rounded-xl bg-white border border-rose-200 text-slate-600 font-bold cursor-pointer"
                    >
                      Keep Order
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleCancelOrder}
                      className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-bold cursor-pointer"
                    >
                      Confirm Cancel Order
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {draft && activeTab === 'PREVIEW' && inspectedSnapshot && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 px-4 py-3 rounded-2xl border border-slate-200 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-700">Previewing Version:</span>
                  <select
                    value={previewVersionNum ?? draft.version}
                    onChange={e => setPreviewVersionNum(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 font-mono font-bold text-slate-900"
                  >
                    <option value={draft.version}>v{draft.version} (Current)</option>
                    {(draft.versionHistory || [])
                      .filter(v => v.version !== draft.version)
                      .map(v => (
                        <option key={v.version} value={v.version}>
                          v{v.version} — {new Date(v.savedAt).toLocaleString()}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleExportPdf(previewVersionNum)}
                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-600" />
                    <span>Download PDF (v{previewVersionNum ?? draft.version})</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleExportExcel(previewVersionNum)}
                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[#008f77] text-slate-800 font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Download Excel (v{previewVersionNum ?? draft.version})</span>
                  </button>
                </div>
              </div>

              {/* Clean Live HTML Render Matching Email & PDF */}
              <div
                className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-100 p-3"
                dangerouslySetInnerHTML={{
                  __html: buildBookingOrderEmailContent(
                    {
                      ...draft,
                      version: previewVersionNum ?? draft.version,
                      ...inspectedSnapshot
                    },
                    booking,
                    companyProfile
                  ).htmlBody
                }}
              />
            </div>
          )}

          {draft && activeTab === 'HISTORY' && (
            <div className="space-y-5">
              <div className="space-y-2.5">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                  Saved Order Versions ({draft.versionHistory?.length || 0})
                </h4>
                {(!draft.versionHistory || draft.versionHistory.length === 0) ? (
                  <p className="text-xs text-slate-500 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    Draft has not yet been committed to saved version history. Save the Booking Order to lock v1.
                  </p>
                ) : (
                  [...(draft.versionHistory || [])]
                    .sort((a, b) => b.version - a.version)
                    .map(ver => (
                      <div
                        key={ver.version}
                        className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono font-bold text-[11px]">
                              v{ver.version}
                            </span>
                            <span className="font-bold text-slate-900">{ver.savedByName}</span>
                            <span className="text-slate-400">•</span>
                            <span className="text-slate-500">{new Date(ver.savedAt).toLocaleString()}</span>
                            <span className="font-mono font-bold text-[#008f77]">
                              {ver.snapshot.isPendingSupplierCost
                                ? 'Pending Supplier Cost'
                                : formatOrderMoney(ver.snapshot.totalNettPrice, ver.snapshot.currency)}
                            </span>
                          </div>
                          {ver.editReason && (
                            <p className="text-slate-700 font-semibold">Reason: {ver.editReason}</p>
                          )}
                          <p className="text-[11px] text-slate-500">
                            {(ver.changeSummary || []).join(' • ')}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewVersionNum(ver.version);
                              setActiveTab('PREVIEW');
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Preview</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportPdf(ver.version)}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportExcel(ver.version)}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#008f77] text-slate-700 font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Excel</span>
                          </button>
                        </div>
                      </div>
                    ))
                )}
              </div>

              {draft.emailHistory && draft.emailHistory.length > 0 && (
                <div className="space-y-2.5">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Email Dispatch History ({draft.emailHistory.length})
                  </h4>
                  {draft.emailHistory.map(em => (
                    <div
                      key={em.id}
                      className="p-3.5 rounded-2xl bg-white border border-slate-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                              em.status === 'FAILED'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            }`}
                          >
                            {em.status}
                          </span>
                          <span className="font-mono font-bold text-slate-600">v{em.version}</span>
                          <span className="font-bold text-slate-900">To: {em.recipientEmail}</span>
                          {em.attachedFormats?.length > 0 && (
                            <span className="text-[11px] text-slate-500">
                              [{em.attachedFormats.join(' + ')}]
                            </span>
                          )}
                        </div>
                        <p className="text-slate-600">{em.subject}</p>
                        {em.error && <p className="text-rose-600 font-semibold">{em.error}</p>}
                      </div>
                      <div className="text-[11px] text-slate-400 text-right shrink-0">
                        <div>{em.sentByName}</div>
                        <div>{new Date(em.sentAt).toLocaleString()}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {draft.documents && draft.documents.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Generated Files Log ({draft.documents.length})
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {draft.documents.map(doc => (
                      <div key={doc.id} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">{doc.filename}</div>
                          <div className="text-[10px] text-slate-500">
                            {doc.format} • v{doc.version} • {Math.round((doc.sizeBytes || 0) / 1024)} KB • {doc.storageBackend}
                          </div>
                        </div>
                        {doc.downloadUrl && (
                          <a
                            href={doc.downloadUrl}
                            download={doc.filename}
                            className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[#008f77] font-bold text-[11px] shrink-0"
                          >
                            Open
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {draft && activeTab === 'EMAIL' && (
            <div className="space-y-4">
              {alreadySentCurrentVersion && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    <strong>Duplicate Send Notice:</strong> Booking Order <strong>{draft.orderNumber} (v{draft.version})</strong> has already been dispatched by email. Confirm if you intend to resend to the supplier.
                  </span>
                </div>
              )}

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">Supplier Recipient Email (To) *</label>
                    <input
                      type="email"
                      value={emailTo}
                      onChange={e => setEmailTo(e.target.value)}
                      placeholder="supplier.reservations@partner.com"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 font-bold text-slate-900 mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500">CC (Comma-separated internal/partner emails)</label>
                    <input
                      type="text"
                      value={emailCc}
                      onChange={e => setEmailCc(e.target.value)}
                      placeholder="ops@theunbound.in"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Email Subject *</label>
                  <input
                    type="text"
                    value={emailSubject}
                    onChange={e => setEmailSubject(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 font-bold text-slate-900 mt-1"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500">Cover Message Above Booking Order Table (Optional)</label>
                  <textarea
                    rows={2}
                    value={emailCoverNote}
                    onChange={e => setEmailCoverNote(e.target.value)}
                    placeholder="Dear Reservations Team, please confirm services and reply with supplier confirmation reference..."
                    className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 mt-1"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachPdf}
                        onChange={e => setAttachPdf(e.target.checked)}
                        className="rounded text-[#008f77]"
                      />
                      <span>Attach PDF ({`Booking_Order_${draft.bookingReference}_v${draft.version}.pdf`})</span>
                    </label>
                    <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachExcel}
                        onChange={e => setAttachExcel(e.target.checked)}
                        className="rounded text-[#008f77]"
                      />
                      <span>Attach Excel (.xlsx)</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={busyAction !== null || !perms.canSendEmail}
                    onClick={handleSendEmail}
                    className="px-5 py-2.5 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-black flex items-center gap-2 cursor-pointer shadow-xs"
                  >
                    {busyAction === 'EMAIL' ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>
                      {busyAction === 'EMAIL'
                        ? 'Dispatching...'
                        : draft.emailHistory?.[0]?.status === 'FAILED'
                        ? 'Retry Supplier Email'
                        : 'Send Booking Order Email'}
                    </span>
                  </button>
                </div>
              </div>

              {emailModelPreview && (
                <div className="space-y-1.5">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    Structured Email Body Preview (Excel-Style Table • Supplier Nett Cost Only)
                  </span>
                  <div
                    className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-100 p-3 max-h-[380px] overflow-y-auto"
                    dangerouslySetInnerHTML={{ __html: emailModelPreview.htmlBody }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer Bar */}
        {draft && (
          <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
            <div className="text-xs text-slate-500">
              <strong className="text-slate-800">{draft.orderNumber}</strong> • Version{' '}
              <strong className="font-mono text-slate-900">v{draft.version}</strong> • Nett Total:{' '}
              <strong className="font-mono text-[#008f77]">
                {draft.isPendingSupplierCost
                  ? 'Pending Supplier Cost'
                  : formatOrderMoney(draft.totalNettPrice, draft.currency)}
              </strong>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleExportPdf()}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:border-[#008f77] text-slate-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-rose-600" />
                <span>Download PDF</span>
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleExportExcel()}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:border-[#008f77] text-slate-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span>Download Excel (.xlsx)</span>
              </button>

              {perms.canSendEmail && (
                <button
                  type="button"
                  onClick={() => setActiveTab('EMAIL')}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Email Supplier</span>
                </button>
              )}

              {(perms.canCreate || perms.canEdit) && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleSaveOrder()}
                  className="px-4 py-2 rounded-xl bg-[#008f77] hover:bg-[#00705d] disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === 'SAVE'
                      ? 'Saving...'
                      : isPersistedOrder
                      ? 'Save Revision'
                      : 'Save Booking Order (v1)'}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
