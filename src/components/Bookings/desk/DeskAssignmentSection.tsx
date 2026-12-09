import React, { useState, useMemo } from 'react';
import { Booking, User, BookingAssignmentStatus } from '../../../types';
import { AppDatabase } from '../../../services/db';
import { isInternalStaff } from '../../../services/permissionEngine';
import { resolveUserAccountManager } from '../../../services/accountManagerService';
import {
  UserCheck,
  UserPlus,
  Building2,
  History,
  Clock,
  CheckCircle2,
  AlertTriangle,
  User as UserIcon,
  Briefcase,
  Mail,
  Phone,
  RotateCcw,
  Info,
  X,
  ShieldCheck
} from 'lucide-react';

interface DeskAssignmentSectionProps {
  booking: Booking;
  currentUser: User | null;
  onRefresh: () => void;
}

export const DeskAssignmentSection: React.FC<DeskAssignmentSectionProps> = ({
  booking,
  currentUser,
  onRefresh
}) => {
  const db = AppDatabase.getInstance();
  const isInternal = isInternalStaff(currentUser);

  // Modals state
  const [isAssignAgentModalOpen, setIsAssignAgentModalOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentAssignmentNotes, setAgentAssignmentNotes] = useState('');

  const [isAssignTeamModalOpen, setIsAssignTeamModalOpen] = useState(false);
  const [selectedTeamMemberId, setSelectedTeamMemberId] = useState('');
  const [teamMemberNotes, setTeamMemberNotes] = useState('');

  // In-app confirmation modals (no window.confirm)
  const [confirmUnassignAgentOpen, setConfirmUnassignAgentOpen] = useState(false);
  const [confirmUnassignTeamOpen, setConfirmUnassignTeamOpen] = useState(false);

  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Master Users
  const b2bAgents = useMemo(() => {
    return db.getUsers().filter(u => u.role === 'B2B_AGENT' && u.approvalStatus === 'APPROVED');
  }, [db]);

  const internalTeamMembers = useMemo(() => {
    return db.getEligibleInternalTeamMembers();
  }, [db, booking.assignedTeamMemberId, booking.updatedAt]);

  // Derived assignment state
  const assignmentStatus: BookingAssignmentStatus =
    booking.assignmentStatus ||
    (!booking.assignedTeamMemberId
      ? 'pending_internal_assignment'
      : !booking.agentId && !booking.submittingAgentId
        ? 'pending_agent_assignment'
        : 'assigned');

  const activeAgentUid = booking.agentId || booking.submittingAgentId || booking.assignedAgentId;
  const assignedAgent = b2bAgents.find(a => a.id === activeAgentUid);
  const assignedTeamMember = internalTeamMembers.find(t => t.id === booking.assignedTeamMemberId);

  const accountManager = useMemo(() => {
    if (!activeAgentUid) return null;
    return resolveUserAccountManager(activeAgentUid);
  }, [activeAgentUid]);

  const handleAssignAgent = () => {
    if (!selectedAgentId) return;
    try {
      db.assignBookingToAgent(booking.id, selectedAgentId, currentUser);
      setIsAssignAgentModalOpen(false);
      setSelectedAgentId('');
      setAgentAssignmentNotes('');
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to assign B2B Agent to booking');
    }
  };

  const handleConfirmUnassignAgent = () => {
    try {
      db.unassignBooking(booking.id, currentUser, 'Unassigned from Assignment & Ownership desk');
      setConfirmUnassignAgentOpen(false);
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to unassign agent');
    }
  };

  const handleAssignTeamMember = () => {
    if (!selectedTeamMemberId) return;
    try {
      db.assignBookingInternalTeamMember(booking.id, selectedTeamMemberId, currentUser, teamMemberNotes);
      setIsAssignTeamModalOpen(false);
      setSelectedTeamMemberId('');
      setTeamMemberNotes('');
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to assign internal operational owner');
    }
  };

  const handleConfirmUnassignTeamMember = () => {
    try {
      db.unassignBookingTeamMember(booking.id, currentUser, 'Unassigned operational owner');
      setConfirmUnassignTeamOpen(false);
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to unassign team member');
    }
  };

  const recentHistory = (booking.assignmentHistory || []).slice(0, 4);

  return (
    <div id="desk-assignment-section" className="space-y-5">
      {errorMessage && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 flex items-center justify-between text-xs text-rose-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="p-1 hover:bg-rose-100 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4 text-rose-500" />
          </button>
        </div>
      )}

      {/* Governance Summary Bar */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-[#00C6A6]/12 text-[#007a66] shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Ownership &amp; SLA Governance</h3>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold border ${
                  assignmentStatus === 'assigned'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : assignmentStatus === 'reassigned'
                      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {assignmentStatus === 'assigned' && <CheckCircle2 className="w-3 h-3 text-emerald-600" />}
                {assignmentStatus === 'reassigned' && <RotateCcw className="w-3 h-3 text-indigo-600" />}
                {assignmentStatus === 'pending_internal_assignment' && <Clock className="w-3 h-3 text-amber-600" />}
                {assignmentStatus === 'pending_agent_assignment' && <UserPlus className="w-3 h-3 text-amber-600" />}
                <span className="capitalize">{assignmentStatus.replace(/_/g, ' ')}</span>
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Links the submitting B2B partner agency, assigned internal operational owner, and assigned account manager.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowHistoryModal(true)}
          className="px-3.5 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-center shrink-0"
        >
          <History className="w-3.5 h-3.5 text-slate-500" />
          <span>Assignment History ({booking.assignmentHistory?.length || 0})</span>
        </button>
      </div>

      {/* Three Clear Ownership Cards: Booking Owner/Agent + Operational Team Member + Account Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* 1. Booking Partner / B2B Agent */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-4">
          <div className="flex items-center justify-between pb-3.5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#00C6A6]/12 text-[#007a66] flex items-center justify-center shrink-0">
                <Building2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">B2B Agent Partner</h3>
                <p className="text-[11px] text-slate-500">Commercial buyer &amp; booking origin</p>
              </div>
            </div>

            {isInternal && (
              <button
                type="button"
                onClick={() => {
                  setSelectedAgentId(booking.agentId || booking.submittingAgentId || '');
                  setIsAssignAgentModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-[#00C6A6]/12 hover:bg-[#00C6A6]/20 text-[#006b59] text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>{booking.agentId || booking.submittingAgentId ? 'Reassign' : 'Assign'}</span>
              </button>
            )}
          </div>

          {booking.agentId || booking.submittingAgentId || booking.agentNameSnapshot ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 block">Agency / Partner</span>
                    <span className="text-sm font-semibold text-slate-900">
                      {booking.agentAgencySnapshot || booking.agencyName || assignedAgent?.agencyName || 'Independent Travel Partner'}
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 shrink-0">
                    Active Partner
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-200/60">
                  <div className="flex items-center gap-2 text-slate-700">
                    <UserIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="font-medium truncate">
                      {booking.agentNameSnapshot || booking.agentName || assignedAgent?.name || 'Verified Agent'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-600">
                    <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">{booking.agentEmailSnapshot || assignedAgent?.email || 'N/A'}</span>
                  </div>
                </div>

                {assignedAgent?.phone && (
                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="font-mono tabular-nums">{assignedAgent.phone}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-slate-500">
                  <span>Submitting Agent</span>
                  <span className="font-medium text-slate-800">
                    {booking.submittingAgentNameSnapshot || booking.agentName || 'Original Submitter Preserved'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-500">
                  <span>Agent Portal Visibility</span>
                  <span className="font-medium text-emerald-700">Visible (Authorised)</span>
                </div>
                <div className="flex items-center justify-between text-slate-500 pt-1.5 border-t border-slate-100">
                  <span>Assigned Account Manager</span>
                  <span
                    className={`font-semibold ${
                      accountManager?.isAssigned ? 'text-[#007a66]' : 'text-amber-700'
                    }`}
                  >
                    {accountManager
                      ? accountManager.isAssigned
                        ? accountManager.name
                        : 'Unassigned'
                      : 'Direct Channel'}
                  </span>
                </div>
              </div>

              {isInternal && (
                <div className="pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setConfirmUnassignAgentOpen(true)}
                    className="text-xs text-rose-600 hover:text-rose-700 font-semibold transition-colors cursor-pointer"
                  >
                    Unassign B2B Agent from Booking
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="p-6 rounded-xl bg-amber-50/60 border border-amber-200 text-center space-y-3">
              <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
              <div>
                <h4 className="text-xs font-semibold text-amber-900">No B2B Agent Assigned</h4>
                <p className="text-xs text-amber-800 max-w-sm mx-auto mt-1">
                  This booking was created directly or is pending partner linking. Assign an approved agent to enable partner portal visibility.
                </p>
              </div>
              {isInternal && (
                <button
                  type="button"
                  onClick={() => setIsAssignAgentModalOpen(true)}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer transition-colors inline-flex items-center"
                >
                  Assign B2B Agent
                </button>
              )}
            </div>
          )}
        </div>

        {/* 2. Assigned Operational Owner (Internal Team Member) */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-4">
          <div className="flex items-center justify-between pb-3.5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center shrink-0">
                <Briefcase className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Assigned Operational Team Member</h3>
                <p className="text-[11px] text-slate-500">Internal owner for SLA, suppliers &amp; dispatch</p>
              </div>
            </div>

            {isInternal && (
              <button
                type="button"
                onClick={() => {
                  setSelectedTeamMemberId(booking.assignedTeamMemberId || '');
                  setIsAssignTeamModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>{booking.assignedTeamMemberId ? 'Reassign' : 'Assign'}</span>
              </button>
            )}
          </div>

          {booking.assignedTeamMemberId || booking.assignedTeamMemberNameSnapshot ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 block">Operational Owner</span>
                    <span className="text-sm font-semibold text-slate-900">
                      {booking.assignedTeamMemberNameSnapshot || booking.assignedTeamMemberName || assignedTeamMember?.name || 'Staff Member'}
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200 shrink-0">
                    Operations Desk
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-200/60">
                  <div className="flex items-center gap-2 text-slate-700">
                    <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">
                      {booking.assignedTeamMemberEmailSnapshot || assignedTeamMember?.email || 'N/A'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-600 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Assigned: {booking.assignedAt ? new Date(booking.assignedAt).toLocaleDateString() : 'Active'}</span>
                  </div>
                </div>

                {booking.assignmentNotes && (
                  <div className="p-3 bg-white rounded-lg border border-slate-200 text-xs text-slate-600 space-y-1">
                    <span className="text-[11px] font-medium text-slate-500 block">Handover Notes</span>
                    <p className="italic">"{booking.assignmentNotes}"</p>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-slate-500">
                  <span>Assigned By</span>
                  <span className="font-medium text-slate-800">
                    {booking.assignedByUserNameSnapshot || 'System Administrator'}
                  </span>
                </div>
                {booking.lastReassignedAt && (
                  <div className="flex items-center justify-between text-slate-500">
                    <span>Last Reassigned</span>
                    <span className="font-medium text-indigo-700 tabular-nums">
                      {new Date(booking.lastReassignedAt).toLocaleDateString()} by {booking.lastReassignedByUserNameSnapshot || 'Admin'}
                    </span>
                  </div>
                )}
              </div>

              {isInternal && (
                <div className="pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setConfirmUnassignTeamOpen(true)}
                    className="text-xs text-rose-600 hover:text-rose-700 font-semibold transition-colors cursor-pointer"
                  >
                    Release Operational Ownership
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="p-6 rounded-xl bg-amber-50/60 border border-amber-200 text-center space-y-3">
              <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
              <div>
                <h4 className="text-xs font-semibold text-amber-900">Unassigned Operational Owner</h4>
                <p className="text-xs text-amber-800 max-w-sm mx-auto mt-1">
                  No internal team member is currently assigned for SLA tracking and ground supplier dispatch.
                </p>
              </div>
              {isInternal && (
                <button
                  type="button"
                  onClick={() => setIsAssignTeamModalOpen(true)}
                  className="px-4 py-2 rounded-xl bg-[#008972] hover:bg-[#007360] text-white text-xs font-semibold cursor-pointer transition-colors inline-flex items-center"
                >
                  Assign Operational Owner
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Assignment History Preview */}
      {recentHistory.length > 0 && (
        <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-2">
              <History className="w-4 h-4 text-[#008972]" />
              Recent Assignment History
            </h3>
            {(booking.assignmentHistory?.length || 0) > recentHistory.length && (
              <button
                type="button"
                onClick={() => setShowHistoryModal(true)}
                className="text-xs font-medium text-[#008972] hover:underline cursor-pointer"
              >
                View all ({booking.assignmentHistory?.length})
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100">
            {recentHistory.map((h, i) => (
              <div key={h.id || i} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                <div className="text-slate-700">
                  <span className="font-semibold text-slate-900">
                    {(h.eventType || h.action || 'Assignment Event').replace(/_/g, ' ')}
                  </span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span>
                    To <strong>{h.assignedTeamMemberNameSnapshot || h.assignedToUserNameSnapshot || h.assignedToStaffName || h.agentNameSnapshot || 'Member'}</strong>
                  </span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-500">by {h.assignedByUserNameSnapshot || 'Admin'}</span>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                  {h.timestamp ? new Date(h.timestamp).toLocaleString() : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Governance & Rules Note */}
      <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 text-xs text-slate-600 flex items-start gap-2.5">
        <Info className="w-4 h-4 text-[#008972] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="text-slate-800">Operational Ownership Rules:</strong> The assigned internal team member is accountable for supplier confirmations within the 12-hour SLA window, voucher dispatch, and payment tracking. External B2B agents cannot reassign internal owners.
        </p>
      </div>

      {/* MODAL 1: Assign B2B Agent */}
      {isAssignAgentModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4 border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#008972]" />
                Assign B2B Agent Partner
              </h3>
              <button type="button" onClick={() => setIsAssignAgentModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Select Approved B2B Agent</label>
                <select
                  value={selectedAgentId}
                  onChange={e => setSelectedAgentId(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 font-medium focus:outline-none focus:border-[#008972]"
                >
                  <option value="">-- Choose Agent --</option>
                  {b2bAgents.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.agencyName || 'Agency'}) • {a.email}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Assignment Notes (Optional)</label>
                <textarea
                  value={agentAssignmentNotes}
                  onChange={e => setAgentAssignmentNotes(e.target.value)}
                  placeholder="e.g. Assigned per partner phone confirmation..."
                  className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-800 text-xs focus:outline-none focus:border-[#008972] h-20"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsAssignAgentModalOpen(false)}
                className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAssignAgent}
                disabled={!selectedAgentId}
                className="px-4 py-2 rounded-xl bg-[#008972] hover:bg-[#007360] text-white font-semibold text-xs disabled:opacity-50 cursor-pointer"
              >
                Confirm Agent Assignment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: Assign Internal Team Member */}
      {isAssignTeamModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4 border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-sky-600" />
                Assign Operational Owner
              </h3>
              <button type="button" onClick={() => setIsAssignTeamModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Select Internal Staff Member</label>
                <select
                  value={selectedTeamMemberId}
                  onChange={e => setSelectedTeamMemberId(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 font-medium focus:outline-none focus:border-[#008972]"
                >
                  <option value="">-- Choose Team Member --</option>
                  {internalTeamMembers.length === 0 ? (
                    <option value="" disabled>No active team members available</option>
                  ) : (
                    internalTeamMembers.map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.role}) • {m.email}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Operational Handover Notes</label>
                <textarea
                  value={teamMemberNotes}
                  onChange={e => setTeamMemberNotes(e.target.value)}
                  placeholder="e.g. VIP client traveling next week. Hotel allotment held under ref #9041..."
                  className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-800 text-xs focus:outline-none focus:border-[#008972] h-20"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsAssignTeamModalOpen(false)}
                className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAssignTeamMember}
                disabled={!selectedTeamMemberId}
                className="px-4 py-2 rounded-xl bg-[#008972] hover:bg-[#007360] text-white font-semibold text-xs disabled:opacity-50 cursor-pointer"
              >
                Confirm Ownership Assignment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: Assignment History Audit */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl space-y-4 border border-slate-200 max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <History className="w-4 h-4 text-slate-700" />
                Assignment &amp; Ownership History Log
              </h3>
              <button type="button" onClick={() => setShowHistoryModal(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-2.5 pr-1 flex-1">
              {booking.assignmentHistory && booking.assignmentHistory.length > 0 ? (
                booking.assignmentHistory.map((h, i) => (
                  <div key={i} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{(h.eventType || h.action || 'Assignment Event').replace(/_/g, ' ')}</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {h.timestamp ? new Date(h.timestamp).toLocaleString() : 'N/A'}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      <strong>Assigned To:</strong> {h.assignedTeamMemberNameSnapshot || h.assignedToUserNameSnapshot || h.assignedToStaffName || h.agentNameSnapshot || 'Internal Member'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      <strong>Assigned By:</strong> {h.assignedByUserNameSnapshot || 'Administrator'}
                    </p>
                    {h.notes && (
                      <p className="text-[11px] text-slate-600 italic bg-white p-2 rounded-lg border border-slate-200/70 mt-1">
                        "{h.notes}"
                      </p>
                    )}
                  </div>
                ))
              ) : (
                <div className="text-center py-8 text-xs text-slate-400 space-y-2">
                  <History className="w-6 h-6 text-slate-300 mx-auto" />
                  <p>Initial assignment record established upon booking creation.</p>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 text-right shrink-0">
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs cursor-pointer"
              >
                Close History
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: Confirm Unassign B2B Agent */}
      {confirmUnassignAgentOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl space-y-4 border border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Unassign B2B Agent?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              The booking will no longer appear in this B2B agent&apos;s partner portal until reassigned.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmUnassignAgentOpen(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUnassignAgent}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                Unassign Agent
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 5: Confirm Release Operational Owner */}
      {confirmUnassignTeamOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl space-y-4 border border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Release Operational Owner?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Removing the operational owner will mark this booking as pending internal assignment.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmUnassignTeamOpen(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUnassignTeamMember}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                Release Owner
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
