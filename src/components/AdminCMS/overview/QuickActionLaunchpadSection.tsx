import React from 'react';
import {
  Plus,
  Users,
  FileText,
  Layers,
  Building2,
  Zap,
  Download,
  ArrowRight
} from 'lucide-react';
import { User } from '../../../types';
import { DashboardNavigationFilter } from '../../../services/dashboardMetricsService';

interface QuickActionLaunchpadSectionProps {
  currentUser: User | null;
  columnSpan?: 'full' | 'half';
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

interface QuickActionDefinition {
  id: string;
  group: 'OPERATIONS' | 'ADMINISTRATION';
  title: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresAdmin?: boolean;
  action: () => void;
}

export const QuickActionLaunchpadSection: React.FC<QuickActionLaunchpadSectionProps> = ({
  currentUser,
  columnSpan = 'full',
  onNavigate
}) => {
  const isAdmin =
    !currentUser ||
    currentUser.role === 'ADMIN' ||
    (currentUser.role as string) === 'SUPER_ADMIN';

  const allActions: QuickActionDefinition[] = [
    {
      id: 'qa-booking',
      group: 'OPERATIONS',
      title: 'New Booking',
      desc: 'Create or manage operational reservation',
      icon: Plus,
      action: () => onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS')
    },
    {
      id: 'qa-lead',
      group: 'OPERATIONS',
      title: 'Add Lead',
      desc: 'Log new B2B inquiry into CRM pipeline',
      icon: Users,
      action: () => onNavigate('LEAD_MANAGEMENT', 'LEADS')
    },
    {
      id: 'qa-quote',
      group: 'OPERATIONS',
      title: 'Create Quotation',
      desc: 'Open B2B quotation builder workspace',
      icon: FileText,
      action: () => onNavigate('LEAD_MANAGEMENT', 'BUILDER')
    },
    {
      id: 'qa-product',
      group: 'OPERATIONS',
      title: 'Add Product',
      desc: 'Configure tours, transfers, tickets & yachts',
      icon: Layers,
      action: () => onNavigate('PRODUCT_MANAGEMENT', 'PRODUCTS')
    },
    {
      id: 'qa-supplier',
      group: 'ADMINISTRATION',
      title: 'Add Supplier',
      desc: 'Onboard ground DMC & service partners',
      icon: Building2,
      action: () => onNavigate('SUPPLIER_MANAGEMENT', 'SUPPLIERS')
    },
    {
      id: 'qa-approvals',
      group: 'ADMINISTRATION',
      title: 'User Approvals',
      desc: 'Review pending B2B agent & staff access',
      icon: Zap,
      requiresAdmin: true,
      action: () => onNavigate('ACCOUNT_MANAGEMENT', 'USERS')
    },
    {
      id: 'qa-exports',
      group: 'ADMINISTRATION',
      title: 'Export Reports',
      desc: 'Access financials, ledgers & audit exports',
      icon: Download,
      action: () => onNavigate('FINANCIALS', 'OVERVIEW')
    }
  ];

  const visibleActions = allActions.filter((a) => !a.requiresAdmin || isAdmin);
  const opsActions = visibleActions.filter((a) => a.group === 'OPERATIONS');
  const adminActions = visibleActions.filter((a) => a.group === 'ADMINISTRATION');

  const gridClass =
    columnSpan === 'half'
      ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
      : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3';

  return (
    <div id="cms-quick-action-launchpad" className="space-y-4">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
          Sales & Ground Operations
        </div>
        <div className={gridClass}>
          {opsActions.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.action}
                className="group text-left p-3.5 rounded-xl border border-slate-200/80 bg-white hover:border-[#00C6A6]/60 hover:bg-[#00C6A6]/[0.03] transition-all cursor-pointer flex items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-600 group-hover:text-[#008972] group-hover:border-[#00C6A6]/40 flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{item.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{item.desc}</div>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#008972] shrink-0 mt-1 transition-colors" />
              </button>
            );
          })}
        </div>
      </div>

      {adminActions.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
            Partners & System Administration
          </div>
          <div className={columnSpan === 'half' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'grid grid-cols-1 sm:grid-cols-3 gap-3'}>
            {adminActions.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.action}
                  className="group text-left p-3.5 rounded-xl border border-slate-200/80 bg-white hover:border-[#00C6A6]/60 hover:bg-[#00C6A6]/[0.03] transition-all cursor-pointer flex items-start justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-600 group-hover:text-[#008972] group-hover:border-[#00C6A6]/40 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">{item.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{item.desc}</div>
                    </div>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#008972] shrink-0 mt-1 transition-colors" />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
