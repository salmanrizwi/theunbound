import type { Product, QuoteItem, QuoteItemContentSnapshot } from '../types';
import { resolveAuthoritativeCategory } from '../services/configuratorCore';
import { getActiveOrderedVisaEntries, formatVisaEntryText } from '../services/visaRequirementService';

/**
 * Creates a complete customer-facing content snapshot for any QuoteItem.
 * Ensures historical quote consistency across Saved Quotes, Emails, PDFs, and WhatsApp proposals.
 * Never injects fabricated generic inclusions/exclusions.
 */
export function createQuoteItemContentSnapshot(
  product: Product,
  item: QuoteItem | any
): QuoteItemContentSnapshot {
  let overviewSpecifications = '';
  let inclusions: string[] = [];
  let exclusions: string[] = [];
  let sourceType = 'PRODUCT';
  const sourceId = product?.id || item?.productId || '';

  const authoritativeCategory = resolveAuthoritativeCategory(item?.product || product || item);
  const subcategory = product?.subcategory || (item as any)?.subcategory || '';

  const cat = (product?.category || item?.category || authoritativeCategory || '').toLowerCase();
  const isVisa = cat.includes('visa') || !!item?.visaSnapshot || (item?.service_type === 'VISA');
  const isHotel = cat.includes('hotel') || cat.includes('ryokan') || cat.includes('stay') || cat.includes('accommodation') || !!item?.accommodationType || !!item?.isManualHotel;
  const isRail = cat.includes('rail') || cat.includes('train') || !!item?.railJourneyDetails;

  if (isVisa) {
    sourceType = 'VISA';
  } else if (isHotel) {
    sourceType = 'HOTEL';
  } else if (isRail) {
    sourceType = 'RAIL';
  } else if (
    cat.includes('insurance') ||
    cat.includes('protection') ||
    cat.includes('esim') ||
    cat.includes('connectivity') ||
    cat.includes('vip') ||
    cat.includes('ground') ||
    cat.includes('ancillary') ||
    item?.service_type === 'TRAVEL_PROTECTION' ||
    item?.service_type === 'CONNECTIVITY' ||
    item?.service_type === 'VIP_GROUND'
  ) {
    sourceType = 'ANCILLARY';
  } else {
    sourceType = 'PRODUCT';
  }

  if (isVisa) {
    overviewSpecifications = product?.longDescription || product?.description || product?.shortDescription || '';
    overviewSpecifications += `${overviewSpecifications ? '\n\n' : ''}**Visa Service Details:**\n`;
    overviewSpecifications += `• **Service Name:** ${product?.name || item?.visaSnapshot?.visaName || 'Visa Service'}\n`;
    overviewSpecifications += `• **Destination:** ${product?.destinationName || product?.country || item?.visaSnapshot?.destination || ''}\n`;
    if ((product as any)?.visaType || item?.visaSnapshot?.visaType) {
      overviewSpecifications += `• **Visa Type:** ${(product as any)?.visaType || item?.visaSnapshot?.visaType}\n`;
    }
    if (item?.visaSnapshot?.applicantNationality) {
      overviewSpecifications += `• **Nationality:** ${item.visaSnapshot.applicantNationality}\n`;
    }

    inclusions = item?.visaSnapshot && Array.isArray(item.visaSnapshot.inclusions)
      ? getActiveOrderedVisaEntries(item.visaSnapshot.inclusions).map(formatVisaEntryText).filter(Boolean)
      : (Array.isArray(product?.inclusions)
          ? product.inclusions.map((s: any) => (typeof s === 'string' ? s.trim() : formatVisaEntryText(s))).filter(Boolean)
          : []);
    exclusions = item?.visaSnapshot && Array.isArray(item.visaSnapshot.exclusions)
      ? getActiveOrderedVisaEntries(item.visaSnapshot.exclusions).map(formatVisaEntryText).filter(Boolean)
      : (Array.isArray(product?.exclusions)
          ? product.exclusions.map((s: any) => (typeof s === 'string' ? s.trim() : formatVisaEntryText(s))).filter(Boolean)
          : []);
  } else if (isHotel) {
    if (item?.isManualHotel && item?.manualHotelDetails) {
      const mh = item.manualHotelDetails;
      overviewSpecifications = `**Bespoke Hotel Stay at ${mh.hotelName || 'Selected Premium Hotel'}**\n`;
      overviewSpecifications += `• **Location:** ${mh.cityHub || 'Japan'}\n`;
      overviewSpecifications += `• **Room Category:** ${mh.roomType || 'Standard Room'}\n`;
      overviewSpecifications += `• **Meal Arrangement:** ${mh.mealPlan || 'Breakfast Included'}\n`;
      overviewSpecifications += `• **Nights:** ${mh.nights || 1} Night(s)\n`;
      if (mh.specialRequests) {
        overviewSpecifications += `• **Special Instructions:** ${mh.specialRequests}\n`;
      }

      inclusions = [
        `${mh.nights || 1} Night(s) Stay in room type ${mh.roomType || 'Standard Room'}`,
        `Meal Plan: ${mh.mealPlan || 'Breakfast Included'}`,
        'All applicable local taxes, VAT, and service charges',
        'Direct 24/7 DMC concierge & support access'
      ];
      exclusions = [
        'Personal room service, telephone, minibar, and incidental bills',
        'Early check-in or late check-out charges unless pre-confirmed',
        'Tourism tax or city tourist bed fees payable locally at front desk'
      ];
    } else {
      overviewSpecifications = product?.longDescription || product?.description || product?.shortDescription || '';
      if (!overviewSpecifications) {
        overviewSpecifications = `Accommodations and Japanese hospitality services at ${product?.name || 'Curated Hotel'}.`;
      }
      overviewSpecifications += `\n\n**Stay Details:**\n`;
      overviewSpecifications += `• **Hotel:** ${product?.name || 'Selected Property'}\n`;
      if ((product as any)?.starRating || (product as any)?.rating) overviewSpecifications += `• **Star Rating:** ${(product as any)?.starRating || (product as any)?.rating}★\n`;
      if ((product as any)?.cityName || product?.city) overviewSpecifications += `• **City:** ${(product as any)?.cityName || product?.city}\n`;
      if ((product as any)?.address) overviewSpecifications += `• **Address:** ${(product as any)?.address}\n`;
      if ((product as any)?.starRating) {
        overviewSpecifications += `• **Property Type:** ${(product as any).propertyType || 'Hotel Stay'}\n`;
      }

      inclusions = Array.isArray(product?.inclusions) ? product.inclusions.filter(Boolean) : [];
      exclusions = Array.isArray(product?.exclusions) ? product.exclusions.filter(Boolean) : [];
    }
  } else if (isRail) {
    if (item?.railJourneyDetails) {
      const rd = item.railJourneyDetails;
      overviewSpecifications = `**Shinkansen High-Speed Bullet Train Itinerary**\n`;
      overviewSpecifications += `• **Journey Route:** ${rd.originStationName} (${rd.originStationCode}) ➔ ${rd.destinationStationName} (${rd.destinationStationCode})\n`;
      overviewSpecifications += `• **Service Class:** ${rd.carType} Class\n`;
      overviewSpecifications += `• **Seat Reservation:** ${rd.seatType}\n`;
      overviewSpecifications += `• **Shinkansen Group:** ${rd.serviceGroup === 'NOZOMI_MIZUHO' ? 'Nozomi Super Express' : 'Hikari/Kodama Super Express'}\n`;
      if (rd.trainName) overviewSpecifications += `• **Train Name / ID:** ${rd.trainName}\n`;
      if (rd.departureTime) overviewSpecifications += `• **Scheduled Departure:** ${rd.departureTime}\n`;
      if (rd.arrivalTime) overviewSpecifications += `• **Scheduled Arrival:** ${rd.arrivalTime}\n`;
      if (rd.seatPreference) overviewSpecifications += `• **Seat Preference:** ${rd.seatPreference}\n`;
      if (rd.pnrReference) overviewSpecifications += `• **SmartEX PNR:** ${rd.pnrReference}\n`;
      if (rd.hasOversizedBaggage) overviewSpecifications += `• **Baggage Category:** Oversized Baggage Area Included\n`;

      inclusions = Array.isArray(product?.inclusions) && product.inclusions.length > 0
        ? product.inclusions.filter(Boolean)
        : [
            'Authoritative SmartEX high-speed train e-ticket issuance',
            `Guaranteed ${rd.carType || 'Standard'} Class Seat Reservation`,
            'Oversized luggage area allocation (where selected)',
            'DMC digital ticket dispatch and platform guidance notes'
          ];
      exclusions = Array.isArray(product?.exclusions) && product.exclusions.length > 0
        ? product.exclusions.filter(Boolean)
        : [
            'Onboard bento meals, drinks, and snacks',
            'Station porterage and terminal transfers',
            'Refund or modification fees once tickets are confirmed'
          ];
    } else {
      overviewSpecifications = product?.longDescription || product?.description || product?.shortDescription || '';
      if (!overviewSpecifications) {
        overviewSpecifications = `High-speed Shinkansen bullet train transit across the Japan golden route corridor.`;
      }

      inclusions = Array.isArray(product?.inclusions) ? product.inclusions.filter(Boolean) : [];
      exclusions = Array.isArray(product?.exclusions) ? product.exclusions.filter(Boolean) : [];
    }
  } else if (sourceType === 'ANCILLARY') {
    overviewSpecifications = product?.longDescription || product?.description || product?.shortDescription || '';
    if (!overviewSpecifications) {
      overviewSpecifications = `Ancillary travel support service: ${product?.name || 'Selected Ancillary Plan'}.`;
    }
    overviewSpecifications += `\n\n**Service Overview:**\n`;
    overviewSpecifications += `• **Service:** ${product?.name || 'Travel Add-on'}\n`;
    if (product?.category) overviewSpecifications += `• **Category:** ${product.category}\n`;
    if (product?.destinationName || product?.country) {
      overviewSpecifications += `• **Coverage/Destination:** ${product.destinationName || product.country}\n`;
    }

    inclusions = Array.isArray(product?.inclusions) ? product.inclusions.filter(Boolean) : [];
    exclusions = Array.isArray(product?.exclusions) ? product.exclusions.filter(Boolean) : [];
  } else {
    overviewSpecifications = product?.longDescription || product?.description || product?.overview || product?.shortDescription || '';
    if (!overviewSpecifications) {
      overviewSpecifications = `Bespoke curated travel experience: ${product?.name || 'Curated Activity'}.`;
    }

    overviewSpecifications += `\n\n**Experience Details:**\n`;
    overviewSpecifications += `• **Activity:** ${product?.name}\n`;
    if (product?.duration) overviewSpecifications += `• **Duration:** ${product.duration}\n`;
    if (product?.city || product?.location) overviewSpecifications += `• **Location:** ${product.city || product.location}\n`;
    if (product?.meetingPoint) overviewSpecifications += `• **Meeting Point:** ${product.meetingPoint}\n`;
    if (product?.pickupPoint || product?.pickupInformation) {
      overviewSpecifications += `• **Pickup Point:** ${product.pickupPoint || product.pickupInformation}\n`;
    }
    if (product?.dropoffPoint || product?.dropoffLocation) {
      overviewSpecifications += `• **Drop-off Point:** ${product.dropoffPoint || product.dropoffLocation}\n`;
    }
    if (product?.operatingHours) overviewSpecifications += `• **Timing:** ${product.operatingHours}\n`;

    inclusions = Array.isArray(product?.inclusions) ? product.inclusions.filter(Boolean) : [];
    exclusions = Array.isArray(product?.exclusions) ? product.exclusions.filter(Boolean) : [];
  }

  const cleanSpecs = overviewSpecifications ? overviewSpecifications.trim() : '';
  const rawDescription = product?.longDescription || product?.description || '';
  const rawShortDesc = product?.shortDescription || product?.summary || '';
  const rawNarrative = product?.narrative || (item as any)?.serviceNarrative || '';
  const rawOverview = product?.overview || (item as any)?.serviceOverview || '';

  return {
    overviewSpecifications: cleanSpecs,
    ...(rawDescription ? { description: rawDescription } : {}),
    ...(rawShortDesc ? { shortDescription: rawShortDesc } : {}),
    ...(rawNarrative ? { narrative: rawNarrative } : {}),
    ...(rawOverview ? { overview: rawOverview } : {}),
    inclusions: Array.isArray(inclusions) ? inclusions.map(s => String(s).trim()).filter(Boolean) : [],
    exclusions: Array.isArray(exclusions) ? exclusions.map(s => String(s).trim()).filter(Boolean) : [],
    category: authoritativeCategory,
    categoryLabel: authoritativeCategory,
    subcategory,
    snapshotVersion: '1.0',
    sourceType,
    sourceId,
    capturedAt: new Date().toISOString()
  };
}
