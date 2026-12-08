import type {
  Product,
  Destination,
  MasterRegion,
  GoogleReview,
  Hotel,
  CityHub
} from '../types';
import type { DemoSeedBundle } from './demoSeedLoader';
import { DEFAULT_GLOBAL_SEO_DEFAULTS } from '../services/seoEngine';

export function applyDemoSeedBundleToHost(
  host: any,
  seeds: DemoSeedBundle,
  deps: {
    safeStorage: { getItem: (k: string) => string | null };
    storagePrefix: string;
    INITIAL_HOMEPAGE_CONFIG: any;
    INITIAL_MENU_ITEMS: any;
    INITIAL_CUSTOM_PAGES: any;
    INITIAL_FOOTER_CONFIG: any;
    INITIAL_SLA_AUTOMATION_RULES: any;
  }
): void {
  const {
    INITIAL_PRODUCTS,
    DESTINATIONS,
    INITIAL_MASTER_REGIONS,
    INITIAL_PROMOTIONS,
    INITIAL_BLOGS,
    INITIAL_HOTELS,
    INITIAL_CITY_HUBS,
    INITIAL_FAQS,
    INITIAL_GALLERY,
    INITIAL_CAMPAIGNS,
    INITIAL_ROSTER_RESOURCES,
    INITIAL_VISAS,
    INITIAL_TRAVEL_PROTECTION_PLANS,
    INITIAL_VIP_GROUND_SERVICES,
    INITIAL_CONNECTIVITY_PLANS,
    INITIAL_LEADS
  } = seeds;
  const { safeStorage, storagePrefix } = deps;

  if (!safeStorage.getItem(storagePrefix + 'master_regions')) {
    host.setItem('master_regions', INITIAL_MASTER_REGIONS);
  }
  if (!safeStorage.getItem(storagePrefix + 'products')) {
    host.setItem('products', INITIAL_PRODUCTS);
  }
  if (!safeStorage.getItem(storagePrefix + 'destinations')) {
    host.setItem('destinations', DESTINATIONS);
  }
  if (!safeStorage.getItem(storagePrefix + 'promotions')) {
    host.setItem('promotions', INITIAL_PROMOTIONS);
  }
  if (!safeStorage.getItem(storagePrefix + 'blogs')) {
    host.setItem('blogs', INITIAL_BLOGS);
  }
  const storedReviews: GoogleReview[] = host.getItem('reviews', []);
  const mockAuthorNames = new Set([
    'Charlotte De Vries',
    'David Sterling (Director, Sterling Luxury Travel UK)',
    'Alexander Montgomery',
    'Sophie Van Der Bilt',
    'Evelyn Montgomery',
    'Sebastian Croft, CTC',
    'Chiara Rossi',
    'Marcus Vance',
    'Evelyn St. Claire (Travel Luxe Magazine)',
    'Siddharth Rao (Global Travel Club)'
  ]);
  const isMockReview = (r: GoogleReview) =>
    r.id.startsWith('rev-0') ||
    r.id.startsWith('rev-google-') ||
    r.id.startsWith('g-rev-') ||
    mockAuthorNames.has(r.authorName);
  if (storedReviews.some(isMockReview) || !safeStorage.getItem(storagePrefix + 'reviews')) {
    host.setItem('reviews', storedReviews.filter(r => !isMockReview(r)));
  }
  if (!safeStorage.getItem(storagePrefix + 'hotels')) {
    host.setItem('hotels', INITIAL_HOTELS);
  }
  if (!safeStorage.getItem(storagePrefix + 'city_hubs')) {
    host.setItem('city_hubs', INITIAL_CITY_HUBS);
  }
  if (!safeStorage.getItem(storagePrefix + 'regions')) {
    host.setItem('regions', DESTINATIONS.flatMap(d => d.regions || []));
  }
  if (!safeStorage.getItem(storagePrefix + 'destination_faqs')) {
    host.setItem('destination_faqs', INITIAL_FAQS);
  }
  if (!safeStorage.getItem(storagePrefix + 'gallery')) {
    host.setItem('gallery', INITIAL_GALLERY);
  }
  if (!safeStorage.getItem(storagePrefix + 'homepage_config')) {
    host.setItem('homepage_config', deps.INITIAL_HOMEPAGE_CONFIG);
  }
  if (!safeStorage.getItem(storagePrefix + 'menu_items')) {
    host.setItem('menu_items', deps.INITIAL_MENU_ITEMS);
  }
  if (!safeStorage.getItem(storagePrefix + 'custom_pages')) {
    host.setItem('custom_pages', deps.INITIAL_CUSTOM_PAGES);
  }
  if (!safeStorage.getItem(storagePrefix + 'visas')) {
    host.setItem('visas', INITIAL_VISAS);
  }
  if (!safeStorage.getItem(storagePrefix + 'travel_protection_plans')) {
    host.setItem('travel_protection_plans', INITIAL_TRAVEL_PROTECTION_PLANS);
  }
  if (!safeStorage.getItem(storagePrefix + 'vip_ground_services')) {
    host.setItem('vip_ground_services', INITIAL_VIP_GROUND_SERVICES);
  }
  if (!safeStorage.getItem(storagePrefix + 'connectivity_plans')) {
    host.setItem('connectivity_plans', INITIAL_CONNECTIVITY_PLANS);
  }
  if (!safeStorage.getItem(storagePrefix + 'footer_config')) {
    host.setItem('footer_config', deps.INITIAL_FOOTER_CONFIG);
  }
  if (!safeStorage.getItem(storagePrefix + 'calendar_tasks')) {
    host.setItem('calendar_tasks', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'user_activities')) {
    host.setItem('user_activities', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'leads')) {
    host.setItem('leads', INITIAL_LEADS);
  }
  if (!safeStorage.getItem(storagePrefix + 'bookings')) {
    host.setItem('bookings', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'saved_quotes')) {
    host.setItem('saved_quotes', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'b2b_customers')) {
    host.setItem('b2b_customers', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'b2b_tasks')) {
    host.setItem('b2b_tasks', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'roster_resources')) {
    host.setItem('roster_resources', INITIAL_ROSTER_RESOURCES);
  }
  if (!safeStorage.getItem(storagePrefix + 'campaigns')) {
    host.setItem('campaigns', INITIAL_CAMPAIGNS);
  }
  if (!safeStorage.getItem(storagePrefix + 'invoices')) {
    host.setItem('invoices', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'vouchers')) {
    host.setItem('vouchers', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'job_sheets')) {
    host.setItem('job_sheets', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'sla_automation_rules')) {
    host.setItem('sla_automation_rules', deps.INITIAL_SLA_AUTOMATION_RULES);
  }
  if (!safeStorage.getItem(storagePrefix + 'sla_automation_audit_logs')) {
    host.setItem('sla_automation_audit_logs', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'audit_logs')) {
    host.setItem('audit_logs', [
      {
        id: 'audit-01',
        userId: 'usr-admin-business',
        userName: 'TheUnbound Executive Admin',
        userRole: 'ADMIN',
        action: 'SETTINGS_UPDATED',
        entity: 'System',
        entityId: 'sys-01',
        timestamp: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
        details: 'Initial database schema and multi-tier authentication policies initialized.'
      }
    ]);
  }
  if (!safeStorage.getItem(storagePrefix + 'seo_redirects')) {
    host.setItem('seo_redirects', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'seo_settings')) {
    host.setItem('seo_settings', DEFAULT_GLOBAL_SEO_DEFAULTS);
  }

  try {
    const storedProducts: Product[] = host.getItem('products', INITIAL_PRODUCTS);
    let modified = false;
    const updatedProducts = storedProducts
      .map(p => {
        const current = { ...p };
        if ((current.category as any) === 'Cruises' || current.category === 'Private Yacht') {
          if ((current.category as any) === 'Cruises') {
            current.category = 'Private Yacht';
            current.pricingMethod = current.pricingMethod || 'capacity_based';
            modified = true;
          }
          if (!current.vehicleConfig) {
            current.vehicleConfig = {
              vehicleModel: current.name,
              vehicleType: 'Motor Yacht',
              yachtModel: current.name,
              yachtType: 'Motor Yacht',
              yachtSize: '66 ft / 20.8 m',
              maxSeats: current.maxPax || 10,
              passengerCapacity: current.maxPax || 10,
              totalSeats: current.maxPax || 10,
              unitVehicleNetCost: current.adultNetPrice || current.adultNettCost || 500,
              totalTransferCost: current.adultNetPrice || current.adultNettCost || 500,
              pricingMethod: 'capacity_based',
              adultSeatCount: 1,
              childSeatCount: 1,
              infantSeatCount: 0,
              allowMultipleVehicles: true,
              autoAllocateVehicles: true,
              maxVehicles: 5,
              isYacht: true
            };
            modified = true;
          }
        }
        return current;
      })
      .filter(p => (p.category as any) !== 'Hotels');

    INITIAL_PRODUCTS.forEach(initP => {
      if (initP.category === 'Private Yacht' && !updatedProducts.some(p => p.id === initP.id)) {
        updatedProducts.push(initP);
        modified = true;
      }
    });

    if (modified) {
      host.setItem('products', updatedProducts);
    }
  } catch (e) {
    console.warn('Migration note for products catalog:', e);
  }

  try {
    const storedHotels: Hotel[] = host.getItem('hotels', INITIAL_HOTELS);
    let hotelsModified = false;
    const destinations: Destination[] = host.getItem('destinations', DESTINATIONS);
    const regions: MasterRegion[] = host.getItem('master_regions', INITIAL_MASTER_REGIONS);
    const hubs: CityHub[] = host.getItem('city_hubs', INITIAL_CITY_HUBS);

    const normalizedHotels = storedHotels.map(hotel => {
      const h = { ...hotel };
      if (h.destinationId && !h.destinationId.startsWith('dest-')) {
        const matchedDest = destinations.find(
          d =>
            d.slug.toLowerCase() === h.destinationId.toLowerCase() ||
            d.name.toLowerCase() === h.destinationId.toLowerCase() ||
            (h.destinationId === 'western-europe' && d.id === 'dest-europe')
        );
        if (matchedDest) {
          h.destinationId = matchedDest.id;
          h.destinationName = matchedDest.name;
          hotelsModified = true;
        }
      }
      if (!h.regionId && h.destinationId) {
        const matchedDest = destinations.find(d => d.id === h.destinationId || d.slug === h.destinationId);
        if (matchedDest?.regionId) {
          h.regionId = matchedDest.regionId;
          const reg = regions.find(r => r.id === matchedDest.regionId);
          if (reg) h.regionName = reg.name;
          hotelsModified = true;
        }
      }
      if (!h.hubId && (h.cityId || h.cityName)) {
        const matchedHub = hubs.find(
          hub =>
            hub.id.toLowerCase() === `hub-${(h.cityId || '').toLowerCase()}` ||
            hub.name.toLowerCase() === (h.cityName || '').toLowerCase() ||
            hub.id.toLowerCase() === (h.cityId || '').toLowerCase()
        );
        if (matchedHub) {
          h.hubId = matchedHub.id;
          hotelsModified = true;
        }
      }
      return h;
    });

    if (hotelsModified) {
      host.setItem('hotels', normalizedHotels);
    }
  } catch (e) {
    console.warn('Migration note for hotels catalog:', e);
  }

  if (!safeStorage.getItem(storagePrefix + 'surcharge_masters')) {
    host.setItem('surcharge_masters', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'surcharge_product_mappings')) {
    host.setItem('surcharge_product_mappings', []);
  }
  if (!safeStorage.getItem(storagePrefix + 'surcharge_history')) {
    host.setItem('surcharge_history', []);
  }

  try {
    host.purgeUnauthorizedDemoAndLegacySurchargesFromLocalState();
  } catch (e) {
    console.warn('Initial surcharge cleanup note:', e);
  }
  try {
    host.syncAdminActivitiesFromEntities();
  } catch (e) {
    console.warn('Initial admin activities synthesis note:', e);
  }
  try {
    host.migrateBookingAssignments();
  } catch (e) {
    console.warn('Initial booking assignment migration note:', e);
  }
  try {
    host.migrateLeadAssignments();
  } catch (e) {
    console.warn('Initial lead assignment migration note:', e);
  }
}
