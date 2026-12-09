import React, { useState, useMemo } from 'react';
import { Booking, User, CurrencyCode } from '../../../types';
import { AppDatabase } from '../../../services/db';
import { formatCurrency, convertCurrency } from '../../../services/pricingEngine';
import { isInternalStaff } from '../../../services/permissionEngine';
import {
  getLatestBookingPricingSnapshot,
  resolveAdminManualDiscountPermissions,
  resolveAuthoritativeBookingFinancials
} from '../../../services/bookingManualDiscountEngine';
import { evaluateProformaInvoiceFreshness } from '../../../services/bookingOperationsSyncService';
import { PaymentProofsManager } from '../PaymentProofsManager';
import { BookingManualDiscountPanel } from '../../AdminCMS/BookingManualDiscountPanel';
import { 
  DollarSign, 
  CreditCard, 
  TrendingUp, 
  Receipt, 
  ArrowRight, 
  ShieldCheck, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  Coins, 
  FileText, 
  Calendar, 
  Lock, 
  Percent, 
  Plus, 
  X,
  ExternalLink,
  ChevronRight
} from 'lucide-react';

interface DeskFinancialsSectionProps {
  booking: Booking;
  currentUser: User | null;
  onNavigateToSection?: (section: any) => void;
  onRefresh: () => void;
}

export const DeskFinancialsSection: React.FC<DeskFinancialsSectionProps> = ({
  booking,
  currentUser,
  onNavigateToSection,
  onRefresh
}) => {
  const db = AppDatabase.getInstance();
  const isInternal = isInternalStaff(currentUser);

  const items = db.normalizeServiceItems(booking.items || [], booking);
  const discountPerms = useMemo(() => resolveAdminManualDiscountPermissions(currentUser), [currentUser]);
  const snapshots = useMemo(
    () => db.getBookingPricingSnapshots(booking.id),
    [db, booking.id, booking.updatedAt, booking.currentPricingSnapshotVersion]
  );
  const financials = useMemo(
    () => resolveAuthoritativeBookingFinancials(booking, snapshots),
    [booking, snapshots]
  );
  const latestSnapshot = financials.latestSnapshot;
  const paymentSummary = db.calculateBookingPaymentSummary(booking);

  // Central Pricing Authority values (zero independent UI margin calculation)
  const totalCommercialCost = financials.supplierNettCost;
  const totalSellingPrice = financials.revisedBookingAmount;
  const grossMargin = financials.remainingTheUnboundMargin;
  const grossMarginPercent = Math.round(financials.grossMarginPercent);
  const taxOnMargin = grossMargin > 0 ? Math.round(grossMargin * 0.18) : 0;
  const netMarginRealized = grossMargin - taxOnMargin;

  // Conversion Preview (e.g. from Native Currency to USD / EUR if different)
  const [targetDisplayCurrency, setTargetDisplayCurrency] = useState<CurrencyCode>('USD');
  const convertedSellingPrice = useMemo(() => {
    if (booking.currency === targetDisplayCurrency) return totalSellingPrice;
    try {
      return convertCurrency(totalSellingPrice, booking.currency || 'USD', targetDisplayCurrency);
    } catch {
      return totalSellingPrice;
    }
  }, [totalSellingPrice, booking.currency, targetDisplayCurrency]);

  // Adjustments & Refunds State
  const [isAdjustmentModalOpen, setIsAdjustmentModalOpen] = useState(false);
  const [adjustmentType, setAdjustmentType] = useState<'REFUND' | 'COMMERCIAL_CREDIT' | 'FEE_WAIVER' | 'SURCHARGE'>('REFUND');
  const [adjustmentAmount, setAdjustmentAmount] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');

  const handleAddAdjustment = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(adjustmentAmount);
    if (!amt || amt <= 0) return;

    db.recordBookingActivity({
      eventId: `act-adj-${Date.now()}`,
      bookingId: booking.id,
      eventType: 'PAYMENT_RECORDED',
      previousValue: paymentSummary.paidAmount,
      newValue: adjustmentType === 'REFUND' ? paymentSummary.paidAmount - amt : paymentSummary.paidAmount + amt,
      actorId: currentUser?.id || 'admin',
      actorRole: currentUser?.role || 'FINANCE',
      actorName: currentUser?.name || 'Finance Lead',
      timestamp: new Date().toISOString(),
      metadata: { type: adjustmentType, amount: amt, reason: adjustmentReason },
      description: `Financial Adjustment (${adjustmentType}): ${formatCurrency(amt, booking.currency)} - ${adjustmentReason}`
    }, currentUser);

    setIsAdjustmentModalOpen(false);
    setAdjustmentAmount('');
    setAdjustmentReason('');
    onRefresh();
  };

  const proformaInvoices = useMemo(() => {
    return db.getBookingInvoices(booking.id);
  }, [
    db,
    booking.id,
    booking.updatedAt,
    booking.currentPricingSnapshotVersion,
    booking.proformaInvoiceIds?.length,
    booking.activeProformaInvoiceId
  ]);

  const outdatedProformaCount = useMemo(() => {
    if (proformaInvoices.length === 0) return 0;
    const latestInv = proformaInvoices[0];
    return evaluateProformaInvoiceFreshness(latestInv, booking, proformaInvoices).isOutdated ? 1 : 0;
  }, [proformaInvoices, booking]);

  return (
    <div id="desk-financials-section" className="space-y-5">
      {/* Compact Financial Action Toolbar */}
      <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
            <Coins className="w-4 h-4 text-[#008972]" />
            Commercial Ledger
          </span>
          <span className="text-slate-300">·</span>
          <span className="font-mono text-slate-700 font-medium">Currency: {booking.currency || 'USD'}</span>
          <span className="text-slate-300">·</span>
          <span className="font-mono text-slate-500">Snapshot v{financials.latestSnapshotVersion}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigateToSection && (
            <button
              type="button"
              onClick={() => onNavigateToSection('PROFORMA_INVOICE')}
              className="px-3.5 py-2 rounded-xl bg-[#008972] hover:bg-[#007360] text-white text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Proforma Invoices ({proformaInvoices.length})</span>
            </button>
          )}

          {isInternal && (
            <button
              type="button"
              onClick={() => setIsAdjustmentModalOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition-colors inline-flex items-center cursor-pointer"
            >
              <span>Record Adjustment</span>
            </button>
          )}
        </div>
      </div>

      {/* Outdated Proforma Alert */}
      {outdatedProformaCount > 0 && isInternal && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                Existing Proforma Invoice Is Outdated After Pricing Revision (Snapshot v{financials.latestSnapshotVersion})
              </p>
              <p className="text-xs text-amber-800 mt-0.5">
                Historical invoices remain immutable. Generate a Revised Proforma Invoice for {formatCurrency(financials.revisedBookingAmount, financials.currency)}.
              </p>
            </div>
          </div>
          {onNavigateToSection && (
            <button
              type="button"
              onClick={() => onNavigateToSection('PROFORMA_INVOICE')}
              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
            >
              Issue Revised Proforma
            </button>
          )}
        </div>
      )}

      {/* 4 Core Financial Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-medium text-slate-500 block">
            {financials.hasManualDiscount ? `Revised Booking Amount (${financials.currency})` : `Total Selling Price (${financials.currency})`}
          </span>
          <div className="text-xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatCurrency(financials.revisedBookingAmount, financials.currency)}
          </div>
          {financials.hasManualDiscount ? (
            <div className="text-[11px] text-indigo-700 font-medium space-y-0.5 mt-1 tabular-nums">
              <div className="text-slate-400 line-through font-mono">
                Orig: {formatCurrency(financials.originalBookingAmount, financials.currency)}
              </div>
              <div>
                Discount: -{formatCurrency(financials.adminManualDiscountTotal, financials.currency)}
              </div>
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
              Snapshot v{financials.latestSnapshotVersion} · {items.length} line items
            </div>
          )}
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-medium text-slate-500 block">
            Amount Received (Verified)
          </span>
          <div className="text-xl font-semibold text-emerald-700 font-mono tabular-nums">
            {formatCurrency(financials.verifiedPaidAmount, financials.currency)}
          </div>
          <div className="text-[11px] text-emerald-700 font-medium flex items-center gap-1 mt-1 tabular-nums">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              {financials.revisedBookingAmount > 0
                ? Math.min(100, Math.round((financials.verifiedPaidAmount / financials.revisedBookingAmount) * 100))
                : 0}% collected
            </span>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-medium text-slate-500 block">
            {financials.isOverpaid ? 'Credit / Overpayment' : 'Balance Outstanding'}
          </span>
          <div
            className={`text-xl font-semibold font-mono tabular-nums ${
              financials.isOverpaid
                ? 'text-indigo-700'
                : financials.outstandingBalance > 0
                  ? 'text-amber-700'
                  : 'text-slate-400'
            }`}
          >
            {financials.isOverpaid
              ? `Credit ${formatCurrency(financials.creditBalance, financials.currency)}`
              : formatCurrency(financials.outstandingBalance, financials.currency)}
          </div>
          <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-1">
            <Clock className="w-3 h-3 text-slate-400" />
            <span>
              Status: <strong className="text-slate-700">{(financials.paymentStatus || 'PENDING_PAYMENT').replace(/_/g, ' ')}</strong>
            </span>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-1">
          <span className="text-[11px] font-medium text-slate-500 block">
            FX Display Preview
          </span>
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-semibold text-slate-900 font-mono tabular-nums truncate">
              {formatCurrency(convertedSellingPrice, targetDisplayCurrency)}
            </span>
            <select
              aria-label="Select FX preview currency"
              value={targetDisplayCurrency}
              onChange={e => setTargetDisplayCurrency(e.target.value as CurrencyCode)}
              className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-slate-700 cursor-pointer shrink-0"
            >
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
              <option value="JPY">JPY</option>
              <option value="AED">AED</option>
              <option value="SGD">SGD</option>
              <option value="INR">INR</option>
            </select>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Reference display conversion
          </div>
        </div>
      </div>

      {/* Internal Staff Commercial Profitability Desk (Restricted from B2B Agents) */}
      {isInternal && discountPerms.canViewInternalMargin ? (
        <>
          <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <TrendingUp className="w-4 h-4 text-[#008972]" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <span>Internal Commercial Margin &amp; Profitability</span>
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                      Internal Only
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Derived from central booking pricing snapshot v{latestSnapshot.version}. Hidden from B2B agents and clients.
                  </p>
                </div>
              </div>

              <span className="text-xs font-semibold text-[#006b59] bg-[#00C6A6]/12 px-3 py-1 rounded-lg tabular-nums">
                Margin: {grossMarginPercent}%
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70">
                <span className="text-[11px] font-medium text-slate-500 block">Revised Client Selling</span>
                <span className="text-base font-semibold text-slate-900 font-mono tabular-nums mt-0.5 block">
                  {formatCurrency(totalSellingPrice, booking.currency)}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70">
                <span className="text-[11px] font-medium text-slate-500 block">Supplier Nett Cost</span>
                <span className="text-base font-semibold text-rose-700 font-mono tabular-nums mt-0.5 block">
                  {formatCurrency(totalCommercialCost, booking.currency)}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70">
                <span className="text-[11px] font-medium text-slate-500 block">Remaining Margin</span>
                <span className={`text-base font-semibold font-mono tabular-nums mt-0.5 block ${grossMargin < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                  {formatCurrency(grossMargin, booking.currency)}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70">
                <span className="text-[11px] font-medium text-slate-500 block">Estimated Net Retained</span>
                <span className="text-base font-semibold text-[#007a66] font-mono tabular-nums mt-0.5 block">
                  {formatCurrency(netMarginRealized, booking.currency)}
                </span>
              </div>
            </div>
          </div>

          {/* Admin Manual Discount Coupons & Margin-Funded Adjustments */}
          <BookingManualDiscountPanel
            booking={booking}
            currentUser={currentUser}
            onRefresh={onRefresh}
            onNavigateToInvoices={onNavigateToSection ? () => onNavigateToSection('PROFORMA_INVOICE') : undefined}
          />
        </>
      ) : (
        <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
          <Lock className="w-4 h-4 text-slate-400" />
          <span>Commercial supplier rates, margin analytics, and manual discount controls are restricted to authorized internal Admin roles.</span>
        </div>
      )}

      {/* Synchronized Payment Schedule & Instalment Tranches */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900">
              Payment Schedule &amp; Instalment Tranches
            </h3>
            <p className="text-[11px] text-slate-500">
              Automatically recalculated from authoritative Current Selling Price (Snapshot v{financials.latestSnapshotVersion}). Already-paid tranches remain immutable.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            {booking.paymentSchedule?.requiresAdjustment && (
              <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 border border-rose-200 font-bold">
                Schedule Adjustment Flagged
              </span>
            )}
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-bold">
              Schedule Total: {formatCurrency(financials.paymentSchedule.totalAmount, financials.currency)}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold">
              Balance Due: {formatCurrency(financials.paymentSchedule.balanceDue, financials.currency)}
            </span>
            {onNavigateToSection && (
              <button
                type="button"
                onClick={() => onNavigateToSection('PAYMENTS')}
                className="px-3 py-1.5 rounded-xl bg-[#008f77] hover:bg-[#007360] text-white font-sans font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Manage Tranches</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 tracking-wider">
              <tr>
                <th className="py-2.5 px-4">#</th>
                <th className="py-2.5 px-4">Instalment</th>
                <th className="py-2.5 px-4">Share</th>
                <th className="py-2.5 px-4">Due Date</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4 text-right">Received</th>
                <th className="py-2.5 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {financials.paymentSchedule.installments.map(inst => (
                <tr key={inst.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-mono text-slate-500">{inst.installmentNumber}</td>
                  <td className="py-2.5 px-4 font-bold text-slate-900">{inst.title}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">
                    {typeof inst.percentage === 'number' ? `${inst.percentage}%` : '—'}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">{inst.dueDate || 'TBA'}</td>
                  <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                    {formatCurrency(inst.amount, financials.currency)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono text-emerald-700 font-semibold">
                    {formatCurrency(inst.paidAmount || 0, financials.currency)}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <span
                      className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                        inst.status === 'PAID'
                          ? 'bg-emerald-100 text-emerald-800'
                          : inst.status === 'PARTIAL'
                            ? 'bg-sky-100 text-sky-800'
                            : inst.status === 'OVERDUE'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {inst.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Embedded Tranches & Payment Proof Verification */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-teal-50 text-teal-700 flex items-center justify-center font-black">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900">Payment Tranches & Bank Remittance Proofs</h3>
              <p className="text-[11px] text-slate-400">Scheduled deposit milestones, wire advices, and accountant verification</p>
            </div>
          </div>
        </div>

        <div className="p-6">
          <PaymentProofsManager
            booking={booking}
            currentUser={currentUser}
            onRefresh={onRefresh}
          />
        </div>
      </div>

      {/* MODAL: Record Adjustment */}
      {isAdjustmentModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleAddAdjustment} className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4 border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Coins className="w-4 h-4 text-teal-600" />
                Record Financial Adjustment
              </h3>
              <button type="button" onClick={() => setIsAdjustmentModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700 block mb-1">Adjustment Type</label>
                <select
                  value={adjustmentType}
                  onChange={e => setAdjustmentType(e.target.value as any)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 font-medium focus:outline-none focus:border-teal-500"
                >
                  <option value="REFUND">Customer Refund / Cash Back</option>
                  <option value="COMMERCIAL_CREDIT">Commercial Credit Note</option>
                  <option value="FEE_WAIVER">Operational Fee Waiver</option>
                  <option value="SURCHARGE">Late Payment / Amendment Surcharge</option>
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Amount ({booking.currency || 'USD'})</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="e.g. 250"
                  value={adjustmentAmount}
                  onChange={e => setAdjustmentAmount(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-800 font-mono text-sm focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Reason / Banking Reference</label>
                <textarea
                  required
                  placeholder="Provide explicit operational justification for this financial adjustment..."
                  value={adjustmentReason}
                  onChange={e => setAdjustmentReason(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-800 text-xs focus:outline-none focus:border-teal-500 h-20"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsAdjustmentModalOpen(false)}
                className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs cursor-pointer shadow-xs"
              >
                Save Adjustment to Audit
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
