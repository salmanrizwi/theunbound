import React, { useState } from 'react';
import {
  MapPin,
  Package,
  Layers,
  Compass,
  AlertCircle
} from 'lucide-react';
import {
  BusinessPerformanceData,
  DashboardNavigationFilter,
  PerformanceGranularity,
  formatReadableDateGB
} from '../../../services/dashboardMetricsService';
import { CurrencyCode } from '../../../types';
import { CurrencyEngine } from '../../../services/currencyEngine';

interface BusinessPerformanceSectionProps {
  performance: BusinessPerformanceData;
  onSelectGranularity: (granularity: PerformanceGranularity) => void;
  baseCurrency: CurrencyCode;
  isAuthorizedForFinance: boolean;
  columnSpan?: 'full' | 'half';
  isLoading?: boolean;
  errorMessage?: string | null;
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

const INTERVAL_OPTIONS: { id: PerformanceGranularity; label: string }[] = [
  { id: 'DAILY', label: 'Daily' },
  { id: 'WEEKLY', label: 'Weekly' },
  { id: 'MONTHLY', label: 'Monthly' },
  { id: 'QUARTERLY', label: 'Quarterly' },
  { id: 'YEARLY', label: 'Yearly' }
];

export const BusinessPerformanceSection: React.FC<BusinessPerformanceSectionProps> = ({
  performance,
  onSelectGranularity,
  baseCurrency,
  isAuthorizedForFinance,
  columnSpan = 'full',
  isLoading = false,
  errorMessage = null
}) => {
  const [activeRankingsTab, setActiveRankingsTab] = useState<'DESTINATIONS' | 'PRODUCTS'>('DESTINATIONS');
  const fx = CurrencyEngine.getInstance();
  const { timeline, funnel, rankings, granularity, reportingContext } = performance;

  const totalLeadsInWindow = timeline.reduce((s, b) => s + b.leadsCount, 0);
  const totalQuotesInWindow = timeline.reduce((s, b) => s + b.quotesCount, 0);
  const totalBookingsInWindow = timeline.reduce((s, b) => s + b.bookingsCount, 0);
  const hasAnyActivity =
    totalLeadsInWindow > 0 || totalQuotesInWindow > 0 || totalBookingsInWindow > 0;

  const maxBucketValue = Math.max(
    ...timeline.map((t) => Math.max(t.bookingsCount, t.leadsCount, t.quotesCount)),
    1
  );

  if (errorMessage) {
    return (
      <div className="p-5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-3 text-xs text-rose-800">
        <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
        <div>
          <div className="font-bold">Reporting query unavailable</div>
          <div className="text-rose-700 mt-0.5">{errorMessage}</div>
        </div>
      </div>
    );
  }

  return (
    <div id="cms-business-performance-section" className="space-y-5">
      {/* Central Reporting Context Bar + Synchronized 5-Interval Selector */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200/80 self-start">
          {INTERVAL_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              id={`granularity-toggle-${opt.id.toLowerCase()}`}
              onClick={() => onSelectGranularity(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                granularity === opt.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 tabular-nums">
          <span>
            Window:{' '}
            <strong className="text-slate-800 font-semibold">
              {formatReadableDateGB(reportingContext.startDate)} – {formatReadableDateGB(reportingContext.endDate)}
            </strong>
          </span>
          <span>·</span>
          <span>{reportingContext.bucketCount} buckets</span>
          <span>·</span>
          <span>TZ: {reportingContext.timezone}</span>
          <span>·</span>
          <span>Cancelled excluded</span>
          {performance.hasUnavailableRates && (
            <span className="text-amber-700 font-semibold">
              · {performance.unavailableCount} FX rate(s) N/A
            </span>
          )}
        </div>
      </div>

      {/* Synchronized Interval Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
          <div className="text-[11px] font-medium text-slate-500">Leads in Window</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">{funnel.leads}</div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Lead conversion: {performance.leadConversionRate}%
          </div>
        </div>
        <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
          <div className="text-[11px] font-medium text-slate-500">Quotations Created</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">{funnel.quotes}</div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {funnel.sharedQuotes} shared · {performance.quoteConversionRate}% booked
          </div>
        </div>
        <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
          <div className="text-[11px] font-medium text-slate-500">Active Bookings</div>
          <div className="text-lg font-bold text-[#008972] tabular-nums mt-0.5">{funnel.bookings}</div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Overall lead → booking: {funnel.overallConversionRate}%
          </div>
        </div>
        <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
          <div className="text-[11px] font-medium text-slate-500">Confirmed Value</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
            {isAuthorizedForFinance && performance.totalConfirmedRevenue !== undefined
              ? fx.format(performance.totalConfirmedRevenue, baseCurrency)
              : 'Restricted'}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Confirmed bookings in window
          </div>
        </div>
      </div>

      {/* Trajectory Bar Chart */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-4 font-medium text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-slate-800" />
              <span>Leads ({totalLeadsInWindow})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-slate-400" />
              <span>Quotes ({totalQuotesInWindow})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#00C6A6]" />
              <span>Bookings ({totalBookingsInWindow})</span>
            </span>
          </div>
          <span className="text-[11px] text-slate-400">
            Date basis: created timestamp per entity
          </span>
        </div>

        {isLoading ? (
          <div className="h-44 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-center text-xs text-slate-500">
            Calculating interval buckets...
          </div>
        ) : !hasAnyActivity ? (
          <div className="py-10 rounded-xl bg-slate-50/70 border border-slate-200/70 text-center space-y-1">
            <div className="text-xs font-semibold text-slate-700">
              No leads, quotations, or bookings recorded in this {granularity.toLowerCase()} window
            </div>
            <div className="text-[11px] text-slate-500">
              Switch to Monthly, Quarterly, or Yearly to inspect longer historical trends.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto pb-1">
            <div className="min-w-[540px] flex items-end justify-between gap-2 h-44 pt-8 px-2 border-b border-slate-200/80">
              {timeline.map((bucket) => {
                const lHeight = bucket.leadsCount > 0 ? Math.max(8, Math.round((bucket.leadsCount / maxBucketValue) * 112)) : 3;
                const qHeight = bucket.quotesCount > 0 ? Math.max(8, Math.round((bucket.quotesCount / maxBucketValue) * 112)) : 3;
                const bHeight = bucket.bookingsCount > 0 ? Math.max(8, Math.round((bucket.bookingsCount / maxBucketValue) * 112)) : 3;

                return (
                  <div
                    key={bucket.key}
                    className="flex-1 flex flex-col items-center gap-1.5 group relative min-w-[36px]"
                  >
                    {/* Hover Tooltip */}
                    <div className="absolute -top-11 z-20 hidden group-hover:flex flex-col items-center bg-slate-900 text-white text-[10px] px-2.5 py-1 rounded-lg shadow-lg pointer-events-none whitespace-nowrap tabular-nums">
                      <div className="font-bold">{bucket.label}</div>
                      <div className="text-slate-300">
                        {bucket.leadsCount} Leads · {bucket.quotesCount} Quotes · {bucket.bookingsCount} Bookings
                        {isAuthorizedForFinance && bucket.bookingsValue > 0 && ` · ${fx.format(bucket.bookingsValue, baseCurrency)}`}
                      </div>
                    </div>

                    <div className="w-full flex items-end justify-center gap-1">
                      <div
                        style={{ height: `${lHeight}px` }}
                        className={`w-2 rounded-t-xs transition-all ${
                          bucket.leadsCount > 0 ? 'bg-slate-800 group-hover:bg-slate-700' : 'bg-slate-200'
                        }`}
                      />
                      <div
                        style={{ height: `${qHeight}px` }}
                        className={`w-2 rounded-t-xs transition-all ${
                          bucket.quotesCount > 0 ? 'bg-slate-400 group-hover:bg-slate-500' : 'bg-slate-200'
                        }`}
                      />
                      <div
                        style={{ height: `${bHeight}px` }}
                        className={`w-2 rounded-t-xs transition-all ${
                          bucket.bookingsCount > 0 ? 'bg-[#00C6A6] group-hover:bg-[#00a88d]' : 'bg-slate-200'
                        }`}
                      />
                    </div>

                    <span className="text-[10px] font-medium text-slate-500 truncate w-full text-center tabular-nums">
                      {bucket.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Synchronized Funnel + Destination / Product Demand */}
      <div className={columnSpan === 'half' ? 'grid grid-cols-1 gap-4' : 'grid grid-cols-1 lg:grid-cols-12 gap-5'}>
        {/* Conversion Funnel */}
        <div
          className={`${
            columnSpan === 'half' ? '' : 'lg:col-span-5'
          } bg-slate-50/70 rounded-xl border border-slate-200/80 p-4 space-y-3`}
        >
          <div className="flex items-center justify-between border-b border-slate-200/70 pb-2.5">
            <div>
              <h3 className="text-xs font-bold text-slate-900">Lead-to-Booking Conversion Funnel</h3>
              <p className="text-[11px] text-slate-500">Unique leads · non-cancelled bookings</p>
            </div>
            <span className="text-xs font-bold text-[#008972] tabular-nums">
              {funnel.overallConversionRate}% overall
            </span>
          </div>

          <div className="space-y-2.5 text-xs">
            {[
              {
                step: '1. Inbound Leads (Unique)',
                count: funnel.leads,
                pct: 100,
                barClass: 'bg-slate-800',
                transition: `↓ ${funnel.leadToQuoteRate}% quoted · ${funnel.dropOffs?.leadToQuote ?? 0} drop-off`
              },
              {
                step: '2. Quotations Generated',
                count: funnel.quotes,
                pct: funnel.leads > 0 ? Math.min(100, Math.round(((funnel.quotedLeads ?? funnel.quotes) / funnel.leads) * 100)) : 0,
                barClass: 'bg-slate-600',
                transition: `↓ ${funnel.quoteToSharedRate}% shared · ${funnel.dropOffs?.quoteToShared ?? 0} not yet shared`
              },
              {
                step: '3. Shared Quotations',
                count: funnel.sharedQuotes,
                pct: funnel.quotes > 0 ? funnel.quoteToSharedRate : 0,
                barClass: 'bg-slate-500',
                transition: `↓ ${funnel.sharedToAcceptedRate}% accepted · ${funnel.dropOffs?.sharedToAccepted ?? 0} pending / lost`
              },
              {
                step: '4. Active Bookings',
                count: funnel.bookings,
                pct: funnel.overallConversionRate,
                barClass: 'bg-[#00C6A6]',
                transition: null
              }
            ].map((stage) => (
              <div key={stage.step} className="space-y-1.5">
                <div className="bg-white p-2.5 rounded-lg border border-slate-200/80 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700">{stage.step}</span>
                    <span className="font-bold text-slate-900 tabular-nums">{stage.count}</span>
                  </div>
                  <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${stage.count > 0 ? Math.max(6, stage.pct) : 0}%` }}
                      className={`${stage.barClass} h-full rounded-full transition-all`}
                    />
                  </div>
                </div>
                {stage.transition && (
                  <div className="text-[11px] text-slate-500 text-center tabular-nums">
                    {stage.transition}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Synchronized Destination & Product Demand */}
        <div
          className={`${
            columnSpan === 'half' ? '' : 'lg:col-span-7'
          } bg-slate-50/70 rounded-xl border border-slate-200/80 p-4 space-y-4`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5">
            <div>
              <h3 className="text-xs font-bold text-slate-900">Top Destinations & Product Demand</h3>
              <p className="text-[11px] text-slate-500">Synchronized with selected interval</p>
            </div>
            <div className="flex items-center gap-1 bg-white p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setActiveRankingsTab('DESTINATIONS')}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  activeRankingsTab === 'DESTINATIONS'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Destinations
              </button>
              <button
                type="button"
                onClick={() => setActiveRankingsTab('PRODUCTS')}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  activeRankingsTab === 'PRODUCTS'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Products & Categories
              </button>
            </div>
          </div>

          {activeRankingsTab === 'DESTINATIONS' ? (
            <div className="space-y-4">
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#008972]" />
                  <span>Top Booked Destinations</span>
                </h4>
                {rankings.topBookedDestinations.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200/70">
                    No active bookings in this interval.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 bg-white rounded-lg border border-slate-200/70">
                    {rankings.topBookedDestinations.map((d, i) => (
                      <div key={d.destination} className="px-3 py-2 flex items-center justify-between text-xs gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-semibold text-slate-400 w-4 tabular-nums">
                            {i + 1}.
                          </span>
                          <span className="font-semibold text-slate-900 truncate">{d.destination}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                          <span className="font-semibold text-[#008972]">{d.count} bookings</span>
                          {isAuthorizedForFinance && d.value > 0 && (
                            <span className="text-slate-500 font-mono text-[11px]">
                              {fx.format(d.value, baseCurrency)}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-slate-500" />
                  <span>Top Quoted Destinations</span>
                </h4>
                {rankings.topQuotedDestinations.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200/70">
                    No quotations in this interval.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {rankings.topQuotedDestinations.map((d) => (
                      <div
                        key={d.destination}
                        className="px-3 py-2 bg-white rounded-lg border border-slate-200/70 text-xs flex items-center justify-between gap-2"
                      >
                        <span className="font-semibold text-slate-800 truncate">{d.destination}</span>
                        <span className="font-bold text-slate-900 tabular-nums shrink-0">{d.count} quotes</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5 text-[#008972]" />
                  <span>Top Quoted Products</span>
                </h4>
                {rankings.topRequestedProducts.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200/70">
                    No product quotations in this interval.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 bg-white rounded-lg border border-slate-200/70">
                    {rankings.topRequestedProducts.map((p, i) => (
                      <div key={p.productName} className="px-3 py-2 flex items-center justify-between text-xs gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-semibold text-slate-400 w-4 tabular-nums">
                            {i + 1}.
                          </span>
                          <span className="font-semibold text-slate-900 truncate">{p.productName}</span>
                          <span className="text-[11px] text-slate-500 shrink-0">· {p.category}</span>
                        </div>
                        <span className="font-bold text-[#008972] tabular-nums shrink-0">{p.count} quoted</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-500" />
                  <span>Top Booked Product Categories</span>
                </h4>
                {rankings.topBookedCategories.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200/70">
                    No booked service categories in this interval.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {rankings.topBookedCategories.map((c) => (
                      <div
                        key={c.category}
                        className="px-3 py-2 bg-white rounded-lg border border-slate-200/70 text-xs flex items-center justify-between gap-2"
                      >
                        <span className="font-semibold text-slate-800 truncate">{c.category}</span>
                        <span className="font-bold text-[#008972] tabular-nums shrink-0">{c.count} items</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
