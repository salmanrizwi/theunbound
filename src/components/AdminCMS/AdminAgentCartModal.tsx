import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CurrencyCode,
  Product,
  QuoteItem,
  User,
  UserCartItemDocument
} from '../../types';
import { AppDatabase } from '../../services/db';
import { auth } from '../../services/firebase';
import {
  cartDocumentToVerifiedQuoteItem,
  extractReadableCartErrorMessage,
  isAuthorisedCartAdmin,
  resolveTargetAgentUid,
  userCartService
} from '../../services/userCartService';
import { calculateProductPriceForAgent, formatCurrency } from '../../services/pricingEngine';
import { sanitizeProductForAgent } from '../../utils/customerQuoteSanitizer';
import { createQuoteItemContentSnapshot } from '../../utils/b2bQuotationHelpers';
import { isRailProduct, isRailQuoteItem } from '../../services/rail/JapanRailJourneyDataService';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  Car,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Layers,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingCart,
  Sliders,
  Train,
  Trash2,
  UserCheck,
  Users,
  X
} from 'lucide-react';

interface AdminAgentCartModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User | null;
  allUsers: User[];
  initialTargetAgent?: User | null;
  canMoveToQuotation?: boolean;
  onTargetAgentChange?: (agent: User | null, itemCount: number) => void;
  onTargetCartCountChange?: (targetUid: string, count: number) => void;
  onMoveItemsToQuotation?: (agent: User, items: QuoteItem[]) => void;
}

export const AdminAgentCartModal: React.FC<AdminAgentCartModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  allUsers,
  initialTargetAgent = null,
  canMoveToQuotation = false,
  onTargetAgentChange,
  onTargetCartCountChange,
  onMoveItemsToQuotation
}) => {
  const db = AppDatabase.getInstance();
  const isAuthorizedAdmin = isAuthorisedCartAdmin(currentUser);

  // Eligible approved B2B Agents with resolvable Firebase Auth UID (Buyers strictly excluded)
  const eligibleAgents = useMemo(() => {
    return (allUsers || [])
      .filter((u) => {
        const role = String(u.role || '').toUpperCase();
        const userType = String((u as any).userType || '').toUpperCase();
        if (role === 'BUYER' || userType === 'BUYER') return false;
        const isB2B = role === 'B2B_AGENT' || role === 'AGENT' || role === 'AGENCY_OWNER';
        const isApproved = (u.approvalStatus || 'APPROVED') === 'APPROVED';
        return isB2B && isApproved && Boolean(resolveTargetAgentUid(u));
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [allUsers]);

  const [agentSearchQuery, setAgentSearchQuery] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    initialTargetAgent ? initialTargetAgent.id : ''
  );

  // Filtered agents matching search
  const filteredAgents = useMemo(() => {
    const q = agentSearchQuery.trim().toLowerCase();
    if (!q) return eligibleAgents;
    return eligibleAgents.filter((a) => {
      const uid = resolveTargetAgentUid(a) || '';
      return (
        (a.name || '').toLowerCase().includes(q) ||
        (a.email || '').toLowerCase().includes(q) ||
        (a.agencyName || '').toLowerCase().includes(q) ||
        (a.companyName || '').toLowerCase().includes(q) ||
        uid.toLowerCase().includes(q)
      );
    });
  }, [eligibleAgents, agentSearchQuery]);

  // Add Product sub-panel state
  const [isAddPanelOpen, setIsAddPanelOpen] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [travelDate, setTravelDate] = useState(() => {
    const d = new Date(Date.now() + 14 * 86400_000);
    return d.toISOString().split('T')[0];
  });
  const [adults, setAdults] = useState(2);
  const [childrenCount, setChildrenCount] = useState(0);
  const [adminNote, setAdminNote] = useState('');
  const [currency] = useState<CurrencyCode>('USD');

  // Target agent cart state (strictly isolated per UID)
  const [targetCartItems, setTargetCartItems] = useState<UserCartItemDocument[]>([]);
  const [isLoadingCart, setIsLoadingCart] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
  const [selectedForQuoteIds, setSelectedForQuoteIds] = useState<Set<string>>(new Set());
  const [removeAfterMoveToQuote, setRemoveAfterMoveToQuote] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Inspection & Edit Modals (strictly isolated from Admin's own QuotationContext)
  const [viewingDetailDoc, setViewingDetailDoc] = useState<UserCartItemDocument | null>(null);
  const [editingDoc, setEditingDoc] = useState<UserCartItemDocument | null>(null);
  const [editTravelDate, setEditTravelDate] = useState('');
  const [editServiceTime, setEditServiceTime] = useState('');
  const [editAdults, setEditAdults] = useState(2);
  const [editChildren, setEditChildren] = useState(0);
  const [editInfants, setEditInfants] = useState(0);
  const [editNights, setEditNights] = useState(1);
  const [editRoomsCount, setEditRoomsCount] = useState(1);
  const [editTicketTierId, setEditTicketTierId] = useState('');
  const [editVehicleId, setEditVehicleId] = useState('');
  const [editSelectedAddons, setEditSelectedAddons] = useState<string[]>([]);
  const [editNotes, setEditNotes] = useState('');
  const [editAdminNote, setEditAdminNote] = useState('');

  const loadNonceRef = useRef(0);

  // Sync initialTargetAgent only when explicitly provided upon opening
  useEffect(() => {
    if (isOpen) {
      if (initialTargetAgent) {
        setSelectedAgentId(initialTargetAgent.id);
      }
      setFeedback(null);
      setIsClearConfirmOpen(false);
      setViewingDetailDoc(null);
      setEditingDoc(null);
    }
  }, [isOpen, initialTargetAgent]);

  // Body scroll lock & Escape handler while drawer is open
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (viewingDetailDoc) {
          setViewingDetailDoc(null);
          return;
        }
        if (editingDoc && !isMutating) {
          setEditingDoc(null);
          return;
        }
        if (isClearConfirmOpen && !isMutating) {
          setIsClearConfirmOpen(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, viewingDetailDoc, editingDoc, isClearConfirmOpen, isMutating, onClose]);

  const selectedAgent = useMemo(
    () => eligibleAgents.find((u) => u.id === selectedAgentId) || null,
    [eligibleAgents, selectedAgentId]
  );

  const selectedAgentUid = useMemo(
    () => resolveTargetAgentUid(selectedAgent),
    [selectedAgent]
  );

  // Active catalog products (filtered by search for Add Item workflow)
  const activeProducts = useMemo(() => {
    const all = db.getProducts().filter((p) => {
      const status = String(p.status || 'ACTIVE').toUpperCase();
      return status === 'ACTIVE' || status === 'PUBLISHED';
    });
    const q = productSearch.trim().toLowerCase();
    if (!q) return all.slice(0, 80);
    return all
      .filter(
        (p) =>
          (p.name || '').toLowerCase().includes(q) ||
          (p.city || '').toLowerCase().includes(q) ||
          (p.destinationName || '').toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [db, productSearch]);

  const selectedProduct = useMemo(
    () => activeProducts.find((p) => p.id === selectedProductId) || null,
    [activeProducts, selectedProductId]
  );

  const loadSelectedAgentCart = async (
    targetAgent: User | null,
    targetUid: string | null
  ) => {
    const nonce = ++loadNonceRef.current;

    // Immediately clear previous agent's state before loading so carts never mix
    setTargetCartItems([]);
    setSelectedForQuoteIds(new Set());
    setViewingDetailDoc(null);
    setEditingDoc(null);
    setIsClearConfirmOpen(false);

    if (!isAuthorizedAdmin || !currentUser || !targetAgent || !targetUid) {
      setIsLoadingCart(false);
      onTargetAgentChange?.(null, 0);
      return;
    }

    setIsLoadingCart(true);
    try {
      const docs = await userCartService.listCartForUser({
        actor: currentUser,
        actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
        targetUid
      });
      if (loadNonceRef.current !== nonce) return;
      // Defense-in-depth strict UID verification
      const verified = docs.filter(
        (d) => d && d.ownerUid === targetUid && d.status === 'ACTIVE'
      );
      setTargetCartItems(verified);
      setSelectedForQuoteIds(
        new Set(verified.filter((d) => Boolean(d.itemPayload?.product)).map((d) => d.cartItemId))
      );
      onTargetAgentChange?.(targetAgent, verified.length);
      onTargetCartCountChange?.(targetUid, verified.length);
    } catch (err: any) {
      if (loadNonceRef.current !== nonce) return;
      setTargetCartItems([]);
      setSelectedForQuoteIds(new Set());
      onTargetAgentChange?.(targetAgent, 0);
      onTargetCartCountChange?.(targetUid, 0);
      setFeedback({
        type: 'error',
        message: extractReadableCartErrorMessage(err, 'Unable to load agent cart from Firebase.')
      });
    } finally {
      if (loadNonceRef.current === nonce) {
        setIsLoadingCart(false);
      }
    }
  };

  // Load ONLY the selected target agent's isolated cart (`users/{targetUid}/cart`)
  useEffect(() => {
    if (!isOpen) return;
    if (!isAuthorizedAdmin || !currentUser || !selectedAgent || !selectedAgentUid) {
      loadNonceRef.current += 1;
      setTargetCartItems([]);
      setSelectedForQuoteIds(new Set());
      setIsLoadingCart(false);
      return;
    }
    void loadSelectedAgentCart(selectedAgent, selectedAgentUid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isAuthorizedAdmin, currentUser?.id, selectedAgentUid]);

  // Compute cart total for display
  const cartSummary = useMemo(() => {
    let totalAmount = 0;
    let displayCurrency: CurrencyCode = 'USD';
    for (const docItem of targetCartItems) {
      const snap = docItem.itemPayload?.currency_snapshot as CurrencyCode | undefined;
      if (snap) displayCurrency = snap;
      totalAmount += Number(docItem.itemPayload?.calculation?.finalTotalSellingPrice || 0);
    }
    return { totalAmount, displayCurrency };
  }, [targetCartItems]);

  const eligibleQuoteDocs = useMemo(() => {
    if (!selectedAgentUid) return [];
    return targetCartItems.filter(
      (docItem) =>
        docItem.ownerUid === selectedAgentUid &&
        docItem.status === 'ACTIVE' &&
        Boolean(cartDocumentToVerifiedQuoteItem(docItem, selectedAgentUid))
    );
  }, [targetCartItems, selectedAgentUid]);

  const selectedEligibleDocs = useMemo(
    () => eligibleQuoteDocs.filter((d) => selectedForQuoteIds.has(d.cartItemId)),
    [eligibleQuoteDocs, selectedForQuoteIds]
  );

  if (!isOpen) return null;

  const handleSelectAgent = (nextAgentId: string) => {
    // Immediate state purge on agent switch
    loadNonceRef.current += 1;
    setTargetCartItems([]);
    setSelectedForQuoteIds(new Set());
    setViewingDetailDoc(null);
    setEditingDoc(null);
    setIsClearConfirmOpen(false);
    setFeedback(null);
    setSelectedAgentId(nextAgentId);
    if (!nextAgentId) {
      onTargetAgentChange?.(null, 0);
    }
  };

  const handleAddItemToTargetAgentCart = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!isAuthorizedAdmin || !currentUser) {
      setFeedback({ type: 'error', message: 'Only authorised CMS operators may add items to an agent cart.' });
      return;
    }
    if (!selectedAgent || !selectedAgentUid) {
      setFeedback({ type: 'error', message: 'Please explicitly select a target B2B Agent first.' });
      return;
    }
    if (!selectedProduct) {
      setFeedback({ type: 'error', message: 'Please select an active product to add to the agent cart.' });
      return;
    }

    setIsMutating(true);
    try {
      const sanitizedProduct = sanitizeProductForAgent(selectedProduct);
      const itemId = `admin-cart-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const calculation = calculateProductPriceForAgent(selectedProduct, {
        productId: selectedProduct.id,
        productName: selectedProduct.name,
        itemId,
        pricingTier: 'B2B',
        adults: Math.max(1, adults),
        children: Math.max(0, childrenCount),
        infants: 0,
        travelDate,
        targetCurrency: currency,
        selectedAddonIds: []
      });

      const quoteItem: QuoteItem = {
        id: itemId,
        product: sanitizedProduct,
        productId: selectedProduct.id,
        pax: { adults: Math.max(1, adults), children: Math.max(0, childrenCount), infants: 0 },
        travelDate,
        notes: adminNote.trim() || undefined,
        selectedAddonIds: [],
        calculation,
        source: 'USER',
        aiSuggested: false,
        category: selectedProduct.category,
        categoryLabel: selectedProduct.category,
        currency_snapshot: currency
      };
      quoteItem.contentSnapshot = createQuoteItemContentSnapshot(sanitizedProduct, quoteItem);

      const created = await userCartService.adminAddItemToAgentCart({
        actor: currentUser,
        actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
        targetAgent: selectedAgent,
        quoteItem,
        adminNote: adminNote.trim() || undefined
      });

      setTargetCartItems((prev) => {
        const next = [...prev, created];
        onTargetAgentChange?.(selectedAgent, next.length);
        onTargetCartCountChange?.(selectedAgentUid, next.length);
        return next;
      });
      setSelectedForQuoteIds((prev) => new Set(prev).add(created.cartItemId));
      setAdminNote('');
      setSelectedProductId('');
      setIsAddPanelOpen(false);
      setFeedback({
        type: 'success',
        message: `Added "${created.productName}" exclusively to ${selectedAgent.name}'s cart (UID: ${selectedAgentUid}). Audit log recorded.`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: extractReadableCartErrorMessage(err, 'Failed to add item to target agent cart.')
      });
    } finally {
      setIsMutating(false);
    }
  };

  const openEditConfiguration = (docItem: UserCartItemDocument) => {
    const qItem = docItem.itemPayload;
    const prod: any = qItem?.product || {};
    setEditingDoc(docItem);
    setEditTravelDate(docItem.selectedServiceDate || qItem?.travelDate || '');
    setEditServiceTime(qItem?.serviceTime || docItem.selectedOptions?.serviceTime || '');
    setEditAdults(Math.max(1, Number(docItem.passengerConfig?.adults ?? qItem?.pax?.adults ?? 2)));
    setEditChildren(Math.max(0, Number(docItem.passengerConfig?.children ?? qItem?.pax?.children ?? 0)));
    setEditInfants(Math.max(0, Number(docItem.passengerConfig?.infants ?? qItem?.pax?.infants ?? 0)));
    setEditNights(Math.max(1, Number(qItem?.nights ?? docItem.selectedOptions?.nights ?? 1)));
    setEditRoomsCount(Math.max(1, Number(qItem?.roomsCount ?? docItem.selectedOptions?.roomsCount ?? 1)));
    setEditTicketTierId(
      String(qItem?.ticketTierId || docItem.selectedOptions?.ticketTierId || '')
    );
    setEditVehicleId(
      String(qItem?.vehicleId || (qItem?.selected_options as any)?.vehicleId || '')
    );
    setEditSelectedAddons(
      Array.isArray(qItem?.selectedAddonIds)
        ? [...qItem.selectedAddonIds]
        : Array.isArray(docItem.selectedOptions?.selectedAddonIds)
        ? [...docItem.selectedOptions.selectedAddonIds]
        : []
    );
    setEditNotes(docItem.notes || qItem?.notes || '');
    setEditAdminNote(docItem.adminNote || '');
    void prod;
  };

  const handleSaveEditedConfiguration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDoc || !selectedAgent || !selectedAgentUid || !currentUser || !isAuthorizedAdmin) return;

    setIsMutating(true);
    setFeedback(null);
    try {
      const baseItem = editingDoc.itemPayload;
      const baseProduct = baseItem.product;
      const catalogProduct =
        db.getProducts().find((p) => p.id === (baseProduct?.id || editingDoc.productId)) ||
        baseProduct;
      const sanitizedProd = sanitizeProductForAgent(catalogProduct);
      const itemCurrency = (baseItem.currency_snapshot as CurrencyCode) || 'USD';
      const isRail = isRailQuoteItem(baseItem) || isRailProduct(catalogProduct);
      const isHotel =
        String(editingDoc.productCategory || '').toUpperCase().includes('HOTEL') ||
        String(editingDoc.productCategory || '').toUpperCase() === 'ACCOMMODATION' ||
        Boolean((baseItem as any).hotelId);

      // Resolve selected tier & vehicle metadata if present
      const tiers: any[] = Array.isArray((catalogProduct as any).ticketTiers)
        ? (catalogProduct as any).ticketTiers
        : [];
      const chosenTier = tiers.find((t) => t.id === editTicketTierId);

      const vehicles: any[] = Array.isArray((catalogProduct as any).vehicles)
        ? (catalogProduct as any).vehicles
        : [];
      const chosenVehicle = vehicles.find((v) => v.id === editVehicleId);

      let nextCalculation = baseItem.calculation;
      if (!isRail && !isHotel && catalogProduct) {
        try {
          nextCalculation = calculateProductPriceForAgent(catalogProduct, {
            productId: catalogProduct.id,
            productName: catalogProduct.name,
            itemId: editingDoc.cartItemId,
            pricingTier: 'B2B',
            adults: Math.max(1, editAdults),
            children: Math.max(0, editChildren),
            infants: Math.max(0, editInfants),
            travelDate: editTravelDate,
            targetCurrency: itemCurrency,
            selectedAddonIds: editSelectedAddons,
            ticketTierId: chosenTier?.id || editTicketTierId || undefined,
            vehicleId: chosenVehicle?.id || editVehicleId || undefined
          });
        } catch {
          // Retain existing calculation if custom rate engine structure lacks fields
        }
      } else if (isHotel && baseItem.calculation) {
        const prevNights = Math.max(1, Number(baseItem.nights || 1));
        const prevRooms = Math.max(1, Number(baseItem.roomsCount || 1));
        const prevTotal = Number(baseItem.calculation.finalTotalSellingPrice || 0);
        const unitPerRoomNight = prevTotal / (prevNights * prevRooms);
        if (Number.isFinite(unitPerRoomNight) && unitPerRoomNight > 0) {
          const newTotal = Math.round(unitPerRoomNight * editNights * editRoomsCount * 100) / 100;
          nextCalculation = {
            ...baseItem.calculation,
            finalTotalSellingPrice: newTotal
          };
        }
      }

      const updatedQuoteItem: QuoteItem = {
        ...baseItem,
        id: editingDoc.cartItemId,
        product: sanitizedProd,
        travelDate: editTravelDate,
        serviceTime: editServiceTime.trim() || undefined,
        pax: {
          adults: Math.max(1, editAdults),
          children: Math.max(0, editChildren),
          infants: Math.max(0, editInfants)
        },
        ...(isHotel
          ? {
              nights: Math.max(1, editNights),
              roomsCount: Math.max(1, editRoomsCount),
              checkInDate: editTravelDate || baseItem.checkInDate
            }
          : {}),
        selectedAddonIds: editSelectedAddons,
        ...(chosenTier
          ? {
              ticketTierId: chosenTier.id,
              ticketTierName: chosenTier.name || chosenTier.tierName,
              ticketTierDescription: chosenTier.description
            }
          : {}),
        ...(chosenVehicle
          ? {
              vehicleId: chosenVehicle.id,
              vehicleNameSnapshot: chosenVehicle.name || chosenVehicle.vehicleName,
              vehicleTypeSnapshot: chosenVehicle.type || chosenVehicle.category,
              vehicleCapacitySnapshot: chosenVehicle.capacity || chosenVehicle.maxPassengers
            }
          : {}),
        notes: editNotes.trim(),
        selected_options: {
          ...(baseItem.selected_options || {}),
          ...(editServiceTime.trim() ? { serviceTime: editServiceTime.trim() } : {}),
          ...(chosenTier
            ? {
                ticketTierId: chosenTier.id,
                ticketTierName: chosenTier.name || chosenTier.tierName
              }
            : {}),
          ...(chosenVehicle
            ? {
                vehicleId: chosenVehicle.id,
                vehicleName: chosenVehicle.name || chosenVehicle.vehicleName
              }
            : {})
        },
        calculation: nextCalculation
      };

      const savedDoc = await userCartService.adminUpdateAgentCartItem({
        actor: currentUser,
        actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
        targetAgent: selectedAgent,
        cartItemId: editingDoc.cartItemId,
        quoteItem: updatedQuoteItem,
        adminNote: editAdminNote.trim()
      });

      setTargetCartItems((prev) =>
        prev.map((d) => (d.cartItemId === savedDoc.cartItemId ? savedDoc : d))
      );
      setEditingDoc(null);
      setFeedback({
        type: 'success',
        message: `Updated "${savedDoc.productName}" in ${selectedAgent.name}'s cart and recorded audit trail.`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: extractReadableCartErrorMessage(err, 'Failed to update cart item configuration.')
      });
    } finally {
      setIsMutating(false);
    }
  };

  const handleRemoveFromTargetAgentCart = async (cartItemId: string) => {
    if (!isAuthorizedAdmin || !currentUser || !selectedAgent || !selectedAgentUid || isMutating) return;
    setIsMutating(true);
    setFeedback(null);
    try {
      await userCartService.removeCartItem({
        actor: currentUser,
        actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
        targetUid: selectedAgentUid,
        cartItemId
      });
      setTargetCartItems((prev) => {
        const next = prev.filter((item) => item.cartItemId !== cartItemId);
        onTargetAgentChange?.(selectedAgent, next.length);
        onTargetCartCountChange?.(selectedAgentUid, next.length);
        return next;
      });
      setSelectedForQuoteIds((prev) => {
        const next = new Set(prev);
        next.delete(cartItemId);
        return next;
      });
      if (viewingDetailDoc?.cartItemId === cartItemId) setViewingDetailDoc(null);
      if (editingDoc?.cartItemId === cartItemId) setEditingDoc(null);
      setFeedback({
        type: 'success',
        message: `Removed item from ${selectedAgent.name}'s isolated cart. Audit trail recorded.`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: extractReadableCartErrorMessage(err, 'Failed to remove item from Firebase cart.')
      });
    } finally {
      setIsMutating(false);
    }
  };

  const handleConfirmClearAgentCart = async () => {
    if (!isAuthorizedAdmin || !currentUser || !selectedAgent || !selectedAgentUid || isMutating) return;
    setIsMutating(true);
    setFeedback(null);
    try {
      const { clearedCount } = await userCartService.adminClearAgentCart({
        actor: currentUser,
        actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
        targetAgent: selectedAgent,
        reason: 'Cleared from Admin CMS Cart Management Drawer'
      });
      setTargetCartItems([]);
      setSelectedForQuoteIds(new Set());
      setIsClearConfirmOpen(false);
      onTargetAgentChange?.(selectedAgent, 0);
      onTargetCartCountChange?.(selectedAgentUid, 0);
      setFeedback({
        type: 'success',
        message: `Cleared ${clearedCount} item(s) from ${selectedAgent.name}'s Firebase cart. Audit trail recorded.`
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: extractReadableCartErrorMessage(err, 'Failed to clear selected agent cart in Firebase.')
      });
    } finally {
      setIsMutating(false);
    }
  };

  const handleToggleSelectForQuote = (cartItemId: string) => {
    setSelectedForQuoteIds((prev) => {
      const next = new Set(prev);
      if (next.has(cartItemId)) next.delete(cartItemId);
      else next.add(cartItemId);
      return next;
    });
  };

  const handleMoveSelectedToQuotation = async () => {
    if (
      !canMoveToQuotation ||
      !onMoveItemsToQuotation ||
      !selectedAgent ||
      !selectedAgentUid ||
      !currentUser ||
      selectedEligibleDocs.length === 0 ||
      isMutating
    ) {
      return;
    }

    const quoteItemsToMove: QuoteItem[] = [];
    for (const docItem of selectedEligibleDocs) {
      const verified = cartDocumentToVerifiedQuoteItem(docItem, selectedAgentUid);
      if (verified) {
        quoteItemsToMove.push({
          ...verified,
          id: `qitem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        });
      }
    }

    if (quoteItemsToMove.length === 0) {
      setFeedback({ type: 'error', message: 'No eligible items selected to move into a quotation.' });
      return;
    }

    if (removeAfterMoveToQuote) {
      setIsMutating(true);
      try {
        for (const docItem of selectedEligibleDocs) {
          await userCartService.removeCartItem({
            actor: currentUser,
            actorFirebaseUid: auth?.currentUser?.uid || currentUser.id,
            targetUid: selectedAgentUid,
            cartItemId: docItem.cartItemId
          });
        }
        const removedSet = new Set(selectedEligibleDocs.map((d) => d.cartItemId));
        setTargetCartItems((prev) => {
          const next = prev.filter((d) => !removedSet.has(d.cartItemId));
          onTargetAgentChange?.(selectedAgent, next.length);
          onTargetCartCountChange?.(selectedAgentUid, next.length);
          return next;
        });
      } catch (err: any) {
        setFeedback({
          type: 'error',
          message: extractReadableCartErrorMessage(err, 'Failed to remove moved items from Firebase cart.')
        });
        setIsMutating(false);
        return;
      } finally {
        setIsMutating(false);
      }
    }

    onMoveItemsToQuotation(selectedAgent, quoteItemsToMove);
  };

  const resolveItemThumbnail = (docItem: UserCartItemDocument): string | null => {
    const p: any = docItem.itemPayload?.product || {};
    const catalogProd: any = db.getProducts().find((pr) => pr.id === (p.id || docItem.productId));
    const candidates = [
      p.images?.[0],
      p.image,
      p.heroImage,
      p.galleryImages?.[0],
      catalogProd?.images?.[0],
      catalogProd?.image,
      catalogProd?.heroImage
    ];
    for (const url of candidates) {
      if (typeof url === 'string' && url.trim().length > 0) return url.trim();
    }
    return null;
  };

  return (
    <div
      id="admin-cms-cart-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Admin CMS B2B Agent Cart Management"
      className="fixed inset-0 z-50 overflow-hidden bg-slate-950/70 backdrop-blur-xs flex justify-end animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isMutating) onClose();
      }}
    >
      <div
        id="admin-cms-cart-drawer"
        className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col border-l border-slate-200 overflow-hidden"
      >
        {/* Top Drawer Header */}
        <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#00C6A6]/20 border border-[#00C6A6]/40 flex items-center justify-center text-[#00E5C0] shrink-0">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-white truncate">
                Admin CMS • B2B Agent Cart Management
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                Strict UID-isolated access to{' '}
                <span className="font-mono text-[#00E5C0]">
                  users/{selectedAgentUid || '{targetUid}'}/cart
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isMutating}
            aria-label="Close Agent Cart Management"
            className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 bg-[#F8FAFB]">
          {!isAuthorizedAdmin ? (
            <div
              id="admin-cart-access-denied"
              className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Access Denied</p>
                <p className="mt-0.5">
                  Only Super Admins, authorised Admins, or Team Members with explicit cart-management permission may inspect or manage a B2B Agent&apos;s cart.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Feedback Banner */}
              {feedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-medium flex items-start gap-2 border ${
                    feedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {feedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span className="flex-1">{feedback.message}</span>
                  <button
                    type="button"
                    onClick={() => setFeedback(null)}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Step 1: Agent Search & Explicit Selection */}
              <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-2xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="admin-cart-agent-select"
                    className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5"
                  >
                    <UserCheck className="w-4 h-4 text-[#00C6A6]" />
                    <span>Select B2B Agent (Firebase Auth UID Owner)</span>
                  </label>
                  {selectedAgent && (
                    <button
                      type="button"
                      onClick={() => handleSelectAgent('')}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-900 underline cursor-pointer"
                    >
                      Clear Selection
                    </button>
                  )}
                </div>

                {/* Search Agent Input */}
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="admin-cart-agent-search"
                    type="text"
                    value={agentSearchQuery}
                    onChange={(e) => setAgentSearchQuery(e.target.value)}
                    placeholder="Search B2B Agent by name, email, agency, or UID..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                  />
                </div>

                <select
                  id="admin-cart-agent-select"
                  value={selectedAgentId}
                  onChange={(e) => handleSelectAgent(e.target.value)}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#00C6A6]"
                >
                  <option value="">
                    -- Explicitly select a B2B Agent ({filteredAgents.length} available) --
                  </option>
                  {filteredAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name} ({agent.email}) — {agent.agencyName || 'Independent Agency'} [UID: {resolveTargetAgentUid(agent)}]
                    </option>
                  ))}
                </select>

                {/* Active Agent Identity Card */}
                {selectedAgent && selectedAgentUid ? (
                  <div
                    id="admin-cart-selected-agent-card"
                    className="p-3 rounded-xl bg-[#00C6A6]/10 border border-[#00C6A6]/30 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                        <span>{selectedAgent.name}</span>
                        <span className="text-slate-500 font-medium">({selectedAgent.email})</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5 text-[#008972]" />
                          {selectedAgent.agencyName || 'Independent Agency'}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] bg-white px-2 py-0.5 rounded border border-slate-200">
                          <ShieldCheck className="w-3 h-3 text-[#008972]" />
                          UID: {selectedAgentUid}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadSelectedAgentCart(selectedAgent, selectedAgentUid)}
                      disabled={isLoadingCart || isMutating}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#00C6A6] text-slate-700 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                      title="Refresh selected agent cart from Firebase"
                    >
                      <RefreshCw className={`w-3 h-3 ${isLoadingCart ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-1">
                    <p className="text-xs font-bold text-slate-700">No Agent Cart Loaded</p>
                    <p className="text-[11px] text-slate-500">
                      Choose a B2B Agent above to inspect and manage only that user&apos;s isolated Firebase cart. Agency carts are never merged.
                    </p>
                  </div>
                )}
              </div>

              {/* Step 2: Selected Agent's Cart Actions & Items */}
              {selectedAgent && selectedAgentUid && (
                <>
                  {/* Toolbar: Add Product & Clear Cart */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-extrabold text-slate-900">
                        Cart Items ({targetCartItems.length})
                      </span>
                      {eligibleQuoteDocs.length > 0 && canMoveToQuotation && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedEligibleDocs.length === eligibleQuoteDocs.length) {
                              setSelectedForQuoteIds(new Set());
                            } else {
                              setSelectedForQuoteIds(new Set(eligibleQuoteDocs.map((d) => d.cartItemId)));
                            }
                          }}
                          className="text-[11px] font-bold text-[#008972] hover:underline cursor-pointer"
                        >
                          {selectedEligibleDocs.length === eligibleQuoteDocs.length
                            ? 'Deselect All'
                            : 'Select All Eligible'}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIsAddPanelOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 hover:border-[#00C6A6] text-slate-800 font-bold text-xs cursor-pointer shadow-2xs"
                      >
                        <Plus className="w-3.5 h-3.5 text-[#00C6A6]" />
                        <span>{isAddPanelOpen ? 'Hide Add Product' : 'Add Product to Cart'}</span>
                      </button>

                      {targetCartItems.length > 0 && (
                        <button
                          id="admin-cart-clear-btn"
                          type="button"
                          disabled={isMutating || isLoadingCart}
                          onClick={() => setIsClearConfirmOpen(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-xs cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Clear Cart</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Collapsible Add Product Panel */}
                  {isAddPanelOpen && (
                    <form
                      onSubmit={handleAddItemToTargetAgentCart}
                      className="p-4 rounded-2xl bg-white border border-[#00C6A6]/40 shadow-xs space-y-3"
                    >
                      <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                        <Package className="w-4 h-4 text-[#00C6A6]" />
                        <span>Add Active Product to {selectedAgent.name}&apos;s Cart</span>
                      </div>

                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          placeholder="Search active catalog products by name, city, or destination..."
                          value={productSearch}
                          onChange={(e) => setProductSearch(e.target.value)}
                          className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                        />
                      </div>

                      <select
                        value={selectedProductId}
                        onChange={(e) => setSelectedProductId(e.target.value)}
                        className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#00C6A6]"
                      >
                        <option value="">-- Select an Active Product ({activeProducts.length} available) --</option>
                        {activeProducts.map((p: Product) => (
                          <option key={p.id} value={p.id}>
                            [{p.category || p.productType}] {p.name} — {p.city || p.destinationName}
                          </option>
                        ))}
                      </select>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5" /> Service Date
                          </label>
                          <input
                            type="date"
                            value={travelDate}
                            onChange={(e) => setTravelDate(e.target.value)}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1 flex items-center gap-1">
                            <Users className="w-3.5 h-3.5" /> Adults
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={adults}
                            onChange={(e) => setAdults(Math.max(1, parseInt(e.target.value, 10) || 1))}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">Children</label>
                          <input
                            type="number"
                            min={0}
                            max={15}
                            value={childrenCount}
                            onChange={(e) => setChildrenCount(Math.max(0, parseInt(e.target.value, 10) || 0))}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Admin Note (Recorded in Audit Trail)
                        </label>
                        <input
                          type="text"
                          value={adminNote}
                          onChange={(e) => setAdminNote(e.target.value)}
                          placeholder="e.g., Added per partner request for Tokyo itinerary"
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-[#00C6A6]"
                        />
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={isMutating || !selectedProductId}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] disabled:opacity-50 text-slate-950 font-black text-xs shadow-xs cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          <span>{isMutating ? 'Saving...' : 'Add to Agent Cart'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Cart Items List */}
                  {isLoadingCart ? (
                    <div className="p-8 bg-white rounded-2xl border border-slate-200 text-center space-y-2">
                      <RefreshCw className="w-5 h-5 text-[#00C6A6] animate-spin mx-auto" />
                      <p className="text-xs font-semibold text-slate-500">
                        Loading {selectedAgent.name}&apos;s isolated cart...
                      </p>
                    </div>
                  ) : targetCartItems.length === 0 ? (
                    <div className="p-8 bg-white rounded-2xl border border-slate-200 text-center space-y-2">
                      <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                        <ShoppingCart className="w-5 h-5" />
                      </div>
                      <p className="text-sm font-bold text-slate-800">Cart is Empty</p>
                      <p className="text-xs text-slate-500">
                        {selectedAgent.name} currently has no active items in Firebase cart{' '}
                        <code className="font-mono">users/{selectedAgentUid}/cart</code>.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {targetCartItems.map((docItem, idx) => {
                        const qItem = docItem.itemPayload || ({} as QuoteItem);
                        const prod: any = qItem.product || {};
                        const thumbUrl = resolveItemThumbnail(docItem);
                        const catUpper = String(docItem.productCategory || prod.category || '').toUpperCase();
                        const isHotel = catUpper === 'ACCOMMODATION' || catUpper === 'HOTELS' || Boolean((qItem as any).hotelId);
                        const isVisa = catUpper.includes('VISA');
                        const isRail = isRailQuoteItem(qItem) || isRailProduct(prod);
                        const destLabel = prod.destinationName || docItem.destinationId || 'Unspecified';
                        const hubLabel = prod.city || docItem.hubId || '';
                        const tierName =
                          qItem.ticketTierName ||
                          docItem.selectedOptions?.ticketTierName ||
                          (qItem.calculation as any)?.selectedTicketTierName;
                        const serviceTime = qItem.serviceTime || docItem.selectedOptions?.serviceTime;
                        const vehicleName = qItem.vehicleNameSnapshot || docItem.selectedOptions?.vehicleName;
                        const mealPlan = qItem.mealPlanCode || docItem.selectedOptions?.mealPlanCode;
                        const nights = qItem.nights || docItem.selectedOptions?.nights;
                        const roomsCount = qItem.roomsCount || docItem.selectedOptions?.roomsCount;
                        const addonIds: string[] = Array.isArray(qItem.selectedAddonIds)
                          ? qItem.selectedAddonIds
                          : Array.isArray(docItem.selectedOptions?.selectedAddonIds)
                          ? docItem.selectedOptions.selectedAddonIds
                          : [];
                        const itemCurrency = (qItem.currency_snapshot as CurrencyCode) || 'USD';
                        const itemPrice = Number(qItem.calculation?.finalTotalSellingPrice || 0);
                        const isChecked = selectedForQuoteIds.has(docItem.cartItemId);

                        return (
                          <div
                            key={docItem.cartItemId}
                            className="p-4 bg-white rounded-2xl border border-slate-200 hover:border-[#00C6A6]/60 shadow-2xs space-y-3 transition-all"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-3 min-w-0">
                                {canMoveToQuotation && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleSelectForQuote(docItem.cartItemId)}
                                    aria-label={`Select ${docItem.productName} for quotation`}
                                    className={`mt-1 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                                      isChecked
                                        ? 'bg-[#00C6A6] border-[#00C6A6] text-slate-950'
                                        : 'bg-white border-slate-300 text-transparent hover:border-[#00C6A6]'
                                    }`}
                                  >
                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                  </button>
                                )}

                                {thumbUrl ? (
                                  <img
                                    src={thumbUrl}
                                    alt={docItem.productName}
                                    className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-100"
                                    onError={(e) => {
                                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                                    }}
                                  />
                                ) : (
                                  <div className="w-14 h-14 rounded-xl bg-slate-900 text-[#00E5C0] font-mono font-bold text-xs flex items-center justify-center shrink-0">
                                    #{idx + 1}
                                  </div>
                                )}

                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center flex-wrap gap-1.5">
                                    <span
                                      className={`text-[10px] font-black px-2 py-0.5 rounded uppercase ${
                                        isHotel
                                          ? 'bg-amber-100 text-amber-900'
                                          : isVisa
                                          ? 'bg-blue-100 text-blue-900'
                                          : isRail
                                          ? 'bg-teal-100 text-teal-900'
                                          : 'bg-slate-100 text-slate-800'
                                      }`}
                                    >
                                      {docItem.productCategory}
                                    </span>
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600">
                                      <MapPin className="w-3 h-3 text-[#008972]" />
                                      <span>
                                        {destLabel}
                                        {hubLabel && hubLabel.toLowerCase() !== destLabel.toLowerCase()
                                          ? ` • ${hubLabel}`
                                          : ''}
                                      </span>
                                    </span>
                                    <span
                                      className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                        docItem.addedByRole === 'ADMIN'
                                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      }`}
                                    >
                                      <ShieldCheck className="w-3 h-3" />
                                      <span>
                                        {docItem.addedByRole === 'ADMIN'
                                          ? `Added by Admin${docItem.addedByName ? ` (${docItem.addedByName})` : ''}`
                                          : 'Added by Agent'}
                                      </span>
                                    </span>
                                  </div>

                                  <h4 className="text-sm font-extrabold text-slate-900 leading-snug">
                                    {qItem.customTitle || qItem.title || docItem.productName}
                                  </h4>

                                  {/* Selected Options & Configurations */}
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                                    <span className="inline-flex items-center gap-1 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md font-mono">
                                      <Calendar className="w-3 h-3 text-[#008972]" />
                                      {docItem.selectedServiceDate || 'Date TBD'}
                                    </span>
                                    {serviceTime && (
                                      <span className="inline-flex items-center gap-1 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md">
                                        <Clock className="w-3 h-3 text-[#008972]" />
                                        {serviceTime}
                                      </span>
                                    )}
                                    <span className="inline-flex items-center gap-1 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md font-semibold">
                                      <Users className="w-3 h-3 text-[#008972]" />
                                      Qty {docItem.quantity} ({docItem.passengerConfig.adults}A
                                      {docItem.passengerConfig.children > 0
                                        ? ` / ${docItem.passengerConfig.children}C`
                                        : ''}
                                      {docItem.passengerConfig.infants > 0
                                        ? ` / ${docItem.passengerConfig.infants}I`
                                        : ''}
                                      )
                                    </span>
                                    {tierName && (
                                      <span className="bg-purple-50 text-purple-800 border border-purple-200 px-2 py-0.5 rounded-md font-bold text-[10px]">
                                        Tier: {tierName}
                                      </span>
                                    )}
                                    {vehicleName && (
                                      <span className="inline-flex items-center gap-1 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md text-[10px] font-semibold">
                                        <Car className="w-3 h-3 text-[#008972]" />
                                        {vehicleName}
                                      </span>
                                    )}
                                    {(nights || roomsCount) && (
                                      <span className="inline-flex items-center gap-1 bg-amber-50 border border-amber-200 text-amber-900 px-2 py-0.5 rounded-md text-[10px] font-semibold">
                                        <Building2 className="w-3 h-3" />
                                        {nights ? `${nights}N` : ''}
                                        {nights && roomsCount ? ' • ' : ''}
                                        {roomsCount ? `${roomsCount} Room(s)` : ''}
                                        {mealPlan ? ` • ${mealPlan}` : ''}
                                      </span>
                                    )}
                                    {addonIds.length > 0 && (
                                      <span className="bg-teal-50 text-teal-800 border border-teal-200 px-2 py-0.5 rounded-md text-[10px] font-semibold">
                                        +{addonIds.length} Add-on(s)
                                      </span>
                                    )}
                                  </div>

                                  {qItem.railJourneyDetails && (
                                    <div className="mt-1 p-2 rounded-lg bg-teal-50 border border-teal-200 text-[11px] text-teal-950 flex flex-wrap items-center gap-1.5 font-medium">
                                      <span className="font-bold text-[#008972] flex items-center gap-1">
                                        <Train className="w-3.5 h-3.5" />
                                        {qItem.railJourneyDetails.originStationName} →{' '}
                                        {qItem.railJourneyDetails.destinationStationName}
                                      </span>
                                      <span>•</span>
                                      <span>
                                        {qItem.railJourneyDetails.carType} Car ({qItem.railJourneyDetails.seatType})
                                      </span>
                                    </div>
                                  )}

                                  {(docItem.notes || docItem.adminNote) && (
                                    <p className="text-[11px] text-slate-500 italic line-clamp-2">
                                      Note: {docItem.adminNote || docItem.notes}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Item Price & Action Controls */}
                              <div className="flex flex-col items-end justify-between gap-2 shrink-0">
                                <div className="text-right">
                                  <span className="text-[10px] text-slate-400 font-bold uppercase block">
                                    Price
                                  </span>
                                  <span className="text-sm font-black text-slate-900 font-mono">
                                    {formatCurrency(itemPrice, itemCurrency)}
                                  </span>
                                </div>

                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setViewingDetailDoc(docItem)}
                                    className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                                    title="View item details"
                                    aria-label={`View details for ${docItem.productName}`}
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isMutating}
                                    onClick={() => openEditConfiguration(docItem)}
                                    className="p-1.5 rounded-lg bg-[#00C6A6]/15 hover:bg-[#00C6A6]/30 text-[#008972] cursor-pointer disabled:opacity-50"
                                    title="Edit configuration"
                                    aria-label={`Edit configuration for ${docItem.productName}`}
                                  >
                                    <Sliders className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isMutating}
                                    onClick={() => void handleRemoveFromTargetAgentCart(docItem.cartItemId)}
                                    className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer disabled:opacity-50"
                                    title="Remove item from agent cart"
                                    aria-label={`Remove ${docItem.productName}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* Drawer Footer: Summary + Move Eligible Items to Quotation */}
        {isAuthorizedAdmin && selectedAgent && selectedAgentUid && targetCartItems.length > 0 && (
          <div className="bg-slate-900 text-white p-4 sm:p-5 border-t border-slate-800 shrink-0 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  {selectedAgent.name}&apos;s Cart ({targetCartItems.length}{' '}
                  {targetCartItems.length === 1 ? 'Item' : 'Items'})
                </span>
                <span className="text-[11px] text-slate-400">
                  UID: <code className="font-mono text-slate-300">{selectedAgentUid}</code>
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#00E5C0] block">
                  Estimated Cart Total
                </span>
                <span className="text-xl font-black text-white font-mono">
                  {formatCurrency(cartSummary.totalAmount, cartSummary.displayCurrency)}
                </span>
              </div>
            </div>

            {canMoveToQuotation && onMoveItemsToQuotation && (
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={removeAfterMoveToQuote}
                    onChange={(e) => setRemoveAfterMoveToQuote(e.target.checked)}
                    className="rounded text-[#00C6A6]"
                  />
                  <span>Remove moved items from agent&apos;s cart after loading into Quote Builder</span>
                </label>

                <button
                  id="admin-cart-move-to-quote-btn"
                  type="button"
                  disabled={isMutating || selectedEligibleDocs.length === 0}
                  onClick={() => void handleMoveSelectedToQuotation()}
                  className="w-full py-3 px-4 rounded-xl bg-[#00C6A6] hover:bg-[#00E5C0] disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-black text-xs sm:text-sm transition-all flex items-center justify-center gap-2 shadow-lg cursor-pointer disabled:cursor-not-allowed"
                >
                  <FileText className="w-4 h-4" />
                  <span>
                    Move {selectedEligibleDocs.length} Eligible{' '}
                    {selectedEligibleDocs.length === 1 ? 'Item' : 'Items'} to New Quotation
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Clear Selected Agent Cart Confirmation Modal */}
      {isClearConfirmOpen && selectedAgent && (
        <div
          id="admin-cart-clear-confirm-modal"
          className="fixed inset-0 z-60 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isMutating) setIsClearConfirmOpen(false);
          }}
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-base font-black text-slate-900">
                  Clear {selectedAgent.name}&apos;s Cart?
                </h4>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  This will permanently remove all {targetCartItems.length} item(s) from{' '}
                  <strong>{selectedAgent.name}</strong>&apos;s Firebase cart (
                  <code className="font-mono text-[11px]">users/{selectedAgentUid}/cart</code>). Other agents in the same agency will not be affected.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isMutating}
                onClick={() => setIsClearConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                id="admin-cart-confirm-clear-btn"
                type="button"
                disabled={isMutating}
                onClick={() => void handleConfirmClearAgentCart()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                {isMutating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Confirm Clear Cart</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View Item Details Inspector Modal (Strictly Read-Only — Zero Context Mutation) */}
      {viewingDetailDoc && (
        <div
          id="admin-cart-item-detail-modal"
          className="fixed inset-0 z-60 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setViewingDetailDoc(null);
          }}
        >
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[85vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between border-b border-slate-800">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#00E5C0] block">
                  {viewingDetailDoc.productCategory} • Cart Item Inspection
                </span>
                <h4 className="text-sm font-black text-white truncate">
                  {viewingDetailDoc.itemPayload?.customTitle ||
                    viewingDetailDoc.itemPayload?.title ||
                    viewingDetailDoc.productName}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setViewingDetailDoc(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {(() => {
                const thumb = resolveItemThumbnail(viewingDetailDoc);
                const prod: any =
                  db.getProducts().find((p) => p.id === viewingDetailDoc.productId) ||
                  viewingDetailDoc.itemPayload?.product ||
                  {};
                return (
                  <>
                    {thumb && (
                      <img
                        src={thumb}
                        alt={viewingDetailDoc.productName}
                        className="w-full h-44 object-cover rounded-xl border border-slate-200"
                      />
                    )}
                    <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Destination &amp; Hub
                        </span>
                        <span className="font-bold text-slate-900">
                          {prod.destinationName || viewingDetailDoc.destinationId}
                          {prod.city || viewingDetailDoc.hubId
                            ? ` • ${prod.city || viewingDetailDoc.hubId}`
                            : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Service Date &amp; Time
                        </span>
                        <span className="font-bold text-slate-900 font-mono">
                          {viewingDetailDoc.selectedServiceDate || 'TBD'}
                          {viewingDetailDoc.selectedOptions?.serviceTime
                            ? ` (${viewingDetailDoc.selectedOptions.serviceTime})`
                            : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Quantity &amp; Passengers
                        </span>
                        <span className="font-bold text-slate-900">
                          Qty {viewingDetailDoc.quantity} •{' '}
                          {viewingDetailDoc.passengerConfig.adults} Adults,{' '}
                          {viewingDetailDoc.passengerConfig.children} Children,{' '}
                          {viewingDetailDoc.passengerConfig.infants} Infants
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Owner &amp; Provenance
                        </span>
                        <span className="font-bold text-slate-900">
                          {viewingDetailDoc.addedByRole === 'ADMIN'
                            ? `Added by Admin (${viewingDetailDoc.addedByName || viewingDetailDoc.addedByUid})`
                            : 'Added by Agent'}
                        </span>
                      </div>
                    </div>

                    {Object.keys(viewingDetailDoc.selectedOptions || {}).length > 0 && (
                      <div className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-1.5">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Selected Options &amp; Configuration
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(viewingDetailDoc.selectedOptions || {}).map(([k, v]) =>
                            v !== undefined && v !== null && v !== '' ? (
                              <span
                                key={k}
                                className="px-2 py-1 rounded-md bg-slate-100 text-slate-800 text-[11px] font-medium"
                              >
                                <strong>{k}:</strong>{' '}
                                {Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}
                              </span>
                            ) : null
                          )}
                        </div>
                      </div>
                    )}

                    {(prod.shortDescription || prod.description) && (
                      <div className="space-y-1">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Product Summary
                        </span>
                        <p className="text-slate-600 leading-relaxed">
                          {prod.shortDescription || prod.description}
                        </p>
                      </div>
                    )}

                    {Array.isArray(prod.inclusions) && prod.inclusions.length > 0 && (
                      <div className="space-y-1">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Inclusions
                        </span>
                        <ul className="list-disc pl-4 text-slate-600 space-y-0.5">
                          {prod.inclusions.slice(0, 6).map((inc: string, i: number) => (
                            <li key={i}>{inc}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Edit Configuration Modal (Persists strictly to users/{targetUid}/cart/{cartItemId}) */}
      {editingDoc && selectedAgent && (
        <div
          id="admin-cart-item-edit-modal"
          className="fixed inset-0 z-60 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isMutating) setEditingDoc(null);
          }}
        >
          <form
            onSubmit={handleSaveEditedConfiguration}
            className="bg-white rounded-2xl max-w-lg w-full max-h-[88vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden"
          >
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between border-b border-slate-800">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#00E5C0] block">
                  Edit Agent Cart Item Configuration
                </span>
                <h4 className="text-sm font-black text-white truncate">{editingDoc.productName}</h4>
              </div>
              <button
                type="button"
                disabled={isMutating}
                onClick={() => setEditingDoc(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Service Date
                  </label>
                  <input
                    id="admin-cart-edit-date"
                    type="date"
                    value={editTravelDate}
                    onChange={(e) => setEditTravelDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Service Time / Slot
                  </label>
                  <input
                    type="text"
                    value={editServiceTime}
                    onChange={(e) => setEditServiceTime(e.target.value)}
                    placeholder="e.g., 09:00 AM"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Adults</label>
                  <input
                    id="admin-cart-edit-adults"
                    type="number"
                    min={1}
                    max={50}
                    value={editAdults}
                    onChange={(e) => setEditAdults(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Children</label>
                  <input
                    id="admin-cart-edit-children"
                    type="number"
                    min={0}
                    max={30}
                    value={editChildren}
                    onChange={(e) => setEditChildren(Math.max(0, parseInt(e.target.value, 10) || 0))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Infants</label>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    value={editInfants}
                    onChange={(e) => setEditInfants(Math.max(0, parseInt(e.target.value, 10) || 0))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-xs"
                  />
                </div>
              </div>

              {(String(editingDoc.productCategory || '').toUpperCase().includes('HOTEL') ||
                Boolean(editingDoc.itemPayload?.nights)) && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Nights</label>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={editNights}
                      onChange={(e) => setEditNights(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Rooms</label>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={editRoomsCount}
                      onChange={(e) => setEditRoomsCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-xs"
                    />
                  </div>
                </div>
              )}

              {(() => {
                const catalogProd: any =
                  db.getProducts().find((p) => p.id === editingDoc.productId) ||
                  editingDoc.itemPayload?.product ||
                  {};
                const tiers: any[] = Array.isArray(catalogProd.ticketTiers)
                  ? catalogProd.ticketTiers
                  : [];
                const vehicles: any[] = Array.isArray(catalogProd.vehicles)
                  ? catalogProd.vehicles
                  : [];
                const addons: any[] = Array.isArray(catalogProd.optionalAddons)
                  ? catalogProd.optionalAddons
                  : Array.isArray(catalogProd.addons)
                  ? catalogProd.addons
                  : [];

                return (
                  <>
                    {tiers.length > 0 && (
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Ticket Tier
                        </label>
                        <select
                          value={editTicketTierId}
                          onChange={(e) => setEditTicketTierId(e.target.value)}
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                        >
                          <option value="">Default Tier</option>
                          {tiers.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name || t.tierName}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {vehicles.length > 0 && (
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Vehicle Option
                        </label>
                        <select
                          value={editVehicleId}
                          onChange={(e) => setEditVehicleId(e.target.value)}
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                        >
                          <option value="">Default Vehicle</option>
                          {vehicles.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name || v.vehicleName} ({v.capacity || v.maxPassengers || '-'} pax)
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {addons.length > 0 && (
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Optional Add-ons
                        </label>
                        <div className="space-y-1.5 max-h-32 overflow-y-auto p-2 bg-slate-50 rounded-xl border border-slate-200">
                          {addons.map((ad: any) => {
                            const adId = String(ad.id || ad.addonId || ad.name);
                            const checked = editSelectedAddons.includes(adId);
                            return (
                              <label key={adId} className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setEditSelectedAddons((prev) =>
                                      checked ? prev.filter((id) => id !== adId) : [...prev, adId]
                                    )
                                  }
                                  className="rounded text-[#00C6A6]"
                                />
                                <span className="text-slate-800">{ad.name || ad.title}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Item Notes / Special Requests
                </label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Admin Audit Note
                </label>
                <input
                  type="text"
                  value={editAdminNote}
                  onChange={(e) => setEditAdminNote(e.target.value)}
                  placeholder="Reason for configuration update..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={isMutating}
                onClick={() => setEditingDoc(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                id="admin-cart-save-edit-btn"
                type="submit"
                disabled={isMutating}
                className="px-4 py-2 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-black cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                {isMutating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
                <span>Save Changes to Firebase</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
