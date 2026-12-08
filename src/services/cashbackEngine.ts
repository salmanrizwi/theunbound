import {
  Booking,
  BookingCashbackComponentBreakdown,
  BookingCashbackLineItemSnapshot,
  BookingCashbackRecord,
  BookingItem,
  CashbackCurrencyBucket,
  CashbackLedgerTransaction,
  CashbackPolicyConfig,
  CashbackPresetType,
  CashbackWalletSummary,
  MaskedBankDetailsSnapshot,
  UserBankAccount,
  UserCashbackConfiguration,
  WithdrawalStatus
} from '../types';

export const SUPPORTED_CASHBACK_CURRENCIES = [
  'INR',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'AED',
  'THB',
  'AUD',
  'CAD',
  'SGD',
  'CHF'
] as const;

import {
  roundMoney,
  getActiveBookingItemAmount,
  isAccommodationBookingItem,
  calculateEligibleBookingComponents
} from './cashbackComponentSplit';

export {
  roundMoney,
  getActiveBookingItemAmount,
  isAccommodationBookingItem,
  calculateEligibleBookingComponents
};

export function roundPercent(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || Number.isNaN(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function resolveCashbackPresetType(percent: number): CashbackPresetType {
  const p = roundPercent(percent);
  if (p === 1) return '1%';
  if (p === 2) return '2%';
  if (p === 5) return '5%';
  return 'CUSTOM';
}

export function validateCashbackPercentInput(
  rawPercent: unknown,
  maxCeiling: number = 25
): { valid: boolean; normalized: number; error?: string } {
  if (rawPercent === undefined || rawPercent === null || rawPercent === '') {
    return { valid: false, normalized: 0, error: 'Cashback percentage is required.' };
  }
  const str = typeof rawPercent === 'string' ? rawPercent.trim() : String(rawPercent);
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    return {
      valid: false,
      normalized: 0,
      error: 'Cashback percentage must be a valid non-negative number with at most 2 decimal places.'
    };
  }
  const val = roundPercent(Number(str));
  if (!Number.isFinite(val) || val < 0) {
    return { valid: false, normalized: 0, error: 'Cashback percentage cannot be negative.' };
  }
  const ceiling = Math.min(100, Math.max(0.01, Number(maxCeiling) || 25));
  if (val > ceiling) {
    return {
      valid: false,
      normalized: val,
      error: `Cashback percentage (${val}%) exceeds maximum configurable limit (${ceiling}%).`
    };
  }
  return { valid: true, normalized: val };
}

/**
 * Extracts YYYY-MM-DD calendar date safely.
 */
export function normalizeDateYmd(dateStr?: string | null): string {
  if (!dateStr) return new Date().toISOString().slice(0, 10);
  const trimmed = String(dateStr).trim();
  const ymdMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (ymdMatch) return ymdMatch[1];
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * Pure calendar day arithmetic in UTC without DST shift errors.
 */
export function addCalendarDays(ymdDate: string, daysToAdd: number): string {
  const clean = normalizeDateYmd(ymdDate);
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd, 0, 0, 0, 0));
  return dt.toISOString().slice(0, 10);
}

/**
 * Maps travel destination strings to authoritative IANA timezones.
 */
export function resolveDestinationTimezone(destinationName?: string, explicitTimezone?: string): string {
  if (explicitTimezone) {
    try {
      Intl.DateTimeFormat('en-US', { timeZone: explicitTimezone }).format(new Date());
      return explicitTimezone;
    } catch {
      // fall through
    }
  }
  const dest = (destinationName || '').toLowerCase();
  if (
    dest.includes('japan') ||
    dest.includes('tokyo') ||
    dest.includes('kyoto') ||
    dest.includes('osaka') ||
    dest.includes('hokkaido') ||
    dest.includes('okinawa')
  ) {
    return 'Asia/Tokyo';
  }
  if (dest.includes('india') || dest.includes('delhi') || dest.includes('mumbai') || dest.includes('jaipur')) {
    return 'Asia/Kolkata';
  }
  if (dest.includes('thailand') || dest.includes('bangkok') || dest.includes('phuket') || dest.includes('vietnam')) {
    return 'Asia/Bangkok';
  }
  if (dest.includes('singapore')) return 'Asia/Singapore';
  if (dest.includes('dubai') || dest.includes('uae') || dest.includes('abu dhabi')) return 'Asia/Dubai';
  if (dest.includes('uk') || dest.includes('london') || dest.includes('united kingdom')) return 'Europe/London';
  if (
    dest.includes('europe') ||
    dest.includes('paris') ||
    dest.includes('france') ||
    dest.includes('italy') ||
    dest.includes('rome') ||
    dest.includes('swiss') ||
    dest.includes('switzerland')
  ) {
    return 'Europe/Paris';
  }
  if (dest.includes('sydney') || dest.includes('melbourne') || dest.includes('australia')) {
    return 'Australia/Sydney';
  }
  if (dest.includes('new york') || dest.includes('usa')) return 'America/New_York';
  return 'Asia/Tokyo';
}

/**
 * Resolves exact UTC ISO timestamp for `YYYY-MM-DD 00:00:00` in the given IANA timezone.
 */
export function destinationLocalMidnightToUtcIso(ymdDate: string, timeZone: string): string {
  const clean = normalizeDateYmd(ymdDate);
  const [year, month, day] = clean.split('-').map(Number);
  const targetUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);

  const getOffsetMs = (utcMs: number): number => {
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      });
      const parts = fmt.formatToParts(new Date(utcMs));
      const map: Record<string, number> = {};
      for (const p of parts) {
        if (p.type !== 'literal') {
          map[p.type] = Number(p.value);
        }
      }
      const zonedAsUtcMs = Date.UTC(
        map.year,
        (map.month || 1) - 1,
        map.day || 1,
        map.hour === 24 ? 0 : (map.hour || 0),
        map.minute || 0,
        map.second || 0,
        0
      );
      return zonedAsUtcMs - utcMs;
    } catch {
      return 0;
    }
  };

  const firstOffset = getOffsetMs(targetUtcMs);
  const firstGuess = targetUtcMs - firstOffset;
  const secondOffset = getOffsetMs(firstGuess);
  const finalUtcMs = targetUtcMs - secondOffset;
  return new Date(finalUtcMs).toISOString();
}

export function computeCreditSchedule(
  travelEndDate: string,
  delayDays = 3,
  destinationName?: string,
  explicitTimezone?: string
): {
  travelEndDateYmd: string;
  destinationTimezone: string;
  scheduledCreditDate: string;
  scheduledCreditAtUtc: string;
} {
  const travelEndDateYmd = normalizeDateYmd(travelEndDate);
  const destinationTimezone = resolveDestinationTimezone(destinationName, explicitTimezone);
  const safeDelay = Math.max(0, Math.floor(Number(delayDays) || 3));
  const scheduledCreditDate = addCalendarDays(travelEndDateYmd, safeDelay);
  const scheduledCreditAtUtc = destinationLocalMidnightToUtcIso(scheduledCreditDate, destinationTimezone);
  return {
    travelEndDateYmd,
    destinationTimezone,
    scheduledCreditDate,
    scheduledCreditAtUtc
  };
}

/**
 * Checks if a user's cashback configuration is eligible for a given booking date.
 */
export function isConfigEligibleForBooking(
  config: UserCashbackConfiguration | null | undefined,
  bookingDateYmd: string
): { eligible: boolean; reason?: string } {
  if (!config) {
    return { eligible: false, reason: 'No cashback configuration assigned to user account.' };
  }
  if (!config.isEligible || config.status !== 'ACTIVE') {
    return { eligible: false, reason: `User cashback eligibility is ${config.status || 'INACTIVE'}.` };
  }
  if (!Number.isFinite(config.cashbackPercent) || config.cashbackPercent <= 0) {
    return { eligible: false, reason: 'Assigned cashback percentage is 0%.' };
  }
  const bookingDay = normalizeDateYmd(bookingDateYmd);
  const effFrom = config.effectiveFrom ? normalizeDateYmd(config.effectiveFrom) : '1970-01-01';
  if (bookingDay < effFrom) {
    return { eligible: false, reason: `Booking date (${bookingDay}) precedes effective date (${effFrom}).` };
  }
  if (config.effectiveTo) {
    const effTo = normalizeDateYmd(config.effectiveTo);
    if (bookingDay > effTo) {
      return { eligible: false, reason: `Booking date (${bookingDay}) exceeds effective expiry (${effTo}).` };
    }
  }
  return { eligible: true };
}

// Accommodation classifier & Land-Part-Only breakdown live in ./cashbackComponentSplit
// and are re-exported at the top of this module to preserve 100% API compatibility.

export function isBookingPaymentSatisfiedForCashback(
  booking: Partial<Booking>,
  policy?: CashbackPolicyConfig
): boolean {
  if (!policy?.requireFullPaymentBeforeCredit) {
    return true;
  }
  const pStatus = String(booking.paymentStatus || '').toUpperCase();
  if (pStatus === 'PAID') return true;
  if (Array.isArray(booking.paymentProofs) && booking.paymentProofs.length > 0) {
    const paidSum = booking.paymentProofs
      .filter((p) => {
        const st = String((p as any).status || 'APPROVED').toUpperCase();
        return st === 'VERIFIED' || st === 'APPROVED';
      })
      .reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
    if (paidSum > 0 && paidSum >= (Number(booking.totalAmount) || 0) - 0.01) {
      return true;
    }
  }
  return false;
}

/**
 * Builds the immutable Booking Cashback Snapshot on booking creation / confirmation.
 * Enforces Land-Part-Only rule:
 * - Hotel Accommodation Total is ALWAYS excluded.
 * - Hotel-only bookings (verified landPartTotal === 0) record an explicit NOT_ELIGIBLE audit record with ₹0 cashback.
 * - Unverifiable / unreconciled breakdowns record a HELD (UNVERIFIED_HOLD) audit record with ₹0 pending/credited.
 */
export function buildInitialBookingCashbackRecord(params: {
  booking: Booking;
  userConfig: UserCashbackConfiguration | null | undefined;
  policy: CashbackPolicyConfig;
  bookingCreatedDateYmd?: string;
  nowIso?: string;
}): BookingCashbackRecord | null {
  const { booking, userConfig, policy } = params;
  const nowIso = params.nowIso || new Date().toISOString();
  const bookingCreatedDate = params.bookingCreatedDateYmd || normalizeDateYmd(booking.createdAt || nowIso);

  const eligibility = isConfigEligibleForBooking(userConfig, bookingCreatedDate);
  if (!eligibility.eligible || !userConfig) {
    return null;
  }

  const ownerUid = booking.submittedByUserId || booking.agentId || booking.userId;
  if (!ownerUid) return null;

  const statusUpper = String(booking.status || 'NEW').toUpperCase();
  if (statusUpper === 'CANCELLED') return null;

  const comp = calculateEligibleBookingComponents(booking, policy);
  const pct = roundPercent(userConfig.cashbackPercent);
  const destName = booking.destinationName || booking.destination || booking.items?.[0]?.destinationName;
  const sched = computeCreditSchedule(
    booking.travelEndDate || booking.travelStartDate || bookingCreatedDate,
    policy.creditDelayDays,
    destName,
    booking.serviceTimezone
  );
  const recordId = `cb-${booking.id}`;
  const currency = (booking.currency || policy.defaultCurrency || 'INR').toUpperCase();

  // Case 1: Breakdown could not be verified -> HELD for Admin review (never falls back to totalAmount)
  if (comp.verificationStatus === 'UNVERIFIED_HOLD') {
    return {
      id: recordId,
      bookingId: booking.id,
      bookingReference: booking.bookingReference,
      userId: ownerUid,
      agencyId: booking.agencyId || userConfig.agencyId,
      agencyName: booking.agentAgencySnapshot || booking.agentAgency || booking.agencyName,
      userName: userConfig.userName || booking.agentName,
      userEmail: userConfig.userEmail,
      customerName: booking.customer?.leadTravelerName || booking.customer?.bookerName || 'Traveler',
      destinationName: destName,
      destinationTimezone: sched.destinationTimezone,
      travelStartDate: normalizeDateYmd(booking.travelStartDate),
      travelEndDate: sched.travelEndDateYmd,
      scheduledCreditDate: sched.scheduledCreditDate,
      scheduledCreditAtUtc: sched.scheduledCreditAtUtc,
      bookingCreatedDate,
      bookingTotalSnapshot: comp.totalBookingAmount,
      hotelAccommodationTotal: 0,
      landPartTotal: 0,
      eligibleAmount: 0,
      cashbackPercent: pct,
      cashbackAmount: 0,
      remainingCashbackAmount: 0,
      reversedAmount: 0,
      currency,
      configVersionSnapshot: userConfig.configVersion || 1,
      policyVersionSnapshot: policy.version || 1,
      pricingSnapshotVersion: comp.pricingSnapshotVersion,
      verificationStatus: 'UNVERIFIED_HOLD',
      calculatedAt: nowIso,
      componentBreakdown: comp.breakdown,
      status: 'HELD',
      isDisputed: false,
      holdReason: comp.holdReason || 'Unverified Land Part breakdown. Held for Admin review.',
      amendmentHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };
  }

  const cashbackAmount = roundMoney((comp.eligibleAmount * pct) / 100);

  // Case 2: Verified Hotel-only booking (landPartTotal === 0) -> explicit NOT_ELIGIBLE audit record with ₹0 cashback
  if (comp.eligibleAmount <= 0 || cashbackAmount <= 0) {
    if (comp.totalBookingAmount <= 0) return null;
    return {
      id: recordId,
      bookingId: booking.id,
      bookingReference: booking.bookingReference,
      userId: ownerUid,
      agencyId: booking.agencyId || userConfig.agencyId,
      agencyName: booking.agentAgencySnapshot || booking.agentAgency || booking.agencyName,
      userName: userConfig.userName || booking.agentName,
      userEmail: userConfig.userEmail,
      customerName: booking.customer?.leadTravelerName || booking.customer?.bookerName || 'Traveler',
      destinationName: destName,
      destinationTimezone: sched.destinationTimezone,
      travelStartDate: normalizeDateYmd(booking.travelStartDate),
      travelEndDate: sched.travelEndDateYmd,
      scheduledCreditDate: sched.scheduledCreditDate,
      scheduledCreditAtUtc: sched.scheduledCreditAtUtc,
      bookingCreatedDate,
      bookingTotalSnapshot: comp.totalBookingAmount,
      hotelAccommodationTotal: comp.hotelAccommodationTotal,
      landPartTotal: 0,
      eligibleAmount: 0,
      cashbackPercent: pct,
      cashbackAmount: 0,
      remainingCashbackAmount: 0,
      reversedAmount: 0,
      currency,
      configVersionSnapshot: userConfig.configVersion || 1,
      policyVersionSnapshot: policy.version || 1,
      pricingSnapshotVersion: comp.pricingSnapshotVersion,
      verificationStatus: 'VERIFIED',
      calculatedAt: nowIso,
      componentBreakdown: comp.breakdown,
      status: 'NOT_ELIGIBLE',
      isDisputed: false,
      holdReason: 'Hotel-only booking: Hotel Accommodation Total is excluded from cashback (Land Part Total = 0).',
      amendmentHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };
  }

  const paymentOk = isBookingPaymentSatisfiedForCashback(booking, policy);

  return {
    id: recordId,
    bookingId: booking.id,
    bookingReference: booking.bookingReference,
    userId: ownerUid,
    agencyId: booking.agencyId || userConfig.agencyId,
    agencyName: booking.agentAgencySnapshot || booking.agentAgency || booking.agencyName,
    userName: userConfig.userName || booking.agentName,
    userEmail: userConfig.userEmail,
    customerName: booking.customer?.leadTravelerName || booking.customer?.bookerName || 'Traveler',
    destinationName: destName,
    destinationTimezone: sched.destinationTimezone,
    travelStartDate: normalizeDateYmd(booking.travelStartDate),
    travelEndDate: sched.travelEndDateYmd,
    scheduledCreditDate: sched.scheduledCreditDate,
    scheduledCreditAtUtc: sched.scheduledCreditAtUtc,
    bookingCreatedDate,
    bookingTotalSnapshot: comp.totalBookingAmount,
    hotelAccommodationTotal: comp.hotelAccommodationTotal,
    landPartTotal: comp.landPartTotal,
    eligibleAmount: comp.eligibleAmount,
    cashbackPercent: pct,
    cashbackAmount,
    remainingCashbackAmount: cashbackAmount,
    reversedAmount: 0,
    currency,
    configVersionSnapshot: userConfig.configVersion || 1,
    policyVersionSnapshot: policy.version || 1,
    pricingSnapshotVersion: comp.pricingSnapshotVersion,
    verificationStatus: 'VERIFIED',
    calculatedAt: nowIso,
    componentBreakdown: comp.breakdown,
    status: paymentOk ? 'PENDING' : 'HELD',
    isDisputed: false,
    holdReason: paymentOk ? undefined : 'Waiting for booking payment verification before credit release.',
    amendmentHistory: [],
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

/**
 * Evaluates whether a booking cashback record is ready for automatic crediting at `nowIso`.
 */
export function evaluateDueForAutoCredit(params: {
  record: BookingCashbackRecord;
  booking?: Booking;
  policy: CashbackPolicyConfig;
  userConfig?: UserCashbackConfiguration | null;
  nowIso?: string;
}): {
  action: 'CREDIT' | 'WAIT' | 'HOLD' | 'CANCEL';
  reason: string;
} {
  const { record, booking, policy } = params;
  const nowIso = params.nowIso || new Date().toISOString();

  if (
    record.status === 'CREDITED' ||
    record.status === 'CANCELLED' ||
    record.status === 'REVERSED' ||
    record.status === 'NOT_ELIGIBLE'
  ) {
    return { action: 'WAIT', reason: `Non-pending/terminal state: ${record.status}` };
  }
  if (record.isDisputed) {
    return { action: 'HOLD', reason: record.holdReason || 'Booking is currently under dispute hold.' };
  }
  if (record.verificationStatus === 'UNVERIFIED_HOLD') {
    return { action: 'HOLD', reason: record.holdReason || 'Booking Land Part breakdown could not be verified. Held for Admin review.' };
  }
  if (Number(record.landPartTotal ?? record.eligibleAmount ?? 0) <= 0 || Number(record.remainingCashbackAmount ?? record.cashbackAmount ?? 0) <= 0) {
    return { action: 'WAIT', reason: 'Eligible Land Part Total / Cashback Amount is 0.' };
  }

  if (booking) {
    const bStatus = String(booking.status || '').toUpperCase();
    if (bStatus === 'CANCELLED') {
      return { action: 'CANCEL', reason: 'Associated booking was cancelled.' };
    }
    const payStatus = String(booking.paymentStatus || '').toUpperCase();
    if (payStatus === 'REFUNDED') {
      return { action: 'CANCEL', reason: 'Associated booking was fully refunded.' };
    }
    const liveComp = calculateEligibleBookingComponents(booking, policy);
    if (liveComp.verificationStatus === 'UNVERIFIED_HOLD') {
      return {
        action: 'HOLD',
        reason: liveComp.holdReason || 'Booking Land Part breakdown failed reconciliation check prior to auto-credit.'
      };
    }
    if (policy.requireConfirmedBookingStatus && !['CONFIRMED', 'COMPLETED'].includes(bStatus)) {
      return { action: 'WAIT', reason: `Booking status is ${bStatus}; awaiting confirmation.` };
    }
    if (!isBookingPaymentSatisfiedForCashback(booking, policy)) {
      if (new Date(nowIso).getTime() >= new Date(record.scheduledCreditAtUtc).getTime()) {
        return { action: 'HOLD', reason: 'Travel +3 days elapsed but full payment is not yet verified.' };
      }
      return { action: 'WAIT', reason: 'Awaiting payment verification and travel completion +3 days.' };
    }
  } else if (policy.requireFullPaymentBeforeCredit && record.status === 'HELD') {
    return { action: 'HOLD', reason: record.holdReason || 'Booking payment verification pending.' };
  }

  const nowMs = new Date(nowIso).getTime();
  const dueMs = new Date(record.scheduledCreditAtUtc).getTime();
  if (nowMs >= dueMs) {
    return {
      action: 'CREDIT',
      reason: `Destination credit boundary (${record.scheduledCreditDate} ${record.destinationTimezone}) reached.`
    };
  }

  return {
    action: 'WAIT',
    reason: `Scheduled credit on ${record.scheduledCreditDate} (${record.destinationTimezone}).`
  };
}

// =========================================================================
// BANK ACCOUNT VALIDATION & MASKING
// =========================================================================

export function maskAccountNumber(accountNumber: string): string {
  const clean = String(accountNumber || '').replace(/[^a-zA-Z0-9]/g, '');
  if (!clean) return 'XXXXXX';
  const last4 = clean.slice(-4);
  const maskedLen = Math.max(4, clean.length - 4);
  return `${'X'.repeat(maskedLen)}${last4}`;
}

export function isValidIFSC(ifsc: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(ifsc || '').trim().toUpperCase());
}

export interface BankAccountInput {
  accountHolderName?: string;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  swiftCode?: string;
  iban?: string;
  country?: string;
  currency?: string;
}

export function validateBankAccountInput(input: BankAccountInput): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const holder = String(input.accountHolderName || '').trim();
  const bankName = String(input.bankName || '').trim();
  const acct = String(input.accountNumber || '').replace(/\s+/g, '');
  const ifsc = String(input.ifscCode || '').trim().toUpperCase();
  const swift = String(input.swiftCode || '').trim().toUpperCase();
  const iban = String(input.iban || '').trim().toUpperCase();
  const country = String(input.country || 'India').trim().toUpperCase();

  if (holder.length < 2) {
    errors.push('Account holder name is required.');
  }
  if (bankName.length < 2) {
    errors.push('Bank name is required.');
  }
  const isAlreadyMasked = /^X{4,}[a-zA-Z0-9]{4}$/.test(acct);
  if (!isAlreadyMasked && !/^[a-zA-Z0-9]{6,24}$/.test(acct)) {
    errors.push('Account number must be 6 to 24 alphanumeric characters.');
  }
  if (country === 'IN' || country === 'INDIA') {
    if (ifsc && !isValidIFSC(ifsc)) {
      errors.push('Invalid IFSC code (expected format e.g. HDFC0001234).');
    } else if (!ifsc && !swift && !iban) {
      errors.push('IFSC code (or SWIFT/IBAN) is required.');
    }
  } else if (!ifsc && !swift && !iban) {
    errors.push('IFSC, SWIFT, or IBAN routing identifier is required.');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

export function sanitizeBankAccountForDisplay(acct: UserBankAccount): UserBankAccount {
  const { accountNumberStored: secret, ...safe } = acct;
  const masked = acct.accountNumberMasked || maskAccountNumber(secret || acct.accountNumberLast4 || '');
  const last4 = acct.accountNumberLast4 || masked.slice(-4);
  return {
    ...safe,
    accountNumberMasked: masked,
    accountNumberLast4: last4
  };
}

export function toMaskedBankSnapshot(acct: UserBankAccount): MaskedBankDetailsSnapshot {
  const safe = sanitizeBankAccountForDisplay(acct);
  return {
    id: safe.id,
    accountHolderName: safe.accountHolderName,
    bankName: safe.bankName,
    branchName: safe.branchName,
    accountNumberMasked: safe.accountNumberMasked,
    accountNumberLast4: safe.accountNumberLast4,
    accountType: safe.accountType,
    ifscCode: safe.ifscCode,
    swiftCode: safe.swiftCode,
    iban: safe.iban,
    country: safe.country,
    currency: safe.currency
  };
}

// =========================================================================
// WITHDRAWAL STATE MACHINE & LEDGER RECONCILIATION
// =========================================================================

export const ALLOWED_WITHDRAWAL_TRANSITIONS: Record<WithdrawalStatus, WithdrawalStatus[]> = {
  SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'],
  UNDER_REVIEW: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PROCESSING', 'PAID', 'REJECTED'],
  PROCESSING: ['PAID', 'REJECTED'],
  PAID: [],
  REJECTED: [],
  CANCELLED: []
};

export function canTransitionWithdrawalStatus(
  from: WithdrawalStatus,
  to: WithdrawalStatus
): boolean {
  return (ALLOWED_WITHDRAWAL_TRANSITIONS[from] || []).includes(to);
}

/**
 * Ledger-first authoritative wallet reconciliation.
 * Computes available, pending, held, credited, withdrawn, and reversed balances strictly from immutable ledger transactions.
 */
export function reconcileWalletFromLedger(params: {
  userId: string;
  defaultCurrency?: string;
  ledgerTransactions: CashbackLedgerTransaction[];
  bookingRecords: BookingCashbackRecord[];
  nowIso?: string;
}): CashbackWalletSummary {
  const { userId, ledgerTransactions = [], bookingRecords = [] } = params;
  const defaultCur = (params.defaultCurrency || 'INR').toUpperCase();
  const userTxs = [...ledgerTransactions]
    .filter((t) => t.userId === userId)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const userRecords = bookingRecords.filter((r) => r.userId === userId);
  const buckets: Record<string, CashbackCurrencyBucket> = {};

  const ensureBucket = (cur: string): CashbackCurrencyBucket => {
    const code = (cur || defaultCur).toUpperCase();
    if (!buckets[code]) {
      buckets[code] = {
        currency: code,
        availableBalance: 0,
        pendingBalance: 0,
        heldInWithdrawals: 0,
        totalCredited: 0,
        totalWithdrawn: 0,
        totalReversed: 0
      };
    }
    return buckets[code];
  };

  for (const tx of userTxs) {
    const b = ensureBucket(tx.currency || defaultCur);
    const amt = roundMoney(Math.max(0, Number(tx.amount) || 0));

    switch (tx.type) {
      case 'CASHBACK_CREDIT':
        b.availableBalance = roundMoney(b.availableBalance + amt);
        b.totalCredited = roundMoney(b.totalCredited + amt);
        break;
      case 'ADMIN_CREDIT_ADJUSTMENT':
        b.availableBalance = roundMoney(b.availableBalance + amt);
        b.totalCredited = roundMoney(b.totalCredited + amt);
        break;
      case 'WITHDRAWAL_HOLD':
        b.availableBalance = roundMoney(b.availableBalance - amt);
        b.heldInWithdrawals = roundMoney(b.heldInWithdrawals + amt);
        break;
      case 'WITHDRAWAL_RELEASE':
        b.availableBalance = roundMoney(b.availableBalance + amt);
        b.heldInWithdrawals = roundMoney(Math.max(0, b.heldInWithdrawals - amt));
        break;
      case 'WITHDRAWAL_DEBIT':
        b.heldInWithdrawals = roundMoney(Math.max(0, b.heldInWithdrawals - amt));
        b.totalWithdrawn = roundMoney(b.totalWithdrawn + amt);
        break;
      case 'ADMIN_DEBIT_ADJUSTMENT':
        b.availableBalance = roundMoney(b.availableBalance - amt);
        b.totalReversed = roundMoney(b.totalReversed + amt);
        break;
      case 'CASHBACK_REVERSAL':
        b.availableBalance = roundMoney(b.availableBalance - amt);
        b.totalReversed = roundMoney(b.totalReversed + amt);
        break;
    }
  }

  let heldCashback = 0;
  for (const rec of userRecords) {
    const b = ensureBucket(rec.currency || defaultCur);
    const remaining = roundMoney(Math.max(0, Number(rec.remainingCashbackAmount ?? rec.cashbackAmount ?? 0)));
    if (rec.status === 'PENDING') {
      b.pendingBalance = roundMoney(b.pendingBalance + remaining);
    } else if (rec.status === 'HELD') {
      b.pendingBalance = roundMoney(b.pendingBalance + remaining);
      heldCashback = roundMoney(heldCashback + remaining);
    }
  }

  const bucketKeys = Object.keys(buckets);
  const primaryCurrency =
    (buckets[defaultCur] ? defaultCur : undefined) ||
    (userTxs.length > 0 ? userTxs[userTxs.length - 1].currency : undefined) ||
    (userRecords.length > 0 ? userRecords[0].currency : undefined) ||
    bucketKeys[0] ||
    defaultCur;

  const primary = ensureBucket(primaryCurrency);
  const ts = params.nowIso || new Date().toISOString();

  return {
    id: userId,
    userId,
    primaryCurrency,
    availableBalance: primary.availableBalance,
    pendingCashback: primary.pendingBalance,
    heldCashback,
    withdrawalPendingBalance: primary.heldInWithdrawals,
    totalCredited: primary.totalCredited,
    totalWithdrawn: primary.totalWithdrawn,
    totalReversed: primary.totalReversed,
    balancesByCurrency: buckets,
    lastReconciledAt: ts,
    updatedAt: ts
  };
}
