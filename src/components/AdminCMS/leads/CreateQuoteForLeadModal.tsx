import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Calendar,
  FilePlus2,
  MapPin,
  Search,
  Users,
  X
} from 'lucide-react';
import type { TravelLead } from '../../../types';
import { getLeadStatusBadgeClasses, getLeadStatusLabel } from '../../../services/crmOperationsEngine';
import {
  formatLeadPaxSummary,
  getLeadAgencyName,
  getLeadDestinationLabel,
  getLeadDisplayName
} from '../../../services/leadManagementService';

export interface CreateQuoteForLeadModalProps {
  isOpen: boolean;
  leads: TravelLead[];
  quoteCountByLeadId: Record<string, number>;
  onClose: () => void;
  onSelectLead: (lead: TravelLead) => void;
}

export const CreateQuoteForLeadModal: React.FC<CreateQuoteForLeadModalProps> = ({
  isOpen,
  leads,
  quoteCountByLeadId,
  onClose,
  onSelectLead
}) => {
  const [query, setQuery] = useState('');

  const filteredLeads = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? leads.filter((l) => {
          const hay = [
            l.leadNumber,
            l.id,
            getLeadDisplayName(l),
            l.email,
            l.phone,
            getLeadAgencyName(l),
            getLeadDestinationLabel(l),
            getLeadStatusLabel(l.status)
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
      : leads;
    return list.slice(0, 40);
  }, [leads, query]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-50 border border-[#00C6A6]/30 flex items-center justify-center shrink-0">
              <FilePlus2 className="w-4 h-4 text-[#008f77]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-950">Create Quotation for an Existing Lead</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Select a lead to launch the B2B Quote Builder with client, agency, destination, dates, and passengers prefilled and permanently linked to the Lead ID.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search */}
        <div className="px-6 py-3 border-b border-slate-100 bg-slate-50/70">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by Lead ID, client name, agency, email, or destination..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-[#00C6A6]"
            />
          </div>
        </div>

        {/* Lead Results */}
        <div className="overflow-y-auto flex-1 divide-y divide-slate-100">
          {filteredLeads.length === 0 ? (
            <div className="py-12 px-6 text-center">
              <p className="text-xs font-semibold text-slate-700">No matching leads found</p>
              <p className="text-[11px] text-slate-400 mt-1">
                Try another search term or capture a new lead first.
              </p>
            </div>
          ) : (
            filteredLeads.map((lead) => {
              const agency = getLeadAgencyName(lead);
              const quoteCount = quoteCountByLeadId[lead.id] ?? 0;
              return (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => onSelectLead(lead)}
                  className="w-full px-6 py-3.5 text-left hover:bg-teal-50/40 transition-colors flex items-center justify-between gap-4 group cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-slate-900">
                        {lead.leadNumber || lead.id}
                      </span>
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {getLeadDisplayName(lead)}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${getLeadStatusBadgeClasses(lead.status)}`}
                      >
                        {getLeadStatusLabel(lead.status)}
                      </span>
                      {quoteCount > 0 && (
                        <span className="text-[10px] font-semibold text-[#008f77] bg-teal-50 px-2 py-0.5 rounded tabular-nums">
                          {quoteCount} existing {quoteCount === 1 ? 'quote' : 'quotes'}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-slate-500 flex-wrap">
                      {agency && (
                        <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                          <Building2 className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="truncate">{agency}</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>{getLeadDestinationLabel(lead)}</span>
                      </span>
                      {lead.travelDates && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                          <span>{lead.travelDates}</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Users className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>{formatLeadPaxSummary(lead)}</span>
                      </span>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#00C6A6] group-hover:bg-[#00b094] text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 transition-colors">
                    <span>Create Quote</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
