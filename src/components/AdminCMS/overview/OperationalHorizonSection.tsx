import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Search,
  ExternalLink,
  ChevronRight,
  X
} from 'lucide-react';
import { Booking, CalendarTask, Hotel, Product } from '../../../types';
import {
  executeOperationalHorizonQuery,
  encodeOffsetCursor
} from '../../../services/bookingManagementEngine';
import type { HorizonDatePreset } from '../../Bookings/horizon/horizonTypes';
import {
  DashboardNavigationFilter,
  formatLocalIsoDate,
  formatReadableDateGB
} from '../../../services/dashboardMetricsService';

interface OperationalHorizonSectionProps {
  bookings: Booking[];
  tasks: CalendarTask[];
  products: Product[];
  hotels: Hotel[];
  canViewInternalCosts: boolean;
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
}

const DATE_PRESETS: { id: HorizonDatePreset; label: string }[] = [
  { id: 'TODAY', label: 'Today' },
  { id: 'TOMORROW', label: 'Tomorrow' },
  { id: 'NEXT_7_DAYS', label: 'Next 7 Days' },
  { id: 'UPCOMING', label: 'Upcoming' },
  { id: 'CUSTOM', label: 'Custom Range' }
];

const PAGE_SIZE = 10;

export const OperationalHorizonSection: React.FC<OperationalHorizonSectionProps> = ({
  bookings,
  tasks,
  products,
  hotels,
  canViewInternalCosts,
  onNavigate
}) => {
  const [datePreset, setDatePreset] = useState<HorizonDatePreset>('NEXT_7_DAYS');
  const [customFrom, setCustomFrom] = useState<string>(() => formatLocalIsoDate(new Date()));
  const [customTo, setCustomTo] = useState<string>(() => formatLocalIsoDate(new Date()));
  const [productCategory, setProductCategory] = useState<string>('ALL');
  const [destination, setDestination] = useState<string>('ALL');
  const [hub, setHub] = useState<string>('ALL');
  const [supplierId, setSupplierId] = useState<string>('ALL');
  const [confirmationStatus, setConfirmationStatus] = useState<string>('ALL');
  const [operationalStatus, setOperationalStatus] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const activeBookings = useMemo(
    () =>
      (bookings || []).filter(
        (b) =>
          b &&
          !b.isDeleted &&
          !b.isArchived &&
          String(b.status || '').toUpperCase() !== 'CANCELLED'
      ),
    [bookings]
  );

  const horizonResult = useMemo(() => {
    const offset = (page - 1) * PAGE_SIZE;
    return executeOperationalHorizonQuery(
      activeBookings,
      tasks,
      products,
      hotels,
      {
        datePreset,
        dateFrom: datePreset === 'CUSTOM' ? customFrom : undefined,
        dateTo: datePreset === 'CUSTOM' ? customTo : undefined,
        productCategory,
        destination,
        hub,
        supplierId,
        confirmationStatus,
        operationalStatus,
        search,
        pageSize: PAGE_SIZE,
        cursor: offset > 0 ? encodeOffsetCursor(offset) : null
      },
      {
        canViewInternalCosts
      }
    );
  }, [
    bookings,
    tasks,
    products,
    hotels,
    datePreset,
    customFrom,
    customTo,
    productCategory,
    destination,
    hub,
    supplierId,
    confirmationStatus,
    operationalStatus,
    search,
    page,
    canViewInternalCosts
  ]);

  const totalPages = Math.max(1, Math.ceil(horizonResult.totalCount / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  const hasActiveFilters =
    productCategory !== 'ALL' ||
    destination !== 'ALL' ||
    hub !== 'ALL' ||
    supplierId !== 'ALL' ||
    confirmationStatus !== 'ALL' ||
    operationalStatus !== 'ALL' ||
    search.trim().length > 0;

  const resetFilters = () => {
    setProductCategory('ALL');
    setDestination('ALL');
    setHub('ALL');
    setSupplierId('ALL');
    setConfirmationStatus('ALL');
    setOperationalStatus('ALL');
    setSearch('');
    setPage(1);
  };

  const categoryReviewCount = horizonResult.items.filter((i) => i.categoryReviewRequired).length;

  return (
    <div id="cms-operational-horizon-section" className="space-y-4">
      {/* Top Row: Date Presets + Open Full Dispatch Desk */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {DATE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              id={`horizon-date-preset-${preset.id.toLowerCase()}`}
              onClick={() => {
                setDatePreset(preset.id);
                setPage(1);
              }}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                datePreset === preset.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-slate-500 tabular-nums">
            <strong className="text-slate-900 font-semibold">{horizonResult.totalCount}</strong> scheduled item(s)
            {' · '}
            <strong className="text-slate-800 font-semibold">
              {horizonResult.metrics.confirmedCount ?? 0}
            </strong>{' '}
            confirmed
            {' · '}
            <strong
              className={
                (horizonResult.metrics.unallocatedCount ?? 0) > 0
                  ? 'text-rose-700 font-semibold'
                  : 'text-slate-700 font-semibold'
              }
            >
              {horizonResult.metrics.unallocatedCount ?? 0} unallocated
            </strong>
          </span>

          <button
            type="button"
            id="horizon-open-dispatch-desk-btn"
            onClick={() =>
              onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS', undefined, {
                bookingViewMode: 'HORIZON'
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 font-semibold cursor-pointer"
          >
            <span>Open Dispatch Desk</span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </button>
        </div>
      </div>

      {/* Custom Date Range Pickers */}
      {datePreset === 'CUSTOM' && (
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/80 flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-2 font-semibold text-slate-600">
            <span>Service Date From</span>
            <input
              type="date"
              value={customFrom}
              onChange={(e) => {
                setCustomFrom(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 tabular-nums"
            />
          </label>
          <label className="flex items-center gap-2 font-semibold text-slate-600">
            <span>To</span>
            <input
              type="date"
              value={customTo}
              onChange={(e) => {
                setCustomTo(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 tabular-nums"
            />
          </label>
        </div>
      )}

      {/* Filter Bar: Exact Product Management Category + Destination + Hub + Supplier + Statuses + Search */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2">
        <div className="relative xl:col-span-2">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            id="horizon-dashboard-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search booking, guest, service, supplier..."
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-[#00C6A6] outline-hidden"
          />
        </div>

        <select
          id="horizon-filter-category"
          aria-label="Filter by Product Management Category"
          value={productCategory}
          onChange={(e) => {
            setProductCategory(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
        >
          <option value="ALL">All Categories</option>
          {horizonResult.categoryOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label} ({opt.count})
            </option>
          ))}
        </select>

        <select
          id="horizon-filter-destination"
          aria-label="Filter by Destination"
          value={destination}
          onChange={(e) => {
            setDestination(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
        >
          <option value="ALL">All Destinations</option>
          {horizonResult.facets.destinations.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        <select
          id="horizon-filter-hub"
          aria-label="Filter by Hub"
          value={hub}
          onChange={(e) => {
            setHub(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
        >
          <option value="ALL">All Hubs</option>
          {horizonResult.facets.hubs.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>

        <select
          id="horizon-filter-supplier"
          aria-label="Filter by Supplier"
          value={supplierId}
          onChange={(e) => {
            setSupplierId(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
        >
          <option value="ALL">All Suppliers</option>
          <option value="UNALLOCATED">Unallocated</option>
          {horizonResult.facets.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          id="horizon-filter-confirmation"
          aria-label="Filter by Confirmation Status"
          value={confirmationStatus}
          onChange={(e) => {
            setConfirmationStatus(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
        >
          <option value="ALL">All Confirmations</option>
          {horizonResult.facets.confirmationStatuses.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </div>

      {/* Secondary Row: Operational Status + Reset + Category Review Notice */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            id="horizon-filter-opstatus"
            aria-label="Filter by Operational Status"
            value={operationalStatus}
            onChange={(e) => {
              setOperationalStatus(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:bg-white focus:border-[#00C6A6] outline-hidden cursor-pointer"
          >
            <option value="ALL">All Operational Statuses</option>
            {horizonResult.facets.operationalStatuses.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Clear filters</span>
            </button>
          )}
        </div>

        {categoryReviewCount > 0 && (
          <div className="inline-flex items-center gap-1.5 text-amber-800 font-medium">
            <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
            <span>{categoryReviewCount} service(s) flagged for missing Product Category</span>
          </div>
        )}
      </div>

      {/* 12-Column Operational Schedule Table (NEVER auto-opens on row click) */}
      {horizonResult.items.length === 0 ? (
        <div className="py-10 px-4 text-center rounded-xl bg-slate-50/70 border border-slate-200/70 space-y-1">
          <div className="text-xs font-semibold text-slate-800">
            No scheduled services in this operational window
          </div>
          <p className="text-[11px] text-slate-500">
            Switch to Upcoming or adjust category, destination, or supplier filters to inspect scheduled ground services.
          </p>
        </div>
      ) : (
        <div className="border border-slate-200/90 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-2.5 px-3 whitespace-nowrap">Service Date</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Time</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Booking ID</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Traveller / Client</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Product / Service</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Product Category</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Destination / Hub</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Pax (A/C/I)</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Supplier</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Confirmation</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Operational Status</th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {horizonResult.items.map((item) => {
                  const isUnallocated = !item.supplierId && item.supplierName === 'Unallocated';
                  const isConfirmed = item.confirmationStatus === 'Confirmed';

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums font-medium text-slate-800">
                        {formatReadableDateGB(item.serviceDate)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-600">
                        {item.time}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono font-semibold text-slate-900">
                        {item.bookingReference}
                      </td>
                      <td className="py-2.5 px-3 min-w-[140px]">
                        <div className="font-semibold text-slate-900 truncate max-w-[170px]">
                          {item.clientName}
                        </div>
                        {item.agencyName && (
                          <div className="text-[11px] text-slate-500 truncate max-w-[170px]">
                            {item.agencyName}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 min-w-[170px]">
                        <div className="font-semibold text-slate-900 truncate max-w-[220px]">
                          {item.productName}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {item.categoryReviewRequired ? (
                          <span
                            className="text-amber-800 font-semibold"
                            title={item.categoryReviewReason || 'Missing authoritative Product Management category'}
                          >
                            Category Missing (Review)
                          </span>
                        ) : (
                          <span className="font-medium text-slate-800">
                            {item.productCategoryLabel}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">
                        {item.destination}
                        {item.hub && item.hub !== '—' && item.hub !== item.destination ? (
                          <span className="text-slate-400"> · {item.hub}</span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-700">
                        {item.adults}A / {item.children}C / {item.infants}I
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            isUnallocated
                              ? 'text-rose-700 font-semibold'
                              : 'text-slate-800 font-medium'
                          }
                        >
                          {item.supplierName}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            isConfirmed
                              ? 'text-[#008972] font-semibold'
                              : item.confirmationStatus === 'Supplier Reconfirmation Required'
                                ? 'text-rose-700 font-semibold'
                                : 'text-amber-700 font-semibold'
                          }
                        >
                          {item.confirmationStatus}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">
                        {item.operationalStatus}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate('BOOKING_MANAGEMENT', 'BOOKINGS', item.bookingId)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-900 hover:border-slate-900 text-slate-700 hover:text-white text-[11px] font-semibold transition-colors cursor-pointer"
                        >
                          <span>Open Booking</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          {horizonResult.totalCount > PAGE_SIZE && (
            <div className="px-3.5 py-2.5 bg-slate-50 border-t border-slate-200/80 flex items-center justify-between text-xs text-slate-600 tabular-nums">
              <span>
                Showing {(safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, horizonResult.totalCount)} of {horizonResult.totalCount} scheduled services
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer font-semibold"
                >
                  Previous
                </button>
                <span className="px-2 font-semibold text-slate-700">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer font-semibold"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
