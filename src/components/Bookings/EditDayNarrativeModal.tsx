import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Loader2,
  MapPin,
  RotateCcw,
  Save,
  ShieldCheck,
  X
} from 'lucide-react';
import {
  Booking,
  BookingDayNarrativeAuditRecord,
  ItineraryDayMetadata,
  User
} from '../../types';
import { AppDatabase } from '../../services/db';
import {
  canEditBookingDayNarrative,
  formatRichContentForDisplay
} from '../../services/bookingOperationsSyncService';
import { RichTextEditor } from '../common/RichTextEditor';
import { RichTextRenderer } from '../common/RichTextRenderer';

export interface EditDayNarrativeModalProps {
  booking: Booking;
  day: ItineraryDayMetadata;
  currentUser: User | null;
  onClose: () => void;
  onSaved: (result: {
    dayNumber: number;
    itineraryDayId: string;
    revisionVersion: number;
    affectedVoucherIds: string[];
    affectedBookingOrderIds: string[];
  }) => void;
}

const formatDisplayDate = (iso?: string): string => {
  if (!iso) return 'Date TBD';
  const clean = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return iso;
  const parsed = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return clean;
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
};

const formatAuditTimestamp = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

export const EditDayNarrativeModal: React.FC<EditDayNarrativeModalProps> = ({
  booking,
  day,
  currentUser,
  onClose,
  onSaved
}) => {
  const db = AppDatabase.getInstance();
  const canEdit = canEditBookingDayNarrative(currentUser);

  const initialContent = useMemo(() => {
    return (
      day.narrativeOverviewHtml ||
      day.narrativeOverview ||
      day.overview ||
      booking.dayOverviews?.[day.dayNumber] ||
      ''
    );
  }, [day, booking.dayOverviews]);

  const [narrativeHtml, setNarrativeHtml] = useState<string>(initialContent);
  const [editReason, setEditReason] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showAuditHistory, setShowAuditHistory] = useState<boolean>(false);
  const [showOriginalReference, setShowOriginalReference] = useState<boolean>(false);

  const dayAuditHistory: BookingDayNarrativeAuditRecord[] = useMemo(() => {
    return (booking.dayNarrativeAuditLog || []).filter(
      rec => rec.itineraryDayId === day.itineraryDayId || rec.dayNumber === day.dayNumber
    );
  }, [booking.dayNarrativeAuditLog, day.itineraryDayId, day.dayNumber]);

  const dayLabel = `Day ${String(day.dayNumber).padStart(2, '0')}`;
  const locationLabel = [day.hubName, day.destinationName]
    .filter((v, idx, arr) => Boolean(v) && arr.findIndex(x => x?.toLowerCase() === v?.toLowerCase()) === idx)
    .join(', ');

  const hasUnsavedChanges = useMemo(() => {
    const initialPlain = formatRichContentForDisplay(initialContent);
    const currentPlain = formatRichContentForDisplay(narrativeHtml);
    return initialPlain !== currentPlain || initialContent.trim() !== narrativeHtml.trim();
  }, [initialContent, narrativeHtml]);

  const handleSave = async () => {
    if (!canEdit || isSaving) return;
    setErrorMessage(null);
    setIsSaving(true);

    try {
      const res = await db.updateBookingItineraryDayNarrativeAsync(
        booking.id,
        {
          itineraryDayId: day.itineraryDayId,
          dayNumber: day.dayNumber,
          narrativeHtml,
          editReason: editReason.trim() || undefined
        },
        currentUser
      );

      if (!res.success) {
        setErrorMessage(res.error || 'Unable to save Day-Wise Narrative & Overview. Please try again.');
        setIsSaving(false);
        return;
      }

      if (!res.changed) {
        setIsSaving(false);
        onClose();
        return;
      }

      setIsSaving(false);
      onSaved({
        dayNumber: day.dayNumber,
        itineraryDayId: day.itineraryDayId,
        revisionVersion: res.auditRecord?.revisionVersion || (day.narrativeRevisionVersion || 1) + 1,
        affectedVoucherIds: res.affectedVoucherIds || [],
        affectedBookingOrderIds: res.affectedBookingOrderIds || []
      });
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unexpected error while saving Day-Wise Narrative & Overview.');
      setIsSaving(false);
    }
  };

  const handleRestoreOriginalIntoEditor = () => {
    const orig = day.originalQuotationNarrativeOverviewHtml || day.originalQuotationNarrativeOverview || '';
    setNarrativeHtml(orig);
  };

  return (
    <div
      className="fixed inset-0 z-[1050] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-day-narrative-modal-title"
    >
      <div className="bg-white w-full max-w-3xl rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-[#0B1F2A] text-white px-5 py-4 flex items-start justify-between gap-4 border-b border-slate-800 shrink-0">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#00C6A6] text-slate-950 text-[11px] font-black uppercase tracking-wider">
                <BookOpen className="w-3.5 h-3.5" />
                {dayLabel}
              </span>
              {day.isAdminNarrativeOverride && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-500/20 text-teal-200 border border-teal-400/30 text-[10px] font-bold">
                  Booking Override v{day.narrativeRevisionVersion || 2}
                </span>
              )}
              <span className="text-[11px] font-mono text-slate-400">
                {booking.bookingReference}
              </span>
            </div>
            <h3
              id="edit-day-narrative-modal-title"
              className="text-base sm:text-lg font-extrabold tracking-tight text-white"
            >
              Edit Day-Wise Narrative &amp; Overview
            </h3>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#00C6A6]" />
                {formatDisplayDate(day.date)}
              </span>
              {locationLabel && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#00C6A6]" />
                  {locationLabel}
                </span>
              )}
              {day.theme && (
                <span className="inline-flex items-center gap-1.5 text-teal-200">
                  <FileText className="w-3.5 h-3.5 text-[#00C6A6]" />
                  {day.theme}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {!canEdit && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <div>
                <p className="font-bold">Edit Access Restricted</p>
                <p className="mt-0.5">
                  Only authorized internal Admin staff with booking edit permissions can modify the Day-Wise Narrative &amp; Overview.
                </p>
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <div>
                <p className="font-bold">Could Not Save Changes</p>
                <p className="mt-0.5">{errorMessage}</p>
              </div>
            </div>
          )}

          {/* Day Relationship & Document Sync Guidance */}
          <div className="px-3.5 py-2.5 rounded-xl bg-teal-50/70 border border-teal-200/80 text-[11px] text-slate-700 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-bold text-slate-900">
                Belongs to {dayLabel} only — displayed once per itinerary day
              </p>
              <p className="text-slate-600 leading-relaxed">
                Updates persist as a booking-specific override on <span className="font-semibold text-slate-800">{dayLabel}</span> and sync automatically to Service &amp; Product, Booking Overview, and newly generated or revised Booking Orders &amp; Vouchers. Original quotations and previously issued historical documents remain preserved unchanged.
              </p>
            </div>
          </div>

          {/* Optional Reference to Original Quotation Narrative */}
          {day.originalQuotationNarrativeOverview && (
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/60">
              <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowOriginalReference(prev => !prev)}
                  className="text-[11px] font-bold text-slate-700 hover:text-slate-950 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                  <span>
                    {showOriginalReference ? 'Hide' : 'View'} Original Quotation Narrative ({dayLabel})
                  </span>
                </button>
                {canEdit && (
                  <button
                    type="button"
                    onClick={handleRestoreOriginalIntoEditor}
                    className="text-[11px] font-bold text-[#008972] hover:text-teal-800 inline-flex items-center gap-1 cursor-pointer"
                    title="Load the original quotation narrative into the editor (not saved until you click Save Changes)"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Load Original into Editor
                  </button>
                )}
              </div>
              {showOriginalReference && (
                <div className="px-3.5 pb-3 pt-1 border-t border-slate-200/70 bg-white">
                  <RichTextRenderer
                    content={day.originalQuotationNarrativeOverviewHtml || day.originalQuotationNarrativeOverview}
                    className="text-xs text-slate-600"
                  />
                </div>
              )}
            </div>
          )}

          {/* Rich-Text Editor */}
          <RichTextEditor
            label={`${dayLabel} Narrative & Overview`}
            value={narrativeHtml}
            onChange={setNarrativeHtml}
            disabled={!canEdit || isSaving}
            minHeight="220px"
            placeholder={`Write the Day-Wise Narrative & Overview for ${dayLabel}${locationLabel ? ` (${locationLabel})` : ''}... Use paragraphs, headings, bullet points, numbered lists, bold, or italic formatting.`}
            helperText="Supports headings, paragraphs, bullet & numbered lists, bold, italic, and clean line breaks. Switch to Preview to inspect final readability."
          />

          {/* Optional Edit Reason for Audit Trail */}
          <div className="space-y-1">
            <label
              htmlFor="day-narrative-edit-reason"
              className="text-[11px] font-bold uppercase tracking-wider text-slate-600 block"
            >
              Audit Note / Reason for Edit (Optional)
            </label>
            <input
              id="day-narrative-edit-reason"
              type="text"
              value={editReason}
              onChange={e => setEditReason(e.target.value)}
              disabled={!canEdit || isSaving}
              maxLength={240}
              placeholder="e.g. Updated Tokyo arrival greeting instructions & hotel check-in guidance"
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-800 focus:bg-white focus:border-[#00C6A6] focus:outline-none focus:ring-2 focus:ring-[#00C6A6]/20"
            />
          </div>

          {/* Audit History Drawer */}
          {dayAuditHistory.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/50">
              <button
                type="button"
                onClick={() => setShowAuditHistory(prev => !prev)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700 hover:bg-slate-100/70 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-[#008972]" />
                  Revision &amp; Audit History ({dayAuditHistory.length})
                </span>
                <span className="text-[11px] font-semibold text-slate-500">
                  {showAuditHistory ? 'Hide' : 'Show'}
                </span>
              </button>
              {showAuditHistory && (
                <div className="border-t border-slate-200 divide-y divide-slate-200/70 max-h-56 overflow-y-auto bg-white">
                  {dayAuditHistory.map(rec => (
                    <div key={rec.id} className="p-3 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-[#008972] text-[10px] font-black">
                            v{rec.revisionVersion}
                          </span>
                          <span className="font-bold text-slate-900">
                            {rec.editedByName || rec.editedByUid}
                          </span>
                          {rec.editedByRole && (
                            <span className="text-[10px] text-slate-500 font-medium">
                              ({rec.editedByRole})
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-500 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatAuditTimestamp(rec.timestamp)}
                        </span>
                      </div>
                      {rec.editReason && (
                        <p className="text-[11px] text-slate-600 italic">
                          Reason: {rec.editReason}
                        </p>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/70">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                            Previous
                          </span>
                          <p className="text-[11px] text-slate-600 whitespace-pre-line line-clamp-4">
                            {rec.previousNarrative || '(Empty)'}
                          </p>
                        </div>
                        <div className="p-2 rounded-lg bg-teal-50/40 border border-teal-200/70">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-[#008972] block mb-0.5">
                            Updated
                          </span>
                          <p className="text-[11px] text-slate-800 whitespace-pre-line line-clamp-4">
                            {rec.updatedNarrative || '(Cleared)'}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
            {day.narrativeUpdatedAt ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-[#008972]" />
                <span>
                  Last edited by <strong className="text-slate-700">{day.narrativeUpdatedByName || 'Admin'}</strong> on{' '}
                  {formatAuditTimestamp(day.narrativeUpdatedAt)}
                </span>
              </>
            ) : (
              <span>Saved strictly against {dayLabel} ({day.itineraryDayId})</span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              id="btn-save-day-narrative"
              type="button"
              onClick={handleSave}
              disabled={!canEdit || isSaving || !hasUnsavedChanges}
              className="px-5 py-2 rounded-xl bg-[#00C6A6] hover:bg-[#00b093] text-slate-950 text-xs font-black shadow-xs transition-all inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving Changes...</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Changes</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
