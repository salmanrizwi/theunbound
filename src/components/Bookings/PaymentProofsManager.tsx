import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Booking,
  BookingPaymentProof,
  BookingPaymentProofDocument,
  CurrencyCode,
  User
} from '../../types';
import { AppDatabase } from '../../services/db';
import { formatCurrency } from '../../services/pricingEngine';
import {
  attachAdditionalPaymentProof,
  fetchAuthorizedPaymentProofBlob,
  loadBookingPaymentProofDocuments,
  MAX_PAYMENT_PROOF_SIZE_BYTES,
  PAYMENT_PROOF_STORAGE_RULES_CONSOLE_URL,
  PaymentProofErrorCategory,
  PaymentProofUploadProgress,
  RecoverablePaymentProofDraft,
  replacePaymentProofDocument,
  resolvePaymentProofPermissions,
  retryRecoverablePaymentProofDraft,
  safelyCleanupOrphanedPaymentProofStorage,
  uploadNewPaymentWithProof,
  validatePaymentProofFile,
  verifyBookingPaymentWithProofAudit
} from '../../services/paymentProofService';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  FileImage,
  FileText,
  History,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle
} from 'lucide-react';

interface PaymentProofsManagerProps {
  booking: Booking;
  currentUser: User | null;
  onRefresh: () => void;
}

const ACCEPTED_FILE_INPUT =
  '.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif';

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function verificationBadgeClasses(status?: string): string {
  switch (status) {
    case 'VERIFIED':
      return 'bg-emerald-50 text-emerald-900 border-emerald-300';
    case 'UNDER_REVIEW':
      return 'bg-sky-50 text-sky-900 border-sky-300';
    case 'REJECTED':
      return 'bg-rose-50 text-rose-900 border-rose-300';
    case 'REPLACEMENT_REQUIRED':
      return 'bg-orange-50 text-orange-900 border-orange-300';
    case 'SUPERSEDED':
      return 'bg-slate-100 text-slate-600 border-slate-300';
    default:
      return 'bg-amber-50 text-amber-900 border-amber-300';
  }
}

function verificationLabel(status?: string): string {
  switch (status) {
    case 'VERIFIED':
      return 'Verified';
    case 'UNDER_REVIEW':
      return 'Under Review';
    case 'REJECTED':
      return 'Rejected';
    case 'REPLACEMENT_REQUIRED':
      return 'Replacement Required';
    case 'SUPERSEDED':
      return 'Superseded';
    default:
      return 'Pending Verification';
  }
}

export const PaymentProofsManager: React.FC<PaymentProofsManagerProps> = ({
  booking,
  currentUser,
  onRefresh
}) => {
  const db = AppDatabase.getInstance();
  const paymentSummary = db.calculateBookingPaymentSummary(booking);
  const payments = booking.paymentProofs || [];
  const scheduleInstallments = booking.paymentSchedule?.installments || [];
  const permissions = useMemo(
    () => resolvePaymentProofPermissions(currentUser, booking),
    [currentUser, booking]
  );

  // Persisted Firestore metadata documents for this booking (`bookings/{bookingId}/payment_proofs`)
  const [proofDocs, setProofDocs] = useState<BookingPaymentProofDocument[]>(() =>
    db.getPaymentProofDocumentsLocal(booking.id, undefined, { includeSuperseded: true })
  );
  const [isLoadingProofs, setIsLoadingProofs] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
    errorCategory?: PaymentProofErrorCategory;
  } | null>(null);

  // Recoverable partial-failure draft (Storage uploaded, Firestore/Booking sync failed)
  const [recoverableDraft, setRecoverableDraft] = useState<RecoverablePaymentProofDraft | null>(null);
  const [isRetryingDraft, setIsRetryingDraft] = useState(false);
  const [isCleaningOrphan, setIsCleaningOrphan] = useState(false);

  // Collapsible history per paymentId
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});

  // Add New Payment + Proof Modal State
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [selectedTrancheId, setSelectedTrancheId] = useState<string>('');
  const [amount, setAmount] = useState<string>(
    paymentSummary.pendingAmount > 0 ? paymentSummary.pendingAmount.toString() : ''
  );
  const [currency, setCurrency] = useState<CurrencyCode>((booking.currency as CurrencyCode) || 'USD');
  const [trancheLabel, setTrancheLabel] = useState(`Tranche ${payments.length + 1}`);
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [paymentMethod, setPaymentMethod] = useState<
    'WIRE_TRANSFER' | 'CREDIT_CARD' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER'
  >('WIRE_TRANSFER');
  const [transactionRef, setTransactionRef] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFileMeta, setSelectedFileMeta] = useState<{
    name: string;
    size: number;
    ext: string;
    mimeType: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorCategory, setFormErrorCategory] = useState<PaymentProofErrorCategory | undefined>(undefined);
  const [uploadProgress, setUploadProgress] = useState<PaymentProofUploadProgress | null>(null);
  const [isSubmittingUpload, setIsSubmittingUpload] = useState(false);

  // Attach Additional Proof or Replace Existing Proof Modal State
  const [proofActionModal, setProofActionModal] = useState<{
    mode: 'ATTACH_ADDITIONAL' | 'REPLACE_PROOF';
    payment: BookingPaymentProof;
    previousProof?: BookingPaymentProofDocument | null;
  } | null>(null);
  const [actionFile, setActionFile] = useState<File | null>(null);
  const [actionFileMeta, setActionFileMeta] = useState<{
    name: string;
    size: number;
    ext: string;
    mimeType: string;
  } | null>(null);
  const [replaceReason, setReplaceReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionErrorCategory, setActionErrorCategory] = useState<PaymentProofErrorCategory | undefined>(undefined);
  const [actionProgress, setActionProgress] = useState<PaymentProofUploadProgress | null>(null);
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);

  // Verification Action Modal
  const [verifyingProof, setVerifyingProof] = useState<{
    payment: BookingPaymentProof;
    action: 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED' | 'REPLACEMENT_REQUIRED';
  } | null>(null);
  const [verificationNotes, setVerificationNotes] = useState('');
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [isSubmittingVerification, setIsSubmittingVerification] = useState(false);

  // Authorized Preview Modal (creates & cleans up transient ObjectURL strictly for modal lifetime)
  const [previewState, setPreviewState] = useState<{
    title: string;
    fileName: string;
    mimeType: string;
    objectUrl: string | null;
    loading: boolean;
    error: string | null;
    imageFailed: boolean;
    fileSize?: number;
    uploadedAt?: string;
    uploadedByName?: string;
    version?: number;
  } | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);

  const revokePreviewUrl = useCallback(() => {
    if (previewObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(previewObjectUrlRef.current);
      } catch {
        // Ignore revoke error
      }
      previewObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokePreviewUrl();
    };
  }, [revokePreviewUrl]);

  // Hydrate persisted proof metadata from Firestore on mount & booking change
  const hydrateProofDocuments = useCallback(async () => {
    if (!booking?.id) return;
    setIsLoadingProofs(true);
    setLoadError(null);
    try {
      const docs = await loadBookingPaymentProofDocuments(booking.id);
      setProofDocs(docs);
    } catch (err: any) {
      console.warn('[PaymentProofsManager] Failed to load Firestore proof metadata:', err);
      setLoadError(
        err?.message || 'Unable to load payment proof documents from Firestore. Showing cached records if available.'
      );
      setProofDocs(db.getPaymentProofDocumentsLocal(booking.id, undefined, { includeSuperseded: true }));
    } finally {
      setIsLoadingProofs(false);
    }
  }, [booking?.id, db]);

  useEffect(() => {
    hydrateProofDocuments();
  }, [hydrateProofDocuments]);

  // Group Firestore proof metadata documents by paymentId
  const proofsByPaymentId = useMemo(() => {
    const map = new Map<string, { current: BookingPaymentProofDocument[]; history: BookingPaymentProofDocument[] }>();
    for (const docItem of proofDocs) {
      if (docItem.bookingId !== booking.id) continue;
      const pid = docItem.paymentId;
      if (!map.has(pid)) {
        map.set(pid, { current: [], history: [] });
      }
      const bucket = map.get(pid)!;
      if (docItem.isCurrent && docItem.verificationStatus !== 'SUPERSEDED') {
        bucket.current.push(docItem);
      } else {
        bucket.history.push(docItem);
      }
    }
    return map;
  }, [proofDocs, booking.id]);

  // Helper to resolve tranche display label from schedule
  const resolveTrancheDisplay = useCallback(
    (payment: BookingPaymentProof) => {
      if (payment.trancheId && scheduleInstallments.length > 0) {
        const matched = scheduleInstallments.find(inst => inst.id === payment.trancheId);
        if (matched) {
          return `${matched.title} (Due ${matched.dueDate})`;
        }
      }
      return payment.trancheTitle || payment.trancheLabel;
    },
    [scheduleInstallments]
  );

  // Open Add New Payment + Proof Modal
  const openAddTrancheModal = () => {
    const nextTrancheNum = payments.length + 1;
    const nextUnpaidInstallment = scheduleInstallments.find(inst => inst.status !== 'PAID' && inst.remainingAmount > 0);
    if (nextUnpaidInstallment) {
      setSelectedTrancheId(nextUnpaidInstallment.id);
      setTrancheLabel(nextUnpaidInstallment.title);
      setAmount(String(nextUnpaidInstallment.remainingAmount));
    } else {
      setSelectedTrancheId('');
      setTrancheLabel(
        nextTrancheNum === 1 ? 'Tranche 1 (Advance Deposit)' : `Tranche ${nextTrancheNum} (Balance Settlement)`
      );
      setAmount(paymentSummary.pendingAmount > 0 ? String(paymentSummary.pendingAmount) : '');
    }
    setCurrency((booking.currency as CurrencyCode) || 'USD');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaymentMethod('WIRE_TRANSFER');
    setTransactionRef('');
    setNotes('');
    setSelectedFile(null);
    setSelectedFileMeta(null);
    setFormError(null);
    setFormErrorCategory(undefined);
    setUploadProgress(null);
    setIsAddModalOpen(true);
  };

  const handleTrancheSelectionChange = (trancheId: string) => {
    setSelectedTrancheId(trancheId);
    if (!trancheId) return;
    const inst = scheduleInstallments.find(i => i.id === trancheId);
    if (inst) {
      setTrancheLabel(inst.title);
      if (inst.remainingAmount > 0) {
        setAmount(String(inst.remainingAmount));
      } else if (inst.amount > 0) {
        setAmount(String(inst.amount));
      }
    }
  };

  // Validate selected file immediately (real magic-byte + MIME + size check)
  const handleSelectNewPaymentFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFormError(null);
    setFormErrorCategory(undefined);
    setUploadProgress(null);

    const validation = await validatePaymentProofFile({
      file,
      originalFileName: file.name,
      mimeType: file.type
    });

    if (!validation.valid || !validation.extension || !validation.mimeType) {
      setSelectedFile(null);
      setSelectedFileMeta(null);
      setFormError(validation.error || 'Selected file is invalid.');
      setFormErrorCategory(validation.errorCategory || 'VALIDATION_FAILED');
      return;
    }

    setSelectedFile(file);
    setSelectedFileMeta({
      name: file.name,
      size: file.size,
      ext: validation.extension.toUpperCase(),
      mimeType: validation.mimeType
    });
  };

  // Submit New Payment + Proof (Real Firebase Storage -> Firestore Metadata -> Booking Sync)
  const handleSaveTranche = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingUpload) return;

    setFormError(null);
    setFormErrorCategory(undefined);

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setFormError('Please enter a valid payment amount greater than 0.');
      return;
    }
    if (!transactionRef.trim()) {
      setFormError('Please provide a Transaction Reference Number / UTR / Bank Wire Advice ID.');
      return;
    }
    if (!selectedFile) {
      setFormError('Please select a payment proof / bank remittance slip file (PDF, JPG, PNG, WebP, or HEIC) before submitting.');
      return;
    }

    const matchedInstallment = selectedTrancheId
      ? scheduleInstallments.find(i => i.id === selectedTrancheId)
      : undefined;

    setIsSubmittingUpload(true);
    setUploadProgress({
      percent: 5,
      stage: 'VALIDATING',
      message: 'Starting validation and upload...'
    });

    try {
      const result = await uploadNewPaymentWithProof({
        booking,
        user: currentUser,
        amount: numAmount,
        currency,
        trancheLabel: trancheLabel.trim() || `Tranche ${payments.length + 1}`,
        paymentScheduleId: booking.paymentSchedule?.scheduleId,
        trancheId: matchedInstallment?.id,
        trancheTitle: matchedInstallment?.title,
        paymentDate,
        paymentMethod,
        transactionRef: transactionRef.trim(),
        notes: notes.trim() || undefined,
        file: selectedFile,
        originalFileName: selectedFile.name,
        mimeType: selectedFile.type,
        onProgress: p => setUploadProgress(p)
      });

      if (!result.success) {
        setFormError(result.error || 'Payment proof upload failed.');
        setFormErrorCategory(result.errorCategory);
        if (result.recoverableDraft) {
          setRecoverableDraft(result.recoverableDraft);
        }
        return;
      }

      setRecoverableDraft(null);
      setIsAddModalOpen(false);
      setSelectedFile(null);
      setSelectedFileMeta(null);
      setUploadProgress(null);
      setStatusBanner({
        type: 'success',
        message: result.idempotentReplay
          ? 'Payment proof was already uploaded and persisted for this reference.'
          : `Payment proof "${result.proof?.originalFileName}" uploaded to Firebase Storage and persisted (Pending Verification).`
      });
      await hydrateProofDocuments();
      onRefresh();
    } catch (err: any) {
      setFormError(err?.message || 'Unexpected error during payment proof upload.');
      setFormErrorCategory('STORAGE_UPLOAD_FAILED');
    } finally {
      setIsSubmittingUpload(false);
    }
  };

  // Open Attach Additional Proof or Replace Proof Modal
  const openProofActionModal = (
    mode: 'ATTACH_ADDITIONAL' | 'REPLACE_PROOF',
    payment: BookingPaymentProof,
    previousProof?: BookingPaymentProofDocument | null
  ) => {
    setProofActionModal({ mode, payment, previousProof });
    setActionFile(null);
    setActionFileMeta(null);
    setReplaceReason('');
    setActionError(null);
    setActionErrorCategory(undefined);
    setActionProgress(null);
  };

  const handleSelectActionFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setActionError(null);
    setActionErrorCategory(undefined);
    setActionProgress(null);

    const validation = await validatePaymentProofFile({
      file,
      originalFileName: file.name,
      mimeType: file.type
    });

    if (!validation.valid || !validation.extension || !validation.mimeType) {
      setActionFile(null);
      setActionFileMeta(null);
      setActionError(validation.error || 'Selected file is invalid.');
      setActionErrorCategory(validation.errorCategory || 'VALIDATION_FAILED');
      return;
    }

    setActionFile(file);
    setActionFileMeta({
      name: file.name,
      size: file.size,
      ext: validation.extension.toUpperCase(),
      mimeType: validation.mimeType
    });
  };

  const handleSubmitProofAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!proofActionModal || isSubmittingAction) return;

    setActionError(null);
    setActionErrorCategory(undefined);

    if (!actionFile) {
      setActionError('Please choose a valid payment proof file to upload.');
      return;
    }

    setIsSubmittingAction(true);
    try {
      const result =
        proofActionModal.mode === 'ATTACH_ADDITIONAL'
          ? await attachAdditionalPaymentProof({
              booking,
              payment: proofActionModal.payment,
              user: currentUser,
              file: actionFile,
              originalFileName: actionFile.name,
              mimeType: actionFile.type,
              onProgress: p => setActionProgress(p)
            })
          : await replacePaymentProofDocument({
              booking,
              payment: proofActionModal.payment,
              previousProof: proofActionModal.previousProof,
              user: currentUser,
              file: actionFile,
              originalFileName: actionFile.name,
              mimeType: actionFile.type,
              replaceReason: replaceReason.trim() || undefined,
              onProgress: p => setActionProgress(p)
            });

      if (!result.success) {
        setActionError(result.error || 'Failed to upload payment proof.');
        setActionErrorCategory(result.errorCategory);
        if (result.recoverableDraft) {
          setRecoverableDraft(result.recoverableDraft);
        }
        return;
      }

      setRecoverableDraft(null);
      setProofActionModal(null);
      setActionFile(null);
      setActionFileMeta(null);
      setActionProgress(null);
      setStatusBanner({
        type: 'success',
        message:
          proofActionModal.mode === 'ATTACH_ADDITIONAL'
            ? `Attached additional proof "${result.proof?.originalFileName}" to ${proofActionModal.payment.trancheLabel}.`
            : `Uploaded replacement proof v${result.proof?.documentVersion} ("${result.proof?.originalFileName}"). Previous version preserved in history.`
      });
      await hydrateProofDocuments();
      onRefresh();
    } catch (err: any) {
      setActionError(err?.message || 'Unexpected error uploading proof.');
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Retry a Recoverable Draft (Storage uploaded, Firestore/Booking sync failed)
  const handleRetryRecoverableDraft = async () => {
    if (!recoverableDraft || isRetryingDraft) return;
    setIsRetryingDraft(true);
    setStatusBanner(null);
    try {
      const res = await retryRecoverablePaymentProofDraft(recoverableDraft, currentUser);
      if (!res.success) {
        if (res.recoverableDraft) setRecoverableDraft(res.recoverableDraft);
        setStatusBanner({
          type: 'error',
          message: res.error || 'Retry failed. The Storage file is preserved; please try again.',
          errorCategory: res.errorCategory
        });
        return;
      }
      setRecoverableDraft(null);
      setIsAddModalOpen(false);
      setProofActionModal(null);
      setStatusBanner({
        type: 'success',
        message: `Recovered and persisted "${res.proof?.originalFileName}" without re-uploading.`
      });
      await hydrateProofDocuments();
      onRefresh();
    } finally {
      setIsRetryingDraft(false);
    }
  };

  const handleDiscardRecoverableDraft = async () => {
    if (!recoverableDraft || isCleaningOrphan) return;
    setIsCleaningOrphan(true);
    try {
      const cleanup = await safelyCleanupOrphanedPaymentProofStorage({
        booking,
        storagePath: recoverableDraft.proofDocument.storagePath,
        user: currentUser
      });
      setRecoverableDraft(null);
      setStatusBanner({
        type: 'info',
        message: `Draft dismissed. ${cleanup.reason}`
      });
    } finally {
      setIsCleaningOrphan(false);
    }
  };

  // Confirm Financial Verification
  const handleConfirmVerification = async () => {
    if (!verifyingProof || isSubmittingVerification) return;
    setVerificationError(null);

    const trimmed = verificationNotes.trim();
    if (
      (verifyingProof.action === 'REJECTED' || verifyingProof.action === 'REPLACEMENT_REQUIRED') &&
      trimmed.length < 3
    ) {
      setVerificationError(
        `Please enter a clear reason (minimum 3 characters) when marking a payment ${verifyingProof.action
          .replace(/_/g, ' ')
          .toLowerCase()}.`
      );
      return;
    }

    setIsSubmittingVerification(true);
    try {
      const paymentId = verifyingProof.payment.paymentId || verifyingProof.payment.id;
      const currentProofsForPayment = proofsByPaymentId.get(paymentId)?.current || [];
      const res = await verifyBookingPaymentWithProofAudit({
        booking,
        payment: verifyingProof.payment,
        activeProofs: currentProofsForPayment,
        status: verifyingProof.action,
        notes: trimmed,
        user: currentUser
      });

      if (!res.success) {
        setVerificationError(res.error || 'Unable to save payment verification decision.');
        return;
      }

      setVerifyingProof(null);
      setVerificationNotes('');
      setStatusBanner({
        type: 'success',
        message: `Payment "${verifyingProof.payment.trancheLabel}" marked as ${verificationLabel(
          verifyingProof.action
        )}.`
      });
      await hydrateProofDocuments();
      onRefresh();
    } catch (err: any) {
      setVerificationError(err?.message || 'Unexpected error saving verification status.');
    } finally {
      setIsSubmittingVerification(false);
    }
  };

  // Authorized Preview (fetches binary from Firebase Storage via authenticated SDK)
  const openAuthorizedPreview = async (params: {
    title: string;
    fileName: string;
    mimeType?: string;
    storagePath?: string;
    downloadUrl?: string;
    fileSize?: number;
    uploadedAt?: string;
    uploadedByName?: string;
    version?: number;
  }) => {
    revokePreviewUrl();
    setPreviewState({
      title: params.title,
      fileName: params.fileName,
      mimeType: params.mimeType || 'application/octet-stream',
      objectUrl: null,
      loading: true,
      error: null,
      imageFailed: false,
      fileSize: params.fileSize,
      uploadedAt: params.uploadedAt,
      uploadedByName: params.uploadedByName,
      version: params.version
    });

    try {
      const { blob, mimeType } = await fetchAuthorizedPaymentProofBlob({
        booking,
        user: currentUser,
        storagePath: params.storagePath,
        downloadUrl: params.downloadUrl
      });
      const url = URL.createObjectURL(blob);
      previewObjectUrlRef.current = url;
      setPreviewState(prev =>
        prev
          ? {
              ...prev,
              mimeType: params.mimeType || mimeType || blob.type || 'application/octet-stream',
              objectUrl: url,
              loading: false,
              error: null
            }
          : null
      );
    } catch (err: any) {
      setPreviewState(prev =>
        prev
          ? {
              ...prev,
              loading: false,
              error: err?.message || 'Unable to load payment proof from Firebase Storage.'
            }
          : null
      );
    }
  };

  const closePreviewModal = () => {
    revokePreviewUrl();
    setPreviewState(null);
  };

  // Direct Authorized Download
  const handleDownloadProof = async (params: {
    fileName: string;
    storagePath?: string;
    downloadUrl?: string;
  }) => {
    try {
      const { blob } = await fetchAuthorizedPaymentProofBlob({
        booking,
        user: currentUser,
        storagePath: params.storagePath,
        downloadUrl: params.downloadUrl
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = params.fileName || 'payment_proof';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err: any) {
      setStatusBanner({
        type: 'error',
        message: err?.message || 'Failed to download payment proof.'
      });
    }
  };

  const toggleHistory = (paymentId: string) => {
    setExpandedHistoryIds(prev => ({ ...prev, [paymentId]: !prev[paymentId] }));
  };

  return (
    <div
      id="booking-payment-proofs-section"
      className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs mb-6"
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 mb-6">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
              <CreditCard className="w-5 h-5 text-[#008f77]" />
            </div>
            <h3 className="text-lg font-black text-slate-900">
              Payment Management & Multi-Tranche Verification
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                paymentSummary.paymentStatus === 'PAID'
                  ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                  : paymentSummary.paymentStatus === 'PARTIALLY_PAID'
                  ? 'bg-amber-50 text-amber-900 border-amber-300'
                  : 'bg-rose-50 text-rose-900 border-rose-300'
              }`}
            >
              {paymentSummary.isOverpaid
                ? 'PAID • CREDIT BALANCE'
                : paymentSummary.paymentStatus
                ? paymentSummary.paymentStatus.replace(/_/g, ' ')
                : 'PENDING PAYMENT'}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Secure Firebase Storage remittance proofs (PDF, JPG, PNG, WebP, HEIC up to{' '}
            {Math.round(MAX_PAYMENT_PROOF_SIZE_BYTES / (1024 * 1024))} MB), multi-tranche binding,
            versioned replacements, and financial verification audit trail.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => hydrateProofDocuments()}
            disabled={isLoadingProofs}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
            title="Reload persisted payment proofs from Firestore"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingProofs ? 'animate-spin' : ''}`} />
            <span>Sync Proofs</span>
          </button>

          {permissions.canUpload && (
            <button
              id="btn-add-payment-tranche"
              type="button"
              onClick={openAddTrancheModal}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 rounded-xl text-xs font-bold shadow-md shadow-[#00C6A6]/20 transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Payment Tranche / Proof</span>
            </button>
          )}
        </div>
      </div>

      {/* Status / Error Feedback Banner */}
      {statusBanner && (
        <div
          className={`p-3.5 mb-5 rounded-2xl border text-xs flex items-start justify-between gap-3 ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : statusBanner.type === 'info'
              ? 'bg-sky-50 border-sky-200 text-sky-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {statusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            )}
            <div>
              <p className="font-semibold">{statusBanner.message}</p>
              {statusBanner.errorCategory === 'PERMISSION_DENIED' && (
                <a
                  href={PAYMENT_PROOF_STORAGE_RULES_CONSOLE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 mt-1.5 font-bold underline text-rose-800"
                >
                  <span>Open Firebase Storage Rules Console</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Load Warning */}
      {loadError && (
        <div className="p-3 mb-5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => hydrateProofDocuments()}
            className="px-2.5 py-1 rounded-lg bg-amber-200/70 hover:bg-amber-200 font-bold text-amber-950 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Recoverable Partial-Failure Banner (File safely in Storage, Firestore/Booking sync pending retry) */}
      {recoverableDraft && (
        <div className="p-4 mb-5 rounded-2xl bg-amber-50 border-2 border-amber-300 text-xs text-amber-950 space-y-2.5">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div className="flex-1">
              <p className="font-black text-amber-950">
                File Uploaded to Firebase Storage — Persistence Pending Retry
              </p>
              <p className="text-amber-900 mt-0.5">
                <strong>{recoverableDraft.proofDocument.originalFileName}</strong> (
                {formatFileSize(recoverableDraft.proofDocument.fileSize)}) is safely stored, but{' '}
                {recoverableDraft.failureStage === 'METADATA_SAVE'
                  ? 'saving Firestore proof metadata'
                  : 'attaching the proof to the booking payment record'}{' '}
                failed: {recoverableDraft.failureReason}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            <button
              type="button"
              disabled={isRetryingDraft}
              onClick={handleRetryRecoverableDraft}
              className="px-3.5 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {isRetryingDraft ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              <span>
                {recoverableDraft.failureStage === 'METADATA_SAVE'
                  ? 'Retry Save Metadata (No Re-Upload)'
                  : 'Retry Attachment to Booking'}
              </span>
            </button>
            <button
              type="button"
              disabled={isCleaningOrphan}
              onClick={handleDiscardRecoverableDraft}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Discard Draft</span>
            </button>
          </div>
        </div>
      )}

      {/* Financial Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-6">
        <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50">
          <span className="text-[11px] font-bold text-slate-500 uppercase block tracking-wider">
            {paymentSummary.discountAmount > 0 ? 'Revised Booking Value' : 'Total Booking Value'}
          </span>
          <span className="text-lg font-black font-mono text-slate-900 mt-1 block">
            {formatCurrency(paymentSummary.totalAmount, booking.currency)}
          </span>
          {paymentSummary.discountAmount > 0 && (
            <span className="text-[10px] font-mono text-emerald-700 mt-0.5 block">
              Orig {formatCurrency(paymentSummary.originalAmount, booking.currency)} − Disc{' '}
              {formatCurrency(paymentSummary.discountAmount, booking.currency)} (Snap v
              {paymentSummary.latestSnapshotVersion})
            </span>
          )}
        </div>
        <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/50">
          <span className="text-[11px] font-bold text-emerald-800 uppercase block tracking-wider">
            Verified Paid
          </span>
          <span className="text-lg font-black font-mono text-emerald-900 mt-1 block">
            {formatCurrency(paymentSummary.verifiedPaidAmount, booking.currency)}
          </span>
        </div>
        <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50/50">
          <span className="text-[11px] font-bold text-amber-800 uppercase block tracking-wider">
            Pending Verification
          </span>
          <span className="text-lg font-black font-mono text-amber-900 mt-1 block">
            {formatCurrency(
              Math.max(0, paymentSummary.paidAmount - paymentSummary.verifiedPaidAmount),
              booking.currency
            )}
          </span>
        </div>
        {paymentSummary.isOverpaid ? (
          <div className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/60">
            <span className="text-[11px] font-bold text-indigo-800 uppercase block tracking-wider">
              Credit / Overpayment
            </span>
            <span className="text-lg font-black font-mono text-indigo-900 mt-1 block">
              {formatCurrency(paymentSummary.creditBalance, booking.currency)}
            </span>
            <span className="text-[10px] text-indigo-700 mt-0.5 block">
              Balance Due: {formatCurrency(0, booking.currency)} • Manual review required
            </span>
          </div>
        ) : (
          <div className="p-4 rounded-2xl border border-rose-200 bg-rose-50/50">
            <span className="text-[11px] font-bold text-rose-800 uppercase block tracking-wider">
              Outstanding Balance
            </span>
            <span className="text-lg font-black font-mono text-rose-900 mt-1 block">
              {formatCurrency(paymentSummary.pendingAmount, booking.currency)}
            </span>
          </div>
        )}
      </div>

      {/* Payments & Attached Proofs List */}
      {payments.length === 0 ? (
        <div className="p-8 text-center border-2 border-dashed border-slate-200 rounded-3xl bg-slate-50/50">
          <div className="p-2.5 rounded-2xl bg-teal-50 text-[#008f77] w-fit mx-auto mb-2">
            <CreditCard className="w-8 h-8 text-[#008f77]" />
          </div>
          <p className="text-sm font-bold text-slate-800">No Payment Proofs Uploaded</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 mb-4">
            Upload a bank remittance slip or payment receipt against an instalment tranche. Uploading
            evidence records it as Pending Verification until Finance approves it.
          </p>
          {permissions.canUpload && (
            <button
              type="button"
              onClick={openAddTrancheModal}
              className="px-4 py-2 bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 rounded-xl text-xs font-bold shadow-md shadow-[#00C6A6]/20 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Advance Deposit Proof</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {payments.map((payment, idx) => {
            const paymentId = payment.paymentId || payment.id;
            const grouped = proofsByPaymentId.get(paymentId);
            const currentProofs = grouped?.current || [];
            const historyProofs = grouped?.history || [];
            const isHistoryOpen = Boolean(expandedHistoryIds[paymentId]);

            const isVerified = payment.verificationStatus === 'VERIFIED';
            const isUnderReview = payment.verificationStatus === 'UNDER_REVIEW';
            const isRejected = payment.verificationStatus === 'REJECTED';
            const isReplacement = payment.verificationStatus === 'REPLACEMENT_REQUIRED';

            const hasLegacyProof =
              currentProofs.length === 0 &&
              Boolean(
                (payment.storagePath && payment.storagePath.trim()) ||
                  (payment.proofFileUrl &&
                    !payment.proofFileUrl.includes('images.unsplash.com') &&
                    payment.proofFileUrl.trim())
              );

            return (
              <div
                key={payment.id}
                id={`payment-tranche-row-${payment.id}`}
                className="p-5 rounded-2xl border border-slate-200 bg-white shadow-xs hover:border-slate-300 transition-all space-y-4"
              >
                {/* Payment Transaction Header */}
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div
                      className={`p-2.5 rounded-xl mt-0.5 border ${
                        isVerified
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : isUnderReview
                          ? 'bg-sky-50 text-sky-800 border-sky-200'
                          : isRejected
                          ? 'bg-rose-50 text-rose-800 border-rose-200'
                          : isReplacement
                          ? 'bg-orange-50 text-orange-800 border-orange-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {isVerified ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                      ) : isRejected ? (
                        <XCircle className="w-5 h-5 text-rose-600" />
                      ) : isReplacement ? (
                        <RotateCcw className="w-5 h-5 text-orange-600" />
                      ) : (
                        <Clock className="w-5 h-5 text-amber-600" />
                      )}
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-sm font-black text-slate-900">
                          {payment.trancheLabel || `Tranche #${idx + 1}`}
                        </h4>
                        <span className="text-base font-black font-mono text-slate-900">
                          {formatCurrency(payment.amount, payment.currency || booking.currency)}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${verificationBadgeClasses(
                            payment.verificationStatus
                          )}`}
                        >
                          {verificationLabel(payment.verificationStatus)}
                        </span>
                        {payment.trancheId && (
                          <span className="px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-teal-50 text-teal-900 border border-teal-200">
                            Tranche: {resolveTrancheDisplay(payment)}
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-500 font-mono flex flex-wrap gap-x-4 gap-y-1">
                        <span>
                          Method:{' '}
                          <strong className="text-slate-800">
                            {payment.paymentMethod?.replace(/_/g, ' ')}
                          </strong>
                        </span>
                        <span>
                          Ref: <strong className="text-slate-800">{payment.transactionRef}</strong>
                        </span>
                        <span>
                          Date: <strong className="text-slate-800">{payment.paymentDate}</strong>
                        </span>
                        <span>
                          Recorded:{' '}
                          <strong className="text-slate-700">{formatDateTime(payment.uploadedAt)}</strong>
                        </span>
                      </div>

                      {payment.notes && (
                        <p className="text-xs text-slate-600">
                          <span className="font-semibold text-slate-700">Remittance Notes:</span>{' '}
                          {payment.notes}
                        </p>
                      )}

                      {(payment.verificationNotes || payment.rejectionReason) && (
                        <p
                          className={`text-xs mt-1 p-2.5 rounded-xl border ${
                            isRejected || isReplacement
                              ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                              : 'bg-slate-50 border-slate-200 text-slate-700'
                          }`}
                        >
                          <span className="font-bold">
                            {isRejected
                              ? 'Rejection Reason:'
                              : isReplacement
                              ? 'Replacement Requested:'
                              : 'Verification Notes:'}
                          </span>{' '}
                          {payment.rejectionReason || payment.verificationNotes}
                          {payment.verifiedByName && ` — ${payment.verifiedByName}`}
                          {payment.verifiedAt && ` (${formatDateTime(payment.verifiedAt)})`}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Verification & Proof Attachment Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 self-start lg:self-center">
                    {permissions.canUpload && (
                      <button
                        type="button"
                        onClick={() => openProofActionModal('ATTACH_ADDITIONAL', payment)}
                        className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        title="Attach another remittance slip or bank statement to this payment"
                      >
                        <Paperclip className="w-3.5 h-3.5" />
                        <span>Attach Proof</span>
                      </button>
                    )}

                    {permissions.canVerify && (
                      <>
                        {!isUnderReview && !isVerified && (
                          <button
                            type="button"
                            onClick={() => {
                              setVerificationNotes(payment.verificationNotes || '');
                              setVerificationError(null);
                              setVerifyingProof({ payment, action: 'UNDER_REVIEW' });
                            }}
                            className="px-2.5 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                            title="Mark Under Financial Review"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>Under Review</span>
                          </button>
                        )}
                        {!isVerified && (
                          <button
                            type="button"
                            onClick={() => {
                              setVerificationNotes(payment.verificationNotes || '');
                              setVerificationError(null);
                              setVerifyingProof({ payment, action: 'VERIFIED' });
                            }}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                            title="Approve and Mark Verified"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>
                        )}
                        {!isReplacement && (
                          <button
                            type="button"
                            onClick={() => {
                              setVerificationNotes('');
                              setVerificationError(null);
                              setVerifyingProof({ payment, action: 'REPLACEMENT_REQUIRED' });
                            }}
                            className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                            title="Request Replacement Document"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Req Replacement</span>
                          </button>
                        )}
                        {!isRejected && (
                          <button
                            type="button"
                            onClick={() => {
                              setVerificationNotes('');
                              setVerificationError(null);
                              setVerifyingProof({ payment, action: 'REJECTED' });
                            }}
                            className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                            title="Reject Payment Advice"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Attached Persisted Proof Files List */}
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Attached Payment Proofs ({currentProofs.length > 0 ? currentProofs.length : hasLegacyProof ? 1 : 0})
                    </span>
                    {historyProofs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleHistory(paymentId)}
                        className="text-[11px] font-bold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>
                          Proof History ({historyProofs.length} prior version
                          {historyProofs.length > 1 ? 's' : ''})
                        </span>
                        {isHistoryOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {currentProofs.length > 0 ? (
                    <div className="space-y-2">
                      {currentProofs.map(docItem => {
                        const isPdf = docItem.mimeType === 'application/pdf' || docItem.fileExtension === 'pdf';
                        return (
                          <div
                            key={docItem.proofId}
                            className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className={`p-2 rounded-lg shrink-0 ${
                                  isPdf ? 'bg-rose-100 text-rose-700' : 'bg-teal-100 text-teal-800'
                                }`}
                              >
                                {isPdf ? (
                                  <FileText className="w-4 h-4" />
                                ) : (
                                  <FileImage className="w-4 h-4" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-bold text-slate-900 truncate max-w-[260px]">
                                    {docItem.originalFileName}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-200 text-slate-800 uppercase">
                                    {docItem.fileExtension}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
                                    v{docItem.documentVersion}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                    Stored
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3 mt-0.5">
                                  <span>{formatFileSize(docItem.fileSize)}</span>
                                  <span>Uploaded {formatDateTime(docItem.uploadedAt)}</span>
                                  <span>By {docItem.uploadedByName}</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  openAuthorizedPreview({
                                    title: `${payment.trancheLabel} — ${docItem.originalFileName} (v${docItem.documentVersion})`,
                                    fileName: docItem.originalFileName,
                                    mimeType: docItem.mimeType,
                                    storagePath: docItem.storagePath,
                                    downloadUrl: docItem.downloadUrl,
                                    fileSize: docItem.fileSize,
                                    uploadedAt: docItem.uploadedAt,
                                    uploadedByName: docItem.uploadedByName,
                                    version: docItem.documentVersion
                                  })
                                }
                                className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleDownloadProof({
                                    fileName: docItem.originalFileName,
                                    storagePath: docItem.storagePath,
                                    downloadUrl: docItem.downloadUrl
                                  })
                                }
                                className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Download</span>
                              </button>
                              {permissions.canReplace && (
                                <button
                                  type="button"
                                  onClick={() => openProofActionModal('REPLACE_PROOF', payment, docItem)}
                                  className="px-2.5 py-1.5 bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-300 text-slate-700 hover:text-amber-900 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                  title="Upload a newer version (preserves this version in history)"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>Replace</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : hasLegacyProof ? (
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="p-2 rounded-lg bg-slate-200 text-slate-700 shrink-0">
                          <FileText className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {payment.proofFileName || 'Attached Payment Proof'}
                            </span>
                            {payment.proofFileType && (
                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-200 text-slate-800">
                                {payment.proofFileType}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {formatFileSize(payment.proofFileSize)} • Uploaded {formatDateTime(payment.uploadedAt)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            openAuthorizedPreview({
                              title: `${payment.trancheLabel} — ${payment.proofFileName || 'Payment Proof'}`,
                              fileName: payment.proofFileName || 'payment_proof',
                              mimeType: payment.proofMimeType,
                              storagePath: payment.storagePath,
                              downloadUrl: payment.proofFileUrl,
                              fileSize: payment.proofFileSize,
                              uploadedAt: payment.uploadedAt,
                              uploadedByName: payment.uploadedByName,
                              version: payment.proofVersion || 1
                            })
                          }
                          className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>
                        {permissions.canReplace && (
                          <button
                            type="button"
                            onClick={() => openProofActionModal('REPLACE_PROOF', payment, null)}
                            className="px-2.5 py-1.5 bg-white hover:bg-amber-50 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Replace</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
                      <span>No persisted proof document attached to this payment record yet.</span>
                      {permissions.canUpload && (
                        <button
                          type="button"
                          onClick={() => openProofActionModal('ATTACH_ADDITIONAL', payment)}
                          className="px-2.5 py-1 rounded-lg bg-amber-200/80 hover:bg-amber-200 font-bold text-amber-950 cursor-pointer"
                        >
                          Upload Proof
                        </button>
                      )}
                    </div>
                  )}

                  {/* Collapsible Superseded / Historical Proofs */}
                  {isHistoryOpen && historyProofs.length > 0 && (
                    <div className="mt-2 pl-3 border-l-2 border-slate-200 space-y-2">
                      {historyProofs.map(oldDoc => (
                        <div
                          key={oldDoc.proofId}
                          className="p-2.5 rounded-xl bg-slate-50/60 border border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-slate-700 truncate">
                                {oldDoc.originalFileName}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-200 text-slate-700">
                                v{oldDoc.documentVersion}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${verificationBadgeClasses(
                                  oldDoc.verificationStatus
                                )}`}
                              >
                                {verificationLabel(oldDoc.verificationStatus)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {formatFileSize(oldDoc.fileSize)} • Uploaded {formatDateTime(oldDoc.uploadedAt)}
                              {oldDoc.replaceReason ? ` • Reason: ${oldDoc.replaceReason}` : ''}
                              {oldDoc.rejectionReason ? ` • Rejected: ${oldDoc.rejectionReason}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                openAuthorizedPreview({
                                  title: `Historical v${oldDoc.documentVersion} — ${oldDoc.originalFileName}`,
                                  fileName: oldDoc.originalFileName,
                                  mimeType: oldDoc.mimeType,
                                  storagePath: oldDoc.storagePath,
                                  downloadUrl: oldDoc.downloadUrl,
                                  fileSize: oldDoc.fileSize,
                                  uploadedAt: oldDoc.uploadedAt,
                                  uploadedByName: oldDoc.uploadedByName,
                                  version: oldDoc.documentVersion
                                })
                              }
                              className="px-2 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleDownloadProof({
                                  fileName: oldDoc.originalFileName,
                                  storagePath: oldDoc.storagePath,
                                  downloadUrl: oldDoc.downloadUrl
                                })
                              }
                              className="px-2 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              <span>Download</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add New Payment Tranche + Proof Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[92vh] overflow-y-auto border border-slate-200 shadow-2xl p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-xl bg-teal-50 text-[#008f77]">
                  <CreditCard className="w-5 h-5 text-[#008f77]" />
                </div>
                <h3 className="text-lg font-black text-slate-900">
                  Upload Payment Tranche Proof
                </h3>
              </div>
              <button
                type="button"
                disabled={isSubmittingUpload}
                onClick={() => setIsAddModalOpen(false)}
                className="p-1 rounded-xl text-slate-400 hover:text-slate-700 cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 mb-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{formError}</span>
                </div>
                {formErrorCategory === 'PERMISSION_DENIED' && (
                  <a
                    href={PAYMENT_PROOF_STORAGE_RULES_CONSOLE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 pl-6 font-bold underline text-rose-900"
                  >
                    <span>Open Firebase Storage Rules Console</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}

            <form onSubmit={handleSaveTranche} className="space-y-4">
              {/* Instalment Tranche Selector */}
              {scheduleInstallments.length > 0 && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Associate with Instalment Tranche
                  </label>
                  <select
                    value={selectedTrancheId}
                    onChange={e => handleTrancheSelectionChange(e.target.value)}
                    disabled={isSubmittingUpload}
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20 cursor-pointer"
                  >
                    <option value="">General Booking Payment (No Specific Tranche)</option>
                    {scheduleInstallments.map(inst => (
                      <option key={inst.id} value={inst.id}>
                        {inst.title} — Due {inst.dueDate} • Remaining{' '}
                        {formatCurrency(inst.remainingAmount, booking.currency)} ({inst.status})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Tranche Name / Label *
                </label>
                <input
                  type="text"
                  required
                  disabled={isSubmittingUpload}
                  value={trancheLabel}
                  onChange={e => setTrancheLabel(e.target.value)}
                  placeholder="e.g. Tranche 1 (Advance Deposit)"
                  className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Amount *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    disabled={isSubmittingUpload}
                    value={amount}
                    onChange={e => setAmount(e.target.value)}
                    placeholder="e.g. 50000"
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono font-bold bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Currency</label>
                  <input
                    type="text"
                    disabled={isSubmittingUpload}
                    value={currency}
                    onChange={e => setCurrency(e.target.value.toUpperCase() as CurrencyCode)}
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono uppercase bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Payment Method
                  </label>
                  <select
                    disabled={isSubmittingUpload}
                    value={paymentMethod}
                    onChange={e => setPaymentMethod(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20 cursor-pointer"
                  >
                    <option value="WIRE_TRANSFER">Wire Transfer (SWIFT)</option>
                    <option value="BANK_TRANSFER">Direct Bank Deposit / NEFT / RTGS</option>
                    <option value="CREDIT_CARD">Credit / Debit Card</option>
                    <option value="CHEQUE">Cheque / Demand Draft</option>
                    <option value="OTHER">UPI / Corporate Account</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Payment Date
                  </label>
                  <input
                    type="date"
                    disabled={isSubmittingUpload}
                    value={paymentDate}
                    onChange={e => setPaymentDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Transaction Reference Number / UTR / Wire Advice ID *
                </label>
                <input
                  type="text"
                  required
                  disabled={isSubmittingUpload}
                  value={transactionRef}
                  onChange={e => setTransactionRef(e.target.value)}
                  placeholder="e.g. HDFC-WIRE-JP-849201"
                  className="w-full px-3 py-2 rounded-xl text-xs font-mono uppercase bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                />
              </div>

              {/* Real File Selector */}
              <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    Bank Remittance Slip / Proof File *
                  </span>
                  <span className="text-[10px] font-semibold text-slate-500">
                    PDF, JPG, PNG, WebP, HEIC • Max 15 MB
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    {selectedFileMeta ? (
                      <div className="space-y-0.5">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {selectedFileMeta.name}
                        </p>
                        <p className="text-[11px] text-slate-600">
                          {selectedFileMeta.ext} • {formatFileSize(selectedFileMeta.size)} •{' '}
                          <span className="font-semibold text-amber-700">
                            Selected (not uploaded yet)
                          </span>
                        </p>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500">
                        Select a payment slip or bank receipt to upload to Firebase Storage.
                      </span>
                    )}
                  </div>

                  <label
                    className={`px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 transition-colors ${
                      isSubmittingUpload ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{selectedFile ? 'Change File' : 'Browse File'}</span>
                    <input
                      type="file"
                      accept={ACCEPTED_FILE_INPUT}
                      disabled={isSubmittingUpload}
                      onChange={handleSelectNewPaymentFile}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Live Upload Progress Bar */}
                {uploadProgress && (
                  <div className="pt-2 space-y-1.5 border-t border-slate-200">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-700">{uploadProgress.message}</span>
                      <span className="font-mono font-bold text-slate-900">
                        {uploadProgress.percent}%
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-200 ${
                          uploadProgress.stage === 'FAILED'
                            ? 'bg-rose-500'
                            : uploadProgress.stage === 'COMPLETED'
                            ? 'bg-emerald-500'
                            : 'bg-[#00C6A6]'
                        }`}
                        style={{ width: `${Math.max(4, uploadProgress.percent)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  disabled={isSubmittingUpload}
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Remit currency details, bank fees, or settlement remarks."
                  className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSubmittingUpload}
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingUpload || !selectedFile}
                  className="px-5 py-2.5 bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 rounded-xl text-xs font-black shadow-md shadow-[#00C6A6]/20 cursor-pointer transition-colors inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmittingUpload ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Uploading & Saving...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload & Save Proof</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attach Additional Proof / Replace Existing Proof Modal */}
      {proofActionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full border border-slate-200 shadow-2xl p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                {proofActionModal.mode === 'ATTACH_ADDITIONAL' ? (
                  <>
                    <Paperclip className="w-4 h-4 text-[#008f77]" />
                    <span>Attach Additional Payment Proof</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-4 h-4 text-amber-600" />
                    <span>Replace Payment Proof (New Version)</span>
                  </>
                )}
              </h3>
              <button
                type="button"
                disabled={isSubmittingAction}
                onClick={() => setProofActionModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-4">
              Payment: <strong>{proofActionModal.payment.trancheLabel}</strong> (
              {formatCurrency(
                proofActionModal.payment.amount,
                proofActionModal.payment.currency || booking.currency
              )}{' '}
              • Ref {proofActionModal.payment.transactionRef})
              {proofActionModal.mode === 'REPLACE_PROOF' && (
                <span className="block text-[11px] text-amber-800 mt-1">
                  The previous proof remains stored in Proof History and is never deleted.
                </span>
              )}
            </p>

            {actionError && (
              <div className="p-3 mb-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{actionError}</span>
                </div>
                {actionErrorCategory === 'PERMISSION_DENIED' && (
                  <a
                    href={PAYMENT_PROOF_STORAGE_RULES_CONSOLE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 pl-6 font-bold underline text-rose-900"
                  >
                    <span>Open Firebase Storage Rules Console</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}

            <form onSubmit={handleSubmitProofAction} className="space-y-4">
              <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    {actionFileMeta ? (
                      <>
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {actionFileMeta.name}
                        </p>
                        <p className="text-[11px] text-slate-600">
                          {actionFileMeta.ext} • {formatFileSize(actionFileMeta.size)} • Selected
                        </p>
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-500">
                        Choose PDF, JPG, PNG, WebP, or HEIC (max 15 MB)
                      </span>
                    )}
                  </div>
                  <label
                    className={`px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 ${
                      isSubmittingAction ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Browse</span>
                    <input
                      type="file"
                      accept={ACCEPTED_FILE_INPUT}
                      disabled={isSubmittingAction}
                      onChange={handleSelectActionFile}
                      className="hidden"
                    />
                  </label>
                </div>

                {actionProgress && (
                  <div className="pt-2 space-y-1 border-t border-slate-200">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-700">{actionProgress.message}</span>
                      <span className="font-mono font-bold text-slate-900">
                        {actionProgress.percent}%
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#00C6A6] transition-all duration-200"
                        style={{ width: `${Math.max(4, actionProgress.percent)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {proofActionModal.mode === 'REPLACE_PROOF' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Replacement Reason (Optional)
                  </label>
                  <input
                    type="text"
                    disabled={isSubmittingAction}
                    value={replaceReason}
                    onChange={e => setReplaceReason(e.target.value)}
                    placeholder="e.g. Uploaded clearer SWIFT MT103 receipt"
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6]"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSubmittingAction}
                  onClick={() => setProofActionModal(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingAction || !actionFile}
                  className="px-4 py-2 bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 rounded-xl text-xs font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingAction ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Uploading...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {proofActionModal.mode === 'ATTACH_ADDITIONAL'
                          ? 'Upload & Attach'
                          : 'Upload Replacement'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Verification Action Modal */}
      {verifyingProof && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full border border-slate-200 shadow-2xl p-6">
            <h3 className="text-base font-black text-slate-900 mb-2 flex items-center gap-2">
              <div className="p-1 rounded-lg bg-teal-50 text-[#008f77]">
                <ShieldCheck className="w-5 h-5 text-[#008f77]" />
              </div>
              <span>Payment Verification: {verificationLabel(verifyingProof.action)}</span>
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Updating <strong>{verifyingProof.payment.trancheLabel}</strong> for{' '}
              {formatCurrency(
                verifyingProof.payment.amount,
                verifyingProof.payment.currency || booking.currency
              )}{' '}
              (Ref: {verifyingProof.payment.transactionRef}).
              {(verifyingProof.action === 'REJECTED' ||
                verifyingProof.action === 'REPLACEMENT_REQUIRED') && (
                <span className="block text-rose-700 font-semibold mt-1">
                  Uploaded proof files are preserved in the audit trail and are never deleted.
                </span>
              )}
            </p>

            {verificationError && (
              <div className="p-3 mb-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{verificationError}</span>
              </div>
            )}

            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {verifyingProof.action === 'REJECTED'
                  ? 'Rejection Reason (Required) *'
                  : verifyingProof.action === 'REPLACEMENT_REQUIRED'
                  ? 'Replacement Request Reason (Required) *'
                  : 'Verification Notes / Bank Settlement Reference'}
              </label>
              <textarea
                rows={3}
                disabled={isSubmittingVerification}
                value={verificationNotes}
                onChange={e => setVerificationNotes(e.target.value)}
                placeholder={
                  verifyingProof.action === 'VERIFIED'
                    ? 'e.g. Funds verified in DMC corporate bank account. Value date confirmed.'
                    : verifyingProof.action === 'UNDER_REVIEW'
                    ? 'e.g. Sent to Finance team for bank statement cross-check.'
                    : 'e.g. UTR number is unreadable on uploaded slip; please upload full bank PDF advice.'
                }
                className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:border-[#00C6A6] focus:ring-2 focus:ring-[#00C6A6]/20"
              />
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isSubmittingVerification}
                onClick={() => setVerifyingProof(null)}
                className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmittingVerification}
                onClick={handleConfirmVerification}
                className={`px-5 py-2.5 rounded-xl text-xs font-bold text-white shadow-sm cursor-pointer transition-colors inline-flex items-center gap-1.5 disabled:opacity-60 ${
                  verifyingProof.action === 'VERIFIED'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : verifyingProof.action === 'UNDER_REVIEW'
                    ? 'bg-sky-600 hover:bg-sky-700'
                    : verifyingProof.action === 'REJECTED'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                {isSubmittingVerification && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm {verificationLabel(verifyingProof.action)}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Authorized Proof Preview Modal (Supports PDF + Images + HEIC Download Fallback) */}
      {previewState && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b border-slate-100 bg-slate-50 gap-3">
              <div className="min-w-0">
                <h4 className="text-sm font-black text-slate-900 truncate">{previewState.title}</h4>
                <p className="text-[11px] text-slate-500">
                  {previewState.fileName}
                  {previewState.fileSize ? ` • ${formatFileSize(previewState.fileSize)}` : ''}
                  {previewState.version ? ` • v${previewState.version}` : ''}
                  {previewState.uploadedAt ? ` • ${formatDateTime(previewState.uploadedAt)}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {previewState.objectUrl && (
                  <a
                    href={previewState.objectUrl}
                    download={previewState.fileName}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={closePreviewModal}
                  className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-5 flex-1 overflow-auto flex items-center justify-center bg-slate-100 min-h-[360px]">
              {previewState.loading ? (
                <div className="flex flex-col items-center gap-2 text-slate-600">
                  <Loader2 className="w-8 h-8 animate-spin text-[#008f77]" />
                  <p className="text-xs font-semibold">
                    Loading authorised payment proof from Firebase Storage...
                  </p>
                </div>
              ) : previewState.error ? (
                <div className="p-6 max-w-md text-center bg-white rounded-2xl border border-rose-200 space-y-2">
                  <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
                  <p className="text-sm font-bold text-slate-900">Unable to Preview Proof</p>
                  <p className="text-xs text-rose-700">{previewState.error}</p>
                </div>
              ) : previewState.objectUrl &&
                (previewState.mimeType === 'application/pdf' ||
                  previewState.fileName.toLowerCase().endsWith('.pdf')) ? (
                <iframe
                  src={previewState.objectUrl}
                  title={previewState.title}
                  className="w-full h-[68vh] rounded-2xl border border-slate-200 bg-white shadow-sm"
                />
              ) : previewState.objectUrl &&
                !previewState.imageFailed &&
                !previewState.mimeType.includes('heic') &&
                !previewState.mimeType.includes('heif') ? (
                <img
                  src={previewState.objectUrl}
                  alt={previewState.title}
                  onError={() =>
                    setPreviewState(prev => (prev ? { ...prev, imageFailed: true } : null))
                  }
                  className="max-h-[68vh] max-w-full object-contain rounded-2xl shadow-md bg-white"
                />
              ) : (
                <div className="p-8 max-w-md text-center bg-white rounded-2xl border border-slate-200 space-y-3">
                  <FileImage className="w-10 h-10 text-teal-700 mx-auto" />
                  <p className="text-sm font-bold text-slate-900">{previewState.fileName}</p>
                  <p className="text-xs text-slate-600">
                    Your browser does not render {previewState.mimeType} inline. Download the
                    verified file directly from Firebase Storage to view it natively.
                  </p>
                  {previewState.objectUrl && (
                    <a
                      href={previewState.objectUrl}
                      download={previewState.fileName}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 rounded-xl text-xs font-black"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Payment Proof</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
