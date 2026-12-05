import React from 'react';
import { Clock, ArrowRight } from 'lucide-react';
import { AuditLog } from '../../../types';
import { DashboardNavigationFilter } from '../../../services/dashboardMetricsService';

interface AuditStreamSectionProps {
  auditLogs: AuditLog[];
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

export const AuditStreamSection: React.FC<AuditStreamSectionProps> = ({
  auditLogs,
  onNavigate
}) => {
  return (
    <div id="cms-audit-stream-section" className="space-y-3">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-500 tabular-nums">
          Showing latest {Math.min(8, auditLogs.length)} of {auditLogs.length} logged event(s)
        </span>
        <button
          type="button"
          onClick={() => onNavigate('DATABASE_MANAGEMENT', 'AUDIT_TRAIL')}
          className="font-semibold text-[#008972] hover:underline inline-flex items-center gap-1 cursor-pointer"
        >
          <span>Full Audit Log</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {auditLogs.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500 bg-slate-50/70 rounded-xl border border-slate-200/70">
          No operational audit events recorded yet in this session.
        </div>
      ) : (
        <div className="border border-slate-200/80 rounded-xl overflow-hidden divide-y divide-slate-100">
          {auditLogs.slice(0, 8).map((log, idx) => {
            const timeStr = log.timestamp
              ? new Date(log.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit'
                })
              : 'Just now';

            return (
              <div
                key={`audit-${log.id || 'entry'}-${log.timestamp || idx}-${idx}`}
                className="px-4 py-3 bg-white hover:bg-slate-50/60 flex items-start justify-between gap-3 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Clock className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {log.action || 'System Update'}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      {log.details || log.entityId || 'Operational record updated'}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] font-medium text-slate-700">
                    {log.userName || log.userEmail || 'System'}
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">{timeStr}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
