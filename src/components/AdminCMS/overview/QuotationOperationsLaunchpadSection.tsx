import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Layers,
  FileText,
  Eye,
  Printer,
  MessageCircle,
  Mail,
  Briefcase,
  Search,
  X,
  CheckCircle2
} from 'lucide-react';
import { Quotation, User } from '../../../types';
import { AppDatabase } from '../../../services/db';
import { ProposalDocumentView } from '../../ProposalDocumentView';
import { ShareWhatsAppModal } from '../../B2BAgentPortal/ShareWhatsAppModal';
import { DashboardNavigationFilter } from '../../../services/dashboardMetricsService';

export interface QuotationLaunchpadActionMeta {
  id: string;
  title: string;
  category: string;
  description: string;
  keywords: string[];
  requiresActiveQuote: boolean;
}

export const QUOTATION_LAUNCHPAD_ACTION_CATALOG: ReadonlyArray<QuotationLaunchpadActionMeta> = Object.freeze([
  {
    id: 'qa-btn-create-quote',
    title: 'Create Quotation',
    category: 'Build',
    description: 'Open new quotation workspace',
    keywords: ['new', 'create', 'builder', 'proposal', 'draft', 'start'],
    requiresActiveQuote: false
  },
  {
    id: 'qa-btn-open-quote',
    title: 'Open Quotation',
    category: 'Records',
    description: 'View quote records and version history',
    keywords: ['open', 'view', 'records', 'ledger', 'versions', 'master'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-open-builder',
    title: 'Open in Builder',
    category: 'Build',
    description: 'Edit itinerary items, dates, and pricing',
    keywords: ['edit', 'builder', 'modify', 'items', 'rates', 'pricing', 'itinerary'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-preview-proposal',
    title: 'Preview Proposal',
    category: 'Document',
    description: 'View authoritative client proposal document',
    keywords: ['preview', 'proposal', 'document', 'client', 'view', 'sheet'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-download-pdf',
    title: 'Download PDF',
    category: 'Export',
    description: 'Export printable proposal PDF',
    keywords: ['pdf', 'download', 'print', 'export', 'document'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-share-whatsapp',
    title: 'Share WhatsApp',
    category: 'Dispatch',
    description: 'Send client-ready WhatsApp quotation summary',
    keywords: ['whatsapp', 'share', 'message', 'send', 'dispatch', 'chat'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-email-client',
    title: 'Email Client',
    category: 'Dispatch',
    description: 'Send quotation via email client',
    keywords: ['email', 'mail', 'send', 'client', 'dispatch', 'mailto'],
    requiresActiveQuote: true
  },
  {
    id: 'qa-btn-convert-booking',
    title: 'Convert to Booking',
    category: 'Conversion',
    description: 'Convert quotation into authoritative booking',
    keywords: ['convert', 'booking', 'confirm', 'reserve', 'book'],
    requiresActiveQuote: true
  }
]);

export function filterQuotationLaunchpadActions<T extends QuotationLaunchpadActionMeta>(
  actions: ReadonlyArray<T>,
  query: string
): T[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [...actions];
  return actions.filter((action) => {
    const hay = [
      action.title,
      action.category,
      action.description,
      ...action.keywords
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

export function filterQuotationRecords(quotes: Quotation[], query: string): Quotation[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return quotes;
  return quotes.filter((quote) => {
    const hay = [
      quote.quoteNumber,
      quote.id,
      quote.clientName,
      quote.clientEmail,
      quote.destination,
      quote.status,
      quote.currency
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

interface QuotationOperationsLaunchpadSectionProps {
  currentUser: User | null;
  columnSpan?: 'full' | 'half';
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

export const QuotationOperationsLaunchpadSection: React.FC<
  QuotationOperationsLaunchpadSectionProps
> = ({ currentUser, columnSpan = 'full', onNavigate }) => {
  const db = AppDatabase.getInstance();
  const [quotations, setQuotations] = useState<Quotation[]>(() =>
    db.getAllSavedQuotesForUser(currentUser)
  );
  const [selectedQuoteId, setSelectedQuoteId] = useState<string>('');
  const [actionSearchQuery, setActionSearchQuery] = useState<string>('');
  const [quoteSearchQuery, setQuoteSearchQuery] = useState<string>('');
  const [previewProposalQuote, setPreviewProposalQuote] = useState<Quotation | null>(null);
  const [autoPrintProposal, setAutoPrintProposal] = useState<boolean>(false);
  const [whatsAppQuote, setWhatsAppQuote] = useState<Quotation | null>(null);
  const [actionStatusMessage, setActionStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => {
      const list = db.getAllSavedQuotesForUser(currentUser);
      setQuotations(list);
    };
    refresh();
    return db.subscribeToCollections(['saved_quotes'], refresh);
  }, [db, currentUser]);

  const sortedQuotes = useMemo(() => {
    return [...quotations].sort((a, b) => {
      const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
  }, [quotations]);

  const matchingQuotes = useMemo(
    () => filterQuotationRecords(sortedQuotes, quoteSearchQuery),
    [sortedQuotes, quoteSearchQuery]
  );

  const activeQuote = useMemo(() => {
    if (selectedQuoteId) {
      const found = sortedQuotes.find((q) => q.id === selectedQuoteId);
      if (found) return found;
    }
    return matchingQuotes[0] || sortedQuotes[0] || null;
  }, [selectedQuoteId, matchingQuotes, sortedQuotes]);

  const filteredActions = useMemo(
    () => filterQuotationLaunchpadActions(QUOTATION_LAUNCHPAD_ACTION_CATALOG, actionSearchQuery),
    [actionSearchQuery]
  );

  const flashNotice = (msg: string) => {
    setActionStatusMessage(msg);
    setTimeout(() => setActionStatusMessage(null), 4000);
  };

  const handleEmailClient = () => {
    if (!activeQuote) return;
    const recipient = activeQuote.clientEmail || '';
    const subject = encodeURIComponent(
      `Travel Quotation ${activeQuote.quoteNumber || activeQuote.id} — ${activeQuote.destination || 'TheUnbound'}`
    );
    const body = encodeURIComponent(
      `Dear ${activeQuote.clientName || 'Client'},\n\nPlease find your quotation reference ${activeQuote.quoteNumber || activeQuote.id} for ${activeQuote.destination || 'your upcoming journey'}.\n\nBest regards,\nTheUnbound DMC Team`
    );
    window.location.href = `mailto:${recipient}?subject=${subject}&body=${body}`;
    flashNotice(`Email draft prepared for ${activeQuote.quoteNumber || activeQuote.id}.`);
  };

  const handleConvertToBooking = () => {
    if (!activeQuote) return;
    onNavigate('LEAD_MANAGEMENT', 'QUOTES', activeQuote.id);
    flashNotice(`Opened ${activeQuote.quoteNumber || activeQuote.id} in Quotation Master Records for booking conversion.`);
  };

  const executeAction = (actionId: string) => {
    switch (actionId) {
      case 'qa-btn-create-quote':
        onNavigate('LEAD_MANAGEMENT', 'BUILDER');
        return;
      case 'qa-btn-open-quote':
        if (activeQuote) onNavigate('LEAD_MANAGEMENT', 'QUOTES', activeQuote.id);
        return;
      case 'qa-btn-open-builder':
        if (activeQuote) onNavigate('LEAD_MANAGEMENT', 'BUILDER', activeQuote.id);
        return;
      case 'qa-btn-preview-proposal':
        if (activeQuote) {
          setAutoPrintProposal(false);
          setPreviewProposalQuote(activeQuote);
        }
        return;
      case 'qa-btn-download-pdf':
        if (activeQuote) {
          setAutoPrintProposal(true);
          setPreviewProposalQuote(activeQuote);
        }
        return;
      case 'qa-btn-share-whatsapp':
        if (activeQuote) setWhatsAppQuote(activeQuote);
        return;
      case 'qa-btn-email-client':
        handleEmailClient();
        return;
      case 'qa-btn-convert-booking':
        handleConvertToBooking();
        return;
      default:
        return;
    }
  };

  const renderActionIcon = (id: string) => {
    switch (id) {
      case 'qa-btn-create-quote':
        return <Plus className="w-4 h-4" />;
      case 'qa-btn-open-quote':
        return <Layers className="w-4 h-4" />;
      case 'qa-btn-open-builder':
        return <FileText className="w-4 h-4" />;
      case 'qa-btn-preview-proposal':
        return <Eye className="w-4 h-4" />;
      case 'qa-btn-download-pdf':
        return <Printer className="w-4 h-4" />;
      case 'qa-btn-share-whatsapp':
        return <MessageCircle className="w-4 h-4" />;
      case 'qa-btn-email-client':
        return <Mail className="w-4 h-4" />;
      case 'qa-btn-convert-booking':
        return <Briefcase className="w-4 h-4" />;
      default:
        return <FileText className="w-4 h-4" />;
    }
  };

  return (
    <div id="cms-quotation-operations-launchpad" className="space-y-4">
      {/* Live Search & Active Quotation Selector Toolbar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={actionSearchQuery}
            onChange={(e) => setActionSearchQuery(e.target.value)}
            placeholder="Search quotation actions (e.g. PDF, WhatsApp, Builder, Convert)..."
            aria-label="Search quotation actions"
            className="w-full pl-8 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-[#00C6A6]/30 focus:border-[#00C6A6]"
          />
          {actionSearchQuery && (
            <button
              type="button"
              onClick={() => setActionSearchQuery('')}
              aria-label="Clear quotation action search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={quoteSearchQuery}
              onChange={(e) => setQuoteSearchQuery(e.target.value)}
              placeholder="Filter quote by number, client, destination..."
              aria-label="Filter quotation records"
              className="w-full pl-8 pr-7 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-[#00C6A6]/30 focus:border-[#00C6A6]"
            />
            {quoteSearchQuery && (
              <button
                type="button"
                onClick={() => setQuoteSearchQuery('')}
                aria-label="Clear quotation record filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <select
            value={activeQuote?.id || ''}
            onChange={(e) => setSelectedQuoteId(e.target.value)}
            aria-label="Select target quotation record"
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-800 sm:max-w-[230px] truncate cursor-pointer"
          >
            {matchingQuotes.length === 0 ? (
              <option value="">No matching quotations</option>
            ) : (
              matchingQuotes.slice(0, 50).map((q, idx) => (
                <option key={q.id || `quote-opt-${idx}`} value={q.id}>
                  {(q.quoteNumber || q.id) + (q.clientName ? ` — ${q.clientName}` : '')}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {/* Active Target Quote Context Bar */}
      {activeQuote && (
        <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
            <span className="font-bold text-slate-900 tabular-nums">
              {activeQuote.quoteNumber || activeQuote.id}
            </span>
            {activeQuote.clientName && <span>{activeQuote.clientName}</span>}
            {activeQuote.destination && <span className="text-slate-500">· {activeQuote.destination}</span>}
            {activeQuote.status && (
              <span className="text-[11px] font-semibold text-[#008972]">
                · {String(activeQuote.status).replace(/_/g, ' ')}
              </span>
            )}
          </div>
          <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
            {sortedQuotes.length} saved quote{sortedQuotes.length === 1 ? '' : 's'}
          </span>
        </div>
      )}

      {actionStatusMessage && (
        <div className="px-3.5 py-2 rounded-lg bg-[#00C6A6]/10 border border-[#00C6A6]/30 text-xs text-[#007a66] font-medium flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{actionStatusMessage}</span>
        </div>
      )}

      {/* Filtered Quotation Action Cards */}
      {filteredActions.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 bg-slate-50/70 rounded-xl border border-slate-200/70">
          No quotation actions match "{actionSearchQuery}".
        </div>
      ) : (
        <div
          className={
            columnSpan === 'half'
              ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
              : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3'
          }
        >
          {filteredActions.map((act) => {
            const disabled = act.requiresActiveQuote && !activeQuote;
            return (
              <button
                key={act.id}
                type="button"
                disabled={disabled}
                onClick={() => executeAction(act.id)}
                className={`text-left p-3.5 rounded-xl border transition-all flex items-start gap-2.5 ${
                  disabled
                    ? 'bg-slate-50 border-slate-200/60 text-slate-400 cursor-not-allowed opacity-60'
                    : 'bg-white border-slate-200/80 hover:border-[#00C6A6]/60 hover:bg-[#00C6A6]/[0.03] cursor-pointer'
                }`}
              >
                <div className="w-8 h-8 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-600 flex items-center justify-center shrink-0">
                  {renderActionIcon(act.id)}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 truncate">{act.title}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                    {act.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Existing Authoritative Proposal Preview / PDF Export Modal */}
      {previewProposalQuote && (
        <ProposalDocumentView
          quote={previewProposalQuote}
          onClose={() => {
            setPreviewProposalQuote(null);
            setAutoPrintProposal(false);
          }}
          autoPrint={autoPrintProposal}
        />
      )}

      {/* Existing Authoritative WhatsApp Share Modal */}
      {whatsAppQuote && (
        <ShareWhatsAppModal
          quote={whatsAppQuote}
          onClose={() => setWhatsAppQuote(null)}
        />
      )}
    </div>
  );
};
