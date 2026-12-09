import React, { useEffect, useState } from 'react';
import { Booking, User } from '../../../types';
import { CustomerAndInternalNotes } from '../CustomerAndInternalNotes';
import { DeskTimelineSection } from './DeskTimelineSection';
import { Lock, Globe, History } from 'lucide-react';

interface DeskNotesSectionProps {
  booking: Booking;
  currentUser: User | null;
  onRefresh: () => void;
  initialView?: 'INTERNAL' | 'CUSTOMER' | 'UPDATES';
}

export const DeskNotesSection: React.FC<DeskNotesSectionProps> = ({
  booking,
  currentUser,
  onRefresh,
  initialView = 'INTERNAL'
}) => {
  const [activeSubView, setActiveSubView] = useState<'INTERNAL' | 'CUSTOMER' | 'UPDATES'>(initialView);

  useEffect(() => {
    setActiveSubView(initialView);
  }, [initialView]);

  const internalNotesCount = booking.internalNotesList?.length || 0;
  const customerUpdatesCount = booking.customerUpdates?.length || 0;
  const historyEventsCount =
    (booking.timeline?.length || 0) +
    (booking.serviceItemActivities?.length || 0) +
    (booking.statusHistory?.length || 0);

  return (
    <div id="desk-notes-section" className="space-y-5">
      {/* Clean Sub-Section Switcher: A. Internal Notes / Customer Updates vs B. Booking Updates & Activity History */}
      <div className="bg-white rounded-2xl border border-slate-200 p-1.5 inline-flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => setActiveSubView('INTERNAL')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
            activeSubView === 'INTERNAL'
              ? 'bg-[#00C6A6]/12 text-[#006b59]'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Lock className="w-3.5 h-3.5 text-amber-600" />
          <span>Internal Notes</span>
          <span className="text-[11px] tabular-nums opacity-75">({internalNotesCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubView('CUSTOMER')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
            activeSubView === 'CUSTOMER'
              ? 'bg-[#00C6A6]/12 text-[#006b59]'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Globe className="w-3.5 h-3.5 text-[#008972]" />
          <span>Customer Updates</span>
          <span className="text-[11px] tabular-nums opacity-75">({customerUpdatesCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubView('UPDATES')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
            activeSubView === 'UPDATES'
              ? 'bg-[#00C6A6]/12 text-[#006b59]'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <History className="w-3.5 h-3.5 text-slate-500" />
          <span>Booking Updates &amp; Activity History</span>
          <span className="text-[11px] tabular-nums opacity-75">({historyEventsCount})</span>
        </button>
      </div>

      {/* A. Internal Notes & Customer Updates */}
      {(activeSubView === 'INTERNAL' || activeSubView === 'CUSTOMER') && (
        <CustomerAndInternalNotes
          booking={booking}
          currentUser={currentUser}
          onRefresh={onRefresh}
          controlledTab={activeSubView}
        />
      )}

      {/* B. Booking Updates / Activity History (Chronological Audit Ledger) */}
      {activeSubView === 'UPDATES' && (
        <DeskTimelineSection booking={booking} currentUser={currentUser} />
      )}
    </div>
  );
};
