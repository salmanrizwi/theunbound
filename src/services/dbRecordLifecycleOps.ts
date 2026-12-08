import { resolveBookingLifecyclePermissions } from './bookingStatusEngine';
import type {
  CMSDeletableEntityType,
  DeletionCheckResult,
  DependencyGroup,
  SecureDeleteResult,
  User
} from '../types';

/**
 * Lazy-loaded CMS record dependency inspection, secure delete, and safe archive engine.
 * Extracted from AppDatabase so unauthenticated and B2B agent sessions never load
 * 57 KB of admin deletion dependency-graph inspection on initial page boot.
 */

export function checkRecordDependenciesInDb(dbHost: any, entityType: CMSDeletableEntityType, recordId: string): DeletionCheckResult {
    const groups: DependencyGroup[] = [];

    const products = dbHost.getProducts();
    const hotels = dbHost.getHotels();
    const packages = dbHost.getPackages();
    const hubs = dbHost.getCityHubs();
    const destinations = dbHost.getDestinations();
    const regions = dbHost.getMasterRegions();
    const quotes = dbHost.getAllSavedQuotes();
    const bookings = dbHost.getAllBookings();
    const faqs = dbHost.getDestinationFAQs();
    const tasks = dbHost.getCalendarTasks();
    const leads = dbHost.getLeads();
    const sitePages = dbHost.getSitePagesConfig();
    const footerConfig = dbHost.getFooterConfig();

    switch (entityType) {
      case 'MasterRegion': {
        const reg = regions.find(r => r.id === recordId);
        const regName = (reg?.name || '').toLowerCase();

        // Check Destinations
        const linkedDests = destinations.filter(d => d.regionId === recordId || (regName && d.regionName?.toLowerCase() === regName));
        if (linkedDests.length > 0) {
          groups.push({
            entityType: 'Destination',
            count: linkedDests.length,
            label: `${linkedDests.length} Destination${linkedDests.length > 1 ? 's' : ''}`,
            items: linkedDests.map(d => ({ id: d.id, name: d.name, type: 'Destination', details: `Country: ${d.country}` }))
          });
        }

        // Check City Hubs
        const linkedHubs = hubs.filter(h => h.regionId === recordId || linkedDests.some(d => d.id === h.destinationId));
        if (linkedHubs.length > 0) {
          groups.push({
            entityType: 'CityHub',
            count: linkedHubs.length,
            label: `${linkedHubs.length} City Hub${linkedHubs.length > 1 ? 's' : ''}`,
            items: linkedHubs.map(h => ({ id: h.id, name: h.name, type: 'City Hub', details: `Destination: ${h.destinationName}` }))
          });
        }

        // Check Products
        const linkedProds = products.filter(p => p.regionId === recordId || (regName && p.regionName?.toLowerCase() === regName) || linkedDests.some(d => d.id === p.destinationId));
        if (linkedProds.length > 0) {
          groups.push({
            entityType: 'Product',
            count: linkedProds.length,
            label: `${linkedProds.length} Product${linkedProds.length > 1 ? 's' : ''}`,
            items: linkedProds.slice(0, 15).map(p => ({ id: p.id, name: p.name, type: 'Product', details: `SKU: ${p.sku}` }))
          });
        }

        // Check Hotels
        const linkedHotels = hotels.filter(h => h.regionId === recordId || (regName && h.regionName?.toLowerCase() === regName) || linkedDests.some(d => d.id === h.destinationId));
        if (linkedHotels.length > 0) {
          groups.push({
            entityType: 'Hotel',
            count: linkedHotels.length,
            label: `${linkedHotels.length} Hotel${linkedHotels.length > 1 ? 's' : ''}`,
            items: linkedHotels.slice(0, 15).map(h => ({ id: h.id, name: h.name, type: 'Hotel', details: `City: ${h.cityName}` }))
          });
        }
        break;
      }

      case 'Destination': {
        const dest = destinations.find(d => d.id === recordId || d.slug === recordId);
        const destName = (dest?.name || '').toLowerCase();
        const destId = dest?.id || recordId;

        // Check Hubs
        const linkedHubs = hubs.filter(h => h.destinationId === destId || (destName && h.destinationName?.toLowerCase() === destName));
        if (linkedHubs.length > 0) {
          groups.push({
            entityType: 'CityHub',
            count: linkedHubs.length,
            label: `${linkedHubs.length} City Hub${linkedHubs.length > 1 ? 's' : ''}`,
            items: linkedHubs.map(h => ({ id: h.id, name: h.name, type: 'City Hub', details: h.tagline }))
          });
        }

        // Check Hotels
        const linkedHotels = hotels.filter(h => h.destinationId === destId || (destName && (h.destinationName?.toLowerCase() === destName || h.country?.toLowerCase() === destName)));
        if (linkedHotels.length > 0) {
          groups.push({
            entityType: 'Hotel',
            count: linkedHotels.length,
            label: `${linkedHotels.length} Hotel${linkedHotels.length > 1 ? 's' : ''}`,
            items: linkedHotels.slice(0, 15).map(h => ({ id: h.id, name: h.name, type: 'Hotel', details: `Code: ${h.code}` }))
          });
        }

        // Check Products
        const linkedProds = products.filter(p => p.destinationId === destId || (destName && (p.destinationName?.toLowerCase() === destName || p.country?.toLowerCase() === destName)));
        if (linkedProds.length > 0) {
          groups.push({
            entityType: 'Product',
            count: linkedProds.length,
            label: `${linkedProds.length} Product${linkedProds.length > 1 ? 's' : ''}`,
            items: linkedProds.slice(0, 15).map(p => ({ id: p.id, name: p.name, type: 'Product', details: `SKU: ${p.sku}` }))
          });
        }

        // Check Packages
        const linkedPkgs = packages.filter(pkg => pkg.destinationId === destId || (destName && pkg.destinationName?.toLowerCase() === destName));
        if (linkedPkgs.length > 0) {
          groups.push({
            entityType: 'Package',
            count: linkedPkgs.length,
            label: `${linkedPkgs.length} Package${linkedPkgs.length > 1 ? 's' : ''}`,
            items: linkedPkgs.slice(0, 15).map(pkg => ({ id: pkg.id, name: pkg.title, type: 'Package', details: `${pkg.durationDays}D / ${pkg.durationNights}N` }))
          });
        }

        // Check FAQs
        const linkedFaqs = faqs.filter(f => f.destinationId === destId);
        if (linkedFaqs.length > 0) {
          groups.push({
            entityType: 'DestinationFAQ',
            count: linkedFaqs.length,
            label: `${linkedFaqs.length} FAQ${linkedFaqs.length > 1 ? 's' : ''}`,
            items: linkedFaqs.map(f => ({ id: f.id, name: f.question, type: 'FAQ', details: f.category }))
          });
        }
        break;
      }

      case 'CityHub': {
        const hub = hubs.find(h => h.id === recordId);
        const hubName = (hub?.name || '').toLowerCase();

        // Check Products
        const linkedProds = products.filter(p => p.hubId === recordId || (hubName && (p.city?.toLowerCase() === hubName || p.subcategory?.toLowerCase().includes(hubName))));
        if (linkedProds.length > 0) {
          groups.push({
            entityType: 'Product',
            count: linkedProds.length,
            label: `${linkedProds.length} Product${linkedProds.length > 1 ? 's' : ''}`,
            items: linkedProds.slice(0, 15).map(p => ({ id: p.id, name: p.name, type: 'Product', details: `SKU: ${p.sku}` }))
          });
        }

        // Check Hotels
        const linkedHotels = hotels.filter(h => h.hubId === recordId || h.cityId === recordId || (hubName && h.cityName?.toLowerCase() === hubName));
        if (linkedHotels.length > 0) {
          groups.push({
            entityType: 'Hotel',
            count: linkedHotels.length,
            label: `${linkedHotels.length} Hotel${linkedHotels.length > 1 ? 's' : ''}`,
            items: linkedHotels.slice(0, 15).map(h => ({ id: h.id, name: h.name, type: 'Hotel', details: `Code: ${h.code}` }))
          });
        }

        // Check Packages
        const linkedPkgs = packages.filter(pkg => 
          (pkg.hubIds && pkg.hubIds.includes(recordId)) ||
          (hubName && pkg.routeSummary && pkg.routeSummary.some(r => r.toLowerCase().includes(hubName))) ||
          (hubName && pkg.routeHubs && pkg.routeHubs.some(rh => rh.hubId === recordId || rh.hubName?.toLowerCase() === hubName))
        );
        if (linkedPkgs.length > 0) {
          groups.push({
            entityType: 'Package',
            count: linkedPkgs.length,
            label: `${linkedPkgs.length} Package${linkedPkgs.length > 1 ? 's' : ''}`,
            items: linkedPkgs.slice(0, 15).map(pkg => ({ id: pkg.id, name: pkg.title, type: 'Package', details: `${pkg.durationDays}D / ${pkg.durationNights}N` }))
          });
        }

        // Check Active Quotations
        const linkedQuotes = quotes.filter(q => 
          q.routeHubs && q.routeHubs.some(rh => rh.hubId === recordId || (hubName && rh.hubName?.toLowerCase() === hubName))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Active Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Client: ${q.clientName || 'Direct'}` }))
          });
        }
        break;
      }

      case 'Hotel': {
        const hotel = hotels.find(h => h.id === recordId);
        const hotelName = (hotel?.name || '').toLowerCase();

        // Check Packages
        const linkedPkgs = packages.filter(pkg => 
          (pkg.hotelReferences && pkg.hotelReferences.some(hr => hr.hotelId === recordId || (hotelName && hr.hotelName?.toLowerCase() === hotelName))) ||
          (pkg.hotelsSummary && pkg.hotelsSummary.some(hs => hs.hotelId === recordId || (hotelName && hs.name?.toLowerCase() === hotelName))) ||
          (pkg.itinerary && pkg.itinerary.some(d => d.hotelId === recordId || (hotelName && d.hotelName?.toLowerCase() === hotelName)))
        );
        if (linkedPkgs.length > 0) {
          groups.push({
            entityType: 'Package',
            count: linkedPkgs.length,
            label: `${linkedPkgs.length} Package Itinerary Circuit${linkedPkgs.length > 1 ? 's' : ''}`,
            items: linkedPkgs.map(pkg => ({ id: pkg.id, name: pkg.title, type: 'Package', details: `${pkg.durationDays} Days` }))
          });
        }

        // Check Quotes
        const linkedQuotes = quotes.filter(q => 
          (q.items && q.items.some(item => item.product?.id === recordId || (hotelName && item.manualHotelDetails?.hotelName?.toLowerCase() === hotelName))) ||
          (q.routeHubs && q.routeHubs.some(rh => rh.hotelId === recordId || (hotelName && rh.manualHotel?.hotelName?.toLowerCase() === hotelName)))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: q.status }))
          });
        }

        // Check Bookings
        const linkedBookings = bookings.filter(b => 
          b.items && b.items.some(i => i.productId === recordId || (hotelName && i.manualHotelDetails?.hotelName?.toLowerCase() === hotelName))
        );
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Confirmed/Pending Booking${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: `Status: ${b.status}` }))
          });
        }
        break;
      }

      case 'Product': {
        const product = products.find(p => p.id === recordId);
        const prodSku = product?.sku || '';

        // Check Packages
        const linkedPkgs = packages.filter(pkg => 
          (pkg.productIds && pkg.productIds.includes(recordId)) ||
          (pkg.productReferences && pkg.productReferences.some(pr => pr.productId === recordId)) ||
          (pkg.recommendedProductIds && pkg.recommendedProductIds.includes(recordId)) ||
          (pkg.itinerary && pkg.itinerary.some(d => d.productIds?.includes(recordId)))
        );
        if (linkedPkgs.length > 0) {
          groups.push({
            entityType: 'Package',
            count: linkedPkgs.length,
            label: `${linkedPkgs.length} Package Itinerary Circuit${linkedPkgs.length > 1 ? 's' : ''}`,
            items: linkedPkgs.map(pkg => ({ id: pkg.id, name: pkg.title, type: 'Package', details: `${pkg.durationDays} Days` }))
          });
        }

        // Check Quotes
        const linkedQuotes = quotes.filter(q => 
          q.items && q.items.some(item => item.product?.id === recordId || item.calculation?.productId === recordId)
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Status: ${q.status}` }))
          });
        }

        // Check Bookings
        const linkedBookings = bookings.filter(b => 
          b.items && b.items.some(i => i.productId === recordId || (prodSku && i.productSku === prodSku))
        );
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Active Booking${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: `Client: ${b.customer.leadTravelerName}` }))
          });
        }
        break;
      }

      case 'Package': {
        const pkg = packages.find(p => p.id === recordId);
        const pkgTitle = (pkg?.title || '').toLowerCase();

        // Check Quotes
        const linkedQuotes = quotes.filter(q => 
          q.parentQuoteId === recordId || 
          (pkgTitle && q.title?.toLowerCase().includes(pkgTitle)) ||
          (q.items && q.items.some(i => i.product?.id === recordId))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Status: ${q.status}` }))
          });
        }

        // Check Bookings
        const linkedBookings = bookings.filter(b => 
          b.quoteId === recordId || (b.items && b.items.some(i => i.productId === recordId))
        );
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Active Booking${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: b.status }))
          });
        }
        break;
      }

      case 'RosterResource': {
        const res = dbHost.getResources().find(r => r.id === recordId);
        const resName = (res?.name || '').toLowerCase();
        const resEmail = (res?.email || '').toLowerCase();

        // Check Tasks
        const linkedTasks = tasks.filter(t => 
          (resEmail && t.assignedToEmail?.toLowerCase() === resEmail) || 
          (resName && t.assignedToName?.toLowerCase() === resName)
        );
        if (linkedTasks.length > 0) {
          groups.push({
            entityType: 'CalendarTask',
            count: linkedTasks.length,
            label: `${linkedTasks.length} Assigned Operational Task${linkedTasks.length > 1 ? 's' : ''}`,
            items: linkedTasks.map(t => ({ id: t.id, name: t.title, type: 'Calendar Task', details: `Category: ${t.category}` }))
          });
        }

        // Check Products
        const linkedProds = products.filter(p => p.supplierId === recordId || (resName && p.supplierName?.toLowerCase() === resName));
        if (linkedProds.length > 0) {
          groups.push({
            entityType: 'Product',
            count: linkedProds.length,
            label: `${linkedProds.length} Contracted Product${linkedProds.length > 1 ? 's' : ''}`,
            items: linkedProds.slice(0, 10).map(p => ({ id: p.id, name: p.name, type: 'Product', details: `SKU: ${p.sku}` }))
          });
        }

        // Check Bookings allocations
        const linkedBookings = bookings.filter(b => 
          b.supplierAllocations && b.supplierAllocations.some(sa => sa.supplierId === recordId || (resName && sa.supplierName?.toLowerCase() === resName))
        );
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Booking Ground Allocation${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: b.status }))
          });
        }
        break;
      }

      case 'Lead': {
        const lead = leads.find(l => l.id === recordId);
        const leadNum = lead?.leadNumber || '';

        // Check Quotes
        const linkedQuotes = quotes.filter(q => q.leadId === recordId || (leadNum && q.agentNotes?.includes(leadNum)));
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: q.status }))
          });
        }

        // Check Tasks
        const linkedTasks = tasks.filter(t => t.leadNumber === leadNum);
        if (linkedTasks.length > 0) {
          groups.push({
            entityType: 'CalendarTask',
            count: linkedTasks.length,
            label: `${linkedTasks.length} Follow-up Task${linkedTasks.length > 1 ? 's' : ''}`,
            items: linkedTasks.map(t => ({ id: t.id, name: t.title, type: 'Calendar Task', details: t.status }))
          });
        }
        break;
      }

      case 'Quote': {
        const quote = quotes.find(q => q.id === recordId);
        const quoteNum = quote?.quoteNumber || '';

        // Check Bookings
        const linkedBookings = bookings.filter(b => b.quoteId === recordId || (quoteNum && b.quoteNumber === quoteNum));
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Linked Booking${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: b.status }))
          });
        }
        break;
      }

      case 'Visa':
      case 'VisaRequirement': {
        const visaList = dbHost.getVisas();
        const targetVisa = visaList.find(v => v.id === recordId);
        const vCountry = (targetVisa?.country || '').toLowerCase();

        // Check Quotes
        const linkedQuotes = quotes.filter(q => 
          q.items && q.items.some(it => it.product?.id === recordId || (vCountry && it.product?.country?.toLowerCase() === vCountry && (it.product?.productType === 'Visa Service' || it.product?.subcategory === 'Visa Facilitation')))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Client: ${q.clientName || 'Agent'}` }))
          });
        }
        break;
      }

      case 'TravelProtectionPlan': {
        const planList = dbHost.getTravelProtectionPlans();
        const targetPlan = planList.find(p => p.id === recordId);
        const pName = (targetPlan?.serviceName || '').toLowerCase();
        const linkedQuotes = quotes.filter(q =>
          q.items && q.items.some(it => it.product?.id === recordId || (pName && it.product?.name?.toLowerCase() === pName))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Client: ${q.clientName || 'Agent'}` }))
          });
        }
        break;
      }

      case 'VipGroundService': {
        const vipList = dbHost.getVipGroundServices();
        const targetVip = vipList.find(s => s.id === recordId);
        const vName = (targetVip?.name || '').toLowerCase();
        const linkedQuotes = quotes.filter(q =>
          q.items && q.items.some(it => it.product?.id === recordId || (vName && it.product?.name?.toLowerCase() === vName))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Client: ${q.clientName || 'Agent'}` }))
          });
        }
        break;
      }

      case 'ConnectivityPlan': {
        const connList = dbHost.getConnectivityPlans();
        const targetConn = connList.find(c => c.id === recordId);
        const cName = (targetConn?.name || '').toLowerCase();
        const linkedQuotes = quotes.filter(q =>
          q.items && q.items.some(it => it.product?.id === recordId || (cName && it.product?.name?.toLowerCase() === cName))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Client: ${q.clientName || 'Agent'}` }))
          });
        }
        break;
      }

      case 'CustomPage': {
        const customPages = dbHost.getCustomPages();
        const page = customPages.find(p => p.id === recordId || p.slug === recordId);
        const pageSlug = page?.slug || '';

        // Check Menu items
        const menuItems = dbHost.getMenuItems();
        const linkedMenus = menuItems.filter(m => m.targetId === pageSlug || m.targetId === recordId || (pageSlug && m.targetId?.includes(pageSlug)));
        if (linkedMenus.length > 0) {
          groups.push({
            entityType: 'MenuItem',
            count: linkedMenus.length,
            label: `${linkedMenus.length} Header Navigation Link${linkedMenus.length > 1 ? 's' : ''}`,
            items: linkedMenus.map(m => ({ id: m.id, name: m.label, type: 'Menu Item', details: m.targetId }))
          });
        }

        // Check Footer columns
        const footerCols = footerConfig.columns || [];
        const linkedFooter = footerCols.filter(col => 
          col.links && col.links.some(l => l.targetId === pageSlug || l.targetId === recordId || (pageSlug && l.url?.includes(pageSlug)))
        );
        if (linkedFooter.length > 0) {
          groups.push({
            entityType: 'FooterColumn',
            count: linkedFooter.length,
            label: `${linkedFooter.length} Footer Column${linkedFooter.length > 1 ? 's' : ''}`,
            items: linkedFooter.map(c => ({ id: c.id, name: c.title, type: 'Footer Column', details: 'Contains active link to this page' }))
          });
        }
        break;
      }

      case 'FooterColumn': {
        const col = footerConfig.columns?.find(c => c.id === recordId);
        if (col && col.links && col.links.length > 0) {
          groups.push({
            entityType: 'FooterLink',
            count: col.links.length,
            label: `${col.links.length} Connected Footer Link${col.links.length > 1 ? 's' : ''}`,
            items: col.links.map(l => ({ id: l.id, name: l.label, type: 'Footer Link', details: l.url }))
          });
        }
        break;
      }

      case 'User': {
        const users = dbHost.getUsers();
        const targetUser = users.find(u => u.id === recordId);
        const userEmail = (targetUser?.email || '').toLowerCase().trim();

        // Requirement 17: Last Admin Protection Check
        if (targetUser && targetUser.role === 'ADMIN') {
          const otherActiveAdmins = users.filter(u => 
            u.role === 'ADMIN' && 
            u.id !== recordId && 
            !dbHost.isEntityDeleted(u.id, 'User') &&
            !dbHost.isEntityDeleted(u.id, 'users') &&
            (u as any).status !== 'DELETED' &&
            (u as any).isDeleted !== true
          );
          if (otherActiveAdmins.length === 0) {
            groups.push({
              entityType: 'User',
              count: 1,
              label: 'Sole Active Administrator Account (System Protection)',
              items: [{ id: targetUser.id, name: `${targetUser.name} (${targetUser.email})`, type: 'Root Admin', details: 'System requires at least 1 active Administrator' }]
            });
          }
        }

        // Check Leads (Requirement 19 & 20: preserve historical records, report dependency counts)
        const linkedLeads = leads.filter(l => 
          l.userId === recordId || 
          l.b2bAgentId === recordId || 
          l.salesOwnerId === recordId ||
          (userEmail && (l as any).agentEmail?.toLowerCase() === userEmail)
        );
        if (linkedLeads.length > 0) {
          groups.push({
            entityType: 'Lead',
            count: linkedLeads.length,
            label: `${linkedLeads.length} Travel Lead${linkedLeads.length > 1 ? 's' : ''}`,
            items: linkedLeads.slice(0, 10).map(l => ({ id: l.id, name: `${l.leadNumber} (${l.contactName})`, type: 'Lead', details: `Status: ${l.status}` }))
          });
        }

        // Check Quotes
        const linkedQuotes = quotes.filter(q => 
          q.agentId === recordId || 
          (q as any).creatorId === recordId || 
          (q as any).authorUid === recordId || 
          (userEmail && (q as any).agentEmail?.toLowerCase() === userEmail)
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Status: ${q.status}` }))
          });
        }

        // Check Bookings
        const linkedBookings = bookings.filter(b => 
          (b as any).agentId === recordId || 
          (b as any).bookedByUid === recordId || 
          (b as any).customerId === recordId || 
          (userEmail && b.customer?.email?.toLowerCase() === userEmail)
        );
        if (linkedBookings.length > 0) {
          groups.push({
            entityType: 'Booking',
            count: linkedBookings.length,
            label: `${linkedBookings.length} Active Booking${linkedBookings.length > 1 ? 's' : ''}`,
            items: linkedBookings.slice(0, 10).map(b => ({ id: b.id, name: `Booking ${b.bookingReference}`, type: 'Booking', details: `Client: ${b.customer.leadTravelerName}` }))
          });
        }

        // Check Tasks
        const linkedTasks = tasks.filter(t => 
          (t as any).assignedTo === recordId || 
          (t as any).assignedToId === recordId || 
          (t as any).assignedToUid === recordId
        );
        if (linkedTasks.length > 0) {
          groups.push({
            entityType: 'CalendarTask',
            count: linkedTasks.length,
            label: `${linkedTasks.length} Assigned Task${linkedTasks.length > 1 ? 's' : ''}`,
            items: linkedTasks.slice(0, 10).map(t => ({ id: t.id, name: t.title, type: 'CalendarTask', details: `Status: ${t.status}` }))
          });
        }
        break;
      }

      case 'Booking': {
        const targetBooking = bookings.find(b => b.id === recordId || b.bookingReference === recordId);
        // Check linked Quotes
        if (targetBooking?.quoteId) {
          const q = quotes.find(item => item.id === targetBooking.quoteId);
          if (q) {
            groups.push({
              entityType: 'Quote',
              count: 1,
              label: '1 Linked Proposal',
              items: [{ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: `Status: ${q.status}` }]
            });
          }
        }
        break;
      }

      case 'TransferRoute': {
        const transferRoutes = dbHost.getTransferRoutes();
        const tr = transferRoutes.find(r => r.id === recordId);
        const routeName = (tr?.routeName || '').toLowerCase();
        // Check Quotes referencing this route
        const linkedQuotes = quotes.filter(q => 
          q.items && q.items.some(i => i.product?.id === recordId || (routeName && i.product?.name?.toLowerCase().includes(routeName)))
        );
        if (linkedQuotes.length > 0) {
          groups.push({
            entityType: 'Quote',
            count: linkedQuotes.length,
            label: `${linkedQuotes.length} Linked Proposal${linkedQuotes.length > 1 ? 's' : ''}`,
            items: linkedQuotes.slice(0, 10).map(q => ({ id: q.id, name: `Quote #${q.quoteNumber || q.id}`, type: 'Quote', details: q.status }))
          });
        }
        break;
      }

      default:
        break;
    }

    const totalDependencyCount = groups.reduce((acc, g) => acc + g.count, 0);
    const hasDependencies = totalDependencyCount > 0;
    
    // Construct readable summary sentence matching user specification:
    // e.g. "This Hub is currently being used by 24 Products, 12 Hotels and 3 Packages."
    let dependencySummary = '';
    if (hasDependencies) {
      const parts = groups.map(g => `${g.count} ${g.label.split(' ')[1] || g.entityType}`);
      const formattedParts = parts.length === 1 
        ? parts[0] 
        : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
      dependencySummary = `Cannot Delete This ${entityType}: This record is currently connected to ${formattedParts}. Remove or reassign linked records before hard deletion, or choose "Archive" instead.`;
    } else {
      dependencySummary = `No dependent records found. This ${entityType} can be safely deleted or archived.`;
    }

    const canArchive = true;
    const canHardDelete = !hasDependencies;
    const suggestedAction = hasDependencies ? 'BLOCK_AND_SUGGEST_ARCHIVE' : 'ALLOW_DELETE';

    return {
      canHardDelete,
      hasDependencies,
      totalDependencyCount,
      dependencySummary,
      groups,
      canArchive,
      suggestedAction
    };
  }

export function secureDeleteRecordInDb(
  dbHost: any,
    entityType: CMSDeletableEntityType,
    recordId: string,
    user: User | null,
    options?: { forceHardDelete?: boolean }
  ): SecureDeleteResult {
    // 1. Permission Validation
    const permCheck = dbHost.canUserDelete(user, entityType, recordId);
    if (!permCheck.allowed) {
      dbHost.logAudit(
        user,
        'UNAUTHORIZED_DELETE_ATTEMPT',
        entityType,
        recordId,
        `Unauthorized delete attempt on ${entityType} #${recordId}: ${permCheck.reason}`
      );
      return {
        success: false,
        action: 'BLOCKED',
        message: permCheck.reason || 'Permission denied.'
      };
    }

    // 2. Dependency Analysis
    const depCheck = checkRecordDependenciesInDb(dbHost, entityType, recordId);
    if (depCheck.hasDependencies && !options?.forceHardDelete) {
      dbHost.logAudit(
        user,
        'DELETION_BLOCKED_DEPENDENCY',
        entityType,
        recordId,
        `Deletion blocked on ${entityType} #${recordId} due to ${depCheck.totalDependencyCount} linked dependencies. ${depCheck.dependencySummary}`
      );
      return {
        success: false,
        action: 'BLOCKED',
        message: depCheck.dependencySummary,
        dependencies: depCheck
      };
    }

    // 3. Perform Verified Deletion across Collections & Firestore
    dbHost.markEntityDeleted(entityType, recordId, {
      deletedBy: user?.email || user?.name || 'Administrator',
      entityType,
      recordId
    });

    switch (entityType) {
      case 'Product': {
        const prods = dbHost.getProducts();
        const target = prods.find(p => p.id === recordId);
        dbHost.setItem('products', prods.filter(p => p.id !== recordId));
        dbHost.deleteFirestoreDoc('products', recordId);
        dbHost.logAudit(user, 'PRODUCT_DELETED', 'Product', recordId, `Permanently deleted product: ${target?.name || recordId} (SKU: ${target?.sku || ''})`);
        break;
      }

      case 'Hotel': {
        const hotels = dbHost.getHotels();
        const target = hotels.find(h => h.id === recordId);
        dbHost.setItem('hotels', hotels.filter(h => h.id !== recordId));
        dbHost.deleteFirestoreDoc('hotels', recordId);
        dbHost.logAudit(user, 'HOTEL_DELETED', 'Hotel', recordId, `Permanently deleted hotel property: ${target?.name || recordId} (${target?.code || ''})`);
        break;
      }

      case 'Package': {
        const pkgs = dbHost.getPackages();
        const target = pkgs.find(p => p.id === recordId);
        dbHost.setItem('b2b_packages', pkgs.filter(p => p.id !== recordId));
        dbHost.deleteFirestoreDoc('b2b_packages', recordId);
        dbHost.logAudit(user, 'PACKAGE_DELETED', 'Package', recordId, `Permanently deleted package circuit: "${target?.title || recordId}"`);
        break;
      }

      case 'CityHub': {
        const hubs = dbHost.getCityHubs();
        const target = hubs.find(h => h.id === recordId);
        dbHost.setItem('city_hubs', hubs.filter(h => h.id !== recordId));
        dbHost.deleteFirestoreDoc('city_hubs', recordId);
        dbHost.logAudit(user, 'CITY_HUB_DELETED', 'CityHub', recordId, `Permanently deleted city hub: "${target?.name || recordId}" (${target?.destinationName || ''})`);
        break;
      }

      case 'Destination': {
        const dests = dbHost.getDestinations();
        const target = dests.find(d => d.id === recordId || d.slug === recordId);
        dbHost.setItem('destinations', dests.filter(d => d.id !== recordId && d.slug !== recordId));
        dbHost.deleteFirestoreDoc('destinations', target?.id || recordId);
        dbHost.logAudit(user, 'DESTINATION_DELETED', 'Destination', recordId, `Permanently deleted destination: "${target?.name || recordId}"`);
        break;
      }

      case 'MasterRegion': {
        const regs = dbHost.getMasterRegions();
        const target = regs.find(r => r.id === recordId);
        dbHost.setItem('master_regions', regs.filter(r => r.id !== recordId));
        dbHost.deleteFirestoreDoc('master_regions', recordId);
        dbHost.logAudit(user, 'REGION_DELETED', 'MasterRegion', recordId, `Permanently deleted master macro region: "${target?.name || recordId}"`);
        break;
      }

      case 'DestinationRegion': {
        const regItems = dbHost.getRegions();
        const target = regItems.find(r => r.id === recordId);
        dbHost.setItem('regions', regItems.filter(r => r.id !== recordId));
        dbHost.deleteFirestoreDoc('regions', recordId);
        dbHost.logAudit(user, 'REGION_DELETED', 'DestinationRegionItem', recordId, `Permanently deleted sub-region: "${target?.name || recordId}"`);
        break;
      }

      case 'DestinationFAQ': {
        const faqs = dbHost.getDestinationFAQs();
        const target = faqs.find(f => f.id === recordId);
        dbHost.setItem('destination_faqs', faqs.filter(f => f.id !== recordId));
        dbHost.deleteFirestoreDoc('faqs', recordId);
        dbHost.logAudit(user, 'FAQ_DELETED', 'DestinationFAQ', recordId, `Deleted FAQ: "${target?.question || recordId}"`);
        break;
      }

      case 'Blog': {
        const blogs = dbHost.getBlogs();
        const target = blogs.find(b => b.id === recordId);
        dbHost.setItem('blogs', blogs.filter(b => b.id !== recordId));
        dbHost.deleteFirestoreDoc('blogs', recordId);
        dbHost.logAudit(user, 'BLOG_DELETED', 'BlogArticle', recordId, `Deleted blog article: "${target?.title || recordId}"`);
        break;
      }

      case 'Review': {
        const reviews = dbHost.getReviews();
        const target = reviews.find(r => r.id === recordId);
        dbHost.setItem('reviews', reviews.filter(r => r.id !== recordId));
        dbHost.deleteFirestoreDoc('reviews', recordId);
        dbHost.logAudit(user, 'REVIEW_DELETED', 'GoogleReview', recordId, `Deleted review from ${target?.authorName || recordId}`);
        break;
      }

      case 'Promotion': {
        const promos = dbHost.getPromotions();
        const target = promos.find(p => p.id === recordId);
        dbHost.setItem('promotions', promos.filter(p => p.id !== recordId));
        dbHost.deleteFirestoreDoc('promotions', recordId);
        dbHost.logAudit(user, 'PROMOTION_DELETED', 'Promotion', recordId, `Deleted promotion campaign: "${target?.title || recordId}"`);
        break;
      }

      case 'GalleryImage': {
        const images = dbHost.getGalleryImages();
        const target = images.find(g => g.id === recordId);
        dbHost.setItem('gallery', images.filter(g => g.id !== recordId));
        dbHost.deleteFirestoreDoc('gallery', recordId);
        dbHost.logAudit(user, 'GALLERY_DELETED', 'GalleryImage', recordId, `Deleted gallery photo: "${target?.caption || recordId}"`);
        break;
      }

      case 'Visa':
      case 'VisaRequirement': {
        const visas = dbHost.getVisas();
        const target = visas.find(v => v.id === recordId);
        dbHost.setItem('visas', visas.filter(v => v.id !== recordId));
        dbHost.deleteFirestoreDoc('visas', recordId);
        dbHost.logAudit(user, 'VISA_DELETED', 'VisaProduct', recordId, `Deleted visa guidelines for ${target?.country || recordId}`);
        break;
      }

      case 'TravelProtectionPlan': {
        const plans = dbHost.getTravelProtectionPlans();
        const target = plans.find(p => p.id === recordId);
        dbHost.setItem('travel_protection_plans', plans.filter(p => p.id !== recordId));
        dbHost.deleteFirestoreDoc('travel_protection_plans', recordId);
        dbHost.logAudit(user, 'PRODUCT_DELETED', 'TravelProtectionPlan', recordId, `Permanently deleted travel protection plan: ${target?.serviceName || recordId}`);
        break;
      }

      case 'VipGroundService': {
        const services = dbHost.getVipGroundServices();
        const target = services.find(s => s.id === recordId);
        dbHost.setItem('vip_ground_services', services.filter(s => s.id !== recordId));
        dbHost.deleteFirestoreDoc('vip_ground_services', recordId);
        dbHost.logAudit(user, 'PRODUCT_DELETED', 'VipGroundService', recordId, `Permanently deleted VIP ground service: ${target?.name || recordId}`);
        break;
      }

      case 'ConnectivityPlan': {
        const plans = dbHost.getConnectivityPlans();
        const target = plans.find(c => c.id === recordId);
        dbHost.setItem('connectivity_plans', plans.filter(c => c.id !== recordId));
        dbHost.deleteFirestoreDoc('connectivity_plans', recordId);
        dbHost.logAudit(user, 'PRODUCT_DELETED', 'ConnectivityPlan', recordId, `Permanently deleted 5G connectivity plan: ${target?.name || recordId}`);
        break;
      }

      case 'CustomPage': {
        dbHost.deleteCustomPage(recordId, user);
        dbHost.logAudit(user, 'PAGE_DELETED', 'CustomPage', recordId, `Deleted institutional page: ${recordId}`);
        break;
      }

      case 'MenuItem': {
        dbHost.deleteMenuItem(recordId, user);
        dbHost.logAudit(user, 'PAGE_UPDATED', 'MenuItem', recordId, `Deleted header menu navigation item: ${recordId}`);
        break;
      }

      case 'FooterColumn': {
        const config = dbHost.getFooterConfig();
        const target = config.columns?.find(c => c.id === recordId);
        config.columns = (config.columns || []).filter(c => c.id !== recordId);
        dbHost.saveFooterConfig(config, user);
        dbHost.logAudit(user, 'SETTINGS_UPDATED', 'FooterColumn', recordId, `Deleted footer column: "${target?.title || recordId}"`);
        break;
      }

      case 'FooterLink': {
        const config = dbHost.getFooterConfig();
        let deletedLink: any = null;
        if (config.columns) {
          config.columns.forEach(col => {
            if (col.links) {
              const idx = col.links.findIndex(l => l.id === recordId);
              if (idx >= 0) {
                deletedLink = col.links[idx];
                col.links.splice(idx, 1);
              }
            }
          });
          dbHost.saveFooterConfig(config, user);
          dbHost.logAudit(user, 'SETTINGS_UPDATED', 'FooterLink', recordId, `Deleted footer link: "${deletedLink?.label || recordId}"`);
        }
        break;
      }

      case 'Quote': {
        dbHost.deleteQuote(recordId, user);
        dbHost.logAudit(user, 'QUOTE_DELETED', 'Quotation', recordId, `Permanently deleted quotation #${recordId}`);
        break;
      }

      case 'Lead': {
        const leads = dbHost.getLeads();
        const target = leads.find(l => l.id === recordId);
        dbHost.setItem('leads', leads.filter(l => l.id !== recordId));
        dbHost.deleteFirestoreDoc('leads', recordId);
        dbHost.logAudit(user, 'LEAD_DELETED', 'TravelLead', recordId, `Deleted travel lead ${target?.leadNumber || recordId} (${target?.contactName || ''})`);
        break;
      }

      case 'RosterResource': {
        dbHost.deleteResource(recordId, user);
        break;
      }

      case 'CalendarTask': {
        dbHost.deleteCalendarTask(recordId, user);
        break;
      }

      case 'User': {
        const users = dbHost.getUsers();
        const target = users.find(u => u.id === recordId);

        // Requirement 16: Prevent Self-Deletion
        const actorEmail = (user?.email || '').toLowerCase().trim();
        const targetEmail = (target?.email || '').toLowerCase().trim();
        if (user?.id === recordId || (actorEmail && targetEmail && actorEmail === targetEmail)) {
          return {
            success: false,
            action: 'BLOCKED',
            message: 'Self-deletion is prohibited: You cannot delete or deactivate your own active Administrator account.'
          };
        }

        // Requirement 17: Last Admin Protection Check
        if (target && target.role === 'ADMIN') {
          const otherActiveAdmins = users.filter(u => 
            u.role === 'ADMIN' && 
            u.id !== recordId && 
            !dbHost.isEntityDeleted(u.id, 'User') &&
            !dbHost.isEntityDeleted(u.id, 'users') &&
            (u as any).status !== 'DELETED' &&
            (u as any).isDeleted !== true
          );
          if (otherActiveAdmins.length === 0) {
            return {
              success: false,
              action: 'BLOCKED',
              message: 'Action blocked: Cannot delete or deactivate the last remaining Administrator account. The system must retain at least one active Admin.'
            };
          }
        }

        // Requirement 19 & 20: Preserve historical relationship without corrupting quotes, leads, or bookings
        if (target) {
          const quotes = dbHost.getAllSavedQuotes();
          quotes.forEach(q => {
            if (q.agentId === recordId || (q as any).creatorId === recordId) {
              (q as any).submitted_by_uid = target.id;
              (q as any).submitted_by_name_snapshot = target.name;
              (q as any).submitted_by_email_snapshot = target.email;
            }
          });
          dbHost.setItem('saved_quotations', quotes);

          const leads = dbHost.getLeads();
          leads.forEach(l => {
            if (l.userId === recordId || l.b2bAgentId === recordId || l.salesOwnerId === recordId) {
              (l as any).submitted_by_uid = target.id;
              (l as any).submitted_by_name_snapshot = target.name;
              (l as any).submitted_by_email_snapshot = target.email;
            }
          });
          dbHost.setItem('leads', leads);
        }

        const remainingUsers = users.filter(u => u.id !== recordId);
        dbHost.setItem('system_users', remainingUsers);
        dbHost.setItem('users', remainingUsers);
        dbHost.markEntityDeleted('User', recordId, { deletedBy: user?.email || user?.name || 'Administrator', recordId, email: target?.email });
        dbHost.markEntityDeleted('users', recordId, { deletedBy: user?.email || user?.name || 'Administrator', recordId, email: target?.email });
        if (target?.email) {
          dbHost.markEntityDeleted(target.email.toLowerCase(), 'User', { deletedBy: user?.email || 'Administrator', recordId });
        }
        dbHost.deleteFirestoreDoc('users', recordId);
        dbHost.deleteFirestoreDoc('system_users', recordId);
        dbHost.logAudit(user, 'USER_DELETED', 'User', recordId, `Permanently deleted user account: ${target?.name || recordId} (${target?.email || ''}), preserved historical proposal snapshots.`);
        break;
      }

      case 'Booking': {
        const bookings = dbHost.getAllBookingsRaw();
        const target = bookings.find(b => b.id === recordId || b.bookingReference === recordId);
        const bId = target?.id || recordId;
        if (options?.forceHardDelete && resolveBookingLifecyclePermissions(user).canHardDeleteBooking) {
          const hardRes = dbHost.hardDeleteBooking(
            bId,
            user,
            'Permanent deletion confirmed by authorised Super Admin.',
            true
          );
          if (hardRes.ok === false) {
            return {
              success: false,
              action: 'BLOCKED',
              message: hardRes.error
            };
          }
          return {
            success: true,
            action: 'DELETED',
            message: hardRes.message
          };
        }
        const softRes = dbHost.softDeleteBooking(
          bId,
          user,
          'Soft-deleted via Admin CMS Booking Management.'
        );
        if (softRes.ok === false) {
          return {
            success: false,
            action: 'BLOCKED',
            message: softRes.error
          };
        }
        return {
          success: true,
          action: 'ARCHIVED',
          message: softRes.message
        };
      }

      case 'TransferRoute': {
        const routes = dbHost.getTransferRoutes();
        const target = routes.find(r => r.id === recordId);
        dbHost.setItem('transfer_routes', routes.filter(r => r.id !== recordId));
        dbHost.deleteFirestoreDoc('transfer_routes', recordId);
        dbHost.logAudit(user, 'TRANSFER_ROUTE_DELETED', 'TransferRoute', recordId, `Permanently deleted transfer route: ${target?.routeName || recordId}`);
        break;
      }

      default:
        return {
          success: false,
          action: 'BLOCKED',
          message: `Unknown entity type: ${entityType}`
        };
    }

    return {
      success: true,
      action: 'DELETED',
      message: `Successfully deleted ${entityType} record from Firebase & database.`
    };
  }

export function secureArchiveRecordInDb(
  dbHost: any,
    entityType: CMSDeletableEntityType,
    recordId: string,
    user: User | null
  ): SecureDeleteResult {
    // 1. Permission Validation
    const permCheck = dbHost.canUserDelete(user, entityType);
    if (!permCheck.allowed) {
      return {
        success: false,
        action: 'BLOCKED',
        message: permCheck.reason || 'Permission denied to archive records.'
      };
    }

    switch (entityType) {
      case 'Product': {
        const prods = dbHost.getProducts();
        const p = prods.find(item => item.id === recordId);
        if (p) {
          p.status = 'DRAFT';
          dbHost.saveProduct(p, user);
          dbHost.logAudit(user, 'PRODUCT_ARCHIVED', 'Product', recordId, `Archived product: ${p.name} (status set to DRAFT/ARCHIVED)`);
        }
        break;
      }

      case 'Hotel': {
        const hotels = dbHost.getHotels();
        const h = hotels.find(item => item.id === recordId);
        if (h) {
          h.status = 'ARCHIVED';
          dbHost.saveHotel(h, user);
          dbHost.logAudit(user, 'HOTEL_ARCHIVED', 'Hotel', recordId, `Archived hotel property: ${h.name} (status set to ARCHIVED)`);
        }
        break;
      }

      case 'Package': {
        const pkgs = dbHost.getPackages();
        const pkg = pkgs.find(item => item.id === recordId);
        if (pkg) {
          pkg.status = 'ARCHIVED';
          pkg.isPublished = false;
          dbHost.savePackage(pkg);
          dbHost.logAudit(user, 'PACKAGE_ARCHIVED', 'Package', recordId, `Archived tour package circuit: ${pkg.title}`);
        }
        break;
      }

      case 'CityHub': {
        const hubs = dbHost.getCityHubs();
        const hub = hubs.find(item => item.id === recordId);
        if (hub) {
          hub.status = 'ARCHIVED';
          hub.isPublished = false;
          dbHost.saveCityHub(hub, user);
          dbHost.logAudit(user, 'CITY_HUB_ARCHIVED', 'CityHub', recordId, `Archived city hub: ${hub.name}`);
        }
        break;
      }

      case 'Destination': {
        const dests = dbHost.getDestinations();
        const dest = dests.find(item => item.id === recordId || item.slug === recordId);
        if (dest) {
          (dest as any).status = 'ARCHIVED';
          (dest as any).visibilityStatus = 'ARCHIVED';
          dbHost.saveDestination(dest, user);
          dbHost.logAudit(user, 'DESTINATION_ARCHIVED', 'Destination', recordId, `Archived destination: ${dest.name} (status set to ARCHIVED, hidden from active catalog)`);
        }
        break;
      }

      case 'User': {
        const users = dbHost.getUsers();
        const u = users.find(item => item.id === recordId);
        if (u) {
          u.approvalStatus = 'REJECTED';
          (u as any).status = 'INACTIVE';
          dbHost.saveUser(u, user, 'USER_PERMISSIONS_CHANGED', `Archived and deactivated user account: ${u.name} (${u.email})`);
          dbHost.logAudit(user, 'USER_ARCHIVED', 'User', recordId, `Deactivated user account: ${u.name} (${u.email})`);
        }
        break;
      }

      case 'MasterRegion': {
        const regs = dbHost.getMasterRegions();
        const reg = regs.find(item => item.id === recordId);
        if (reg) {
          reg.status = 'INACTIVE';
          reg.isPublished = false;
          dbHost.saveMasterRegion(reg, user);
          dbHost.logAudit(user, 'REGION_ARCHIVED', 'MasterRegion', recordId, `Archived macro region: ${reg.name}`);
        }
        break;
      }

      case 'Blog': {
        const blogs = dbHost.getBlogs();
        const blog = blogs.find(item => item.id === recordId);
        if (blog) {
          blog.status = 'ARCHIVED';
          dbHost.saveBlog(blog, user);
          dbHost.logAudit(user, 'BLOG_ARCHIVED', 'BlogArticle', recordId, `Archived editorial article: ${blog.title}`);
        }
        break;
      }

      case 'Promotion': {
        const promos = dbHost.getPromotions();
        const promo = promos.find(item => item.id === recordId);
        if (promo) {
          promo.isActive = false;
          dbHost.savePromotion(promo, user);
          dbHost.logAudit(user, 'PROMOTION_UPDATED', 'Promotion', recordId, `Deactivated/Archived promotion campaign: ${promo.title}`);
        }
        break;
      }

      case 'Visa':
      case 'VisaRequirement': {
        const visas = dbHost.getVisas();
        const v = visas.find(item => item.id === recordId);
        if (v) {
          v.status = 'ARCHIVED';
          dbHost.saveVisa(v, user);
          dbHost.logAudit(user, 'VISA_ARCHIVED', 'VisaProduct', recordId, `Archived visa guidelines for ${v.country}`);
        }
        break;
      }

      case 'TravelProtectionPlan': {
        const plans = dbHost.getTravelProtectionPlans();
        const target = plans.find(p => p.id === recordId);
        if (target) {
          target.status = 'ARCHIVED';
          dbHost.saveTravelProtectionPlan(target, user);
          dbHost.logAudit(user, 'PRODUCT_ARCHIVED', 'TravelProtectionPlan', recordId, `Archived travel protection plan: ${target.serviceName}`);
        }
        break;
      }

      case 'VipGroundService': {
        const services = dbHost.getVipGroundServices();
        const target = services.find(s => s.id === recordId);
        if (target) {
          target.status = 'ARCHIVED';
          dbHost.saveVipGroundService(target, user);
          dbHost.logAudit(user, 'PRODUCT_ARCHIVED', 'VipGroundService', recordId, `Archived VIP ground service: ${target.name}`);
        }
        break;
      }

      case 'ConnectivityPlan': {
        const plans = dbHost.getConnectivityPlans();
        const target = plans.find(c => c.id === recordId);
        if (target) {
          target.status = 'ARCHIVED';
          dbHost.saveConnectivityPlan(target, user);
          dbHost.logAudit(user, 'PRODUCT_ARCHIVED', 'ConnectivityPlan', recordId, `Archived 5G connectivity plan: ${target.name}`);
        }
        break;
      }

      case 'Quote': {
        dbHost.updateQuotationStatus(recordId, 'EXPIRED', user);
        break;
      }

      case 'Lead': {
        dbHost.updateLeadStatus(recordId, 'CANCELLED', user, 'Archived lead', 'SYSTEM');
        break;
      }

      default:
        return secureDeleteRecordInDb(dbHost, entityType, recordId, user);
    }

    return {
      success: true,
      action: 'ARCHIVED',
      message: `Successfully archived ${entityType} record. Live dependencies remain safe.`
    };
  }
