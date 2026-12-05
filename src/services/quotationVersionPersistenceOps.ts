import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  query,
  where
} from 'firebase/firestore';
import {
  Quotation,
  User,
  QuoteVersionRecord,
  QuotationVersionSectionDocument,
  AgentMarginType,
  CurrencyCode,
  PricingSnapshot,
  QuoteActivityRecord,
  LeadProductItem,
  LeadQuoteSnapshot,
  LeadQuoteVersion
} from '../types';
import { resolveAuthoritativeCommercialTerms } from '../constants/commercialQuotationTerms';
import { auth, db as firestoreDb } from './firebase';
import { performanceMonitor } from './performanceMonitor';
import { withBoundedTimeout } from './quotationOperationsService';
import { canUserViewInternalCostBreakdown } from './permissionEngine';
import {
  sanitizeQuoteForAgent,
  sanitizeQuoteVersionForAgent
} from '../utils/customerQuoteSanitizer';
import {
  calculateQuoteTotal,
  calculateQuoteInternalBreakdown,
  resolveQuoteAgencyPricingContext,
  validateAgentAdditionalMarkup,
  validateAdminManualMargin
} from './pricingEngine';
import {
  FIRESTORE_MAX_DOC_BYTES,
  SAFE_DOC_BYTE_THRESHOLD,
  estimateFirestoreDocumentBytes,
  buildCompactVersionSummary,
  compactMasterQuotationForFirestore,
  stripRestrictedCommercialFieldsForRole
} from './quotationMasterCompact';
import {
  offloadInlineBinaryAssets,
  splitQuotationVersionIntoSections,
  reconstructQuotationVersionFromSections,
  verifyVersionRoundTripIntegrity,
  type BinaryAssetUploadHandler
} from './quotationVersionStorage';
import {
  persistVerifiedSplitVersionAsync,
  type SplitVersionPersistenceAdapter
} from './quotationVersionMigration';

function cleanForFirestoreLocal(data: any): any {
  if (data === undefined) {
    return null;
  }
  if (data === null || typeof data !== 'object') {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map(item => cleanForFirestoreLocal(item));
  }
  const cleaned: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      cleaned[key] = cleanForFirestoreLocal(value);
    }
  }
  return cleaned;
}

export async function executeSaveQuotationExplicitVersion(
  dbHost: any,
  params: {
    quote: Quotation;
    user: User | null;
    clientSaveRequestId: string;
    changesSummary?: string;
    restoredFromVersion?: number;
    testHooks?: {
      failAfterSectionIndex?: number;
      maxDocBytesOverride?: number;
      storageUploader?: BinaryAssetUploadHandler;
      enableStorageUpload?: boolean;
      persistenceAdapter?: SplitVersionPersistenceAdapter;
    };
  }
): Promise<{
  quote: Quotation;
  versionRecord: QuoteVersionRecord;
  versionNumber: number;
  deduplicated: boolean;
}> {
  const targetQuoteId =
    (params.quote.id && String(params.quote.id).trim()) ||
    (params.quote.quoteNumber && String(params.quote.quoteNumber).trim()) ||
    `quote-${Date.now()}`;
  const reqKey = `${targetQuoteId}:${params.clientSaveRequestId}`;

  const cached = dbHost.explicitQuoteSaveCache.get(reqKey);
  if (cached && Date.now() - cached.timestamp < 120_000) {
    return { ...cached.result, deduplicated: true };
  }

  const previousLock = dbHost.explicitQuoteSaveLocks.get(targetQuoteId) || Promise.resolve();
  let releaseLock!: () => void;
  const currentLock = new Promise<void>(resolve => {
    releaseLock = resolve;
  });
  const chainedLock = previousLock.then(() => currentLock, () => currentLock);
  dbHost.explicitQuoteSaveLocks.set(targetQuoteId, chainedLock);

  try {
    await previousLock.catch(() => undefined);

    const postLockCached = dbHost.explicitQuoteSaveCache.get(reqKey);
    if (postLockCached && Date.now() - postLockCached.timestamp < 120_000) {
      return { ...postLockCached.result, deduplicated: true };
    }

    const { user, changesSummary, restoredFromVersion, testHooks } = params;
    const timestamp = new Date().toISOString();
    const userName = user?.name || params.quote.createdByName || params.quote.agentName || 'Travel Consultant';
    const userRole = user?.role || 'B2B_AGENT';
    const maxDocBytes = Math.min(
      SAFE_DOC_BYTE_THRESHOLD,
      testHooks?.maxDocBytesOverride ?? SAFE_DOC_BYTE_THRESHOLD
    );

    const allQuotes = dbHost.getAllSavedQuotes();
    const existingIdx = allQuotes.findIndex((q: Quotation) => q.id === targetQuoteId);
    const existingQuote = existingIdx >= 0 ? allQuotes[existingIdx] : null;
    const localVersions = dbHost.getQuotationVersions(targetQuoteId, null).filter(
      (v: QuoteVersionRecord) => v.manifestStatus !== 'FAILED' && v.manifestStatus !== 'PREPARING'
    );

    const useFirestoreTx = typeof window !== 'undefined' && Boolean(auth.currentUser);
    if (useFirestoreTx && params.clientSaveRequestId) {
      try {
        const dupQ = query(
          collection(firestoreDb, 'quotations', targetQuoteId, 'versions'),
          where('clientSaveRequestId', '==', params.clientSaveRequestId)
        );
        const dupSnap = await withBoundedTimeout(getDocs(dupQ), 8000, 'Firestore duplicate save check', 'FIRESTORE_READ_TIMEOUT');
        if (!dupSnap.empty) {
          for (const d of dupSnap.docs) {
            const rawManifest = d.data() as QuoteVersionRecord;
            if (rawManifest.manifestStatus === 'COMMITTED' || !rawManifest.manifestStatus) {
              const verNum = Number(rawManifest.versionNumber || rawManifest.version || 1);
              const fullVer =
                rawManifest.storageFormat === 'SPLIT_SECTIONS_V2'
                  ? (await withBoundedTimeout(executeLoadQuotationVersionFull(dbHost, targetQuoteId, verNum, user), 10000, 'Load deduplicated version')) || rawManifest
                  : rawManifest;
              const currentQ = dbHost.getQuoteByIdAuthorized(targetQuoteId, user) || existingQuote || params.quote;
              const dedupResult = {
                quote: !canUserViewInternalCostBreakdown(user) ? sanitizeQuoteForAgent(currentQ) : currentQ,
                versionRecord: !canUserViewInternalCostBreakdown(user) ? sanitizeQuoteVersionForAgent(fullVer) : fullVer,
                versionNumber: verNum,
                deduplicated: true
              };
              dbHost.explicitQuoteSaveCache.set(reqKey, { timestamp: Date.now(), result: dedupResult });
              return dedupResult;
            }
          }
        }
      } catch (dupErr) {
        console.debug('[DB] Pre-save clientSaveRequestId check note:', dupErr);
      }
    }

    const computeMaxVer = (q?: Partial<Quotation> | null, extraVers: QuoteVersionRecord[] = []) => {
      const committedSummaryNums = (q?.versionSummaries || [])
        .filter(s => s.manifestStatus !== 'FAILED' && s.manifestStatus !== 'PREPARING')
        .map(s => Number(s.versionNumber || s.version || 0));
      const committedHistoryNums = (q?.versionHistory || [])
        .filter(v => v.manifestStatus !== 'FAILED' && v.manifestStatus !== 'PREPARING')
        .map(v => Number(v.versionNumber || v.version || 0));
      const extraNums = extraVers
        .filter(v => v.manifestStatus !== 'FAILED' && v.manifestStatus !== 'PREPARING')
        .map(v => Number(v.versionNumber || v.version || 0));
      const nums = [
        Number(q?.latestVersion || 0),
        Number(q?.version || 0),
        Number(q?.snapshotVersion || 0),
        ...committedSummaryNums,
        ...committedHistoryNums,
        ...extraNums
      ].filter(n => Number.isFinite(n) && n > 0);
      return nums.length > 0 ? Math.max(...nums) : 0;
    };

    const quoteCurr = (params.quote.currency || existingQuote?.currency || 'USD').toUpperCase().trim();
    const roundForCurr = (val: number) =>
      quoteCurr === 'JPY' || quoteCurr === 'THB'
        ? Math.round(val)
        : Math.round((val + Number.EPSILON) * 100) / 100;

    const agentMarginType: AgentMarginType = (params.quote.agentMarginType ?? params.quote.agent_margin_type ?? existingQuote?.agentMarginType ?? 'PERCENTAGE') as AgentMarginType;
    const rawMarginValue = params.quote.agentMarginValue ?? params.quote.agent_margin_value ?? existingQuote?.agentMarginValue ?? (params.quote.overallMarkupPercent ?? 0);
    const marginValidation = validateAgentAdditionalMarkup(rawMarginValue);
    const validatedMarginValue = roundForCurr(Math.max(0, marginValidation.sanitizedValue));

    const sanitizedItems = Array.isArray(params.quote.items)
      ? params.quote.items.map(it => {
          if (it.agentAdditionalMarkupValue !== undefined) {
            const itemValCheck = validateAgentAdditionalMarkup(it.agentAdditionalMarkupValue);
            return {
              ...it,
              agentAdditionalMarkupType: it.agentAdditionalMarkupType || 'PERCENTAGE',
              agentAdditionalMarkupValue: roundForCurr(Math.max(0, itemValCheck.sanitizedValue))
            };
          }
          return it;
        })
      : [];

    const expAgencyCtx = resolveQuoteAgencyPricingContext(
      {
        companyId: (params.quote as any).companyId ?? (existingQuote as any)?.companyId,
        agentAgency: params.quote.agentAgency ?? existingQuote?.agentAgency,
        agentId: params.quote.agentId ?? existingQuote?.agentId ?? existingQuote?.createdBy,
        createdBy: params.quote.createdBy ?? existingQuote?.createdBy,
        productLevelMarginEnabled: params.quote.productLevelMarginEnabled ?? existingQuote?.productLevelMarginEnabled,
        agentLevelMarginPercent: params.quote.agentLevelMarginPercent ?? existingQuote?.agentLevelMarginPercent,
        activeMarginMode: params.quote.activeMarginMode ?? existingQuote?.activeMarginMode
      },
      user
    );

    const rawExpAdminTypeEarly = params.quote.adminManualMarginType ?? (params.quote as any).admin_manual_margin_type ?? existingQuote?.adminManualMarginType;
    const rawExpAdminValEarly = params.quote.adminManualMarginValue ?? (params.quote as any).admin_manual_margin_value ?? existingQuote?.adminManualMarginValue;
    const rawExpAdminModeEarly = params.quote.adminMarginMode ?? (params.quote as any).admin_margin_mode ?? existingQuote?.adminMarginMode ?? existingQuote?.pricingSnapshot?.adminMarginMode;
    const hasExpAdminEarly = rawExpAdminValEarly !== undefined || rawExpAdminModeEarly !== undefined || rawExpAdminTypeEarly !== undefined;
    const expAdminTypeEarly: 'PERCENTAGE' | 'FIXED' = rawExpAdminTypeEarly === 'FIXED' ? 'FIXED' : 'PERCENTAGE';
    const expAdminModeEarly: 'REPLACE' | 'ADD' = rawExpAdminModeEarly === 'REPLACE' ? 'REPLACE' : 'ADD';
    const expAdminValEarly = hasExpAdminEarly
      ? validateAdminManualMargin(rawExpAdminValEarly, expAdminTypeEarly).sanitizedValue
      : undefined;

    const existingExpSourceItems =
      existingQuote?.items &&
      existingQuote.items.length > 0 &&
      !existingQuote.items.some((ei: any) => Boolean(ei?.__dehydratedToVersionId))
        ? existingQuote.items
        : (existingQuote?.versionHistory?.[0]?.items || existingQuote?.items || []);
    const existingExpItemById = new Map(existingExpSourceItems.map((ei: any) => [ei.id, ei]));
    const mergedExpItems = sanitizedItems.map(it => {
      const ex: any = existingExpItemById.get(it.id);
      if (!ex) return it;
      if ((it as any).__dehydratedToVersionId || !it.product) {
        const cleanStub = { ...it };
        delete (cleanStub as any).__dehydratedToVersionId;
        return {
          ...ex,
          ...cleanStub,
          product: ex.product,
          manualHotelDetails: ex.manualHotelDetails ?? it.manualHotelDetails,
          calculation: (it as any).calculation?.totalNetCost !== undefined ? (it as any).calculation : ex.calculation
        };
      }
      if (!canUserViewInternalCostBreakdown(user)) {
        return {
          ...it,
          totalNetCost: (it as any).totalNetCost ?? (ex as any).totalNetCost,
          product: ex.product ? { ...ex.product, ...(it.product || {}), adultNetPrice: ex.product.adultNetPrice, childNetPrice: ex.product.childNetPrice } : it.product,
          manualHotelDetails: (ex.manualHotelDetails || it.manualHotelDetails)
            ? { ...(ex.manualHotelDetails || {}), ...(it.manualHotelDetails || {}) }
            : undefined,
          calculation: (it as any).calculation?.totalNetCost !== undefined
            ? (it as any).calculation
            : (ex.calculation ? { ...ex.calculation, ...(it.calculation || {}), totalNetCost: ex.calculation.totalNetCost, markupAmount: ex.calculation.markupAmount, activeMarginMode: (ex.calculation as any).activeMarginMode } : (it as any).calculation)
        };
      }
      return it;
    });

    const centralTotals = calculateQuoteTotal(
      {
        ...params.quote,
        id: targetQuoteId,
        companyId: expAgencyCtx.companyId ?? (params.quote as any).companyId,
        agentAgency: expAgencyCtx.agencyName ?? params.quote.agentAgency,
        agentId: expAgencyCtx.agentId ?? params.quote.agentId,
        productLevelMarginEnabled: expAgencyCtx.productLevelMarginEnabled,
        agentLevelMarginPercent: expAgencyCtx.agentLevelMarginPercent,
        activeMarginMode: expAgencyCtx.activeMarginMode,
        items: mergedExpItems,
        agentMarginType,
        agentMarginValue: validatedMarginValue,
        ...(hasExpAdminEarly
          ? {
              adminManualMarginType: expAdminTypeEarly,
              adminManualMarginValue: expAdminValEarly,
              adminMarginMode: expAdminModeEarly
            }
          : {})
      },
      params.quote.activeOptionId,
      undefined,
      quoteCurr
    );

    const expAuthSnap = params.quote.authoritativeSnapshot;
    const expAuthAdminMatches =
      !hasExpAdminEarly ||
      (
        (expAuthSnap?.pricing?.adminMarginMode ?? 'ADD') === expAdminModeEarly &&
        (expAuthSnap?.pricing?.adminManualMarginType ?? 'PERCENTAGE') === expAdminTypeEarly &&
        Math.abs(Number(expAuthSnap?.pricing?.adminManualMarginValue ?? 0) - Number(expAdminValEarly ?? 0)) < 0.0001
      );
    const expAuthMarginMode =
      expAuthSnap?.pricing?.activeMarginMode ??
      (expAuthSnap?.pricing?.productLevelMarginEnabled !== undefined
        ? (expAuthSnap.pricing.productLevelMarginEnabled ? 'PRODUCT_LEVEL' : 'AGENT_LEVEL')
        : undefined);
    const expAuthAgencyMatches =
      !expAuthMarginMode ||
      (expAuthMarginMode === expAgencyCtx.activeMarginMode &&
        (expAgencyCtx.productLevelMarginEnabled ||
          expAuthSnap?.pricing?.agentLevelMarginPercent === undefined ||
          Math.abs(Number(expAuthSnap.pricing.agentLevelMarginPercent) - expAgencyCtx.agentLevelMarginPercent) < 0.001));
    const isExpLocked = Boolean(
      params.quote.isLocked ||
      ['ISSUED', 'SENT', 'APPROVED', 'ACCEPTED', 'CONVERTED', 'BOOKED'].includes(String(params.quote.status || '').toUpperCase())
    );
    const expAuthOverridesMatch =
      JSON.stringify(params.quote.surchargeOverrides || []) ===
      JSON.stringify(expAuthSnap?.pricing?.surchargeOverrides || []);
    const expHasProductMarkup = mergedExpItems.some(it => Number(it.agentAdditionalMarkupValue || 0) > 0);
    const expAuthItemMarkupsMatch =
      expHasProductMarkup === (Number(expAuthSnap?.pricing?.productLevelAgentMarkupTotal || 0) > 0);

    const isExpAuthPricingValid = Boolean(
      expAuthSnap?.pricing?.currency === quoteCurr &&
      (
        (isExpLocked && expAuthAdminMatches && expAuthOverridesMatch) ||
        (
          !isExpLocked &&
          expAuthSnap.itinerary?.itemsCount === mergedExpItems.length &&
          (expAuthSnap.pricing.agentMarginType || 'PERCENTAGE') === agentMarginType &&
          Math.abs(Number(expAuthSnap.pricing.agentMarginValue || 0) - validatedMarginValue) < 0.0001 &&
          Math.abs(Number(expAuthSnap.pricing.overallDiscountPercent || 0) - Number(params.quote.overallDiscountPercent || 0)) < 0.0001 &&
          expAuthAdminMatches &&
          expAuthAgencyMatches &&
          expAuthOverridesMatch &&
          expAuthItemMarkupsMatch &&
          (centralTotals.finalCustomerSellingPrice <= 0 ||
            Math.abs(Number(expAuthSnap.pricing.finalCustomerSellingPrice || 0) - centralTotals.finalCustomerSellingPrice) <= 0.05)
        )
      )
    );
    const authPricing = isExpAuthPricingValid ? expAuthSnap!.pricing : undefined;

    const theUnboundBaseSellingPrice = authPricing
      ? authPricing.theUnboundBaseSellingPrice
      : centralTotals.theUnboundBaseSellingPrice > 0
        ? centralTotals.theUnboundBaseSellingPrice
        : roundForCurr(params.quote.theUnboundBaseSellingPrice ?? params.quote.baseFinalSellingPrice ?? params.quote.totalSellingPrice ?? 0);
    const productLevelAgentMarkupTotal = authPricing ? (authPricing.productLevelAgentMarkupTotal ?? 0) : (centralTotals.productLevelAgentMarkupTotal ?? 0);
    const overallAgentMarkupAmount = authPricing
      ? (authPricing.overallAgentMarkupAmount ?? 0)
      : (centralTotals.overallAgentMarkupAmount ?? (agentMarginType === 'PERCENTAGE' ? roundForCurr(theUnboundBaseSellingPrice * (validatedMarginValue / 100)) : roundForCurr(validatedMarginValue)));
    const agentMarginAmount = authPricing ? authPricing.agentMarginAmount : roundForCurr(productLevelAgentMarkupTotal + overallAgentMarkupAmount);
    const finalCustomerSellingPrice = authPricing
      ? authPricing.finalCustomerSellingPrice
      : Math.max(theUnboundBaseSellingPrice, centralTotals.finalCustomerSellingPrice > 0 ? centralTotals.finalCustomerSellingPrice : roundForCurr(theUnboundBaseSellingPrice + agentMarginAmount));

    const authoritativeNetCost = centralTotals.totalNetCost > 0
      ? centralTotals.totalNetCost
      : (params.quote.totalNetCost ?? params.quote.internalNettCost ?? existingQuote?.totalNetCost ?? existingQuote?.internalNettCost ?? 0);

    let resolvedClientUserId = params.quote.clientUserId;
    if (!resolvedClientUserId && params.quote.clientEmail) {
      const matched = dbHost.getUsers().find((u: User) => u.email.toLowerCase().trim() === params.quote.clientEmail?.toLowerCase().trim());
      if (matched) resolvedClientUserId = matched.id;
    }

    const createdBy = existingQuote?.createdBy || params.quote.createdBy || user?.id || 'usr-anonymous';
    const createdByName = existingQuote?.createdByName || params.quote.createdByName || user?.name || 'TheUnbound Consultant';
    const createdByUserType = existingQuote?.createdByUserType || params.quote.createdByUserType || (user?.role as any) || 'B2B_AGENT';

    const assetOffloadResult = await offloadInlineBinaryAssets(
      {
        quote: { ...params.quote, items: mergedExpItems }
      },
      targetQuoteId,
      {
        minByteThreshold: 2048,
        uploadHandler: testHooks?.storageUploader,
        enableStorageUpload: testHooks?.enableStorageUpload ?? (useFirestoreTx || Boolean(testHooks?.storageUploader))
      }
    );
    const preparedInputQuote: Quotation = assetOffloadResult.payload.quote;
    const preparedItems = preparedInputQuote.items || mergedExpItems;

    const rawExpAdminType = preparedInputQuote.adminManualMarginType ?? (preparedInputQuote as any).admin_manual_margin_type ?? existingQuote?.adminManualMarginType;
    const rawExpAdminVal = preparedInputQuote.adminManualMarginValue ?? (preparedInputQuote as any).admin_manual_margin_value ?? existingQuote?.adminManualMarginValue;
    const rawExpAdminMode = preparedInputQuote.adminMarginMode ?? (preparedInputQuote as any).admin_margin_mode ?? existingQuote?.adminMarginMode ?? existingQuote?.pricingSnapshot?.adminMarginMode;
    const hasExpAdminConfig = rawExpAdminVal !== undefined || rawExpAdminMode !== undefined || rawExpAdminType !== undefined;
    const expAdminType: 'PERCENTAGE' | 'FIXED' = rawExpAdminType === 'FIXED' ? 'FIXED' : 'PERCENTAGE';
    const expAdminMode: 'REPLACE' | 'ADD' = rawExpAdminMode === 'REPLACE' ? 'REPLACE' : 'ADD';
    const expAdminVal = hasExpAdminConfig
      ? validateAdminManualMargin(rawExpAdminVal, expAdminType).sanitizedValue
      : undefined;
    const expInternalBreakdown = (canUserViewInternalCostBreakdown(user) || hasExpAdminConfig) && preparedItems.length > 0
      ? calculateQuoteInternalBreakdown({
          items: preparedItems as any,
          targetCurrency: quoteCurr as CurrencyCode,
          agentMarginType,
          agentMarginValue: validatedMarginValue,
          overallDiscountPercent: Number(preparedInputQuote.overallDiscountPercent || 0),
          userRole: user?.role,
          user,
          companyId: expAgencyCtx.companyId,
          agencyName: expAgencyCtx.agencyName,
          productLevelMarginEnabled: expAgencyCtx.productLevelMarginEnabled,
          customAgentMarginPercent: expAgencyCtx.agentLevelMarginPercent,
          scope: preparedInputQuote.quotationScope === 'LAND_ONLY' ? 'LAND_ONLY' : 'HOTEL_LAND',
          routeHubs: preparedInputQuote.routeHubs || [],
          adminManualMarginType: expAdminType,
          adminManualMarginValue: expAdminVal,
          adminMarginMode: expAdminMode,
          preserveHistoricalSnapshot: Boolean(preparedInputQuote.isLocked),
          historicalSnapshot: authPricing?.currencyConversionSnapshot || preparedInputQuote.currencyConversionSnapshot,
          surchargeOverrides: preparedInputQuote.surchargeOverrides
        })
      : undefined;
    const expAdminAmount = hasExpAdminConfig
      ? roundForCurr(
          expInternalBreakdown?.adminManualMarginAmount ??
          preparedInputQuote.adminManualMarginAmount ??
          (expAdminType === 'FIXED' ? (expAdminVal || 0) : (authoritativeNetCost * ((expAdminVal || 0) / 100)))
        )
      : undefined;
    const expRevisedSellingPrice = hasExpAdminConfig
      ? roundForCurr(
          expInternalBreakdown?.revisedSellingPrice ??
          preparedInputQuote.revisedSellingPrice ??
          theUnboundBaseSellingPrice
        )
      : undefined;

    const buildMasterAndVersionForNumber = (targetVer: number, priorVersions: QuoteVersionRecord[]) => {
      const priorImmutableList = priorVersions
        .filter(v => (v.versionNumber || v.version) !== targetVer)
        .map(v => ({ ...v, isLatest: false }));

      const pricingSnapshot: PricingSnapshot = {
        ...(preparedInputQuote.pricingSnapshot || {}),
        theUnboundBaseSellingPrice,
        baseFinalSellingPrice: theUnboundBaseSellingPrice,
        currency: quoteCurr as CurrencyCode,
        agentMarginType,
        agentMarginValue: validatedMarginValue,
        agentMarginAmount,
        productLevelAgentMarkupTotal,
        overallAgentMarkupAmount,
        totalAgentAdditionalMarkupAmount: agentMarginAmount,
        finalCustomerSellingPrice,
        hotelAccommodationTotal: authPricing ? authPricing.hotelAccommodationTotal : centralTotals.hotelTotalSellingPrice,
        landPartTotal: authPricing ? authPricing.landPartTotal : centralTotals.landPartTotalSellingPrice,
        surchargesTotal: authPricing ? authPricing.surchargesTotal : (expInternalBreakdown?.surchargesTotal ?? preparedInputQuote.surchargesTotal ?? 0),
        appliedSurcharges: authPricing ? authPricing.appliedSurcharges : (expInternalBreakdown?.appliedSurcharges ?? preparedInputQuote.appliedSurcharges ?? []),
        taxesTotal: authPricing ? authPricing.taxesTotal : (expInternalBreakdown?.taxAmount ?? preparedInputQuote.totalTaxes ?? 0),
        serviceFeesTotal: authPricing ? authPricing.serviceFeesTotal : (expInternalBreakdown?.serviceFee ?? preparedInputQuote.pricingSnapshot?.serviceFeesTotal ?? 0),
        discountsTotal: authPricing ? authPricing.discountsTotal : (centralTotals.discountAmount ?? 0),
        totalSellingPrice: finalCustomerSellingPrice,
        calculatedAt: timestamp,
        pricingVersion: targetVer,
        itemsCount: preparedItems.length,
        totalPax: preparedInputQuote.totalPax || ((preparedInputQuote.adultsCount || 2) + (preparedInputQuote.childrenCount || 0) + (preparedInputQuote.infantsCount || 0)),
        ...(hasExpAdminConfig
          ? {
              adminManualMarginType: expAdminType,
              adminManualMarginValue: expAdminVal,
              adminManualMarginAmount: expAdminAmount,
              adminMarginMode: expAdminMode,
              revisedSellingPrice: expRevisedSellingPrice
            }
          : {}),
        currencyConversionSnapshot: authPricing?.currencyConversionSnapshot || preparedInputQuote.currencyConversionSnapshot || preparedInputQuote.pricingSnapshot?.currencyConversionSnapshot
      };

      const resolvedTerms = resolveAuthoritativeCommercialTerms({
        ...preparedInputQuote,
        commercialTermsSnapshot: preparedInputQuote.commercialTermsSnapshot ?? existingQuote?.commercialTermsSnapshot
      }).plainText;

      const nextActivityLog: QuoteActivityRecord[] = [
        ...(preparedInputQuote.activityLog || existingQuote?.activityLog || []),
        {
          id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          action: existingQuote ? 'SAVED' : 'CREATED',
          timestamp,
          userName,
          userRole,
          userType: createdByUserType,
          details:
            changesSummary ||
            (restoredFromVersion
              ? `Saved draft v${targetVer} (restored from v${restoredFromVersion})`
              : `Explicitly saved draft v${targetVer} (${quoteCurr} ${finalCustomerSellingPrice.toLocaleString()})`),
          quoteId: targetQuoteId,
          quote_id: targetQuoteId,
          leadId: preparedInputQuote.leadId || preparedInputQuote.linkedLeadId,
          lead_id: preparedInputQuote.leadId || preparedInputQuote.linkedLeadId,
          userId: user?.id,
          user_id: user?.id,
          action_type: existingQuote ? 'EXPLICIT_SAVE_DRAFT' : 'CREATED',
          newMarginType: agentMarginType,
          newMarginValue: validatedMarginValue,
          newFinalCustomerSellingPrice: finalCustomerSellingPrice,
          pricingVersion: targetVer
        }
      ];

      const baseAuthSnap = preparedInputQuote.authoritativeSnapshot
        ? { ...preparedInputQuote.authoritativeSnapshot, versionNumber: targetVer, updatedAt: timestamp }
        : undefined;

      const baseMaster: Quotation = {
        ...preparedInputQuote,
        id: targetQuoteId,
        quoteId: targetQuoteId,
        quoteNumber: preparedInputQuote.quoteNumber || targetQuoteId,
        companyId: expAgencyCtx.companyId ?? (preparedInputQuote as any).companyId ?? (existingQuote as any)?.companyId,
        agentId: preparedInputQuote.agentId ?? existingQuote?.agentId ?? expAgencyCtx.agentId,
        agentAgency: preparedInputQuote.agentAgency ?? existingQuote?.agentAgency ?? expAgencyCtx.agencyName,
        productLevelMarginEnabled: expInternalBreakdown?.productLevelMarginEnabled ?? expAgencyCtx.productLevelMarginEnabled,
        agentLevelMarginPercent: expInternalBreakdown?.configuredAgentLevelMarginPercent ?? expAgencyCtx.agentLevelMarginPercent,
        activeMarginMode: expInternalBreakdown?.activeMarginMode ?? expAgencyCtx.activeMarginMode,
        version: targetVer,
        versionNumber: targetVer,
        snapshotVersion: targetVer,
        latestVersion: targetVer,
        latestVersionId: `${targetQuoteId}__v${targetVer}`,
        latestSavedAt: timestamp,
        latestSavedBy: userName,
        versionCount: priorImmutableList.length + 1,
        isLatestVersion: true,
        restoredFromVersion: undefined,
        items: preparedItems,
        status: (preparedInputQuote.status === 'DRAFT' || !preparedInputQuote.status) ? 'SAVED' : preparedInputQuote.status,
        proposalStatus: preparedInputQuote.proposalStatus || 'saved',
        termsAndConditions: resolvedTerms,
        theUnboundBaseSellingPrice,
        baseFinalSellingPrice: theUnboundBaseSellingPrice,
        base_final_selling_price: theUnboundBaseSellingPrice,
        baseFinalSellingPriceCurrency: quoteCurr as CurrencyCode,
        ...(hasExpAdminConfig
          ? {
              adminManualMarginType: expAdminType,
              admin_manual_margin_type: expAdminType,
              adminManualMarginValue: expAdminVal,
              admin_manual_margin_value: expAdminVal,
              adminManualMarginAmount: expAdminAmount,
              admin_manual_margin_amount: expAdminAmount,
              adminMarginMode: expAdminMode,
              admin_margin_mode: expAdminMode,
              revisedSellingPrice: expRevisedSellingPrice,
              revised_selling_price: expRevisedSellingPrice
            }
          : {}),
        agentMarginType,
        agent_margin_type: agentMarginType,
        agentMarginValue: validatedMarginValue,
        agent_margin_value: validatedMarginValue,
        agentMarginAmount,
        agent_margin_amount: agentMarginAmount,
        productLevelAgentMarkupTotal,
        overallAgentMarkupAmount,
        totalAgentAdditionalMarkupAmount: agentMarginAmount,
        finalCustomerSellingPrice,
        final_customer_selling_price: finalCustomerSellingPrice,
        totalSellingPrice: finalCustomerSellingPrice,
        hotelAccommodationTotal: pricingSnapshot.hotelAccommodationTotal,
        landPartTotal: pricingSnapshot.landPartTotal,
        surchargesTotal: pricingSnapshot.surchargesTotal,
        appliedSurcharges: pricingSnapshot.appliedSurcharges,
        pricingCalculatedAt: timestamp,
        pricingVersion: targetVer,
        pricingSnapshot,
        pricing_snapshot: pricingSnapshot,
        authoritativeSnapshot: baseAuthSnap,
        totalNetCost: authoritativeNetCost,
        internalNettCost: authoritativeNetCost,
        supplierCost: existingQuote?.supplierCost ?? authoritativeNetCost,
        internalMarkup: expInternalBreakdown?.existingMarginAmount ?? existingQuote?.internalMarkup ?? 0,
        agentMarkup: agentMarginAmount,
        totalMargin: Math.max(0, roundForCurr(finalCustomerSellingPrice - authoritativeNetCost)),
        internalProfit: Math.max(0, roundForCurr(finalCustomerSellingPrice - authoritativeNetCost)),
        createdBy,
        createdByName,
        createdByUserType,
        updatedBy: userName,
        updated_by: userName,
        clientUserId: resolvedClientUserId,
        activityLog: nextActivityLog,
        updatedAt: timestamp,
        lastActivityAt: timestamp,
        createdAt: preparedInputQuote.createdAt || existingQuote?.createdAt || timestamp
      };

      const versionRec = dbHost.buildImmutableVersionRecord(baseMaster, targetVer, user, {
        previousVersionId: targetVer > 1 ? `${targetQuoteId}__v${targetVer - 1}` : undefined,
        changesSummary,
        clientSaveRequestId: params.clientSaveRequestId,
        restoredFromVersion,
        isLatest: true,
        timestamp
      });

      baseMaster.versionHistory = [versionRec, ...priorImmutableList].sort(
        (a, b) => (b.versionNumber || b.version || 0) - (a.versionNumber || a.version || 0)
      );
      baseMaster.versionSummaries = baseMaster.versionHistory.map(v => buildCompactVersionSummary(v));
      return { baseMaster, versionRec };
    };

    let nextVersion = computeMaxVer(existingQuote, localVersions) + 1;
    let mergedPriorVersions = [...localVersions];
    const remoteCommittedSplitNums = new Set<number>();

    localVersions.forEach((lv: QuoteVersionRecord) => {
      if (lv.storageFormat === 'SPLIT_SECTIONS_V2' && lv.manifestStatus === 'COMMITTED') {
        remoteCommittedSplitNums.add(Number(lv.versionNumber || lv.version || 0));
      }
    });

    if (useFirestoreTx) {
      const quoteRef = doc(firestoreDb, 'quotations', targetQuoteId);
      const [remoteQuoteSnap, remoteVersSnap] = await withBoundedTimeout(
        Promise.all([
          getDoc(quoteRef),
          getDocs(collection(firestoreDb, 'quotations', targetQuoteId, 'versions'))
        ]),
        12000,
        'Read latest quotation versions from Firestore',
        'FIRESTORE_READ_TIMEOUT'
      );
      const remoteData = remoteQuoteSnap.exists() ? (remoteQuoteSnap.data() as Quotation) : null;
      const remoteCommittedVers: QuoteVersionRecord[] = [];
      const staleAttemptIds: string[] = [];

      remoteVersSnap.forEach(d => {
        const v = d.data() as QuoteVersionRecord;
        if ((v as any).isDeleted) return;
        if (v.manifestStatus === 'FAILED' || v.manifestStatus === 'PREPARING') {
          staleAttemptIds.push(d.id);
          return;
        }
        const vNum = Number(v.versionNumber || v.version || 1);
        if (v.storageFormat === 'SPLIT_SECTIONS_V2' && v.manifestStatus === 'COMMITTED') {
          remoteCommittedSplitNums.add(vNum);
        }
        remoteCommittedVers.push({
          ...v,
          id: v.id || d.id,
          quoteId: v.quoteId || targetQuoteId,
          version: vNum,
          versionNumber: vNum
        });
      });

      const remoteMax = computeMaxVer(remoteData, remoteCommittedVers);
      const localMax = computeMaxVer(existingQuote, localVersions);
      nextVersion = Math.max(remoteMax, localMax, 0) + 1;

      const mergedPriorMap = new Map<number, QuoteVersionRecord>();
      const ingestCandidate = (v: QuoteVersionRecord, isSummaryStub = false) => {
        if (v.manifestStatus === 'FAILED' || v.manifestStatus === 'PREPARING') return;
        const vNum = Number(v.versionNumber || v.version || 0);
        if (vNum <= 0) return;
        const candidate = isSummaryStub ? ({ ...v, __isSummaryStub: true } as any) : { ...v, isLatest: false };
        const prev = mergedPriorMap.get(vNum) as any;
        if (!prev) {
          mergedPriorMap.set(vNum, candidate);
          return;
        }
        const prevIsStub = Boolean(prev.__isSummaryStub);
        if (prevIsStub && !isSummaryStub) {
          mergedPriorMap.set(vNum, candidate);
        }
      };

      remoteCommittedVers.forEach(v => ingestCandidate(v, false));
      (remoteData?.versionHistory || []).forEach(v => ingestCandidate(v, false));
      localVersions.forEach((v: QuoteVersionRecord) => ingestCandidate(v, false));
      (existingQuote?.versionHistory || []).forEach((v: QuoteVersionRecord) => ingestCandidate(v, false));
      (remoteData?.versionSummaries || []).forEach(s =>
        ingestCandidate({ ...s, quoteId: targetQuoteId } as unknown as QuoteVersionRecord, true)
      );
      mergedPriorVersions = Array.from(mergedPriorMap.values());

      const targetVerIdCleanup = `${targetQuoteId}__v${nextVersion}`;
      if (staleAttemptIds.includes(targetVerIdCleanup)) {
        await withBoundedTimeout(
          dbHost.cleanupFailedOrPreparingVersionDocAsync(targetQuoteId, targetVerIdCleanup),
          8000,
          'Clean up stale preparing version',
          'FIRESTORE_CLEANUP_TIMEOUT'
        ).catch(() => undefined);
      }
    }

    const firebaseAuthUid = typeof window !== 'undefined' ? auth.currentUser?.uid : undefined;
    const built = buildMasterAndVersionForNumber(nextVersion, mergedPriorVersions);
    const persistedMasterQuote: Quotation = {
      ...built.baseMaster,
      agentId: built.baseMaster.agentId || firebaseAuthUid || user?.id,
      userId: firebaseAuthUid || (built.baseMaster as any).userId || built.baseMaster.agentId || user?.id
    };
    const fullVersionRecord: QuoteVersionRecord = {
      ...built.versionRec,
      agentId: built.versionRec.agentId || firebaseAuthUid || user?.id,
      userId: firebaseAuthUid || built.versionRec.userId || user?.id
    };

    const masterForSplit = canUserViewInternalCostBreakdown(user)
      ? persistedMasterQuote
      : dbHost.stripInternalCommercialKeysForFirestore(persistedMasterQuote, user);
    const versionForSplit = canUserViewInternalCostBreakdown(user)
      ? fullVersionRecord
      : dbHost.stripInternalCommercialKeysForFirestore(fullVersionRecord, user);

    const splitResult = splitQuotationVersionIntoSections(masterForSplit, versionForSplit, {
      user,
      maxDocBytes,
      manifestStatus: 'PREPARING'
    });

    const stagedManifest = cleanForFirestoreLocal(
      dbHost.stripInternalCommercialKeysForFirestore(
        {
          ...splitResult.manifest,
          agentId: splitResult.manifest.agentId || fullVersionRecord.agentId,
          userId: firebaseAuthUid || splitResult.manifest.userId || fullVersionRecord.userId,
          manifestStatus: 'PREPARING',
          updatedByRole: userRole,
          updatedByEmail: (typeof window !== 'undefined' ? auth.currentUser?.email : undefined) || user?.email || '',
          isDeleted: false
        },
        user
      )
    );

    const manifestEstBytes = estimateFirestoreDocumentBytes(
      stagedManifest,
      `quotations/${targetQuoteId}/versions/${stagedManifest.id}`
    );
    if (manifestEstBytes > maxDocBytes || manifestEstBytes >= FIRESTORE_MAX_DOC_BYTES) {
      throw new Error(
        `Split version manifest "${stagedManifest.id}" exceeds safety threshold (${manifestEstBytes} bytes > ${maxDocBytes} bytes).`
      );
    }

    const preparedSectionPayloads = splitResult.sectionDocs.map(secDoc => {
      const sanitizedSec = cleanForFirestoreLocal(
        dbHost.stripInternalCommercialKeysForFirestore(
          {
            ...secDoc,
            agentId: secDoc.agentId || fullVersionRecord.agentId,
            userId: firebaseAuthUid || secDoc.userId || fullVersionRecord.userId
          },
          user
        )
      );
      const secEstBytes = estimateFirestoreDocumentBytes(
        sanitizedSec,
        `quotations/${targetQuoteId}/versions/${stagedManifest.id}/sections/${sanitizedSec.sectionId}`
      );
      if (secEstBytes > maxDocBytes || secEstBytes >= FIRESTORE_MAX_DOC_BYTES) {
        throw new Error(
          `Section document "${sanitizedSec.sectionId}" exceeds Firestore safety cap (${secEstBytes} bytes > ${maxDocBytes} bytes).`
        );
      }
      return { doc: sanitizedSec as QuotationVersionSectionDocument, estimatedBytes: secEstBytes };
    });

    const compactMaster = compactMasterQuotationForFirestore(
      persistedMasterQuote,
      persistedMasterQuote.versionSummaries || [],
      persistedMasterQuote.latestVersionId
    );
    const compactedMasterPayload = cleanForFirestoreLocal(
      dbHost.stripInternalCommercialKeysForFirestore(
        {
          ...compactMaster.masterDoc,
          agentId: compactMaster.masterDoc.agentId || fullVersionRecord.agentId,
          userId: firebaseAuthUid || compactMaster.masterDoc.userId || fullVersionRecord.userId,
          updatedByRole: userRole,
          updatedByEmail: (typeof window !== 'undefined' ? auth.currentUser?.email : undefined) || user?.email || '',
          isDeleted: false
        },
        user
      )
    );
    const compactedMasterEstBytes = estimateFirestoreDocumentBytes(
      compactedMasterPayload,
      `quotations/${targetQuoteId}`
    );
    if (compactedMasterEstBytes > maxDocBytes || compactedMasterEstBytes >= FIRESTORE_MAX_DOC_BYTES) {
      throw new Error(
        `Compacted master quotation "${targetQuoteId}" exceeds Firestore safety cap (${compactedMasterEstBytes} bytes).`
      );
    }

    const versionDocId = stagedManifest.id!;
    dbHost.memorySplitVersionManifests.set(versionDocId, stagedManifest);

    let stagedSectionWrites: QuotationVersionSectionDocument[] = [];
    let committedManifestFinal!: QuoteVersionRecord;

    try {
      if (useFirestoreTx) {
        const versionRef = doc(firestoreDb, 'quotations', targetQuoteId, 'versions', versionDocId);
        await withBoundedTimeout(
          setDoc(versionRef, stagedManifest),
          12000,
          `Stage version manifest ${versionDocId}`,
          'FIRESTORE_WRITE_TIMEOUT'
        );

        const writeSingleSectionWithRetry = async (secPayload: QuotationVersionSectionDocument): Promise<QuotationVersionSectionDocument> => {
          const secRef = doc(firestoreDb, 'quotations', targetQuoteId, 'versions', versionDocId, 'sections', secPayload.sectionId);
          let wrote = false;
          let lastErr: any = null;
          for (let attempt = 1; attempt <= 2 && !wrote; attempt += 1) {
            try {
              await withBoundedTimeout(
                setDoc(secRef, secPayload),
                12000,
                `Write split section ${secPayload.sectionId}`,
                'FIRESTORE_WRITE_TIMEOUT'
              );
              wrote = true;
            } catch (err) {
              lastErr = err;
              if (attempt === 1) await new Promise(r => setTimeout(r, 150));
            }
          }
          if (!wrote) {
            throw lastErr || new Error(`Failed writing section ${secPayload.sectionId}`);
          }
          return secPayload;
        };

        if (testHooks?.failAfterSectionIndex !== undefined) {
          for (let i = 0; i < preparedSectionPayloads.length; i += 1) {
            if (i >= testHooks.failAfterSectionIndex) {
              throw new Error(`Simulated section write failure at section index ${i} (${preparedSectionPayloads[i].doc.sectionId})`);
            }
            const persistedSec = await writeSingleSectionWithRetry(preparedSectionPayloads[i].doc);
            stagedSectionWrites.push(persistedSec);
          }
        } else {
          const SECTION_BATCH_SIZE = 6;
          for (let b = 0; b < preparedSectionPayloads.length; b += SECTION_BATCH_SIZE) {
            const batch = preparedSectionPayloads.slice(b, b + SECTION_BATCH_SIZE);
            const batchResults = await Promise.all(
              batch.map(entry => writeSingleSectionWithRetry(entry.doc))
            );
            stagedSectionWrites.push(...batchResults);
          }
        }

        const readBackSnap = await withBoundedTimeout(
          getDocs(collection(firestoreDb, 'quotations', targetQuoteId, 'versions', versionDocId, 'sections')),
          12000,
          `Verify readback of ${versionDocId} sections`,
          'FIRESTORE_VERIFY_TIMEOUT'
        );
        const expectedIds = new Set(preparedSectionPayloads.map(p => p.doc.sectionId));
        const verifiedReadBack = readBackSnap.docs
          .map(d => d.data() as QuotationVersionSectionDocument)
          .filter(d => d && expectedIds.has(d.sectionId));
        if (verifiedReadBack.length !== preparedSectionPayloads.length) {
          throw new Error(
            `Firestore readback verification failed: persisted ${verifiedReadBack.length} of ${preparedSectionPayloads.length} expected sections.`
          );
        }
        stagedSectionWrites = verifiedReadBack;
      } else {
        for (let i = 0; i < preparedSectionPayloads.length; i += 1) {
          if (testHooks?.failAfterSectionIndex !== undefined && i >= testHooks.failAfterSectionIndex) {
            throw new Error(`Simulated section write failure at section index ${i} (${preparedSectionPayloads[i].doc.sectionId})`);
          }
          stagedSectionWrites.push(preparedSectionPayloads[i].doc);
        }
      }

      if (stagedSectionWrites.length !== preparedSectionPayloads.length) {
        throw new Error(
          `Section write verification failed: wrote ${stagedSectionWrites.length} of ${preparedSectionPayloads.length} sections.`
        );
      }

      const committedAt = new Date().toISOString();
      committedManifestFinal = {
        ...stagedManifest,
        manifestStatus: 'COMMITTED',
        committedAt,
        isLatest: true,
        updatedAt: committedAt
      };
      reconstructQuotationVersionFromSections(committedManifestFinal, stagedSectionWrites, {
        verifyIntegrity: true
      });

      await executeBackfillPriorLegacyVersionsToSplitStorage(dbHost, {
        quoteId: targetQuoteId,
        masterQuote: persistedMasterQuote,
        priorVersions: mergedPriorVersions,
        alreadyCommittedSplitNums: remoteCommittedSplitNums,
        user,
        userRole,
        maxDocBytes,
        useFirestoreTx,
        persistenceAdapter: testHooks?.persistenceAdapter
      });

      if (useFirestoreTx) {
        const versionRef = doc(firestoreDb, 'quotations', targetQuoteId, 'versions', versionDocId);
        const quoteRef = doc(firestoreDb, 'quotations', targetQuoteId);
        await withBoundedTimeout(
          setDoc(
            versionRef,
            cleanForFirestoreLocal({
              manifestStatus: 'COMMITTED',
              committedAt,
              isLatest: true,
              updatedAt: committedAt
            }),
            { merge: true }
          ),
          12000,
          `Commit version manifest ${versionDocId}`,
          'FIRESTORE_COMMIT_TIMEOUT'
        );
        await withBoundedTimeout(
          setDoc(quoteRef, compactedMasterPayload, { merge: true }),
          12000,
          `Update master quotation pointer ${targetQuoteId}`,
          'FIRESTORE_COMMIT_TIMEOUT'
        );
      }
    } catch (stageErr: any) {
      const failReason = stageErr?.message || 'Staged split-document save aborted.';
      const failedAt = new Date().toISOString();
      const failedManifest: QuoteVersionRecord = {
        ...stagedManifest,
        manifestStatus: 'FAILED',
        failureReason: failReason,
        isLatest: false,
        updatedAt: failedAt
      };
      dbHost.memorySplitVersionManifests.set(versionDocId, failedManifest);
      if (useFirestoreTx) {
        try {
          const versionRef = doc(firestoreDb, 'quotations', targetQuoteId, 'versions', versionDocId);
          await withBoundedTimeout(
            setDoc(
              versionRef,
              cleanForFirestoreLocal({
                manifestStatus: 'FAILED',
                failureReason: failReason,
                isLatest: false,
                updatedAt: failedAt
              }),
              { merge: true }
            ),
            5000,
            `Mark ${versionDocId} FAILED`
          );
        } catch {
          // Best-effort FAILED status transition
        }
      }
      throw stageErr;
    }

    dbHost.memorySplitVersionManifests.set(versionDocId, committedManifestFinal);
    dbHost.memorySplitVersionSections.set(versionDocId, stagedSectionWrites);
    dbHost.lastCompactedFirestoreMasterByQuoteId.set(targetQuoteId, {
      doc: compactedMasterPayload,
      estimatedBytes: compactedMasterEstBytes
    });

    const finalizedFullVersion: QuoteVersionRecord = {
      ...fullVersionRecord,
      storageFormat: 'SPLIT_SECTIONS_V2',
      schemaVersion: committedManifestFinal.schemaVersion,
      manifestStatus: 'COMMITTED',
      committedAt: committedManifestFinal.committedAt,
      sections: committedManifestFinal.sections,
      sectionIds: committedManifestFinal.sectionIds,
      sectionCount: committedManifestFinal.sectionCount,
      chunkCount: committedManifestFinal.chunkCount,
      sectionsIntegrityHash: committedManifestFinal.sectionsIntegrityHash,
      totalReconstructedBytes: committedManifestFinal.totalReconstructedBytes,
      hasHydratedSections: true
    };
    dbHost.hydratedSplitVersionCache.set(versionDocId, finalizedFullVersion);

    const finalizedVersionHistory = [
      finalizedFullVersion,
      ...(persistedMasterQuote.versionHistory || []).filter(v => (v.versionNumber || v.version) !== nextVersion)
    ].sort((a, b) => (b.versionNumber || b.version || 0) - (a.versionNumber || a.version || 0));

    persistedMasterQuote.versionHistory = finalizedVersionHistory;
    persistedMasterQuote.versionSummaries = finalizedVersionHistory.map(v => buildCompactVersionSummary(v));

    const updatedQuotesList = [...allQuotes];
    if (existingIdx >= 0) {
      updatedQuotesList[existingIdx] = persistedMasterQuote;
    } else {
      updatedQuotesList.unshift(persistedMasterQuote);
    }
    dbHost.setItem('saved_quotes', updatedQuotesList);
    dbHost.setItem(`quote_versions_${targetQuoteId}`, finalizedVersionHistory);

    if (persistedMasterQuote.clientEmail || (persistedMasterQuote.clientName && persistedMasterQuote.clientName !== 'Client Name Pending')) {
      const customerRecord = dbHost.findOrCreateCustomerRecord({
        agentId: createdByUserType === 'B2B_AGENT' ? (user?.id || persistedMasterQuote.agentId) : undefined,
        name: persistedMasterQuote.clientName,
        email: persistedMasterQuote.clientEmail,
        phone: persistedMasterQuote.clientPhone,
        company: persistedMasterQuote.clientCompany || user?.agencyName,
        source: 'B2B_QUOTE_CREATION',
        notes: typeof persistedMasterQuote.agentNotes === 'string' ? persistedMasterQuote.agentNotes : undefined,
        isQuote: true
      });
      if (customerRecord) {
        persistedMasterQuote.customerId = customerRecord.id;
      }
    }

    const requestedLeadRef = (persistedMasterQuote.leadId ?? persistedMasterQuote.linkedLeadId ?? '').trim();
    if (requestedLeadRef) {
      const allLeads = dbHost.getLeads();
      const targetLead = allLeads.find((l: any) => l.id === requestedLeadRef || l.leadNumber === requestedLeadRef);
      if (targetLead) {
        const mappedProducts: LeadProductItem[] = (persistedMasterQuote.items || []).map((item, idx) => ({
          id: `lp-${persistedMasterQuote.id}-${idx}`,
          productId: item.product?.id || `prod-${idx}`,
          productName: item.product?.name || 'Custom Travel Service',
          category: (item.product?.productType as any) || 'SERVICE',
          destinationName: item.product?.destinationName || persistedMasterQuote.destination || 'Japan',
          city: item.product?.city,
          travelDate: item.travelDate,
          quantity: 1,
          adults: item.pax?.adults || 2,
          children: item.pax?.children || 0,
          infants: item.pax?.infants || 0,
          unitNetCost: (item.calculation as any)?.totalNetCost || 0,
          unitSellingPrice: item.calculation?.finalTotalSellingPrice || (item.calculation as any)?.sellingPriceFinal || 0,
          totalNetCost: (item.calculation as any)?.totalNetCost || 0,
          totalSellingPrice: item.calculation?.finalTotalSellingPrice || (item.calculation as any)?.sellingPriceFinal || 0,
          marginPercent: (item.calculation as any)?.markupRate ? Math.round((item.calculation as any).markupRate * 100) : 15,
          currency: persistedMasterQuote.currency || 'USD',
          status: 'CONFIRMED',
          selectedAddonNames: item.selectedAddonIds || []
        }));
        const quoteSnapshot: LeadQuoteSnapshot = {
          quoteId: persistedMasterQuote.id,
          quoteNumber: persistedMasterQuote.quoteNumber,
          version: nextVersion,
          quoteDate: timestamp,
          status: persistedMasterQuote.status,
          totalNetCost: persistedMasterQuote.totalNetCost || 0,
          marginAmount: persistedMasterQuote.internalProfit ?? persistedMasterQuote.totalMargin ?? 0,
          marginPercent: persistedMasterQuote.overallMarkupPercent || 15,
          taxAmount: persistedMasterQuote.authoritativeSnapshot?.pricing?.taxesTotal ?? persistedMasterQuote.totalTaxes ?? 0,
          feesAmount: persistedMasterQuote.authoritativeSnapshot?.pricing?.serviceFeesTotal ?? persistedMasterQuote.pricingSnapshot?.serviceFeesTotal ?? 0,
          finalSellingPrice:
            persistedMasterQuote.authoritativeSnapshot?.pricing?.finalCustomerSellingPrice ??
            persistedMasterQuote.finalCustomerSellingPrice ??
            persistedMasterQuote.totalSellingPrice ??
            0,
          currency: persistedMasterQuote.currency,
          itemsCount: (persistedMasterQuote.items || []).length
        };
        const quoteVersions: LeadQuoteVersion[] = finalizedVersionHistory.map(v => ({
          version: v.version,
          createdAt: v.updatedAt,
          createdBy: v.updatedBy,
          createdByUserType: (v.savedByRole as any) || 'B2B_AGENT',
          totalItems: (v.items || persistedMasterQuote.items || []).length,
          totalNetCost: v.totalNetCost || 0,
          totalSellingPrice: v.totalSellingPrice,
          marginPercent: v.marginPercent || persistedMasterQuote.overallMarkupPercent || 15,
          taxTotal: persistedMasterQuote.totalTaxes || 0,
          currency: v.currency || persistedMasterQuote.currency,
          changesSummary: v.changesSummary
        }));
        const linkedLead = dbHost.captureLeadFromSource({
          leadId: targetLead.id,
          contactName: persistedMasterQuote.clientName || targetLead.contactName,
          email: persistedMasterQuote.clientEmail || targetLead.email,
          phone: persistedMasterQuote.clientPhone || targetLead.phone,
          agencyName: persistedMasterQuote.clientCompany || targetLead.agencyName,
          companyName: persistedMasterQuote.clientCompany || targetLead.companyName,
          userId: resolvedClientUserId || targetLead.userId || user?.id,
          userType: createdByUserType === 'B2B_AGENT' ? 'B2B_AGENT' : 'BUYER',
          b2bAgentId: createdByUserType === 'B2B_AGENT' ? user?.id : targetLead.b2bAgentId,
          source: 'QUOTATION_SAVED',
          destinationName: persistedMasterQuote.destination || targetLead.destinationName,
          travelDates: persistedMasterQuote.travelStartDate && persistedMasterQuote.travelEndDate ? `${persistedMasterQuote.travelStartDate} to ${persistedMasterQuote.travelEndDate}` : targetLead.travelDates,
          travelStartDate: persistedMasterQuote.travelStartDate || targetLead.travelStartDate,
          travelEndDate: persistedMasterQuote.travelEndDate || targetLead.travelEndDate,
          paxAdults: persistedMasterQuote.adultsCount || persistedMasterQuote.totalPax || targetLead.paxAdults || 2,
          paxChildren: persistedMasterQuote.childrenCount !== undefined ? persistedMasterQuote.childrenCount : (targetLead.paxChildren || 0),
          travelRequirements: (typeof persistedMasterQuote.agentNotes === 'string' ? persistedMasterQuote.agentNotes : '') || persistedMasterQuote.title || targetLead.travelRequirements || 'Quotation customized for client',
          estimatedBudget: persistedMasterQuote.totalSellingPrice,
          currency: persistedMasterQuote.currency,
          quoteId: persistedMasterQuote.id,
          quoteNumber: persistedMasterQuote.quoteNumber,
          quoteVersion: nextVersion,
          quoteSnapshot,
          quoteVersions,
          requestedProducts: mappedProducts
        }, user);
        persistedMasterQuote.leadId = linkedLead.id;
        persistedMasterQuote.linkedLeadId = linkedLead.id;
        persistedMasterQuote.leadNumber = linkedLead.leadNumber;
        persistedMasterQuote.createdByUid = persistedMasterQuote.createdByUid || (user as any)?.firebaseUid || user?.id;
        persistedMasterQuote.latestVersionId = `v${nextVersion}`;
        // Ensure Firestore master quotation doc carries the canonical resolved leadId & leadNumber
        if (typeof window !== 'undefined' && auth.currentUser) {
          try {
            await setDoc(
              doc(firestoreDb, 'quotations', persistedMasterQuote.id),
              cleanForFirestoreLocal({
                leadId: linkedLead.id,
                linkedLeadId: linkedLead.id,
                leadNumber: linkedLead.leadNumber,
                createdByUid: persistedMasterQuote.createdByUid,
                latestVersionId: `v${nextVersion}`,
                updatedAt: timestamp
              }),
              { merge: true }
            );
          } catch (leadLinkSyncErr) {
            console.warn('[QuotationSave] Non-blocking Firestore leadId sync note:', leadLinkSyncErr);
          }
        }
      }
    }

    dbHost.logAudit(
      user,
      existingQuote ? 'SETTINGS_UPDATED' : 'BOOKING_CREATED',
      'Quotation',
      persistedMasterQuote.id,
      `EXPLICIT_SAVE_DRAFT quote ${persistedMasterQuote.quoteNumber} v${nextVersion} (${persistedMasterQuote.title})`
    );

    dbHost.quotationSaveListeners.forEach((listener: any) => {
      try {
        listener(persistedMasterQuote, user, !existingQuote, existingQuote ? 'SAVED' : 'CREATED');
      } catch {}
    });

    const returnedQuote = !canUserViewInternalCostBreakdown(user)
      ? sanitizeQuoteForAgent(persistedMasterQuote)
      : persistedMasterQuote;
    const returnedVersion = !canUserViewInternalCostBreakdown(user)
      ? sanitizeQuoteVersionForAgent(finalizedFullVersion)
      : finalizedFullVersion;

    const finalResult = {
      quote: returnedQuote,
      versionRecord: returnedVersion,
      versionNumber: nextVersion,
      deduplicated: false
    };
    const cacheNow = Date.now();
    if (dbHost.explicitQuoteSaveCache.size > 80) {
      for (const [k, entry] of dbHost.explicitQuoteSaveCache.entries()) {
        if (cacheNow - entry.timestamp > 600_000) {
          dbHost.explicitQuoteSaveCache.delete(k);
        }
      }
    }
    dbHost.explicitQuoteSaveCache.set(reqKey, { timestamp: cacheNow, result: finalResult });
    return finalResult;
  } finally {
    releaseLock();
    if (dbHost.explicitQuoteSaveLocks.get(targetQuoteId) === chainedLock) {
      dbHost.explicitQuoteSaveLocks.delete(targetQuoteId);
    }
  }
}

export async function executeBackfillPriorLegacyVersionsToSplitStorage(
  dbHost: any,
  params: {
    quoteId: string;
    masterQuote: Quotation;
    priorVersions: QuoteVersionRecord[];
    alreadyCommittedSplitNums: Set<number>;
    user: User | null;
    userRole: string;
    maxDocBytes: number;
    useFirestoreTx: boolean;
    persistenceAdapter?: SplitVersionPersistenceAdapter;
  }
): Promise<void> {
  const {
    quoteId,
    masterQuote,
    priorVersions,
    alreadyCommittedSplitNums,
    user,
    userRole,
    maxDocBytes,
    useFirestoreTx,
    persistenceAdapter
  } = params;
  const migratedAt = new Date().toISOString();
  const allowInternalCosts = canUserViewInternalCostBreakdown(user);
  const sanitizedMasterQuote = stripRestrictedCommercialFieldsForRole(masterQuote, allowInternalCosts);

  for (const prior of priorVersions) {
    if ((prior as any).__isSummaryStub) continue;
    if (prior.manifestStatus === 'FAILED' || prior.manifestStatus === 'PREPARING') continue;
    const vNum = Number(prior.versionNumber || prior.version || 0);
    if (vNum <= 0) continue;

    const verId = `${quoteId}__v${vNum}`;
    const alreadyInMemory = dbHost.memorySplitVersionManifests.get(verId);
    if (
      alreadyCommittedSplitNums.has(vNum) ||
      (alreadyInMemory?.storageFormat === 'SPLIT_SECTIONS_V2' && alreadyInMemory?.manifestStatus === 'COMMITTED')
    ) {
      continue;
    }

    const firebaseUid = typeof window !== 'undefined' ? auth.currentUser?.uid : undefined;
    const enrichedPrior: QuoteVersionRecord = {
      ...prior,
      id: verId,
      quoteId,
      version: vNum,
      versionNumber: vNum,
      agentId: prior.agentId || masterQuote.agentId || firebaseUid || user?.id,
      userId: firebaseUid || prior.userId || masterQuote.userId || user?.id,
      isLatest: false,
      isImmutable: true,
      migrationStatus: prior.migrationStatus || 'MIGRATED_FROM_V1',
      migratedAt: prior.migratedAt || migratedAt
    };

    const sanitizedPrior = stripRestrictedCommercialFieldsForRole(enrichedPrior, allowInternalCosts);

    const split = splitQuotationVersionIntoSections(sanitizedMasterQuote, sanitizedPrior, {
      maxDocBytes,
      manifestStatus: 'PREPARING',
      preserveHistoricalIsolation: true
    });

    const stagedPriorManifest = cleanForFirestoreLocal(
      stripRestrictedCommercialFieldsForRole(
        {
          ...split.manifest,
          manifestStatus: 'PREPARING',
          updatedByRole: userRole,
          migrationStatus: 'MIGRATED_FROM_V1',
          migrationState: 'IN_PROGRESS',
          migratedAt
        },
        allowInternalCosts
      )
    ) as QuoteVersionRecord;

    const manifestBytes = estimateFirestoreDocumentBytes(
      stagedPriorManifest,
      `quotations/${quoteId}/versions/${verId}`
    );
    if (manifestBytes > maxDocBytes || manifestBytes >= FIRESTORE_MAX_DOC_BYTES) {
      throw new Error(
        `Legacy backfill manifest "${verId}" exceeds Firestore safety cap (${manifestBytes} bytes > ${maxDocBytes} bytes).`
      );
    }

    const priorSections = split.sectionDocs.map(secDoc => {
      const sanitizedSec = cleanForFirestoreLocal(
        stripRestrictedCommercialFieldsForRole(
          {
            ...secDoc,
            agentId: secDoc.agentId || sanitizedPrior.agentId,
            userId: secDoc.userId || sanitizedPrior.userId
          },
          allowInternalCosts
        )
      ) as QuotationVersionSectionDocument;
      const secEst = estimateFirestoreDocumentBytes(
        sanitizedSec,
        `quotations/${quoteId}/versions/${verId}/sections/${sanitizedSec.sectionId}`
      );
      if (secEst > maxDocBytes || secEst >= FIRESTORE_MAX_DOC_BYTES) {
        throw new Error(
          `Legacy backfill section "${sanitizedSec.sectionId}" (${verId}) exceeds safety cap (${secEst} bytes).`
        );
      }
      return sanitizedSec;
    });

    const committedAt = prior.committedAt || prior.updatedAt || migratedAt;
    let finalCommittedManifest: QuoteVersionRecord;
    let finalCommittedSections: QuotationVersionSectionDocument[];

    if (useFirestoreTx || persistenceAdapter) {
      try {
        const persisted = await persistVerifiedSplitVersionAsync({
          quoteId,
          versionId: verId,
          originalLogicalVersion: sanitizedPrior,
          stagedManifest: stagedPriorManifest,
          sectionDocs: priorSections,
          isLatest: false,
          committedAt,
          migrationStatus: 'MIGRATED_FROM_V1',
          adapter: persistenceAdapter
        });
        finalCommittedManifest = persisted.committedManifest;
        finalCommittedSections = persisted.readBackSections;
      } catch (err: any) {
        if (useFirestoreTx) {
          await setDoc(
            doc(firestoreDb, 'quotations', quoteId),
            cleanForFirestoreLocal({
              migrationState: 'VERIFICATION_FAILED',
              versionMigrationStates: {
                ...(masterQuote.versionMigrationStates || {}),
                [verId]: {
                  state: 'VERIFICATION_FAILED',
                  updatedAt: new Date().toISOString(),
                  error: err?.message || 'Verification failed',
                  failingFieldPaths:
                    err?.verificationReport?.failingFieldPaths?.map((f: any) => f.path) || []
                }
              }
            }),
            { merge: true }
          ).catch(() => undefined);
        }
        throw err;
      }
    } else {
      const verifiedAt = new Date().toISOString();
      finalCommittedManifest = {
        ...stagedPriorManifest,
        manifestStatus: 'COMMITTED',
        migrationStatus: 'MIGRATED_FROM_V1',
        migrationState: 'COMMITTED',
        committedAt,
        verifiedAt,
        isLatest: false
      };
      finalCommittedSections = priorSections;

      const reconstructed = reconstructQuotationVersionFromSections(
        finalCommittedManifest,
        finalCommittedSections,
        { verifyIntegrity: true }
      );
      const verificationReport = verifyVersionRoundTripIntegrity({
        originalVersion: sanitizedPrior,
        reconstructedVersion: reconstructed,
        manifest: finalCommittedManifest,
        sectionDocs: finalCommittedSections
      });
      if (!verificationReport.passed) {
        const topPaths = verificationReport.failingFieldPaths
          .slice(0, 8)
          .map(f => `${f.path} (${f.reason})`)
          .join('; ');
        const err: any = new Error(
          `Legacy backfill round-trip verification failed for ${verId}. Hash ${verificationReport.originalCanonicalHash} vs ${verificationReport.reconstructedCanonicalHash}. Failing paths: ${topPaths}`
        );
        err.verificationReport = verificationReport;
        throw err;
      }
    }

    dbHost.memorySplitVersionManifests.set(verId, finalCommittedManifest);
    dbHost.memorySplitVersionSections.set(verId, finalCommittedSections);
    dbHost.hydratedSplitVersionCache.set(verId, {
      ...sanitizedPrior,
      storageFormat: 'SPLIT_SECTIONS_V2',
      manifestStatus: 'COMMITTED',
      migrationStatus: 'MIGRATED_FROM_V1',
      migrationState: 'COMMITTED',
      committedAt: finalCommittedManifest.committedAt,
      verifiedAt: finalCommittedManifest.verifiedAt,
      sections: finalCommittedManifest.sections,
      sectionIds: finalCommittedManifest.sectionIds,
      sectionCount: finalCommittedManifest.sectionCount,
      chunkCount: finalCommittedManifest.chunkCount,
      sectionsIntegrityHash: finalCommittedManifest.sectionsIntegrityHash,
      totalReconstructedBytes: finalCommittedManifest.totalReconstructedBytes,
      hasHydratedSections: true
    });
    alreadyCommittedSplitNums.add(vNum);
  }
}

export async function executeLoadQuotationVersionFull(
  dbHost: any,
  quoteId: string,
  versionNumberOrId: number | string,
  user: User | null = null,
  options: { bypassCache?: boolean } = {}
): Promise<QuoteVersionRecord | null> {
  if (!quoteId) return null;
  const rawQuote = dbHost.getAllSavedQuotes().find((q: Quotation) => q.id === quoteId || q.quoteNumber === quoteId);
  const resolvedQuoteId = rawQuote?.id || quoteId;
  const verNum =
    typeof versionNumberOrId === 'number'
      ? versionNumberOrId
      : Number(String(versionNumberOrId).split('__v').pop() || 0);
  const resolvedVersionId =
    typeof versionNumberOrId === 'string' && versionNumberOrId.includes('__v')
      ? versionNumberOrId
      : `${resolvedQuoteId}__v${verNum}`;

  if (!options.bypassCache) {
    const memHydrated = dbHost.hydratedSplitVersionCache.get(resolvedVersionId);
    if (memHydrated) {
      return user === null || canUserViewInternalCostBreakdown(user)
        ? memHydrated
        : sanitizeQuoteVersionForAgent(memHydrated);
    }
  }

  let allVersions = dbHost.getQuotationVersions(resolvedQuoteId, null);
  let manifest = allVersions.find((v: QuoteVersionRecord) => v.id === resolvedVersionId || (verNum > 0 && v.version === verNum));

  if ((!manifest || !manifest.storageFormat) && typeof window !== 'undefined' && auth.currentUser) {
    try {
      const mSnap = await getDoc(doc(firestoreDb, 'quotations', resolvedQuoteId, 'versions', resolvedVersionId));
      performanceMonitor.recordFirestoreRead(1);
      if (mSnap.exists()) {
        const mData = mSnap.data() as QuoteVersionRecord;
        if (!(mData as any).isDeleted && mData.manifestStatus !== 'FAILED' && mData.manifestStatus !== 'PREPARING') {
          manifest = {
            ...mData,
            id: mData.id || mSnap.id,
            quoteId: mData.quoteId || resolvedQuoteId,
            version: Number(mData.versionNumber || mData.version || verNum || 1),
            versionNumber: Number(mData.versionNumber || mData.version || verNum || 1)
          };
        }
      }
    } catch (err) {
      console.debug(`[DB] loadQuotationVersionFullAsync manifest fetch note (${resolvedVersionId}):`, err);
    }
  }

  if (!manifest) return null;

  let fullRecord: QuoteVersionRecord = manifest;
  if (manifest.storageFormat === 'SPLIT_SECTIONS_V2' && !manifest.hasHydratedSections) {
    let sectionDocs: QuotationVersionSectionDocument[] = [];
    const memSecs = dbHost.memorySplitVersionSections.get(manifest.id || resolvedVersionId);
    if (memSecs && memSecs.length > 0 && !options.bypassCache) {
      sectionDocs = memSecs;
    } else if (typeof window !== 'undefined' && auth.currentUser) {
      const secSnap = await getDocs(
        collection(firestoreDb, 'quotations', resolvedQuoteId, 'versions', manifest.id || resolvedVersionId, 'sections')
      );
      performanceMonitor.recordFirestoreRead(secSnap.size || 1);
      sectionDocs = secSnap.docs.map(d => d.data() as QuotationVersionSectionDocument);
      if (sectionDocs.length > 0) {
        dbHost.memorySplitVersionSections.set(manifest.id || resolvedVersionId, sectionDocs);
      }
    }

    if (sectionDocs.length > 0) {
      fullRecord = reconstructQuotationVersionFromSections(manifest, sectionDocs, {
        verifyIntegrity: true
      });
    }
  } else if (!manifest.storageFormat || manifest.storageFormat === 'SINGLE_DOC_V1') {
    fullRecord = { ...manifest, hasHydratedSections: true };
  }

  dbHost.hydratedSplitVersionCache.set(resolvedVersionId, fullRecord);

  const existingSub = dbHost.getItem(`quote_versions_${resolvedQuoteId}`, []) as QuoteVersionRecord[];
  const sIdx = existingSub.findIndex(v => (v.id && v.id === resolvedVersionId) || v.version === fullRecord.version);
  const nextSub = [...existingSub];
  if (sIdx >= 0) nextSub[sIdx] = fullRecord;
  else nextSub.unshift(fullRecord);
  dbHost.setItem(`quote_versions_${resolvedQuoteId}`, nextSub, false);

  return user === null || canUserViewInternalCostBreakdown(user)
    ? fullRecord
    : sanitizeQuoteVersionForAgent(fullRecord);
}
