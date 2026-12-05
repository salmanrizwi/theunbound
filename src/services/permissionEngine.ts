import { 
  User, 
  UserRole, 
  UserPermissionAccess, 
  CMSOperationsPermissions, 
  CMSContentPermissions, 
  CMSFinancePermissions, 
  CMSSystemPermissions,
  SupplierPermissions,
  BookingOperationsPermissions
} from '../types';

export const MASTER_ADMIN_EMAIL = 'business@theunbound.in';
export const MASTER_ADMIN_ID = 'usr-admin-business';

/**
 * Generates default permission profiles by role archetype
 */
export function getDefaultPermissionsForRole(role: UserRole): UserPermissionAccess {
  switch (role) {
    case 'SUPER_ADMIN':
    case 'ADMIN':
      return {
        b2bQuoteBuilderAccess: true,
        buyerQuoteBuilderAccess: false,
        canAccessPricingCalculator: true,
        canCreateBookings: true,
        canExportPDF: true,
        canViewWholesaleNetRates: true,
        canAddManualHotelRates: true,
        canManagePackages: true,
        canAccessCMS: true,
        canAccessRoster: true,
        canAccessFinancials: true,
        canManageUsers: true,
        canManagePermissions: true,
        canManageAgentCarts: true,
        canDeleteRecords: true,
        canDeleteProducts: true,
        canDeleteHotels: true,
        canDeletePackages: true,
        canDeleteDestinations: true,
        canDeleteCityHubs: true,
        canDeleteRegions: true,
        canDeleteEditorial: true,
        canDeleteQuotes: true,
        cmsOperations: {
          enabled: true,
          productManagement: true,
          hotelManagement: true,
          packageManagement: true,
          bookingManagement: true,
          leadManagement: true,
          activityManagement: true,
          tourManagement: true,
          transferManagement: true,
          railManagement: true,
          guideManagement: true,
          rosterAndRoles: true
        },
        cmsContent: {
          enabled: true,
          destinationManagement: true,
          pageManagement: true,
          marketingManagement: true,
          destinationPages: true,
          hubsCities: true,
          faqs: true,
          homepageContent: true,
          menuManagement: true,
          footerManagement: true,
          legalPages: true,
          aboutUs: true,
          contactUs: true,
          blogEditorial: true,
          seoContent: true,
          customerGallery: true,
          googleReviews: true
        },
        cmsFinance: {
          enabled: true,
          accountManagement: true,
          userPermissionManagement: true,
          financials: true,
          invoicing: true,
          payments: true,
          paymentProof: true,
          ledger: true,
          generateInvoice: true,
          generateProforma: true,
          generateVoucher: true,
          pricingManagement: true,
          marginManagement: true,
          cashbackManagement: true,
          commercialConfiguration: true,
          surchargeManagement: true,
          canOverrideQuoteSurcharges: true,
          userAccounts: true,
          agencyAccounts: true,
          customerAccounts: true
        },
        cmsSystem: {
          enabled: true,
          calendarSlas: true,
          integrationsHub: true,
          auditLogs: true,
          googleSheetsSync: true,
          firebaseSync: true,
          gmailIntegration: true,
          googleCalendar: true,
          dataSyncAudit: true,
          systemHealth: true,
          apiConfiguration: true,
          databaseDiagnostics: true,
          importLogs: true,
          syncLogs: true,
          securityLogs: true
        },
        cmsSystemAnalysis: {
          enabled: true,
          view: true,
          userAnalysis: true,
          activityAnalysis: true,
          transactionAnalysis: true,
          export: true
        },
        suppliers: {
          view: true,
          create: true,
          edit: true,
          archive: true,
          restore: true,
          manage_contacts: true,
          manage_services: true,
          view_financial_details: true,
          manage_financial_details: true,
          view_activity_history: true
        },
        bookingOperations: {
          view: true,
          create_manual: true,
          edit: true,
          manage_service_items: true,
          allocate_supplier: true,
          view_supplier_prices: true,
          manage_supplier_prices: true,
          confirm_service_items: true,
          generate_vouchers: true,
          upload_invoices: true,
          view_internal_financials: true,
          override_confirmation: true,
          manage_supplier_records: true,
          manage_booking_status: true,
          override_booking_status: true,
          archive_booking: true,
          restore_booking: true,
          delete_booking: true,
          hard_delete_booking: role === 'SUPER_ADMIN',
          view_booking_orders: true,
          create_booking_order: true,
          edit_booking_order: true,
          send_booking_order_email: true,
          cancel_booking_order: true,
          confirm_booking_order: true,
          view_service_item_tickets: true,
          upload_service_item_tickets: true,
          edit_service_item_tickets: true,
          replace_service_item_tickets: true,
          delete_service_item_tickets: true
        }
      };

    case 'TEAM_MEMBER':
    case 'DMC_STAFF':
      return {
        b2bQuoteBuilderAccess: true,
        buyerQuoteBuilderAccess: false,
        canAccessPricingCalculator: true,
        canCreateBookings: true,
        canExportPDF: true,
        canViewWholesaleNetRates: true,
        canAddManualHotelRates: true,
        canManagePackages: true,
        canAccessCMS: true,
        canAccessRoster: true,
        canAccessFinancials: false,
        canManageUsers: false,
        canManagePermissions: false,
        canManageAgentCarts: false,
        canDeleteRecords: false,
        canDeleteProducts: false,
        canDeleteHotels: false,
        canDeletePackages: false,
        canDeleteDestinations: false,
        canDeleteCityHubs: false,
        canDeleteRegions: false,
        canDeleteEditorial: false,
        canDeleteQuotes: false,
        cmsOperations: {
          enabled: true,
          productManagement: true,
          hotelManagement: true,
          packageManagement: true,
          bookingManagement: true,
          leadManagement: true,
          activityManagement: true,
          tourManagement: true,
          transferManagement: true,
          railManagement: true,
          guideManagement: true,
          rosterAndRoles: true
        },
        cmsContent: {
          enabled: true,
          destinationManagement: true,
          pageManagement: true,
          marketingManagement: true,
          destinationPages: true,
          hubsCities: true,
          faqs: true,
          homepageContent: true,
          menuManagement: true,
          footerManagement: true,
          legalPages: true,
          aboutUs: true,
          contactUs: true,
          blogEditorial: true,
          seoContent: true,
          customerGallery: true,
          googleReviews: true
        },
        cmsFinance: {
          enabled: false,
          accountManagement: false,
          userPermissionManagement: false,
          financials: false,
          invoicing: false,
          payments: false,
          paymentProof: false,
          ledger: false,
          generateInvoice: false,
          generateProforma: false,
          generateVoucher: true,
          pricingManagement: false,
          marginManagement: false,
          commercialConfiguration: false,
          surchargeManagement: false,
          canOverrideQuoteSurcharges: false,
          userAccounts: false,
          agencyAccounts: false,
          customerAccounts: false
        },
        cmsSystem: {
          enabled: true,
          calendarSlas: true,
          integrationsHub: false,
          auditLogs: true,
          googleSheetsSync: false,
          firebaseSync: false,
          gmailIntegration: false,
          googleCalendar: true,
          dataSyncAudit: false,
          systemHealth: false,
          apiConfiguration: false,
          databaseDiagnostics: false,
          importLogs: true,
          syncLogs: false,
          securityLogs: false
        },
        cmsSystemAnalysis: {
          enabled: true,
          view: true,
          userAnalysis: true,
          activityAnalysis: true,
          transactionAnalysis: false,
          export: false
        },
        suppliers: {
          view: true,
          create: true,
          edit: true,
          archive: false,
          restore: false,
          manage_contacts: true,
          manage_services: true,
          view_financial_details: false,
          manage_financial_details: false,
          view_activity_history: true
        },
        bookingOperations: {
          view: true,
          create_manual: true,
          edit: true,
          manage_service_items: true,
          allocate_supplier: true,
          view_supplier_prices: true,
          manage_supplier_prices: true,
          confirm_service_items: true,
          generate_vouchers: true,
          upload_invoices: true,
          view_internal_financials: false,
          override_confirmation: false,
          manage_supplier_records: true,
          manage_booking_status: true,
          override_booking_status: true,
          archive_booking: true,
          restore_booking: false,
          delete_booking: false,
          hard_delete_booking: false,
          view_booking_orders: true,
          create_booking_order: true,
          edit_booking_order: true,
          send_booking_order_email: true,
          cancel_booking_order: true,
          confirm_booking_order: true,
          view_service_item_tickets: true,
          upload_service_item_tickets: true,
          edit_service_item_tickets: true,
          replace_service_item_tickets: true,
          delete_service_item_tickets: false
        }
      };

    case 'AGENCY_OWNER':
    case 'B2B_AGENT':
    case 'AGENT':
      return {
        b2bQuoteBuilderAccess: true,
        buyerQuoteBuilderAccess: false,
        canAccessPricingCalculator: true,
        canCreateBookings: true,
        canExportPDF: true,
        canViewWholesaleNetRates: false,
        canAddManualHotelRates: true,
        canManagePackages: false,
        canAccessCMS: false,
        canAccessRoster: false,
        canAccessFinancials: false,
        canManageUsers: false,
        canManagePermissions: false,
        canManageAgentCarts: false,
        canDeleteRecords: false,
        cmsOperations: { enabled: false },
        cmsContent: { enabled: false },
        cmsFinance: { enabled: false },
        cmsSystem: { enabled: false },
        cmsSystemAnalysis: { enabled: false, view: false, userAnalysis: false, activityAnalysis: false, transactionAnalysis: false, export: false },
        suppliers: {
          view: false,
          create: false,
          edit: false,
          archive: false,
          restore: false,
          manage_contacts: false,
          manage_services: false,
          view_financial_details: false,
          manage_financial_details: false,
          view_activity_history: false
        }
      };

    case 'BUYER':
      // Buyer user type is disabled in the B2B-only portal
      return {
        b2bQuoteBuilderAccess: false,
        buyerQuoteBuilderAccess: false,
        canAccessPricingCalculator: false,
        canCreateBookings: false,
        canExportPDF: false,
        canViewWholesaleNetRates: false,
        canAddManualHotelRates: false,
        canManagePackages: false,
        canAccessCMS: false,
        canAccessRoster: false,
        canAccessFinancials: false,
        canManageUsers: false,
        canManagePermissions: false,
        canManageAgentCarts: false,
        canDeleteRecords: false,
        cmsOperations: { enabled: false },
        cmsContent: { enabled: false },
        cmsFinance: { enabled: false },
        cmsSystem: { enabled: false },
        cmsSystemAnalysis: { enabled: false, view: false, userAnalysis: false, activityAnalysis: false, transactionAnalysis: false, export: false },
        suppliers: {
          view: false,
          create: false,
          edit: false,
          archive: false,
          restore: false,
          manage_contacts: false,
          manage_services: false,
          view_financial_details: false,
          manage_financial_details: false,
          view_activity_history: false
        }
      };

    case 'VIEWER':
    case 'PUBLIC':
    default:
      return {
        b2bQuoteBuilderAccess: false,
        buyerQuoteBuilderAccess: false,
        canAccessPricingCalculator: false,
        canCreateBookings: false,
        canExportPDF: false,
        canViewWholesaleNetRates: false,
        canAddManualHotelRates: false,
        canManagePackages: false,
        canAccessCMS: false,
        canAccessRoster: false,
        canAccessFinancials: false,
        canManageUsers: false,
        canManagePermissions: false,
        canDeleteRecords: false,
        cmsOperations: { enabled: false },
        cmsContent: { enabled: false },
        cmsFinance: { enabled: false },
        cmsSystem: { enabled: false }
      };
  }
}

/**
 * Evaluates whether a user is an authenticated, active, approved, and authorised B2B Agent (or Admin/DMC Staff)
 * eligible to access wholesale travel inventory (products, hotels, packages, visas, pricing, rates).
 * 
 * STRICT ACCESS CONTROL POLICY:
 * Public visitors, unauthenticated users, Buyers, pending registrations, and rejected/suspended
 * accounts MUST NEVER be granted access to B2B inventory data.
 */
export function canUserAccessB2BInventory(
  user: User | null | undefined
): { allowed: boolean; reason?: 'LOGGED_OUT' | 'NOT_B2B_AGENT' | 'APPROVAL_PENDING' | 'REJECTED' | 'PERMISSION_DENIED'; message?: string } {
  if (!user) {
    return {
      allowed: false,
      reason: 'LOGGED_OUT',
      message: 'Authentication required. Only verified B2B travel partners can access inventory.'
    };
  }

  // Master Admin & Administrators always have full operational inventory access
  if (isMasterAdmin(user) || user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') {
    return { allowed: true };
  }

  // Internal Operations & Reservations staff
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    const approval = user.approvalStatus || 'APPROVED';
    if (approval !== 'APPROVED') {
      return {
        allowed: false,
        reason: 'APPROVAL_PENDING',
        message: 'Internal staff account verification is pending.'
      };
    }
    return { allowed: true };
  }

  // Verified B2B Travel Agent / Agency Owner
  const isAgent = user.role === 'B2B_AGENT' || user.role === 'AGENT' || user.role === 'AGENCY_OWNER';
  if (!isAgent) {
    return {
      allowed: false,
      reason: 'NOT_B2B_AGENT',
      message: 'Access restricted. Wholesale inventory is accessible exclusively to registered B2B travel partners.'
    };
  }

  // Check account verification status
  const approvalStatus = user.approvalStatus || 'APPROVED';
  if (approvalStatus === 'PENDING') {
    return {
      allowed: false,
      reason: 'APPROVAL_PENDING',
      message: 'Your agency account registration is pending Admin verification.'
    };
  }

  if (approvalStatus === 'REJECTED') {
    return {
      allowed: false,
      reason: 'REJECTED',
      message: 'Your agency account access has been suspended or revoked.'
    };
  }

  // Check explicit permission denial if present
  if (user.permissions && user.permissions.b2bQuoteBuilderAccess === false && user.permissions.canAccessPricingCalculator === false) {
    return {
      allowed: false,
      reason: 'PERMISSION_DENIED',
      message: 'Inventory and pricing access has been disabled for your account.'
    };
  }

  return { allowed: true };
}

/**
 * Checks if a user is the Master Administrator (safeguard)
 */
export function isMasterAdmin(user: User | null | undefined): boolean {
  if (!user) return false;
  const email = (user.email || '').toLowerCase().trim();
  return email === MASTER_ADMIN_EMAIL.toLowerCase() || user.id === MASTER_ADMIN_ID;
}

/**
 * Safeguard check: At least one authorized Administrator must retain Account Management & Permission access
 */
export function canRevokeAdminPermissions(
  targetUser: User, 
  allUsers: User[]
): { canRevoke: boolean; error?: string } {
  if (isMasterAdmin(targetUser)) {
    return {
      canRevoke: false,
      error: 'Security Policy Safeguard: Permissions cannot be revoked from the Primary Master Administrator.'
    };
  }

  // Count active, approved admins who retain user management
  const remainingAdmins = allUsers.filter(u => 
    u.id !== targetUser.id &&
    u.role === 'ADMIN' &&
    (u.approvalStatus === 'APPROVED' || !u.approvalStatus) &&
    (u.permissions?.cmsFinance?.accountManagement !== false || isMasterAdmin(u))
  );

  if (remainingAdmins.length === 0) {
    return {
      canRevoke: false,
      error: 'Security Safeguard: Cannot revoke access. At least one Administrator must retain Account Management & Permissions privileges.'
    };
  }

  return { canRevoke: true };
}

/**
 * Evaluates whether a user is allowed to access Quote Builder (B2B or Buyer tier)
 */
export function canUserAccessQuoteBuilder(
  user: User | null | undefined, 
  mode: 'B2B' | 'BUYER' = 'B2B'
): { allowed: boolean; reason?: 'LOGGED_OUT' | 'APPROVAL_PENDING' | 'REJECTED' | 'PERMISSION_DENIED' } {
  if (!user) {
    return { allowed: false, reason: 'LOGGED_OUT' };
  }

  const approvalStatus = user.approvalStatus || 'APPROVED';
  if (approvalStatus === 'PENDING') {
    return { allowed: false, reason: 'APPROVAL_PENDING' };
  }
  if (approvalStatus === 'REJECTED') {
    return { allowed: false, reason: 'REJECTED' };
  }

  // Master Admin always has full access
  if (isMasterAdmin(user)) {
    return { allowed: true };
  }

  const perms = user.permissions;

  if (mode === 'B2B') {
    // Check specific user-level flag if set
    if (perms && typeof perms.b2bQuoteBuilderAccess === 'boolean') {
      return perms.b2bQuoteBuilderAccess 
        ? { allowed: true } 
        : { allowed: false, reason: 'PERMISSION_DENIED' };
    }
    // Backward-compatible fallback to Pricing Calculator flag or role defaults
    if (perms && typeof perms.canAccessPricingCalculator === 'boolean') {
      const rolePermits = user.role === 'B2B_AGENT' || user.role === 'AGENT' || user.role === 'AGENCY_OWNER' || user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' || user.role === 'TEAM_MEMBER';
      if (!rolePermits || !perms.canAccessPricingCalculator) {
        return { allowed: false, reason: 'PERMISSION_DENIED' };
      }
      return { allowed: true };
    }
    const defaultAllowed = user.role === 'B2B_AGENT' || user.role === 'AGENT' || user.role === 'AGENCY_OWNER' || user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' || user.role === 'TEAM_MEMBER';
    return defaultAllowed ? { allowed: true } : { allowed: false, reason: 'PERMISSION_DENIED' };
  }

  if (mode === 'BUYER') {
    return { allowed: false, reason: 'PERMISSION_DENIED' };
  }

  return { allowed: true };
}

/**
 * Evaluates whether a user is authorized to share a quotation via WhatsApp.
 * Adheres to TheUnbound access guidelines:
 * - Admin / Master Admin: Always allowed
 * - B2B Agent: Allowed if Quote Builder access is granted (unless explicitly revoked via shareWhatsApp: false)
 * - Team Member / DMC Staff: Allowed if authorized
 * - Buyer: Follows Buyer Quote Builder access rules
 */
export function canUserShareQuoteWhatsApp(
  user: User | null | undefined,
  _quote?: any
): { allowed: boolean; reason?: string } {
  if (!user) {
    return { allowed: false, reason: 'You must be signed in to share quotations.' };
  }

  const approvalStatus = user.approvalStatus || 'APPROVED';
  if (approvalStatus === 'PENDING') {
    return { allowed: false, reason: 'Your account is pending verification.' };
  }
  if (approvalStatus === 'REJECTED') {
    return { allowed: false, reason: 'Your account access has been revoked.' };
  }

  // Master Admin & Admin always have full authority
  if (isMasterAdmin(user) || user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') {
    return { allowed: true };
  }

  const perms = user.permissions;

  // If explicitly revoked for this user profile
  if (perms && (perms.shareWhatsApp === false || perms.canShareWhatsAppQuotes === false)) {
    return { allowed: false, reason: 'WhatsApp quotation sharing is disabled for your user account.' };
  }

  // B2B Agent / Agency Owner: Allowed if B2B Quote Builder is allowed
  if (user.role === 'B2B_AGENT' || user.role === 'AGENT' || user.role === 'AGENCY_OWNER') {
    const qb = canUserAccessQuoteBuilder(user, 'B2B');
    if (!qb.allowed) {
      return { allowed: false, reason: 'Quotation builder access is required to share quotes.' };
    }
    return { allowed: true };
  }

  // Team Member / DMC Staff: Allowed if authorized
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (perms?.shareWhatsApp === true) return { allowed: true };
    const qb = canUserAccessQuoteBuilder(user, 'B2B');
    if (qb.allowed && perms?.shareWhatsApp !== false) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'WhatsApp sharing authorization is required for staff accounts.' };
  }

  return { allowed: false, reason: 'Unauthorized role for quote sharing.' };
}

/**
 * Evaluates whether a user is authorized to access System Analysis.
 * Strict RBAC rules:
 * - Master Admin & Admin: Always full access (view, user analysis, transactions, activity, export)
 * - Authorized Team Member / DMC Staff: View, user journey, and activity analysis allowed (financial transactions & export require explicit permission)
 * - B2B Agents, Direct Buyers, Public: STRICTLY BLOCKED.
 */
export function canUserAccessSystemAnalysis(
  user: User | null | undefined,
  action: 'view' | 'userAnalysis' | 'activityAnalysis' | 'transactionAnalysis' | 'export' = 'view'
): boolean {
  if (!user) return false;
  if (isMasterAdmin(user)) return true;
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;

  // Strict: external roles can never access system analysis
  if (user.role === 'BUYER' || user.role === 'B2B_AGENT' || user.role === 'AGENT' || user.role === 'AGENCY_OWNER' || user.role === 'VIEWER' || user.role === 'PUBLIC') {
    return false;
  }

  // Must have CMS access
  if (!canUserAccessCMS(user)) return false;

  const perms = user.permissions;
  if (perms?.cmsSystemAnalysis) {
    if (perms.cmsSystemAnalysis.enabled === false) return false;
    if (action === 'view') return perms.cmsSystemAnalysis.view !== false;
    if (action === 'userAnalysis') return perms.cmsSystemAnalysis.userAnalysis !== false;
    if (action === 'activityAnalysis') return perms.cmsSystemAnalysis.activityAnalysis !== false;
    if (action === 'transactionAnalysis') return perms.cmsSystemAnalysis.transactionAnalysis === true;
    if (action === 'export') return perms.cmsSystemAnalysis.export === true;
  }

  // Defaults for internal staff
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (action === 'view' || action === 'userAnalysis' || action === 'activityAnalysis') {
      return true;
    }
    return false; // transactions and export need explicit grant
  }

  return false;
}

/**
 * Evaluates whether a user has top-level access to Admin CMS
 */
export function canUserAccessCMS(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;

  if (user.permissions && typeof user.permissions.canAccessCMS === 'boolean') {
    return user.permissions.canAccessCMS;
  }

  return user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' || user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF';
}

/**
 * Evaluates access to one of the 5 top-level CMS sections (OVERVIEW, OPERATIONS, CONTENT, FINANCE, SYSTEM)
 */
export function canUserAccessTopSection(
  user: User | null | undefined, 
  sectionId: 'OVERVIEW' | 'OPERATIONS' | 'CONTENT' | 'FINANCE' | 'SYSTEM' | 'SYSTEM_ANALYSIS'
): boolean {
  if (!canUserAccessCMS(user)) return false;
  if (isMasterAdmin(user)) return true;

  const perms = user?.permissions;

  switch (sectionId) {
    case 'OVERVIEW':
      return true; // Any authorized CMS user can view Quick Action Launchpad

    case 'SYSTEM_ANALYSIS':
      return canUserAccessSystemAnalysis(user, 'view');

    case 'OPERATIONS':
      if (perms?.cmsOperations) {
        return perms.cmsOperations.enabled !== false;
      }
      return user?.role === 'ADMIN' || user?.role === 'TEAM_MEMBER' || user?.role === 'DMC_STAFF';

    case 'CONTENT':
      if (perms?.cmsContent) {
        return perms.cmsContent.enabled !== false;
      }
      return user?.role === 'ADMIN' || user?.role === 'TEAM_MEMBER' || user?.role === 'DMC_STAFF';

    case 'FINANCE':
      if (perms?.cmsFinance) {
        return perms.cmsFinance.enabled !== false;
      }
      return user?.role === 'ADMIN'; // Finance defaults to Admin only

    case 'SYSTEM':
      if (perms?.cmsSystem) {
        return perms.cmsSystem.enabled !== false;
      }
      return user?.role === 'ADMIN' || user?.role === 'TEAM_MEMBER' || user?.role === 'DMC_STAFF';

    default:
      return false;
  }
}

/**
 * Hierarchical evaluation for a specific CMS module
 */
export function canUserAccessCMSModule(
  user: User | null | undefined, 
  moduleId: string
): boolean {
  if (!canUserAccessCMS(user)) return false;
  if (isMasterAdmin(user)) return true;

  const perms = user?.permissions;

  switch (moduleId) {
    case 'DASHBOARD':
      return true;

    // Operations modules (blocked if cmsOperations.enabled === false)
    case 'PRODUCT_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'OPERATIONS')) return false;
      return perms?.cmsOperations?.productManagement !== false;

    case 'HOTEL_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'OPERATIONS')) return false;
      return perms?.cmsOperations?.hotelManagement !== false;

    case 'PACKAGE_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'OPERATIONS')) return false;
      return perms?.cmsOperations?.packageManagement !== false;

    case 'BOOKING_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'OPERATIONS')) return false;
      return perms?.cmsOperations?.bookingManagement !== false;

    case 'LEAD_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'OPERATIONS')) return false;
      return perms?.cmsOperations?.leadManagement !== false;

    // Content modules (blocked if cmsContent.enabled === false)
    case 'DESTINATION_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'CONTENT')) return false;
      return perms?.cmsContent?.destinationManagement !== false;

    case 'PAGE_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'CONTENT')) return false;
      return perms?.cmsContent?.pageManagement !== false;

    case 'MARKETING_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'CONTENT')) return false;
      return perms?.cmsContent?.marketingManagement !== false;

    case 'SEO_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'CONTENT')) return false;
      return perms?.cmsContent?.seoContent !== false;

    // Finance modules (blocked if cmsFinance.enabled === false)
    case 'ACCOUNT_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.accountManagement !== undefined) {
        return perms.cmsFinance.accountManagement;
      }
      return user?.role === 'ADMIN' || perms?.canManageUsers === true;

    case 'ANALYTICS_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.financials !== undefined) {
        return perms.cmsFinance.financials;
      }
      return user?.role === 'ADMIN' || perms?.canAccessFinancials === true;

    case 'CURRENCY_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.financials !== undefined) {
        return perms.cmsFinance.financials;
      }
      return user?.role === 'ADMIN' || perms?.canAccessFinancials === true;

    case 'PRICING_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.pricingManagement !== undefined) {
        return perms.cmsFinance.pricingManagement;
      }
      if (perms?.cmsFinance?.marginManagement !== undefined) {
        return perms.cmsFinance.marginManagement;
      }
      if (perms?.cmsFinance?.financials !== undefined) {
        return perms.cmsFinance.financials;
      }
      return user?.role === 'ADMIN' || perms?.canAccessFinancials === true;

    case 'SURCHARGE_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.surchargeManagement !== undefined) {
        return perms.cmsFinance.surchargeManagement;
      }
      if (perms?.cmsFinance?.financials !== undefined) {
        return perms.cmsFinance.financials;
      }
      return user?.role === 'ADMIN' || perms?.canAccessFinancials === true;

    case 'CASHBACK_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'FINANCE')) return false;
      if (perms?.cmsFinance?.cashbackManagement !== undefined) {
        return perms.cmsFinance.cashbackManagement;
      }
      if (perms?.cmsFinance?.financials !== undefined) {
        return perms.cmsFinance.financials;
      }
      return user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN' || perms?.canAccessFinancials === true;

    // System modules (blocked if cmsSystem.enabled === false)
    case 'CALENDAR_SLAS':
    case 'NOTIFICATIONS_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'SYSTEM')) return false;
      return perms?.cmsSystem?.calendarSlas !== false;

    case 'INTEGRATIONS_DB':
    case 'DATABASE_MANAGEMENT':
      if (!canUserAccessTopSection(user, 'SYSTEM')) return false;
      if (perms?.cmsSystem?.integrationsHub !== undefined) {
        return perms.cmsSystem.integrationsHub;
      }
      return user?.role === 'ADMIN';

    // System Analysis module
    case 'SYSTEM_ANALYSIS':
      return canUserAccessSystemAnalysis(user, 'view');

    default:
      return true;
  }
}

/**
 * Hierarchical evaluation for a specific CMS sub-tab
 */
export function canUserAccessCMSSubTab(
  user: User | null | undefined, 
  moduleId: string, 
  subTabId: string
): boolean {
  // Internal operations workspace: every approved internal Team Member / Admin can view their own Assigned Agents
  if (subTabId === 'MY_ASSIGNED_AGENTS') {
    return canUserAccessCMS(user) && isInternalStaff(user);
  }

  // First evaluate module access
  if (!canUserAccessCMSModule(user, moduleId)) return false;
  if (isMasterAdmin(user)) return true;

  const perms = user?.permissions;

  // Specific granular checks
  if (subTabId === 'SYSTEM_ANALYSIS' || subTabId === 'USER_JOURNEYS' || subTabId === 'EVENT_STREAM' || subTabId === 'FUNNEL_ANALYSIS') {
    return canUserAccessSystemAnalysis(user, 'view');
  }

  if (subTabId === 'PERMISSIONS') {
    if (user?.role !== 'ADMIN' && !perms?.canManagePermissions && !perms?.cmsFinance?.userPermissionManagement) {
      return false;
    }
    return true;
  }

  if (subTabId === 'ROSTER') {
    if (perms?.cmsOperations?.rosterAndRoles === false || perms?.canAccessRoster === false) {
      return false;
    }
  }

  if (subTabId === 'FINANCIALS') {
    if (perms?.cmsFinance?.financials === false || perms?.canAccessFinancials === false) {
      return false;
    }
  }

  if (subTabId === 'AUDIT_TRAIL') {
    if (perms?.cmsSystem?.auditLogs === false) {
      return false;
    }
  }

  if (subTabId === 'FIRESTORE_DIAGNOSTICS') {
    if (perms?.cmsSystem?.databaseDiagnostics === false && user?.role !== 'ADMIN') {
      return false;
    }
  }

  if (subTabId === 'SHEETS_SYNC') {
    if (perms?.cmsSystem?.googleSheetsSync === false && user?.role !== 'ADMIN') {
      return false;
    }
  }

  if (subTabId === 'ABOUT_US_TEAM') {
    if (perms?.cmsContent?.aboutUs === false || perms?.cmsContent?.pageManagement === false) {
      return false;
    }
  }

  if (subTabId === 'SUPPLIERS') {
    return hasSupplierPermission(user, 'view');
  }

  return true;
}

/**
 * Evaluates whether a user has a specific granular Supplier Management permission.
 * Strictly internal-only: Admin and internal Team Members/DMC Staff.
 * External buyers and B2B agents are ALWAYS denied.
 */
export function hasSupplierPermission(
  user: User | null | undefined, 
  permission: keyof SupplierPermissions
): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;
  if (user.role === 'ADMIN') return true;

  // External users strictly have NO access
  if (
    user.role === 'BUYER' || 
    user.role === 'B2B_AGENT' || 
    (user as any).role === 'AGENT' ||
    user.userType === 'BUYER' || 
    user.userType === 'B2B_AGENT'
  ) {
    return false;
  }

  // Internal users (TEAM_MEMBER, DMC_STAFF)
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF' || user.userType === 'TEAM_MEMBER') {
    const perm = user.permissions?.suppliers?.[permission];
    if (perm !== undefined) return Boolean(perm);

    // Fallbacks for standard internal staff if not explicitly configured
    if (
      permission === 'view' || 
      permission === 'create' || 
      permission === 'edit' || 
      permission === 'manage_contacts' || 
      permission === 'manage_services' || 
      permission === 'view_activity_history'
    ) {
      return true;
    }
    // Financial details, archive, restore require explicit permission
    return false;
  }

  return false;
}

/**
 * Evaluates whether a user has a specific granular Booking Operations permission.
 * Handles both plain key format (e.g. 'allocate_supplier') and prefixed format (e.g. 'booking_operations.allocate_supplier').
 * Strictly internal-only: Master Admin, Admin, and authorized internal Team Members / DMC Staff.
 * External buyers and B2B agents are ALWAYS denied.
 */
export function hasBookingOperationsPermission(
  user: User | null | undefined,
  permission: keyof BookingOperationsPermissions | string
): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;

  // Normalize prefix if present: "booking_operations.allocate_supplier" -> "allocate_supplier"
  const cleanKey = permission.replace(/^booking_operations\./, '') as keyof BookingOperationsPermissions;

  // Regular ADMIN accounts have full default access unless explicitly revoked in their permissions profile
  if (user.role === 'ADMIN') {
    if (user.permissions?.cmsOperations?.enabled === false) {
      return false;
    }
    const adminOpsPerms = user.permissions?.bookingOperations;
    if (adminOpsPerms && (cleanKey in adminOpsPerms)) {
      return Boolean(adminOpsPerms[cleanKey]);
    }
    return true;
  }

  // External users strictly have NO access to operational supplier allocation or costs
  if (
    user.role === 'BUYER' ||
    user.role === 'B2B_AGENT' ||
    (user as any).role === 'AGENT' ||
    user.userType === 'BUYER' ||
    user.userType === 'B2B_AGENT' ||
    user.role === 'VIEWER' ||
    user.role === 'PUBLIC'
  ) {
    return false;
  }

  // Internal users (TEAM_MEMBER, DMC_STAFF)
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF' || user.userType === 'TEAM_MEMBER') {
    if (user.permissions?.cmsOperations?.enabled === false) {
      return false;
    }
    const opsPerms = user.permissions?.bookingOperations;
    if (opsPerms && (cleanKey in opsPerms)) {
      return Boolean(opsPerms[cleanKey]);
    }

    // Default internal permissions if not explicitly configured or restricted
    if (
      cleanKey === 'view' ||
      cleanKey === 'create_manual' ||
      cleanKey === 'edit' ||
      cleanKey === 'manage_service_items' ||
      cleanKey === 'allocate_supplier' ||
      cleanKey === 'view_supplier_prices' ||
      cleanKey === 'manage_supplier_prices' ||
      cleanKey === 'confirm_service_items' ||
      cleanKey === 'generate_vouchers' ||
      cleanKey === 'upload_invoices' ||
      cleanKey === 'manage_supplier_records' ||
      cleanKey === 'manage_booking_status' ||
      cleanKey === 'override_booking_status' ||
      cleanKey === 'archive_booking' ||
      cleanKey === 'view_booking_orders' ||
      cleanKey === 'create_booking_order' ||
      cleanKey === 'edit_booking_order' ||
      cleanKey === 'send_booking_order_email' ||
      cleanKey === 'cancel_booking_order' ||
      cleanKey === 'confirm_booking_order' ||
      cleanKey === 'view_service_item_tickets' ||
      cleanKey === 'upload_service_item_tickets' ||
      cleanKey === 'edit_service_item_tickets' ||
      cleanKey === 'replace_service_item_tickets'
    ) {
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Evaluates booking-level access for internal Service Item Ticket operations.
 * - Super Admin / Master Admin: always authorized for all bookings.
 * - External users (B2B_AGENT, BUYER, VIEWER, PUBLIC) or unapproved accounts: strictly denied.
 * - Admin / Team Member / DMC Staff:
 *   - If booking scope is restricted (`assigned_bookings_only === true` or `allowedBookingIds` is set),
 *     the user must be assigned to the target booking (by UID, user ID, or email) or explicitly listed.
 */
export function canUserAccessBookingForTickets(
  user: User | null | undefined,
  booking: {
    id?: string;
    assignedTeamMemberId?: string;
    assignedTeamMemberEmailSnapshot?: string;
    assignedStaffId?: string;
    assignedStaffEmail?: string;
  } | null | undefined
): { allowed: boolean; reason?: string } {
  if (!user) {
    return { allowed: false, reason: 'Authentication required.' };
  }
  if (isExternalUser(user)) {
    return {
      allowed: false,
      reason: 'Permission denied: external B2B Agents and Buyers cannot access internal service item tickets.'
    };
  }
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') {
    return {
      allowed: false,
      reason: `Permission denied: account approval status is "${user.approvalStatus}".`
    };
  }
  if (isMasterAdmin(user)) {
    return { allowed: true };
  }

  if (user.permissions?.cmsOperations?.enabled === false) {
    return {
      allowed: false,
      reason: 'Permission denied: CMS Operations access is disabled for your account.'
    };
  }

  if (!booking) {
    return { allowed: true };
  }

  const bookingOps = user.permissions?.bookingOperations;
  const assignedBookingsOnly = Boolean(bookingOps?.assigned_bookings_only);
  const explicitAllowedBookingIds = Array.isArray((user.permissions as any)?.allowedBookingIds)
    ? ((user.permissions as any).allowedBookingIds as string[])
    : null;

  if (!assignedBookingsOnly && !explicitAllowedBookingIds) {
    return { allowed: true };
  }

  const normalizedEmail = String(user.email || '').trim().toLowerCase();
  const userIds = new Set(
    [user.id, (user as any).uid]
      .map(v => String(v || '').trim())
      .filter(Boolean)
  );

  if (explicitAllowedBookingIds && booking.id && explicitAllowedBookingIds.includes(booking.id)) {
    return { allowed: true };
  }

  const assignedIdMatches =
    (booking.assignedTeamMemberId && userIds.has(String(booking.assignedTeamMemberId).trim())) ||
    (booking.assignedStaffId && userIds.has(String(booking.assignedStaffId).trim()));

  const assignedEmailMatches =
    Boolean(normalizedEmail) &&
    (String(booking.assignedTeamMemberEmailSnapshot || '').trim().toLowerCase() === normalizedEmail ||
      String(booking.assignedStaffEmail || '').trim().toLowerCase() === normalizedEmail);

  if (assignedIdMatches || assignedEmailMatches) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: 'Permission denied: your account is restricted to assigned bookings only, and this booking is not assigned to you.'
  };
}

export function resolveBookingOrderPermissions(user: User | null | undefined): {
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canSendEmail: boolean;
  canCancel: boolean;
  canConfirm: boolean;
  canViewNettPrices: boolean;
} {
  if (!user || isExternalUser(user) || (user.approvalStatus || 'APPROVED') !== 'APPROVED') {
    return {
      canView: false,
      canCreate: false,
      canEdit: false,
      canSendEmail: false,
      canCancel: false,
      canConfirm: false,
      canViewNettPrices: false
    };
  }
  return {
    canView: hasBookingOperationsPermission(user, 'view_booking_orders'),
    canCreate: hasBookingOperationsPermission(user, 'create_booking_order'),
    canEdit: hasBookingOperationsPermission(user, 'edit_booking_order'),
    canSendEmail: hasBookingOperationsPermission(user, 'send_booking_order_email'),
    canCancel: hasBookingOperationsPermission(user, 'cancel_booking_order'),
    canConfirm: hasBookingOperationsPermission(user, 'confirm_booking_order'),
    canViewNettPrices: canUserViewInternalCostBreakdown(user) || hasBookingOperationsPermission(user, 'view_supplier_prices')
  };
}

/**
 * Evaluates strictly internal-only permissions for Service Item Tickets & Attachments.
 * External users (B2B_AGENT, BUYER, AGENT, VIEWER, PUBLIC) and unapproved accounts are ALWAYS denied.
 * When `booking` is provided, booking-level assignment scope restrictions are also enforced.
 */
export function resolveServiceItemTicketPermissions(
  user: User | null | undefined,
  booking?: {
    id?: string;
    assignedTeamMemberId?: string;
    assignedTeamMemberEmailSnapshot?: string;
    assignedStaffId?: string;
    assignedStaffEmail?: string;
  } | null
): {
  canView: boolean;
  canUpload: boolean;
  canEdit: boolean;
  canReplace: boolean;
  canDelete: boolean;
} {
  if (!user || isExternalUser(user) || (user.approvalStatus || 'APPROVED') !== 'APPROVED') {
    return {
      canView: false,
      canUpload: false,
      canEdit: false,
      canReplace: false,
      canDelete: false
    };
  }
  if (booking) {
    const bookingAccess = canUserAccessBookingForTickets(user, booking);
    if (!bookingAccess.allowed) {
      return {
        canView: false,
        canUpload: false,
        canEdit: false,
        canReplace: false,
        canDelete: false
      };
    }
  }
  return {
    canView: hasBookingOperationsPermission(user, 'view_service_item_tickets'),
    canUpload: hasBookingOperationsPermission(user, 'upload_service_item_tickets'),
    canEdit: hasBookingOperationsPermission(user, 'edit_service_item_tickets'),
    canReplace: hasBookingOperationsPermission(user, 'replace_service_item_tickets'),
    canDelete:
      hasBookingOperationsPermission(user, 'delete_service_item_tickets') ||
      (user.permissions?.cmsOperations?.enabled !== false && Boolean(user.permissions?.canDeleteRecords))
  };
}

/**
 * Evaluates whether a user is authorized to view wholesale contracted net rates and internal DMC margins.
 * STRICT GLOBAL RULE: No Buyer or B2B Agent may EVER view wholesale nett rates or internal calculations.
 * Internal pricing details are reserved strictly for Admin and internal DMC Staff / Team Members.
 */
export function canUserViewWholesaleRates(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (user.permissions?.canViewWholesaleNetRates !== undefined) {
      return Boolean(user.permissions.canViewWholesaleNetRates);
    }
    return true;
  }

  // STRICT GLOBAL RULE: Neither B2B Agent nor Buyer may ever see wholesale net rates or margins
  return false;
}

/**
 * Evaluates whether an internal user is authorized to view the Total Nett Cost and internal pricing breakdown on Quote Builder.
 * - Internal Admin: Always authorized.
 * - Internal Team Member: Authorized only if their role or granular permissions authorize internal cost visibility.
 * - External B2B Agent / Buyer / Viewer: Strictly prohibited.
 */
export function canUserViewInternalCostBreakdown(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    // Check granular permission overrides
    if (user.permissions?.canViewWholesaleNetRates === false) return false;
    if (user.permissions?.bookingOperations?.view_supplier_prices === false) return false;
    if (user.permissions?.canViewWholesaleNetRates === true) return true;
    if (user.permissions?.bookingOperations?.view_internal_financials === true) return true;
    if (user.permissions?.canAccessFinancials === true) return true;

    // Check default role permissions
    const defaults = getDefaultPermissionsForRole(user.role);
    return Boolean(defaults.canViewWholesaleNetRates);
  }

  // External agents, buyers, viewers never have access to internal nett costs or margins
  return false;
}

/**
 * Evaluates whether an authenticated user is authorized to apply controlled surcharge overrides or exemptions
 * on a B2B quotation.
 */
export function canUserOverrideQuoteSurcharges(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (isMasterAdmin(user)) return true;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (user.permissions?.cmsFinance?.canOverrideQuoteSurcharges === true) return true;
    if (user.permissions?.cmsFinance?.surchargeManagement === true) return true;
    if (user.permissions?.canAccessFinancials === true) return true;
  }
  return false;
}

/**
 * Propagates permission updates into the current session cache immediately
 */
export function syncSessionUserPermissions(updatedUser: User): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const saved = localStorage.getItem('theunbound_auth_user');
    if (saved) {
      const current = JSON.parse(saved);
      if (current && current.id === updatedUser.id) {
        const merged = { ...current, ...updatedUser };
        localStorage.setItem('theunbound_auth_user', JSON.stringify(merged));
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('theunbound_auth_changed', { detail: merged }));
        }
      }
    }
  } catch (e) {
    console.error('Error syncing session permissions:', e);
  }
}

// ---------------------------------------------------------------------------
// AUTHORITATIVE B2B AGENT RESTRICTIONS & PERMISSION CONTRACTS
// ---------------------------------------------------------------------------

export const B2B_AGENT_ALLOWED_MODULES = [
  'booking_overview',
  'passengers_docs'
] as const;

export const B2B_AGENT_RESTRICTED_MODULES = [
  'service_items_and_supplier_allocation',
  'supplier_management',
  'supplier_directory',
  'supplier_search',
  'supplier_filters',
  'supplier_commercial_pricing',
  'buying_cost',
  'nett_cost',
  'markup_and_margin',
  'profit',
  'internal_pricing',
  'internal_notes_and_updates',
  'internal_dispatch_desk',
  'operational_horizon_and_ground_dispatch_desk',
  'supplier_confirmation',
  'supplier_invoice_management',
  'internal_voucher_management',
  'internal_audit',
  'internal_booking_editing',
  'internal_allocation_controls',
  'internal_payment_ledger',
  'internal_commercial_documents'
] as const;

export const SUBMISSION_LOCKED_FIELDS = [
  'customerName',
  'customerContact',
  'travelDates',
  'destination',
  'hub',
  'passengerCount',
  'passengerNames',
  'selectedServices',
  'hotelDetails',
  'transferDetails',
  'activityDetails',
  'tourDetails',
  'dailyTourDetails',
  'bookingNotes',
  'sellingPrice',
  'paymentTerms',
  'bookingStatus',
  'serviceDates',
  'serviceTimes',
  'supplierInformation',
  'internalOperationalFields',
  'commercialFields'
] as const;

/**
 * Evaluates whether a user is an external user (B2B Agent or Buyer)
 */
export function isExternalUser(user: User | null | undefined): boolean {
  if (!user) return true;
  const role = user.role;
  return role === 'B2B_AGENT' || role === 'AGENT' || role === 'BUYER' || role === 'VIEWER' || role === 'PUBLIC';
}

/**
 * Checks if a user is internal staff (Admin, Team Member, DMC Staff)
 */
export function isInternalStaff(user: User | null | undefined): boolean {
  if (!user) return false;
  if (isMasterAdmin(user)) return true;
  return user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' || user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF';
}

/**
 * Evaluates whether a user is authorized to assign or reassign Account Managers to B2B Agents.
 * Strictly restricted to active, approved Administrators / Super Admins or explicitly authorized Account Managers.
 * B2B Agents, Agency Owners, Buyers, and standard Team Members are strictly blocked.
 */
export function canUserAssignAccountManagers(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  if (user.isDeactivated === true || (user as any).status === 'DISABLED' || (user as any).status === 'DELETED') {
    return false;
  }
  if (isExternalUser(user) || user.role === 'AGENCY_OWNER') return false;
  if (isMasterAdmin(user) || user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
  // Internal staff explicitly granted Account Management / User Management access
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    return Boolean(
      user.permissions?.canManageUsers === true ||
      user.permissions?.cmsFinance?.accountManagement === true ||
      user.permissions?.cmsFinance?.userAccounts === true
    );
  }
  return false;
}

/**
 * Validates whether a user can access a specific section of Booking Operations Desk
 * External B2B Agents can ONLY access OVERVIEW and PASSENGERS
 */
export function canAccessBookingDeskSection(
  user: User | null | undefined, 
  section: string
): boolean {
  if (!user) return false;
  
  if (isExternalUser(user)) {
    return section === 'OVERVIEW' || section === 'PASSENGERS';
  }

  // Internal staff can access all tabs based on booking operations permission
  return true;
}

/**
 * Evaluates whether a booking can be edited after submission.
 * Enforces: canEdit(bookings, submitted_booking, b2b_agent) = false
 */
export function canEditSubmittedBooking(
  user: User | null | undefined, 
  booking: any
): boolean {
  if (!user) return false;
  if (isMasterAdmin(user) || user.role === 'ADMIN') return true;

  // If internal staff, check booking editing permission
  if (isInternalStaff(user)) {
    return hasBookingOperationsPermission(user, 'edit');
  }

  // B2B Agent & Buyer: Strictly locked once submitted or not in DRAFT
  if (isExternalUser(user)) {
    // If the booking is already created/submitted, it is immutable
    const status = booking?.status;
    if (!status || status === 'DRAFT') {
      return true; // only pre-submission draft
    }
    return false;
  }

  return false;
}

/**
 * Checks if passenger identity details can be changed after submission
 */
export function canEditPassengerDetails(
  user: User | null | undefined, 
  booking: any
): boolean {
  if (!user) return false;
  if (isMasterAdmin(user) || user.role === 'ADMIN') return true;
  if (isInternalStaff(user)) {
    return hasBookingOperationsPermission(user, 'edit');
  }
  // B2B Agent: No, unless separately approved
  return false;
}

/**
 * Checks if passenger compliance documents (Passport, PAN) can be uploaded or replaced
 */
export function canUploadPassengerDocuments(
  user: User | null | undefined, 
  booking: any
): boolean {
  if (!user) return false;
  // B2B Agent and internal staff are permitted to upload and replace passenger compliance docs
  return true;
}

/**
 * Checks field-level visibility for booking data
 */
export function canViewBookingField(
  user: User | null | undefined, 
  fieldName: string
): boolean {
  const sensitiveFields = [
    'supplierId',
    'supplierName',
    'supplierContact',
    'supplierPrice',
    'supplierTotalCost',
    'supplierConfirmationRef',
    'supplierConfirmationStatus',
    'supplierInvoice',
    'supplierAllocation',
    'allocatedItems',
    'confirmedItems',
    'unitNetPrice',
    'costPrice',
    'netCost',
    'totalNetCost',
    'grossProfit',
    'grossMarginPercent',
    'internalNettCost',
    'internalProfit',
    'markup',
    'margin',
    'internalNotes',
    'internalNotesList',
    'internalTasks',
    'internalAudit',
    'auditLog',
    'deskHandler',
    'groundDispatch',
    'dispatchDesk'
  ];

  if (sensitiveFields.includes(fieldName)) {
    return isInternalStaff(user);
  }

  return true;
}

/**
 * B2B Agent Sanitized Booking DTO
 * Strictly eliminates all supplier identities, supplier confirmation refs, buying prices,
 * internal markups, internal audit logs, internal dispatch desks, and internal notes.
 */
export interface B2BAgentBookingDTO {
  id: string;
  bookingReference: string;
  status: string;
  customerFacingStatus: string;
  createdAt: string;
  updatedAt?: string;
  travelStartDate?: string;
  travelEndDate?: string;
  destinationName?: string;
  hub?: string;
  currency: string;
  totalSellingPrice: number;
  paymentStatus: string;
  documentStatus: string;
  isSubmitted: boolean;
  isReadOnly: boolean;
  submissionLockMessage: string;
  customer: {
    leadTravelerName?: string;
    email?: string;
    phone?: string;
    agencyName?: string;
    agentRefNumber?: string;
    totalAdults?: number;
    totalChildren?: number;
    totalInfants?: number;
    specialRequests?: string;
    flightDetails?: string;
    pickupLocation?: string;
  };
  passengers: Array<{
    id: string;
    passengerNumber: number;
    isLeadPax?: boolean;
    leadPassenger?: boolean;
    firstName?: string;
    lastName?: string;
    fullName?: string;
    type?: string;
    paxType?: string;
    dateOfBirth?: string;
    gender?: string;
    nationality?: string;
    passportNumber?: string;
    passportExpiryDate?: string;
    passportExpiry?: string;
    passportFrontUrl?: string;
    passportFrontName?: string;
    passportBackUrl?: string;
    passportBackName?: string;
    panNumber?: string;
    panCardUrl?: string;
    panCardName?: string;
    verificationStatus?: string;
    documentVerificationStatus?: string;
    mealPreference?: string;
  }>;
  items: Array<{
    id: string;
    productId?: string;
    productName: string;
    category?: string;
    destinationName?: string;
    city?: string;
    travelDate?: string;
    serviceDate?: string;
    serviceTime?: string;
    totalPax: number;
    adults: number;
    children?: number;
    infants?: number;
    unitSellingPrice?: number;
    totalPrice: number;
    currency: string;
    status?: string;
    customerNotes?: string;
  }>;
  customerNotes?: string[];
  customerTimeline?: Array<{
    id: string;
    title: string;
    timestamp: string;
    type: string;
    description?: string;
  }>;
}

/**
 * Transforms an internal Booking object into a safe, hermetic B2BAgentBookingDTO
 */
export function toB2BAgentBookingDTO(booking: any): B2BAgentBookingDTO {
  const isSubmitted = booking.status !== 'DRAFT';
  
  // Format customer-facing service items with ZERO supplier/cost data
  const sanitizedItems = (booking.items || []).map((it: any) => ({
    id: it.id,
    productId: it.productId,
    productName: it.productName || 'Ground Service Item',
    category: it.category || 'SERVICE',
    destinationName: it.destinationName || booking.destinationName || '',
    city: it.city || '',
    travelDate: it.travelDate || it.serviceDate || booking.travelStartDate || '',
    serviceDate: it.serviceDate || it.travelDate || booking.travelStartDate || '',
    serviceTime: it.serviceTime || '',
    totalPax: it.totalPax || it.adults || 1,
    adults: it.adults || 1,
    children: it.children || 0,
    infants: it.infants || 0,
    unitSellingPrice: it.unitSellingPrice || (it.totalPrice && it.totalPax ? Math.round(it.totalPrice / it.totalPax) : it.totalPrice),
    totalPrice: it.totalPrice || 0,
    currency: it.currency || booking.currency || 'USD',
    status: it.status || 'CONFIRMED',
    customerNotes: it.customerNotes || ''
  }));

  // Format passengers with document verification status
  const sanitizedPassengers = (booking.passengers || []).map((p: any, idx: number) => ({
    id: p.id || `pax-${idx + 1}`,
    passengerNumber: p.passengerNumber || (idx + 1),
    isLeadPax: Boolean(p.isLeadPax || p.leadPassenger || idx === 0),
    leadPassenger: Boolean(p.isLeadPax || p.leadPassenger || idx === 0),
    firstName: p.firstName || '',
    lastName: p.lastName || '',
    fullName: p.fullName || `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Passenger',
    type: p.type || p.paxType || 'ADULT',
    paxType: p.paxType || p.type || 'ADULT',
    dateOfBirth: p.dateOfBirth || '',
    gender: p.gender || '',
    nationality: p.nationality || '',
    passportNumber: p.passportNumber || '',
    passportExpiryDate: p.passportExpiryDate || p.passportExpiry || '',
    passportExpiry: p.passportExpiry || p.passportExpiryDate || '',
    passportFrontUrl: p.passportFrontUrl || '',
    passportFrontName: p.passportFrontName || '',
    passportBackUrl: p.passportBackUrl || '',
    passportBackName: p.passportBackName || '',
    panNumber: p.panNumber || '',
    panCardUrl: p.panCardUrl || '',
    panCardName: p.panCardName || '',
    verificationStatus: p.verificationStatus || (p.passportFrontUrl ? 'VERIFIED' : 'PENDING'),
    documentVerificationStatus: p.documentVerificationStatus || (p.passportFrontUrl ? 'VERIFIED' : 'PENDING'),
    mealPreference: p.mealPreference || ''
  }));

  // Customer facing notes only
  const customerNotes = Array.isArray(booking.customerNotes) 
    ? booking.customerNotes 
    : booking.customerNotes ? [booking.customerNotes] : [];

  // Filter timeline entries to only customer-facing ones (never expose internal override, archive, or delete events)
  const customerTimeline = (booking.auditLog || booking.timeline || [])
    .filter((e: any) => {
      if (e.internalOnly || e.isInternal) return false;
      if (e.type === 'SUPPLIER_ACTION' || e.type === 'INTERNAL_NOTE') return false;
      const titleLower = String(e.title || '').toLowerCase();
      const descLower = String(e.description || '').toLowerCase();
      if (
        titleLower.includes('override') ||
        titleLower.includes('status mode') ||
        titleLower.includes('archived') ||
        titleLower.includes('soft-deleted') ||
        titleLower.includes('deleted booking') ||
        descLower.includes('manual status override') ||
        descLower.includes('automatic status updates')
      ) {
        return false;
      }
      return true;
    })
    .map((e: any) => ({
      id: e.id || `tl-${Math.random()}`,
      title: e.title || e.action || 'Booking Update',
      timestamp: e.timestamp || e.createdAt || new Date().toISOString(),
      type: e.type || 'STATUS_CHANGE',
      description: e.description || e.message || ''
    }));

  return {
    id: booking.id,
    bookingReference: booking.bookingReference,
    status: booking.status,
    customerFacingStatus: booking.status,
    createdAt: booking.createdAt,
    updatedAt: booking.updatedAt,
    travelStartDate: booking.travelStartDate,
    travelEndDate: booking.travelEndDate,
    destinationName: booking.destinationName || (booking.items?.[0]?.destinationName) || '',
    hub: booking.hub || (booking.items?.[0]?.city) || '',
    currency: booking.currency || 'USD',
    totalSellingPrice: booking.totalAmount || booking.finalSellingPrice || booking.sellingPrice || 0,
    paymentStatus: booking.paymentStatus || 'UNPAID',
    documentStatus: booking.documentStatus || 'DOCUMENTS_PENDING',
    isSubmitted,
    isReadOnly: isSubmitted,
    submissionLockMessage: 'This booking has been submitted and is now read-only. Please contact the internal team if a correction is required.',
    customer: {
      leadTravelerName: booking.customer?.leadTravelerName || booking.leadPassengerName || 'Guest',
      email: booking.customer?.email || booking.leadPassengerEmail || '',
      phone: booking.customer?.phone || booking.leadPassengerPhone || '',
      agencyName: booking.customer?.agencyName || booking.agencyName || '',
      agentRefNumber: booking.customer?.agentRefNumber || booking.agentRefNumber || '',
      totalAdults: booking.customer?.totalAdults || (booking.passengers?.filter((p: any) => p.type !== 'CHILD' && p.type !== 'INFANT').length) || 1,
      totalChildren: booking.customer?.totalChildren || (booking.passengers?.filter((p: any) => p.type === 'CHILD').length) || 0,
      totalInfants: booking.customer?.totalInfants || (booking.passengers?.filter((p: any) => p.type === 'INFANT').length) || 0,
      specialRequests: booking.customer?.specialRequests || '',
      flightDetails: booking.customer?.flightDetails || '',
      pickupLocation: booking.customer?.pickupLocation || ''
    },
    passengers: sanitizedPassengers,
    items: sanitizedItems,
    customerNotes,
    customerTimeline
  };
}

/**
 * Sanitizes a booking based on the requesting user's role
 */
export function sanitizeBookingForUser(
  booking: any, 
  user: User | null | undefined
): any {
  if (!booking) return null;
  if (isExternalUser(user)) {
    return toB2BAgentBookingDTO(booking);
  }
  return booking;
}

/**
 * Evaluates whether a CMS user is authorised to inspect and manage B2B Agent carts.
 * - Super Admin / Master Admin: Always allowed (when approved / master email).
 * - Admin: Allowed unless CMS access, account management, or cart management is explicitly revoked.
 * - Team Member / DMC Staff: Allowed ONLY when explicitly granted `canManageAgentCarts: true` and CMS access is enabled.
 * - B2B Agents, Agency Owners, Buyers, Viewers: Strictly denied.
 */
export function canUserManageAgentCarts(user: User | null | undefined): boolean {
  if (!user) return false;
  if (isMasterAdmin(user)) return true;

  const role = String(user.role || '').toUpperCase();
  const userType = String(user.userType || '').toUpperCase();
  if (
    role === 'BUYER' ||
    userType === 'BUYER' ||
    role === 'B2B_AGENT' ||
    role === 'AGENT' ||
    role === 'AGENCY_OWNER' ||
    role === 'VIEWER' ||
    role === 'PUBLIC'
  ) {
    return false;
  }

  const status = String(user.approvalStatus || 'APPROVED').toUpperCase();
  if (status !== 'APPROVED') return false;

  if (role === 'SUPER_ADMIN') return true;

  const perms = user.permissions;
  if (perms && perms.canAccessCMS === false) return false;

  if (role === 'ADMIN') {
    if (perms?.canManageAgentCarts === false) return false;
    if (perms?.cmsFinance?.enabled === false && perms?.canManageAgentCarts !== true) return false;
    if (perms?.cmsFinance?.accountManagement === false && perms?.canManageAgentCarts !== true) return false;
    return true;
  }

  if (role === 'TEAM_MEMBER' || role === 'DMC_STAFF') {
    return perms?.canManageAgentCarts === true;
  }

  return false;
}

// =========================================================================
// LEAD MANAGEMENT RBAC, ACCOUNT MANAGER SCOPING & SAVED VIEWS PERMISSIONS
// =========================================================================

export interface LeadAccessEvaluationContext {
  assignedAgentIds?: Set<string>;
  assignedAgentIdsForTeamMember?: Set<string>;
}

/**
 * Determines whether an internal Team Member is scoped strictly to their assigned leads
 * and leads belonging to their user-level assigned B2B Agents (Account Manager relationships).
 * Super Admins and Admins retain full Lead Management scope.
 */
export function isTeamMemberScopedToAssignedLeads(user: User | null | undefined): boolean {
  if (!user) return true;
  if (isMasterAdmin(user) || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
    return false;
  }
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    const perms = user.permissions as Record<string, any> | undefined;
    if (perms?.leadManagementScope === 'ALL' || perms?.canViewAllLeads === true) {
      return false;
    }
    return true;
  }
  return true;
}

/**
 * Authoritative lead visibility check respecting Super Admin, Admin, Team Member,
 * and user-level Account Manager relationships (never agency-level fallback).
 */
export function canUserAccessLeadRecord(
  user: User | null | undefined,
  lead: {
    id?: string;
    assignedTeamMemberId?: string;
    assignedTeamMemberEmailSnapshot?: string;
    assignedStaffId?: string;
    assignedStaffEmail?: string;
    accountManagerId?: string;
    salesOwnerId?: string;
    operationsOwnerId?: string;
    responsibleAgentId?: string;
    assignedAgentId?: string;
    submittingAgentId?: string;
    b2bAgentId?: string;
    userId?: string;
    email?: string;
    createdByUserId?: string;
  } | null | undefined,
  context?: LeadAccessEvaluationContext
): boolean {
  if (!user || !lead) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;

  if (isMasterAdmin(user) || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
    if (user.role === 'ADMIN' && user.permissions?.cmsOperations?.leadManagement === false) {
      return false;
    }
    return true;
  }

  const normalizedEmail = String(user.email || '').trim().toLowerCase();
  const userIds = new Set(
    [user.id, (user as any).uid]
      .map(v => String(v || '').trim())
      .filter(Boolean)
  );

  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (user.permissions?.cmsOperations?.enabled === false) return false;
    if (user.permissions?.cmsOperations?.leadManagement === false) return false;
    if (!isTeamMemberScopedToAssignedLeads(user)) {
      return true;
    }

    const leadInternalIds = [
      lead.assignedTeamMemberId,
      lead.assignedStaffId,
      lead.accountManagerId,
      lead.salesOwnerId,
      lead.operationsOwnerId,
      lead.createdByUserId
    ]
      .map(v => String(v || '').trim())
      .filter(Boolean);

    if (leadInternalIds.some(id => userIds.has(id))) {
      return true;
    }

    const leadInternalEmails = [
      lead.assignedTeamMemberEmailSnapshot,
      lead.assignedStaffEmail
    ]
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean);

    if (normalizedEmail && leadInternalEmails.includes(normalizedEmail)) {
      return true;
    }

    const agentUidCandidates = [
      lead.responsibleAgentId,
      lead.assignedAgentId,
      lead.submittingAgentId,
      lead.b2bAgentId,
      lead.userId
    ]
      .map(v => String(v || '').trim())
      .filter(Boolean);

    const managedAgentSet = context?.assignedAgentIds || context?.assignedAgentIdsForTeamMember;
    if (
      managedAgentSet &&
      agentUidCandidates.some(agentId => managedAgentSet.has(agentId))
    ) {
      return true;
    }

    return false;
  }

  if (user.role === 'B2B_AGENT' || (user.role as string) === 'AGENT' || (user.role as string) === 'AGENCY_OWNER') {
    const agentLinks = [
      lead.responsibleAgentId,
      lead.assignedAgentId,
      lead.submittingAgentId,
      lead.b2bAgentId,
      lead.userId
    ]
      .map(v => String(v || '').trim())
      .filter(Boolean);
    return agentLinks.some(id => userIds.has(id));
  }

  return (
    Boolean(lead.userId && userIds.has(String(lead.userId).trim())) ||
    Boolean(normalizedEmail && String(lead.email || '').trim().toLowerCase() === normalizedEmail)
  );
}

/**
 * Checks whether the current user can transition a lead's status / Kanban stage.
 */
export function canUserTransitionLeadStatus(
  user: User | null | undefined,
  lead?: Parameters<typeof canUserAccessLeadRecord>[1],
  targetStatusOrStage?: string,
  context?: LeadAccessEvaluationContext
): { allowed: boolean; reason?: string } {
  if (!user) return { allowed: false, reason: 'Authentication required.' };
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') {
    return { allowed: false, reason: 'Account is not approved.' };
  }
  if (isExternalUser(user)) {
    return { allowed: false, reason: 'External accounts cannot transition CRM pipeline stages.' };
  }
  if (isMasterAdmin(user) || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
    return { allowed: true };
  }
  if (user.role === 'TEAM_MEMBER' || user.role === 'DMC_STAFF') {
    if (user.permissions?.cmsOperations?.enabled === false || user.permissions?.cmsOperations?.leadManagement === false) {
      return { allowed: false, reason: 'Lead Management access is disabled for your role.' };
    }
    if (lead && !canUserAccessLeadRecord(user, lead, context)) {
      return { allowed: false, reason: 'You can only update leads assigned to you or your managed B2B agents.' };
    }
    const targetUpper = String(targetStatusOrStage || '').trim().toUpperCase();
    if (targetUpper === 'ARCHIVED' && (user.permissions as any)?.canArchiveLeads !== true) {
      return { allowed: false, reason: 'Only Admins can archive leads.' };
    }
    return { allowed: true };
  }
  return { allowed: false, reason: 'Insufficient permissions to transition lead status.' };
}

/**
 * Checks whether the user can create, edit, or delete Admin-managed shared saved views.
 */
export function canUserManageSharedLeadViews(user: User | null | undefined): boolean {
  if (!user) return false;
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') return false;
  return isMasterAdmin(user) || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN';
}

/**
 * Checks whether the user can create a quotation from Lead Management.
 */
export function canUserCreateQuoteFromLead(user: User | null | undefined): { allowed: boolean; reason?: string } {
  if (!user) return { allowed: false, reason: 'Please sign in to create a quotation.' };
  if ((user.approvalStatus || 'APPROVED') !== 'APPROVED') {
    return { allowed: false, reason: 'Your account must be approved before creating quotations.' };
  }
  if (isMasterAdmin(user) || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
    return { allowed: true };
  }
  const qbAccess = canUserAccessQuoteBuilder(user, 'B2B');
  if (!qbAccess.allowed) {
    return { allowed: false, reason: qbAccess.reason || 'Your account is not authorised to access the B2B Quote Builder.' };
  }
  return { allowed: true };
}

