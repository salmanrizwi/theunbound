import React, { useState } from 'react';
import { Sparkles, ChevronRight } from 'lucide-react';
import { SALES_TEMPLATES, SalesTemplate } from './taskConstants';

interface TaskTemplatesBarProps {
  onSelectTemplate: (tmpl: SalesTemplate) => void;
}

export const TaskTemplatesBar: React.FC<TaskTemplatesBarProps> = ({ onSelectTemplate }) => {
  const [activeCategory, setActiveCategory] = useState<'ALL' | 'SALES_FUNNEL' | 'OPERATIONS' | 'FINANCE'>('ALL');

  const filtered = activeCategory === 'ALL'
    ? SALES_TEMPLATES
    : SALES_TEMPLATES.filter(t => t.category === activeCategory);

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#00C6A6]/10 text-[#008f77] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Quick Task Templates</h3>
            <p className="text-xs text-slate-500">Create common sales, booking, and guest follow-up tasks in one click</p>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1 bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 overflow-x-auto max-w-full">
          {[
            { id: 'ALL', label: 'All' },
            { id: 'SALES_FUNNEL', label: 'Sales Funnel' },
            { id: 'OPERATIONS', label: 'Operations' },
            { id: 'FINANCE', label: 'Finance' }
          ].map(c => (
            <button
              key={c.id}
              type="button"
              onClick={() => setActiveCategory(c.id as any)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                activeCategory === c.id
                  ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Templates Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {filtered.slice(0, 8).map(tmpl => (
          <button
            key={tmpl.id}
            type="button"
            onClick={() => onSelectTemplate(tmpl)}
            className="p-3.5 bg-slate-50/60 hover:bg-white border border-slate-200/80 hover:border-[#00C6A6]/60 rounded-xl text-left transition-all cursor-pointer group flex flex-col justify-between gap-2.5 hover:shadow-xs"
          >
            <div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 mb-1.5">
                <span className="font-medium text-[#008f77] truncate">
                  {tmpl.badge}
                </span>
                <span className="text-slate-400 tabular-nums shrink-0">Within {tmpl.completeWithinHours}h</span>
              </div>
              <h4 className="text-[13px] font-semibold text-slate-900 group-hover:text-[#008f77] transition-colors line-clamp-1">
                {tmpl.name}
              </h4>
              <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                {tmpl.defaultNotes}
              </p>
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-200/60">
              <span className="capitalize">{tmpl.relatedType.toLowerCase()} record</span>
              <span className="text-[#008f77] font-semibold flex items-center gap-0.5 group-hover:translate-x-0.5 transition-transform">
                <span>Use</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
