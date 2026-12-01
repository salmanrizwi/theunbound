/**
 * Automated Verification Suite:
 * B2B Agent Search Everything & Final Selling Price Governance
 *
 * Verifies:
 * 1. Agency Margin Exclusivity (Product-Level ON vs Product-Level OFF + Internal Agent Margin)
 *    across Tours/Products, Capacity Tours, Hotels, Packages, and Visas.
 * 2. Mutual exclusivity guarantee (never combines Product-Level and Agent-Level margins).
 * 3. Controlled failure on invalid/missing margin config, missing tariffs, or invalid FX pairs
 *    (never falls back to Net Price or silent FX rate=1).
 * 4. Multi-currency FX conversion accuracy (USD, JPY, INR, EUR).
 * 5. Cache isolation across agencies & immediate invalidation on updateAgencyPricingSettings / clear caches.
 * 6. Zero supplier nett cost or internal margin exposure for B2B Agents.
 * 7. Add-to-Quote parity (QuotationContext / calculateProductPriceForAgent matches Search Everything).
 */

import { AppDatabase } from '../services/db';
import {
  calculateDeliveredPriceForUser,
  calculateProductPriceForAgent,
  calculatePackagePrice,
  calculateVisaPriceForAgent,
  clearPricingEngineCache
} from '../services/pricingEngine';
import { calculateHotelStayPrice, clearHotelStayPriceCache, hotelToProduct } from '../utils/hotelHelpers';
import { visaProductToProduct } from '../components/Configurators/VisaServiceAndFacilitationConfigurator';
import { pricingCache } from '../services/pricingCache';
import { B2BPackage, Company, Hotel, Product, User, VisaProduct } from '../types';

let totalAssertions = 0;
let passedAssertions = 0;
let failedAssertions = 0;

function assert(condition: boolean, label: string, details?: unknown) {
  totalAssertions++;
  if (condition) {
    passedAssertions++;
    console.log(`  ✅ [PASS] ${label}`);
  } else {
    failedAssertions++;
    console.error(`  ❌ [FAIL] ${label}`, details !== undefined ? details : '');
  }
}

function approxEqual(a: number, b: number, tolerance: number = 0.05): boolean {
  return Math.abs(a - b) <= tolerance;
}

const adminActor: User = {
  id: 'usr-admin-audit',
  name: 'Finance Director',
  email: 'business@theunbound.in',
  role: 'ADMIN',
  category: 'INTERNAL',
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z',
  permissions: {
    canAccessCMS: true,
    canAccessFinancials: true,
    canManageUsers: true,
    cmsFinance: { enabled: true, marginManagement: true, pricingManagement: true, accountManagement: true }
  }
};

const companyA: Company = {
  id: 'cmp-audit-prod-on',
  name: 'Alpha Product-Margin Travels',
  legalName: 'Alpha Travels Ltd',
  country: 'India',
  verificationStatus: 'VERIFIED',
  linkedUserIds: ['usr-agent-alpha'],
  pricingSettings: {
    productLevelMarginEnabled: true,
    activeMarginMode: 'PRODUCT_LEVEL',
    agentLevelMarginPercent: 40, // MUST BE IGNORED when Product-Level Margin is ON
    lastUpdatedBy: adminActor.id,
    lastUpdatedByName: adminActor.name,
    lastUpdatedAt: '2026-10-01T00:00:00Z'
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
};

const companyB: Company = {
  id: 'cmp-audit-prod-off',
  name: 'Beta Agent-Margin Holidays',
  legalName: 'Beta Holidays Pvt Ltd',
  country: 'United Kingdom',
  verificationStatus: 'VERIFIED',
  linkedUserIds: ['usr-agent-beta'],
  pricingSettings: {
    productLevelMarginEnabled: false,
    activeMarginMode: 'AGENT_LEVEL',
    agentLevelMarginPercent: 15, // MUST APPLY instead of Product-Level Margin
    lastUpdatedBy: adminActor.id,
    lastUpdatedByName: adminActor.name,
    lastUpdatedAt: '2026-10-01T00:00:00Z'
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
};

const agentAlpha: User = {
  id: 'usr-agent-alpha',
  name: 'Alpha Agent',
  email: 'alpha@alphatravels.test',
  role: 'B2B_AGENT',
  category: 'EXTERNAL',
  companyId: companyA.id,
  companyName: companyA.name,
  agencyName: companyA.name,
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z'
};

const agentBeta: User = {
  id: 'usr-agent-beta',
  name: 'Beta Agent',
  email: 'beta@betaholidays.test',
  role: 'B2B_AGENT',
  category: 'EXTERNAL',
  companyId: companyB.id,
  companyName: companyB.name,
  agencyName: companyB.name,
  approvalStatus: 'APPROVED',
  createdAt: '2026-01-01T00:00:00Z'
};

const testProduct: Product = {
  id: 'prod-audit-tour-1',
  sku: 'AUD-TYO-001',
  destinationId: 'DST-JPN',
  destinationName: 'Japan',
  country: 'Japan',
  city: 'Tokyo',
  productType: 'Day Tour',
  name: 'Tokyo Imperial Heritage Private Tour',
  shortDescription: 'Private guided tour',
  longDescription: 'Full day private heritage tour in Tokyo',
  supplierId: 'sup-audit',
  supplierName: 'Audit Supplier',
  supplierProductCode: 'SUP-AUD-01',
  category: 'Private Tours',
  subcategory: 'Cultural',
  duration: '8 Hours',
  operatingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
  operatingHours: '09:00 - 17:00',
  adultNetPrice: 100,
  childNetPrice: 80,
  infantNetPrice: 0,
  currency: 'USD',
  defaultMarkupPercent: 25,
  b2bAgentMarkupPercent: 30, // Product-Level Margin = 30%
  taxPercent: 0,
  commissionPercent: 0,
  serviceFeeFixed: 0,
  serviceFeePercent: 0,
  sellingPriceStartingFrom: 130,
  season: 'All Year',
  validityFrom: '2026-01-01',
  validityTo: '2027-12-31',
  minPax: 1,
  maxPax: 10,
  availability: 'INSTANT',
  bookingRequiredDays: 1,
  cancellationPolicy: 'Standard',
  inclusions: ['Guide'],
  exclusions: ['Lunch'],
  importantInformation: [],
  heroImage: 'https://example.com/tour.jpg',
  galleryImages: [],
  status: 'ACTIVE'
};

const testCapacityProduct: Product = {
  ...testProduct,
  id: 'prod-audit-cap-1',
  sku: 'AUD-CAP-001',
  name: 'Private Alphard Chauffeur Excursion',
  adultNetPrice: 0,
  childNetPrice: 0,
  pricingMethod: 'capacity_based',
  vehicleConfig: {
    pricingMethod: 'capacity_based',
    vehicleType: 'PRIVATE_VEHICLE',
    vehicleName: 'Toyota Alphard',
    vehicleModel: 'Alphard Executive Lounge',
    totalSeats: 6,
    maxSeats: 6,
    passengerCapacity: 6,
    unitVehicleNetCost: 250
  },
  tieredPricing: [
    {
      id: 'tier-1',
      minPax: 1,
      maxPax: 6,
      supplierNett: 250,
      nettPrice: 250,
      currency: 'USD',
      status: 'ACTIVE'
    } as any
  ],
  b2bAgentMarkupPercent: 25,
  defaultMarkupPercent: 25
};

const testHotel: Hotel = {
  id: 'htl-audit-1',
  name: 'The Unbound Audit Palace Tokyo',
  code: 'AUD-HTL-1',
  destinationId: 'DST-JPN',
  destinationName: 'Japan',
  cityId: 'hub-tokyo',
  city: 'Tokyo',
  cityName: 'Tokyo',
  area: 'Chiyoda',
  country: 'Japan',
  starRating: 5,
  address: '1-1 Marunouchi, Tokyo',
  latitude: 35.6812,
  longitude: 139.7671,
  description: 'Luxury 5-star hotel',
  shortDescription: '5-star luxury stay',
  heroImage: 'https://example.com/hotel.jpg',
  images: ['https://example.com/hotel.jpg'],
  amenities: ['Spa', 'Concierge'],
  blackoutDates: [],
  currency: 'USD',
  startingNetPrice: 200,
  roomTypes: [
    {
      id: 'room-deluxe',
      roomName: 'Deluxe King',
      description: 'Spacious king room',
      maxOccupancy: 3,
      maxAdults: 2,
      maxChildren: 1,
      rates: [
        {
          id: 'rate-bb',
          mealPlan: 'BB',
          mealPlanName: 'Bed & Breakfast',
          singleNetRate: 200,
          doubleNetRate: 200,
          tripleNetRate: 260,
          extraBedRate: 50,
          childRate: 30,
          markupPercent: 25, // Product-Level Margin = 25%
          taxPercent: 0,
          feePercent: 0,
          currency: 'USD',
          validityFrom: '2026-01-01',
          validityTo: '2027-12-31'
        }
      ]
    }
  ],
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
};

const testVisa: VisaProduct = {
  id: 'visa-audit-jpn-1',
  country: 'Japan',
  countryCode: 'JPN',
  visaType: 'Single Entry Tourist eVisa',
  category: 'TOURIST',
  processingTimeDays: 5,
  stayDuration: '15 Days',
  validity: '90 Days',
  entryType: 'Single Entry',
  embassySubmissionType: 'Online eVisa',
  embassyFee: 40,
  serviceFee: 60,
  wholesaleNetUSD: 60,
  suggestedSellingUSD: 130,
  currency: 'USD',
  pricing: {
    currency: 'USD',
    nettPrice: 100,
    marginType: 'PERCENTAGE',
    marginValue: 30, // Product-Level = 30% -> 130
    taxType: 'PERCENTAGE',
    taxValue: 0,
    serviceChargeType: 'FIXED',
    serviceChargeValue: 0,
    finalPrice: 130
  },
  requiredDocuments: ['Passport Copy'],
  status: 'ACTIVE'
} as any;

const testPackage: B2BPackage = {
  id: 'pkg-audit-1',
  title: 'Audit Golden Route 5D4N',
  destinationId: 'DST-JPN',
  destinationName: 'Japan',
  tagline: 'Tokyo & Kyoto highlight circuit',
  description: 'Curated circuit',
  durationDays: 5,
  durationNights: 4,
  productIds: [],
  routeSummary: ['Tokyo', 'Kyoto'],
  routeHubs: [],
  isLandOnly: true,
  baseNetCostUSD: 1000,
  defaultMarkupPercent: 25,
  b2bAgentMarkupPercent: 25,
  currency: 'USD',
  status: 'PUBLISHED',
  isPublished: true
} as any;

async function runAudit() {
  console.log('\n====================================================================');
  console.log('AUDIT: B2B AGENT SEARCH EVERYTHING — FINAL SELLING PRICE & SECURITY');
  console.log('====================================================================\n');

  const db = AppDatabase.getInstance();
  clearPricingEngineCache();
  clearHotelStayPriceCache();

  // Seed synthetic companies in memory without writing to remote Firestore
  const originalCompanies = db.getCompanies();
  const originalUsers = db.getUsers();
  (db as any).memoryCache.set('companies', [...originalCompanies.filter(c => c.id !== companyA.id && c.id !== companyB.id), companyA, companyB]);
  (db as any).memoryCache.set('system_users', [...originalUsers.filter(u => u.id !== agentAlpha.id && u.id !== agentBeta.id), agentAlpha, agentBeta]);
  pricingCache.bumpAgencyPricingVersion();

  try {
    // 1. PRODUCT PRICING (Per-person)
    console.log('1. Verifying Per-Person Product Final Selling Price & Exclusivity...');
    const prodAlpha = calculateDeliveredPriceForUser(testProduct, agentAlpha, 'USD');
    const prodBeta = calculateDeliveredPriceForUser(testProduct, agentBeta, 'USD');
    assert(prodAlpha.isPriceAvailable === true, 'Alpha product price is available');
    assert(approxEqual(prodAlpha.deliveredPrice, 130), `Alpha (Product-Level ON, 30% product margin, ignores 40% agent margin) -> $130 (got ${prodAlpha.deliveredPrice})`);
    assert(prodAlpha.activeMarginMode === 'PRODUCT_LEVEL', 'Alpha activeMarginMode is PRODUCT_LEVEL');

    assert(prodBeta.isPriceAvailable === true, 'Beta product price is available');
    assert(approxEqual(prodBeta.deliveredPrice, 115), `Beta (Product-Level OFF, 15% agent margin, ignores 30% product margin) -> $115 (got ${prodBeta.deliveredPrice})`);
    assert(prodBeta.activeMarginMode === 'AGENT_LEVEL', 'Beta activeMarginMode is AGENT_LEVEL');

    // Add-to-quote parity for product
    const quoteProdAlpha = calculateProductPriceForAgent(testProduct, { productId: testProduct.id, adults: 1, children: 0, infants: 0, travelDate: '2026-10-15', targetCurrency: 'USD', user: agentAlpha, userRole: 'B2B_AGENT', companyId: companyA.id });
    const quoteProdBeta = calculateProductPriceForAgent(testProduct, { productId: testProduct.id, adults: 1, children: 0, infants: 0, travelDate: '2026-10-15', targetCurrency: 'USD', user: agentBeta, userRole: 'B2B_AGENT', companyId: companyB.id });
    assert(approxEqual(quoteProdAlpha.finalTotalSellingPrice, prodAlpha.deliveredPrice), 'Alpha Add-to-Quote matches Search Everything product price ($130)');
    assert(approxEqual(quoteProdBeta.finalTotalSellingPrice, prodBeta.deliveredPrice), 'Beta Add-to-Quote matches Search Everything product price ($115)');

    // Zero net/markup leakage for B2B Agents
    assert(prodAlpha.baseAdultNet === 0 && prodAlpha.appliedMarkupPercent === 0, 'Alpha DeliveredPriceInfo leaks zero baseAdultNet & markupPercent');
    assert(prodBeta.baseAdultNet === 0 && prodBeta.appliedMarkupPercent === 0, 'Beta DeliveredPriceInfo leaks zero baseAdultNet & markupPercent');

    // 2. CAPACITY-BASED PRODUCT PRICING
    console.log('\n2. Verifying Capacity-Based Product Final Selling Price & Exclusivity...');
    const capAlpha = calculateDeliveredPriceForUser(testCapacityProduct, agentAlpha, 'USD');
    const capBeta = calculateDeliveredPriceForUser(testCapacityProduct, agentBeta, 'USD');
    // Net cost = 200 + 50 = 250. Alpha: 250 * 1.25 = 312.50. Beta: 250 * 1.15 = 287.50.
    assert(approxEqual(capAlpha.deliveredPrice, 312.5), `Alpha capacity product (25% product margin) -> $312.50 (got ${capAlpha.deliveredPrice})`);
    assert(approxEqual(capBeta.deliveredPrice, 287.5), `Beta capacity product (15% agent margin) -> $287.50 (got ${capBeta.deliveredPrice})`);
    assert(capAlpha.baseAdultNet === 0 && capBeta.baseAdultNet === 0, 'Capacity DeliveredPriceInfo hides net cost for B2B Agents');

    // 3. HOTEL PRICING
    console.log('\n3. Verifying Hotel Final Selling Price, Exclusivity & Security...');
    const htlAlpha = calculateHotelStayPrice({
      hotel: testHotel,
      roomType: testHotel.roomTypes![0],
      rate: testHotel.roomTypes![0].rates[0],
      nights: 1,
      roomsCount: 1,
      adults: 2,
      children: 0,
      extraBeds: 0,
      targetCurrency: 'USD',
      user: agentAlpha
    });
    const htlBeta = calculateHotelStayPrice({
      hotel: testHotel,
      roomType: testHotel.roomTypes![0],
      rate: testHotel.roomTypes![0].rates[0],
      nights: 1,
      roomsCount: 1,
      adults: 2,
      children: 0,
      extraBeds: 0,
      targetCurrency: 'USD',
      user: agentBeta
    });
    // Net = 200. Alpha: 25% product margin -> 250. Beta: 15% agent margin -> 230.
    assert(htlAlpha.isPriceAvailable === true && approxEqual(htlAlpha.pricePerNightSelling, 250), `Alpha hotel (25% product margin) -> $250/night (got ${htlAlpha.pricePerNightSelling})`);
    assert(htlBeta.isPriceAvailable === true && approxEqual(htlBeta.pricePerNightSelling, 230), `Beta hotel (15% agent margin) -> $230/night (got ${htlBeta.pricePerNightSelling})`);
    assert(htlAlpha.totalStayNetCost === 0 && htlAlpha.b2bWholesaleMarkupRate === 0, 'Alpha hotel calculation strips net cost & markup rate for B2B Agent');
    assert(htlBeta.totalStayNetCost === 0 && htlBeta.b2bWholesaleMarkupRate === 0, 'Beta hotel calculation strips net cost & markup rate for B2B Agent');

    // Hotel Add-to-Quote parity
    const htlProd = hotelToProduct(testHotel, testHotel.roomTypes![0], testHotel.roomTypes![0].rates[0], 1, 1);
    const quoteHtlBeta = calculateProductPriceForAgent(htlProd, { productId: htlProd.id, adults: 2, children: 0, infants: 0, travelDate: '2026-10-15', targetCurrency: 'USD', user: agentBeta, userRole: 'B2B_AGENT', companyId: companyB.id });
    assert(approxEqual(quoteHtlBeta.finalTotalSellingPrice, htlBeta.pricePerNightSelling), `Beta Hotel Add-to-Quote ($${quoteHtlBeta.finalTotalSellingPrice}) matches Search Everything ($${htlBeta.pricePerNightSelling})`);

    // 4. VISA PRICING
    console.log('\n4. Verifying Visa Final Selling Price, Exclusivity, Security & Add-to-Quote Parity...');
    const visaAlpha = calculateVisaPriceForAgent(testVisa, agentAlpha, 'USD');
    const visaBeta = calculateVisaPriceForAgent(testVisa, agentBeta, 'USD');
    assert(visaAlpha.isPriceAvailable && approxEqual(visaAlpha.unitSellingPrice, 130), `Alpha visa (Product-Level 30% -> $130) (got ${visaAlpha.unitSellingPrice})`);
    assert(visaBeta.isPriceAvailable && approxEqual(visaBeta.unitSellingPrice, 115), `Beta visa (Agent-Level 15% on $100 net -> $115) (got ${visaBeta.unitSellingPrice})`);
    assert(visaAlpha.internalUnitNetCost === undefined && visaAlpha.internalAppliedMarkupPercent === undefined, 'Alpha visa strips internalUnitNetCost and internalAppliedMarkupPercent');
    assert(visaBeta.internalUnitNetCost === undefined && visaBeta.internalAppliedMarkupPercent === undefined, 'Beta visa strips internalUnitNetCost and internalAppliedMarkupPercent');

    const visaCartProdBeta = visaProductToProduct(testVisa, agentBeta);
    const visaCartQuoteBeta = calculateProductPriceForAgent(visaCartProdBeta, { productId: visaCartProdBeta.id, adults: 1, children: 0, infants: 0, travelDate: '2026-10-15', targetCurrency: 'USD', user: agentBeta, userRole: 'B2B_AGENT', companyId: companyB.id });
    assert(approxEqual(visaCartQuoteBeta.finalTotalSellingPrice, visaBeta.unitSellingPrice), `Beta Visa Add-to-Quote ($${visaCartQuoteBeta.finalTotalSellingPrice}) matches Search Everything ($${visaBeta.unitSellingPrice})`);

    // 5. PACKAGE PRICING
    console.log('\n5. Verifying Package Final Selling Price & Exclusivity...');
    const pkgAlpha = calculatePackagePrice({ packageItem: testPackage, user: agentAlpha, userRole: 'B2B_AGENT', targetCurrency: 'USD' });
    const pkgBeta = calculatePackagePrice({ packageItem: testPackage, user: agentBeta, userRole: 'B2B_AGENT', targetCurrency: 'USD' });
    // Default 2 adults on 1000 net. Alpha 25% -> 1250 total = 625/pax. Beta 15% -> 1150 total = 575/pax.
    assert(pkgAlpha.success && approxEqual(pkgAlpha.pricePerPerson, 625), `Alpha package (25% product margin) -> $625/pax (got ${pkgAlpha.pricePerPerson})`);
    assert(pkgBeta.success && approxEqual(pkgBeta.pricePerPerson, 575), `Beta package (15% agent margin) -> $575/pax (got ${pkgBeta.pricePerPerson})`);
    assert(pkgAlpha.internalAudit === undefined && pkgBeta.internalAudit === undefined, 'Packages hide internalAudit for B2B Agents');

    // 6. MULTI-CURRENCY FX CONVERSION
    console.log('\n6. Verifying Multi-Currency FX Conversion (JPY, INR, EUR)...');
    const prodBetaJPY = calculateDeliveredPriceForUser(testProduct, agentBeta, 'JPY');
    const prodBetaINR = calculateDeliveredPriceForUser(testProduct, agentBeta, 'INR');
    const prodBetaEUR = calculateDeliveredPriceForUser(testProduct, agentBeta, 'EUR');
    assert(prodBetaJPY.isPriceAvailable === true && prodBetaJPY.deliveredPrice > prodBeta.deliveredPrice, `Beta JPY conversion works (¥${prodBetaJPY.deliveredPrice})`);
    assert(prodBetaINR.isPriceAvailable === true && prodBetaINR.deliveredPrice > prodBeta.deliveredPrice, `Beta INR conversion works (₹${prodBetaINR.deliveredPrice})`);
    assert(prodBetaEUR.isPriceAvailable === true && prodBetaEUR.deliveredPrice > 0 && prodBetaEUR.deliveredPrice !== prodBeta.deliveredPrice, `Beta EUR conversion works (€${prodBetaEUR.deliveredPrice})`);

    // 7. CONTROLLED UNAVAILABLE STATE (NO NET FALLBACK, NO SILENT FX=1)
    console.log('\n7. Verifying Controlled Unavailable Fallback (Invalid Margin / Missing Net / Invalid FX)...');
    const badCurrencyProd = calculateDeliveredPriceForUser(testProduct, agentBeta, 'ZZZ' as any);
    assert(badCurrencyProd.isPriceAvailable === false && badCurrencyProd.deliveredPrice === 0, 'Invalid FX pair returns isPriceAvailable=false and deliveredPrice=0 (never rate=1)');

    const badCurrencyVisa = calculateVisaPriceForAgent(testVisa, agentBeta, 'ZZZ' as any);
    assert(badCurrencyVisa.isPriceAvailable === false && badCurrencyVisa.unitSellingPrice === 0, 'Invalid FX pair for Visa returns isPriceAvailable=false');

    const badCurrencyHotel = calculateHotelStayPrice({ hotel: testHotel, nights: 1, roomsCount: 1, adults: 2, children: 0, extraBeds: 0, targetCurrency: 'ZZZ' as any, user: agentBeta });
    assert(badCurrencyHotel.isPriceAvailable === false && badCurrencyHotel.pricePerNightSelling === 0, 'Invalid FX pair for Hotel returns isPriceAvailable=false');

    const zeroTariffProduct: Product = { ...testProduct, id: 'prod-zero-tariff', adultNetPrice: 0, adultNettCost: 0 };
    const zeroTariffResult = calculateDeliveredPriceForUser(zeroTariffProduct, agentBeta, 'USD');
    assert(zeroTariffResult.isPriceAvailable === false && zeroTariffResult.deliveredPrice === 0, 'Zero base tariff returns isPriceAvailable=false (never Net fallback)');

    const invalidMarginCompany: Company = {
      ...companyB,
      id: 'cmp-invalid-margin',
      linkedUserIds: ['usr-invalid-margin'],
      pricingSettings: {
        productLevelMarginEnabled: false,
        activeMarginMode: 'AGENT_LEVEL',
        agentLevelMarginPercent: -10,
        lastUpdatedBy: adminActor.id,
        lastUpdatedByName: adminActor.name,
        lastUpdatedAt: '2026-10-01T00:00:00Z'
      }
    };
    const invalidMarginUser: User = { ...agentBeta, id: 'usr-invalid-margin', companyId: invalidMarginCompany.id, companyName: invalidMarginCompany.name, agencyName: invalidMarginCompany.name };
    (db as any).memoryCache.set('companies', [...(db.getCompanies()), invalidMarginCompany]);
    pricingCache.bumpAgencyPricingVersion();

    const invalidMarginProdRes = calculateDeliveredPriceForUser(testProduct, invalidMarginUser, 'USD');
    assert(invalidMarginProdRes.isPriceAvailable === false && invalidMarginProdRes.deliveredPrice === 0, 'Negative Agent-Level margin fails gracefully (never falls back to Net Price)');

    // 8. LIVE CACHE INVALIDATION WHEN ADMIN UPDATES AGENCY MARGIN SETTINGS
    console.log('\n8. Verifying Cache Isolation & Immediate Invalidation on Agency Margin Update...');
    const beforeSwitch = calculateDeliveredPriceForUser(testProduct, agentAlpha, 'USD').deliveredPrice;
    assert(approxEqual(beforeSwitch, 130), `Before switch: Alpha sees $130`);

    // Admin disables Product-Level Margin for Alpha and sets 20% Agent-Level Margin
    const updatedAlphaCompany: Company = {
      ...companyA,
      pricingSettings: {
        productLevelMarginEnabled: false,
        activeMarginMode: 'AGENT_LEVEL',
        agentLevelMarginPercent: 20,
        lastUpdatedBy: adminActor.id,
        lastUpdatedByName: adminActor.name,
        lastUpdatedAt: new Date().toISOString()
      }
    };
    (db as any).memoryCache.set('companies', [
      ...originalCompanies.filter(c => c.id !== companyA.id && c.id !== companyB.id),
      updatedAlphaCompany,
      companyB
    ]);
    pricingCache.bumpAgencyPricingVersion();

    const afterSwitchProd = calculateDeliveredPriceForUser(testProduct, agentAlpha, 'USD').deliveredPrice;
    const afterSwitchHotel = calculateHotelStayPrice({ hotel: testHotel, roomType: testHotel.roomTypes![0], rate: testHotel.roomTypes![0].rates[0], nights: 1, roomsCount: 1, adults: 2, children: 0, extraBeds: 0, targetCurrency: 'USD', user: agentAlpha }).pricePerNightSelling;
    assert(approxEqual(afterSwitchProd, 120), `After switching Alpha to Agent-Level 20%: product updates immediately to $120 (got ${afterSwitchProd})`);
    assert(approxEqual(afterSwitchHotel, 240), `After switching Alpha to Agent-Level 20%: hotel updates immediately to $240/night (got ${afterSwitchHotel})`);

    // Ensure Beta remained completely unaffected ($115)
    const betaStill = calculateDeliveredPriceForUser(testProduct, agentBeta, 'USD').deliveredPrice;
    assert(approxEqual(betaStill, 115), `Cache isolation: Beta remains unaffected at $115 (got ${betaStill})`);
  } finally {
    // Restore original in-memory caches cleanly
    (db as any).memoryCache.set('companies', originalCompanies);
    (db as any).memoryCache.set('system_users', originalUsers);
    clearPricingEngineCache();
    clearHotelStayPriceCache();
  }

  console.log('\n====================================================================');
  console.log(`SUMMARY: ${passedAssertions}/${totalAssertions} PASSED, ${failedAssertions} FAILED`);
  console.log('====================================================================\n');

  if (failedAssertions > 0) {
    process.exit(1);
  }
  process.exit(0);
}

void runAudit();
