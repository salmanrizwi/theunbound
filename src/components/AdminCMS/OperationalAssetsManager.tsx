import React, { useState, useEffect, useMemo } from 'react';
import { VehicleMaster, YachtMaster, FerryMaster, Destination, CityHub, Supplier } from '../../types';
import { AppDatabase } from '../../services/db';
import { operationalMasterInventory } from '../../services/operationalMasterInventoryService';
import { toast } from '../../services/toastService';
import { useAuth } from '../../context/AuthContext';
import { canUserAccessCMSModule } from '../../services/permissionEngine';
import {
  Car,
  Ship,
  Anchor,
  Plus,
  Search,
  Edit3,
  Trash2,
  Eye,
  X,
  MapPin,
  Users,
  Briefcase,
  ShieldCheck,
  AlertCircle,
  Filter,
  RefreshCw,
  Building2,
  FileText,
  Clock
} from 'lucide-react';

interface OperationalAssetsManagerProps {
  destinations?: Destination[];
  cityHubs?: CityHub[];
  suppliers?: Supplier[];
  onClose?: () => void;
  initialTab?: 'VEHICLES' | 'YACHTS' | 'FERRIES';
  onTabChange?: (tab: 'VEHICLES' | 'YACHTS' | 'FERRIES') => void;
}

const VEHICLE_CLASSIFICATION_OPTIONS = [
  'Executive Sedan (1–3 Seats)',
  'Executive MPV / Van (4–7 Seats)',
  'Minibus / Sprinter (8–16 Seats)',
  'Luxury Coach (17–45 Seats)'
];

const YACHT_CLASSIFICATION_OPTIONS = [
  'Motor Yacht (Luxury Flybridge)',
  'Catamaran (High Stability)',
  'Sailing Yacht / Monohull',
  'Superyacht / Megayacht',
  'Speedboat / Day Cruiser'
];

const getStatusBadgeClasses = (status?: string) => {
  if (status === 'INACTIVE') {
    return 'bg-slate-100 text-slate-600 border border-slate-200';
  }
  if (status === 'MAINTENANCE') {
    return 'bg-amber-50 text-amber-700 border border-amber-200';
  }
  return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
};

const formatAssetError = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err || 'Unexpected Firestore error.');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.error) {
      const base = String(parsed.error);
      if (base.toLowerCase().includes('permission')) {
        return `Permission denied (${parsed.operationType || 'write'} on ${parsed.path || 'master_vehicles'}): ${base}`;
      }
      return base;
    }
  } catch {
    // Plain string error
  }
  return raw;
};

const formatIsoTimestamp = (iso?: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
};

export const OperationalAssetsManager: React.FC<OperationalAssetsManagerProps> = ({
  destinations: propsDestinations,
  cityHubs: propsCityHubs,
  suppliers: propsSuppliers,
  onClose,
  initialTab = 'VEHICLES',
  onTabChange
}) => {
  const db = AppDatabase.getInstance();
  const { user } = useAuth();

  const canMutate =
    Boolean(user) &&
    ['ADMIN', 'SUPER_ADMIN', 'TEAM_MEMBER', 'DMC_STAFF'].includes(user!.role) &&
    canUserAccessCMSModule(user, 'PRODUCT_MANAGEMENT');

  const [activeTab, setActiveTab] = useState<'VEHICLES' | 'YACHTS' | 'FERRIES'>(initialTab);
  const [vehicles, setVehicles] = useState<VehicleMaster[]>(() => db.getVehicles());
  const [yachts, setYachts] = useState<YachtMaster[]>(() => db.getYachts());
  const [ferries, setFerries] = useState<FerryMaster[]>(() => db.getFerries());
  const [liveDestinations, setLiveDestinations] = useState<Destination[]>(() => db.getDestinations());
  const [liveCityHubs, setLiveCityHubs] = useState<CityHub[]>(() => db.getCityHubs());
  const [liveSuppliers, setLiveSuppliers] = useState<Supplier[]>(() => db.getSuppliers());

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE' | 'MAINTENANCE'>('ALL');
  const [destinationFilter, setDestinationFilter] = useState<string>('ALL');
  const [isHydrating, setIsHydrating] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Sync activeTab when parent/sidebar/route changes initialTab
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Loaded metadata (prefer explicit props if supplied, otherwise live db state)
  const destinations = propsDestinations && propsDestinations.length > 0 ? propsDestinations : liveDestinations;
  const cityHubs = propsCityHubs && propsCityHubs.length > 0 ? propsCityHubs : liveCityHubs;
  const suppliers = propsSuppliers && propsSuppliers.length > 0 ? propsSuppliers : liveSuppliers;

  const activeCollectionName: 'master_vehicles' | 'master_yachts' | 'master_ferries' =
    activeTab === 'VEHICLES' ? 'master_vehicles' : activeTab === 'YACHTS' ? 'master_yachts' : 'master_ferries';
  const dbCollectionError = operationalMasterInventory.getSyncError(activeCollectionName);
  const effectiveLoadError = loadError || (dbCollectionError ? formatAssetError(dbCollectionError) : null);

  useEffect(() => {
    const syncFromDb = () => {
      setVehicles(db.getVehicles());
      setYachts(db.getYachts());
      setFerries(db.getFerries());
      setLiveDestinations(db.getDestinations());
      setLiveCityHubs(db.getCityHubs());
      setLiveSuppliers(db.getSuppliers());
    };

    syncFromDb();
    const unsub = db.subscribeToCollections(
      ['master_vehicles', 'master_yachts', 'master_ferries', 'destinations', 'city_hubs', 'suppliers'],
      syncFromDb
    );
    const detachVehiclesSync = db.ensureCollectionSynced('master_vehicles', 'master_vehicles');
    const detachYachtsSync = db.ensureCollectionSynced('master_yachts', 'master_yachts');
    const detachFerriesSync = db.ensureCollectionSynced('master_ferries', 'master_ferries');

    let cancelled = false;
    setIsHydrating(true);
    setLoadError(null);
    void operationalMasterInventory
      .refreshOperationalMastersAsync(true)
      .then(() => {
        if (!cancelled) {
          syncFromDb();
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(formatAssetError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsHydrating(false);
        }
      });
    void db.ensureSecondaryCollectionsHydrated();

    return () => {
      cancelled = true;
      unsub();
      detachVehiclesSync();
      detachYachtsSync();
      detachFerriesSync();
    };
  }, [db]);

  const handleManualRefresh = async () => {
    setIsHydrating(true);
    setLoadError(null);
    try {
      await operationalMasterInventory.refreshOperationalMastersAsync(true);
      await db.ensureSecondaryCollectionsHydrated(true);
      setVehicles(db.getVehicles());
      setYachts(db.getYachts());
      setFerries(db.getFerries());
      setLiveDestinations(db.getDestinations());
      setLiveCityHubs(db.getCityHubs());
      setLiveSuppliers(db.getSuppliers());
      toast.success('Inventory Refreshed', 'Authoritative operational master inventory synced with Firestore.');
    } catch (err: any) {
      const msg = formatAssetError(err);
      setLoadError(msg);
      toast.error('Refresh Failed', msg);
    } finally {
      setIsHydrating(false);
    }
  };

  const handleSelectTab = (tab: 'VEHICLES' | 'YACHTS' | 'FERRIES') => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  // Modal editor / detail / confirm states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [editingVehicle, setEditingVehicle] = useState<Partial<VehicleMaster> | null>(null);
  const [editingYacht, setEditingYacht] = useState<Partial<YachtMaster> | null>(null);
  const [editingFerry, setEditingFerry] = useState<Partial<FerryMaster> | null>(null);

  const [viewingVehicle, setViewingVehicle] = useState<VehicleMaster | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'VEHICLE' | 'YACHT' | 'FERRY';
    id: string;
    name: string;
  } | null>(null);

  // Filtered lists (null-safe)
  const filteredVehicles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return vehicles.filter(v => {
      if (statusFilter !== 'ALL' && (v.status || 'ACTIVE') !== statusFilter) {
        return false;
      }
      if (destinationFilter !== 'ALL' && v.destinationId !== destinationFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (v.id || '').toLowerCase().includes(q) ||
        (v.name || '').toLowerCase().includes(q) ||
        (v.model || '').toLowerCase().includes(q) ||
        (v.classification || '').toLowerCase().includes(q) ||
        (v.type || '').toLowerCase().includes(q) ||
        (v.manufacturer || '').toLowerCase().includes(q) ||
        (v.hubName || '').toLowerCase().includes(q) ||
        (v.destinationName || '').toLowerCase().includes(q) ||
        (v.supplierName || '').toLowerCase().includes(q)
      );
    });
  }, [vehicles, searchQuery, statusFilter, destinationFilter]);

  const filteredYachts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return yachts.filter(y => {
      if (statusFilter !== 'ALL' && (y.status || 'ACTIVE') !== statusFilter) {
        return false;
      }
      if (destinationFilter !== 'ALL' && y.destinationId !== destinationFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (y.id || '').toLowerCase().includes(q) ||
        (y.name || '').toLowerCase().includes(q) ||
        (y.model || '').toLowerCase().includes(q) ||
        (y.classification || '').toLowerCase().includes(q) ||
        (y.type || '').toLowerCase().includes(q) ||
        (y.hubName || '').toLowerCase().includes(q) ||
        (y.destinationName || '').toLowerCase().includes(q)
      );
    });
  }, [yachts, searchQuery, statusFilter, destinationFilter]);

  const filteredFerries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ferries.filter(f => {
      if (statusFilter !== 'ALL' && (f.status || 'ACTIVE') !== statusFilter) {
        return false;
      }
      if (destinationFilter !== 'ALL' && f.destinationId !== destinationFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (f.id || '').toLowerCase().includes(q) ||
        (f.name || '').toLowerCase().includes(q) ||
        (f.route || '').toLowerCase().includes(q) ||
        (f.vesselClass || '').toLowerCase().includes(q) ||
        (f.type || '').toLowerCase().includes(q) ||
        (f.operator || '').toLowerCase().includes(q) ||
        (f.hubName || '').toLowerCase().includes(q) ||
        (f.destinationName || '').toLowerCase().includes(q)
      );
    });
  }, [ferries, searchQuery, statusFilter, destinationFilter]);

  // Unique destination filter options combining live destinations + existing asset destinations
  const destinationFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    destinations.forEach(d => {
      if (d?.id) map.set(d.id, d.name || d.id);
    });
    vehicles.forEach(v => {
      if (v.destinationId && !map.has(v.destinationId)) {
        map.set(v.destinationId, v.destinationName || v.destinationId);
      }
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [destinations, vehicles]);

  const generateUniqueId = (prefix: string, existingIds: Set<string>) => {
    for (let guard = 0; guard < 30; guard += 1) {
      const rand = Math.floor(1000 + Math.random() * 9000);
      const candidate = guard < 15 ? `${prefix}-${rand}` : `${prefix}-${Date.now().toString(36).slice(-4)}${rand}`;
      if (!existingIds.has(candidate)) {
        return candidate;
      }
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  };

  // Open Create Handlers
  const handleOpenCreateVehicle = () => {
    const firstDest = destinations[0];
    const hubs = firstDest ? cityHubs.filter(h => h.destinationId === firstDest.id) : [];
    const existingIds = new Set(vehicles.map(v => v.id));
    setFormError(null);
    setIsEditingExisting(false);
    setEditingVehicle({
      id: generateUniqueId('veh', existingIds),
      name: '',
      model: '',
      type: 'Executive MPV',
      classification: 'Executive MPV / Van (4–7 Seats)',
      manufacturer: 'Toyota',
      seatingCapacity: 7,
      luggageCapacity: 4,
      destinationId: firstDest?.id || '',
      destinationName: firstDest?.name || '',
      hubId: hubs[0]?.id || '',
      hubName: hubs[0]?.name || '',
      supplierId: '',
      supplierName: '',
      notes: '',
      status: 'ACTIVE'
    });
    setEditingYacht(null);
    setEditingFerry(null);
    setIsModalOpen(true);
  };

  const handleOpenEditVehicle = (veh: VehicleMaster) => {
    setFormError(null);
    setIsEditingExisting(true);
    setEditingVehicle({ ...veh });
    setEditingYacht(null);
    setEditingFerry(null);
    setIsModalOpen(true);
  };

  const handleOpenCreateYacht = () => {
    const firstDest = destinations[0];
    const hubs = firstDest ? cityHubs.filter(h => h.destinationId === firstDest.id) : [];
    const existingIds = new Set(yachts.map(y => y.id));
    setFormError(null);
    setIsEditingExisting(false);
    setEditingYacht({
      id: generateUniqueId('yacht', existingIds),
      name: '',
      model: '',
      type: 'Motor Yacht',
      classification: 'Motor Yacht (Luxury Flybridge)',
      capacity: 12,
      length: '',
      dimensions: '',
      destinationId: firstDest?.id || '',
      destinationName: firstDest?.name || '',
      hubId: hubs[0]?.id || '',
      hubName: hubs[0]?.name || '',
      status: 'ACTIVE'
    });
    setEditingVehicle(null);
    setEditingFerry(null);
    setIsModalOpen(true);
  };

  const handleOpenCreateFerry = () => {
    const firstDest = destinations[0];
    const hubs = firstDest ? cityHubs.filter(h => h.destinationId === firstDest.id) : [];
    const existingIds = new Set(ferries.map(f => f.id));
    setFormError(null);
    setIsEditingExisting(false);
    setEditingFerry({
      id: generateUniqueId('ferry', existingIds),
      name: '',
      type: 'Standard Ferry',
      vesselClass: 'Standard Car & Passenger Ferry',
      capacity: 500,
      route: '',
      origin: '',
      destination: '',
      destinationId: firstDest?.id || '',
      destinationName: firstDest?.name || '',
      hubId: hubs[0]?.id || '',
      hubName: hubs[0]?.name || '',
      status: 'ACTIVE'
    });
    setEditingVehicle(null);
    setEditingYacht(null);
    setIsModalOpen(true);
  };

  // Save Handlers (Strict confirmed Firestore persistence before closing modal or showing toast)
  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingVehicle || isSaving) return;
    if (!canMutate) {
      setFormError('Unauthorized: Only internal administrators or staff with Product Management access may save vehicles.');
      return;
    }

    const payload: VehicleMaster = {
      ...(editingVehicle as VehicleMaster),
      name: (editingVehicle.name || '').trim(),
      model: (editingVehicle.model || '').trim(),
      type: (editingVehicle.type || 'Executive MPV').trim(),
      classification: (editingVehicle.classification || 'Executive MPV / Van (4–7 Seats)').trim(),
      manufacturer: (editingVehicle.manufacturer || 'Toyota').trim(),
      seatingCapacity: Number(editingVehicle.seatingCapacity),
      luggageCapacity: Number(editingVehicle.luggageCapacity ?? 0),
      status: editingVehicle.status || 'ACTIVE'
    };

    const validation = operationalMasterInventory.validateVehicle(payload);
    if (!validation.isValid) {
      setFormError(validation.errors.join(' '));
      return;
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const saved = await operationalMasterInventory.saveVehicleAsync(payload, user, {
        isNew: !isEditingExisting
      });
      setIsModalOpen(false);
      setEditingVehicle(null);
      setFormError(null);
      toast.success(
        isEditingExisting ? 'Vehicle Updated' : 'Vehicle Created',
        `${saved.name} (${saved.seatingCapacity} seats) saved & verified in Firestore (ID: ${saved.id}).`
      );
    } catch (err: any) {
      const msg = formatAssetError(err);
      setFormError(msg);
      toast.error('Save Failed', msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveYacht = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingYacht || isSaving) return;
    if (!canMutate) {
      setFormError('Unauthorized: Only internal administrators or staff with Product Management access may save yachts.');
      return;
    }

    const payload: YachtMaster = {
      ...(editingYacht as YachtMaster),
      name: (editingYacht.name || '').trim(),
      model: (editingYacht.model || editingYacht.name || '').trim(),
      type: (editingYacht.type || 'Motor Yacht').trim(),
      classification: (editingYacht.classification || 'Motor Yacht (Luxury Flybridge)').trim(),
      capacity: Number(editingYacht.capacity) || 0,
      status: editingYacht.status || 'ACTIVE'
    };

    const validation = operationalMasterInventory.validateYacht(payload);
    if (!validation.isValid) {
      setFormError(validation.errors.join(' '));
      return;
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const saved = await operationalMasterInventory.saveYachtAsync(payload, user, {
        isNew: !isEditingExisting
      });
      setIsModalOpen(false);
      setEditingYacht(null);
      setFormError(null);
      toast.success(
        isEditingExisting ? 'Yacht Updated' : 'Yacht Created',
        `${saved.name} saved & verified in Firestore.`
      );
    } catch (err: any) {
      const msg = formatAssetError(err);
      setFormError(msg);
      toast.error('Save Failed', msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveFerry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFerry || isSaving) return;
    if (!canMutate) {
      setFormError('Unauthorized: Only internal administrators or staff with Product Management access may save ferries.');
      return;
    }

    const payload: FerryMaster = {
      ...(editingFerry as FerryMaster),
      name: (editingFerry.name || '').trim(),
      route: (editingFerry.route || '').trim(),
      type: (editingFerry.type || 'Standard Ferry').trim(),
      vesselClass: (editingFerry.vesselClass || 'Standard Car & Passenger Ferry').trim(),
      capacity: Number(editingFerry.capacity) || 0,
      origin: editingFerry.origin || '',
      destination: editingFerry.destination || '',
      status: editingFerry.status || 'ACTIVE'
    };

    const validation = operationalMasterInventory.validateFerry(payload);
    if (!validation.isValid) {
      setFormError(validation.errors.join(' '));
      return;
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const saved = await operationalMasterInventory.saveFerryAsync(payload, user, {
        isNew: !isEditingExisting
      });
      setIsModalOpen(false);
      setEditingFerry(null);
      setFormError(null);
      toast.success(
        isEditingExisting ? 'Ferry Updated' : 'Ferry Created',
        `${saved.name} saved & verified in Firestore.`
      );
    } catch (err: any) {
      const msg = formatAssetError(err);
      setFormError(msg);
      toast.error('Save Failed', msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      if (deleteTarget.kind === 'VEHICLE') {
        await operationalMasterInventory.deleteVehicleAsync(deleteTarget.id, user);
      } else if (deleteTarget.kind === 'YACHT') {
        await operationalMasterInventory.deleteYachtAsync(deleteTarget.id, user);
      } else {
        await operationalMasterInventory.deleteFerryAsync(deleteTarget.id, user);
      }
      toast.success('Record Deleted', `${deleteTarget.name} was removed from Authoritative Operational Master Inventory.`);
      setDeleteTarget(null);
    } catch (err: any) {
      const msg = formatAssetError(err);
      setDeleteError(msg);
      toast.error('Delete Failed', msg);
    } finally {
      setIsDeleting(false);
    }
  };

  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== 'ALL' || destinationFilter !== 'ALL');

  return (
    <div className={onClose ? 'space-y-6 p-5 sm:p-6 overflow-y-auto' : 'space-y-6'}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <h2 className="text-lg font-bold text-slate-900 flex flex-wrap items-center gap-2">
            <span>Authoritative Operational Master Inventory</span>
            <span className="text-[10px] bg-teal-50 text-[#008972] border border-teal-200 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
              Single Source of Truth
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Operational vehicles, luxury charter yachts, and maritime passenger vessels selectable in Product Management.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 bg-slate-100 text-slate-700 hover:bg-slate-200 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
            >
              Back to Products
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={isHydrating}
            title="Sync with Firestore"
            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 text-slate-700 hover:bg-slate-200 rounded-xl text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isHydrating ? 'animate-spin text-[#008972]' : ''}`} />
            <span className="hidden sm:inline">{isHydrating ? 'Syncing...' : 'Refresh'}</span>
          </button>

          {canMutate && activeTab === 'VEHICLES' && (
            <button
              type="button"
              onClick={handleOpenCreateVehicle}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl text-xs shadow-xs hover:bg-[#00b395] transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Vehicle Master</span>
            </button>
          )}

          {canMutate && activeTab === 'YACHTS' && (
            <button
              type="button"
              onClick={handleOpenCreateYacht}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl text-xs shadow-xs hover:bg-[#00b395] transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Yacht Master</span>
            </button>
          )}

          {canMutate && activeTab === 'FERRIES' && (
            <button
              type="button"
              onClick={handleOpenCreateFerry}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl text-xs shadow-xs hover:bg-[#00b395] transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Ferry / Vessel Master</span>
            </button>
          )}
        </div>
      </div>

      {/* Navigation Tabs & Search / Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 w-fit overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => handleSelectTab('VEHICLES')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'VEHICLES'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Car className="w-4 h-4 text-emerald-600" />
            <span>Vehicles ({vehicles.length})</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('YACHTS')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'YACHTS'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Ship className="w-4 h-4 text-blue-600" />
            <span>Yachts ({yachts.length})</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('FERRIES')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'FERRIES'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Anchor className="w-4 h-4 text-cyan-600" />
            <span>Ferries & Vessels ({ferries.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-none sm:w-64 min-w-[200px]">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${activeTab.toLowerCase()}...`}
              className="w-full pl-9 pr-8 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#00C6A6]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-700">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <select
              aria-label="Filter by Status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="INACTIVE">INACTIVE</option>
              <option value="MAINTENANCE">MAINTENANCE</option>
            </select>
          </div>

          {destinationFilterOptions.length > 0 && (
            <select
              aria-label="Filter by Destination"
              value={destinationFilter}
              onChange={(e) => setDestinationFilter(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#00C6A6] cursor-pointer"
            >
              <option value="ALL">All Destinations</option>
              {destinationFilterOptions.map(d => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          )}

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('ALL');
                setDestinationFilter('ALL');
              }}
              className="px-2.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* FIRESTORE SYNC ERROR BANNER */}
      {effectiveLoadError && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-rose-900">Firestore Sync Error ({activeCollectionName})</div>
              <div className="text-rose-700 mt-0.5">{effectiveLoadError}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={isHydrating}
            className="px-3 py-1.5 bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 rounded-xl font-semibold text-xs cursor-pointer shrink-0 disabled:opacity-60"
          >
            {isHydrating ? 'Retrying...' : 'Retry Sync'}
          </button>
        </div>
      )}

      {/* 1. VEHICLES TABLE */}
      {activeTab === 'VEHICLES' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-xs">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px]">
              <tr>
                <th className="p-3.5">Vehicle Name & Model</th>
                <th className="p-3.5">Classification</th>
                <th className="p-3.5">Capacity</th>
                <th className="p-3.5">Luggage</th>
                <th className="p-3.5">Hub / Destination</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredVehicles.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-500">
                    {isHydrating && vehicles.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <RefreshCw className="w-5 h-5 animate-spin text-[#008972]" />
                        <span className="font-semibold text-slate-700">Loading authoritative vehicle inventory...</span>
                      </div>
                    ) : vehicles.length === 0 && effectiveLoadError ? (
                      <div className="flex flex-col items-center gap-2">
                        <AlertCircle className="w-6 h-6 text-rose-500" />
                        <span className="font-semibold text-rose-800">Unable to load vehicle records from Firestore.</span>
                        <span className="text-[11px] text-rose-600 max-w-md">{effectiveLoadError}</span>
                        <button
                          type="button"
                          onClick={() => void handleManualRefresh()}
                          className="mt-1 px-3 py-1.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl font-semibold text-xs hover:bg-rose-100 cursor-pointer"
                        >
                          Retry Loading Vehicles
                        </button>
                      </div>
                    ) : vehicles.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <Car className="w-6 h-6 text-slate-300" />
                        <span className="font-semibold text-slate-700">No vehicle master records found.</span>
                        <span className="text-[11px] text-slate-400">
                          Click &ldquo;Add Vehicle Master&rdquo; to register an operational fleet vehicle.
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-amber-500" />
                        <span className="font-semibold text-slate-700">No vehicles match your search or filter criteria.</span>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filteredVehicles.map(veh => (
                  <tr key={veh.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-3.5">
                      <div className="font-bold text-slate-900">{veh.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        ID: {veh.id}
                        {veh.model ? ` • ${veh.model}` : ''}
                      </div>
                    </td>
                    <td className="p-3.5">
                      <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded font-medium text-[11px]">
                        {veh.classification || veh.type || '—'}
                      </span>
                    </td>
                    <td className="p-3.5 font-bold text-emerald-700 whitespace-nowrap">
                      {veh.seatingCapacity} Seats
                    </td>
                    <td className="p-3.5 text-slate-600 whitespace-nowrap">
                      {veh.luggageCapacity !== undefined && veh.luggageCapacity !== null
                        ? `${veh.luggageCapacity} Bags`
                        : '—'}
                    </td>
                    <td className="p-3.5 text-slate-600">
                      <div className="flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>
                          {veh.hubName || veh.destinationName || 'National'}
                          {veh.hubName && veh.destinationName ? ` (${veh.destinationName})` : ''}
                        </span>
                      </div>
                    </td>
                    <td className="p-3.5">
                      <span className={`${getStatusBadgeClasses(veh.status)} px-2 py-0.5 rounded-full text-[10px] font-bold`}>
                        {veh.status || 'ACTIVE'}
                      </span>
                    </td>
                    <td className="p-3.5 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setViewingVehicle(veh)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-teal-50 cursor-pointer"
                          title="View Vehicle Details"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {canMutate && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenEditVehicle(veh)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                              title="Edit Vehicle"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget({ kind: 'VEHICLE', id: veh.id, name: veh.name })}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                              title="Delete Vehicle"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 2. YACHTS TABLE */}
      {activeTab === 'YACHTS' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-xs">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px]">
              <tr>
                <th className="p-3.5">Yacht Name & Model</th>
                <th className="p-3.5">Classification</th>
                <th className="p-3.5">Max Guest Capacity</th>
                <th className="p-3.5">Length / Dimensions</th>
                <th className="p-3.5">Home Port / Hub</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredYachts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-500">
                    {isHydrating && yachts.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <RefreshCw className="w-5 h-5 animate-spin text-blue-600" />
                        <span className="font-semibold text-slate-700">Loading authoritative yacht inventory...</span>
                      </div>
                    ) : yachts.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <Ship className="w-6 h-6 text-slate-300" />
                        <span className="font-semibold text-slate-700">No yacht master records found.</span>
                        <span className="text-[11px] text-slate-400">
                          Click &ldquo;Add Yacht Master&rdquo; to register a charter yacht.
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-amber-500" />
                        <span className="font-semibold text-slate-700">No yachts match your search or filter criteria.</span>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filteredYachts.map(yacht => (
                  <tr key={yacht.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-3.5">
                      <div className="font-bold text-slate-900">{yacht.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        ID: {yacht.id}
                        {yacht.model ? ` • ${yacht.model}` : ''}
                      </div>
                    </td>
                    <td className="p-3.5">
                      <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded font-medium text-[11px]">
                        {yacht.classification || yacht.type || '—'}
                      </span>
                    </td>
                    <td className="p-3.5 font-bold text-blue-700 whitespace-nowrap">
                      {yacht.capacity} Guests
                    </td>
                    <td className="p-3.5 text-slate-600 font-mono text-[11px]">
                      {yacht.length || yacht.dimensions || '—'}
                    </td>
                    <td className="p-3.5 text-slate-600">
                      <div className="flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>{yacht.hubName || yacht.destinationName || 'Marine Basin'}</span>
                      </div>
                    </td>
                    <td className="p-3.5">
                      <span className={`${getStatusBadgeClasses(yacht.status)} px-2 py-0.5 rounded-full text-[10px] font-bold`}>
                        {yacht.status || 'ACTIVE'}
                      </span>
                    </td>
                    <td className="p-3.5 text-right">
                      {canMutate && (
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setFormError(null);
                              setIsEditingExisting(true);
                              setEditingYacht({ ...yacht });
                              setEditingVehicle(null);
                              setEditingFerry(null);
                              setIsModalOpen(true);
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                            title="Edit Yacht"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget({ kind: 'YACHT', id: yacht.id, name: yacht.name })}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            title="Delete Yacht"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 3. FERRIES TABLE */}
      {activeTab === 'FERRIES' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-xs">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px]">
              <tr>
                <th className="p-3.5">Ferry / Vessel Name</th>
                <th className="p-3.5">Vessel Class</th>
                <th className="p-3.5">Route</th>
                <th className="p-3.5">Passenger Capacity</th>
                <th className="p-3.5">Operator</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredFerries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-500">
                    {isHydrating && ferries.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <RefreshCw className="w-5 h-5 animate-spin text-cyan-600" />
                        <span className="font-semibold text-slate-700">Loading authoritative ferry &amp; vessel inventory...</span>
                      </div>
                    ) : ferries.length === 0 ? (
                      <div className="flex flex-col items-center gap-2">
                        <Anchor className="w-6 h-6 text-slate-300" />
                        <span className="font-semibold text-slate-700">No ferry / vessel master records found.</span>
                        <span className="text-[11px] text-slate-400">
                          Click &ldquo;Add Ferry / Vessel Master&rdquo; to register a maritime passenger vessel.
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-amber-500" />
                        <span className="font-semibold text-slate-700">No ferries match your search or filter criteria.</span>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filteredFerries.map(ferry => (
                  <tr key={ferry.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-3.5">
                      <div className="font-bold text-slate-900">{ferry.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">ID: {ferry.id}</div>
                    </td>
                    <td className="p-3.5">
                      <span className="bg-cyan-50 text-cyan-700 px-2 py-0.5 rounded font-medium text-[11px]">
                        {ferry.vesselClass || ferry.type || '—'}
                      </span>
                    </td>
                    <td className="p-3.5 font-medium text-slate-800">
                      {ferry.route || '—'}
                    </td>
                    <td className="p-3.5 font-bold text-cyan-700 whitespace-nowrap">
                      {ferry.capacity} Passengers
                    </td>
                    <td className="p-3.5 text-slate-600">
                      {ferry.operator || 'Official Line'}
                    </td>
                    <td className="p-3.5">
                      <span className={`${getStatusBadgeClasses(ferry.status)} px-2 py-0.5 rounded-full text-[10px] font-bold`}>
                        {ferry.status || 'ACTIVE'}
                      </span>
                    </td>
                    <td className="p-3.5 text-right">
                      {canMutate && (
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setFormError(null);
                              setIsEditingExisting(true);
                              setEditingFerry({ ...ferry });
                              setEditingVehicle(null);
                              setEditingYacht(null);
                              setIsModalOpen(true);
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                            title="Edit Ferry"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget({ kind: 'FERRY', id: ferry.id, name: ferry.name })}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            title="Delete Ferry"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* VEHICLE DETAIL VIEW MODAL */}
      {viewingVehicle && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3 gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-slate-900">{viewingVehicle.name}</h3>
                  <span className={`${getStatusBadgeClasses(viewingVehicle.status)} px-2 py-0.5 rounded-full text-[10px] font-bold`}>
                    {viewingVehicle.status || 'ACTIVE'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                  Master ID: {viewingVehicle.id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingVehicle(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block">Model Specification</span>
                <span className="font-semibold text-slate-900">{viewingVehicle.model || '—'}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block">Manufacturer / Type</span>
                <span className="font-semibold text-slate-900">
                  {[viewingVehicle.manufacturer, viewingVehicle.type].filter(Boolean).join(' • ') || '—'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5 sm:col-span-2">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block">Vehicle Classification</span>
                <span className="font-semibold text-slate-900">{viewingVehicle.classification || '—'}</span>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-emerald-700 flex items-center gap-1">
                  <Users className="w-3 h-3" /> Seating Capacity
                </span>
                <span className="font-bold text-emerald-900 text-sm">{viewingVehicle.seatingCapacity} Passengers</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                  <Briefcase className="w-3 h-3" /> Luggage Capacity
                </span>
                <span className="font-bold text-slate-900 text-sm">
                  {viewingVehicle.luggageCapacity !== undefined && viewingVehicle.luggageCapacity !== null
                    ? `${viewingVehicle.luggageCapacity} Standard Suitcases`
                    : '—'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> Destination / City Hub
                </span>
                <span className="font-semibold text-slate-900">
                  {[viewingVehicle.destinationName || viewingVehicle.destinationId, viewingVehicle.hubName || viewingVehicle.hubId]
                    .filter(Boolean)
                    .join(' • ') || 'National Fleet'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                  <Building2 className="w-3 h-3" /> Assigned Supplier
                </span>
                <span className="font-semibold text-slate-900">
                  {viewingVehicle.supplierName || viewingVehicle.supplierId || 'Unassigned'}
                </span>
              </div>
              {viewingVehicle.notes && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5 sm:col-span-2">
                  <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                    <FileText className="w-3 h-3" /> Operational Notes
                  </span>
                  <p className="text-slate-700 whitespace-pre-wrap">{viewingVehicle.notes}</p>
                </div>
              )}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Created At
                </span>
                <span className="font-mono text-[11px] text-slate-700">{formatIsoTimestamp(viewingVehicle.createdAt)}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-0.5">
                <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Last Updated
                </span>
                <span className="font-mono text-[11px] text-slate-700">
                  {formatIsoTimestamp(viewingVehicle.updatedAt)}
                  {(viewingVehicle as any).updatedByEmail ? ` (${(viewingVehicle as any).updatedByEmail})` : ''}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100 text-[11px] text-slate-400">
              <div className="flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#008972]" />
                <span>Synced record: master_vehicles/{viewingVehicle.id}</span>
              </div>
              <div className="flex items-center gap-2">
                {canMutate && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewingVehicle;
                      setViewingVehicle(null);
                      handleOpenEditVehicle(target);
                    }}
                    className="px-3.5 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl text-xs hover:bg-[#00b395] cursor-pointer"
                  >
                    Edit Vehicle
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewingVehicle(null)}
                  className="px-3.5 py-2 border border-slate-200 rounded-xl font-semibold text-slate-600 hover:bg-slate-50 text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CREATE / EDIT MODAL EDITOR */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingVehicle && (isEditingExisting ? 'Edit Vehicle Master Asset' : 'Add Vehicle Master Asset')}
                  {editingYacht && (isEditingExisting ? 'Edit Yacht Master Asset' : 'Add Yacht Master Asset')}
                  {editingFerry && (isEditingExisting ? 'Edit Ferry / Vessel Master Asset' : 'Add Ferry / Vessel Master Asset')}
                </h3>
                {editingVehicle?.id && (
                  <p className="text-[11px] text-slate-500 font-mono">
                    Asset ID: {editingVehicle.id}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setIsModalOpen(false);
                  setFormError(null);
                }}
                className="text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {/* Vehicle Form */}
            {editingVehicle && (
              <form onSubmit={handleSaveVehicle} className="space-y-3 text-xs text-slate-800">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Vehicle Name *</label>
                    <input
                      type="text"
                      required
                      value={editingVehicle.name || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, name: e.target.value })}
                      placeholder="e.g. Toyota Alphard Executive MPV"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Model Specification *</label>
                    <input
                      type="text"
                      required
                      value={editingVehicle.model || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, model: e.target.value })}
                      placeholder="e.g. Toyota Alphard (7-Seater)"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Manufacturer</label>
                    <input
                      type="text"
                      value={editingVehicle.manufacturer || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, manufacturer: e.target.value })}
                      placeholder="e.g. Toyota"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Vehicle Type</label>
                    <input
                      type="text"
                      value={editingVehicle.type || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, type: e.target.value })}
                      placeholder="e.g. Executive MPV"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Operational Status *</label>
                    <select
                      value={editingVehicle.status || 'ACTIVE'}
                      onChange={e => setEditingVehicle({ ...editingVehicle, status: e.target.value as VehicleMaster['status'] })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-semibold"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                      <option value="MAINTENANCE">MAINTENANCE</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Classification</label>
                    <select
                      value={editingVehicle.classification || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, classification: e.target.value })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      {editingVehicle.classification &&
                        !VEHICLE_CLASSIFICATION_OPTIONS.includes(editingVehicle.classification) && (
                          <option value={editingVehicle.classification}>
                            {editingVehicle.classification}
                          </option>
                        )}
                      {VEHICLE_CLASSIFICATION_OPTIONS.map(opt => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Seating Capacity *</label>
                    <input
                      type="number"
                      required
                      min="1"
                      max="100"
                      value={editingVehicle.seatingCapacity ?? 7}
                      onChange={e => setEditingVehicle({ ...editingVehicle, seatingCapacity: Number(e.target.value) })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-bold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Luggage Capacity</label>
                    <input
                      type="number"
                      min="0"
                      value={editingVehicle.luggageCapacity ?? 4}
                      onChange={e => setEditingVehicle({ ...editingVehicle, luggageCapacity: Number(e.target.value) })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Destination</label>
                    <select
                      value={editingVehicle.destinationId || ''}
                      onChange={e => {
                        const nextDestId = e.target.value;
                        const dest = destinations.find(d => d.id === nextDestId);
                        const matchingHubs = cityHubs.filter(h => h.destinationId === nextDestId);
                        const keepHub = matchingHubs.find(h => h.id === editingVehicle.hubId);
                        setEditingVehicle({
                          ...editingVehicle,
                          destinationId: nextDestId,
                          destinationName: dest?.name || '',
                          hubId: keepHub ? keepHub.id : (matchingHubs[0]?.id || ''),
                          hubName: keepHub ? keepHub.name : (matchingHubs[0]?.name || '')
                        });
                      }}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">-- Global / Unassigned --</option>
                      {editingVehicle.destinationId &&
                        !destinations.some(d => d.id === editingVehicle.destinationId) && (
                          <option value={editingVehicle.destinationId}>
                            {editingVehicle.destinationName || editingVehicle.destinationId}
                          </option>
                        )}
                      {destinations.map(d => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">City Hub</label>
                    <select
                      value={editingVehicle.hubId || ''}
                      onChange={e => {
                        const hub = cityHubs.find(h => h.id === e.target.value);
                        setEditingVehicle({
                          ...editingVehicle,
                          hubId: e.target.value,
                          hubName: hub?.name || ''
                        });
                      }}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">-- Choose Hub --</option>
                      {editingVehicle.hubId &&
                        !cityHubs.some(
                          h => h.id === editingVehicle.hubId && (!editingVehicle.destinationId || h.destinationId === editingVehicle.destinationId)
                        ) && (
                          <option value={editingVehicle.hubId}>
                            {editingVehicle.hubName || editingVehicle.hubId}
                          </option>
                        )}
                      {cityHubs
                        .filter(h => !editingVehicle.destinationId || h.destinationId === editingVehicle.destinationId)
                        .map(h => (
                          <option key={h.id} value={h.id}>{h.name}</option>
                        ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Supplier</label>
                    <select
                      value={editingVehicle.supplierId || ''}
                      onChange={e => {
                        const sup = suppliers.find(s => s.id === e.target.value);
                        setEditingVehicle({
                          ...editingVehicle,
                          supplierId: e.target.value,
                          supplierName: sup?.name || ''
                        });
                      }}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">-- Unassigned Supplier --</option>
                      {editingVehicle.supplierId &&
                        !suppliers.some(s => s.id === editingVehicle.supplierId) && (
                          <option value={editingVehicle.supplierId}>
                            {editingVehicle.supplierName || editingVehicle.supplierId}
                          </option>
                        )}
                      {suppliers.map(s => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Operational Notes</label>
                    <input
                      type="text"
                      value={editingVehicle.notes || ''}
                      onChange={e => setEditingVehicle({ ...editingVehicle, notes: e.target.value })}
                      placeholder="Optional fleet & dispatch notes"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => {
                      setIsModalOpen(false);
                      setFormError(null);
                    }}
                    className="px-4 py-2 border border-slate-200 rounded-xl font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl hover:bg-[#00b395] cursor-pointer disabled:opacity-60"
                  >
                    {isSaving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {isSaving
                        ? (isEditingExisting ? 'Updating...' : 'Saving...')
                        : (isEditingExisting ? 'Update Vehicle' : 'Save Vehicle')}
                    </span>
                  </button>
                </div>
              </form>
            )}

            {/* Yacht Form */}
            {editingYacht && (
              <form onSubmit={handleSaveYacht} className="space-y-3 text-xs text-slate-800">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Yacht Name *</label>
                    <input
                      type="text"
                      required
                      value={editingYacht.name || ''}
                      onChange={e => setEditingYacht({ ...editingYacht, name: e.target.value })}
                      placeholder="e.g. Ocean Pearl (Azimut 66 Flybridge)"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Model Specification *</label>
                    <input
                      type="text"
                      required
                      value={editingYacht.model || ''}
                      onChange={e => setEditingYacht({ ...editingYacht, model: e.target.value })}
                      placeholder="e.g. Azimut 66 Flybridge Luxury Yacht"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Classification</label>
                    <select
                      value={editingYacht.classification || ''}
                      onChange={e => setEditingYacht({ ...editingYacht, classification: e.target.value })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      {editingYacht.classification &&
                        !YACHT_CLASSIFICATION_OPTIONS.includes(editingYacht.classification) && (
                          <option value={editingYacht.classification}>
                            {editingYacht.classification}
                          </option>
                        )}
                      {YACHT_CLASSIFICATION_OPTIONS.map(opt => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Max Guest Capacity *</label>
                    <input
                      type="number"
                      required
                      min="1"
                      max="100"
                      value={editingYacht.capacity ?? 12}
                      onChange={e => setEditingYacht({ ...editingYacht, capacity: Number(e.target.value) })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-bold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Length / Dimensions</label>
                    <input
                      type="text"
                      value={editingYacht.length || ''}
                      onChange={e => setEditingYacht({ ...editingYacht, length: e.target.value, dimensions: e.target.value })}
                      placeholder="e.g. 66 ft / 20.8 m"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Destination</label>
                    <select
                      value={editingYacht.destinationId || ''}
                      onChange={e => {
                        const dest = destinations.find(d => d.id === e.target.value);
                        const matchingHubs = cityHubs.filter(h => h.destinationId === e.target.value);
                        setEditingYacht({
                          ...editingYacht,
                          destinationId: e.target.value,
                          destinationName: dest?.name || '',
                          hubId: matchingHubs[0]?.id || '',
                          hubName: matchingHubs[0]?.name || ''
                        });
                      }}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">-- Global / Unassigned --</option>
                      {destinations.map(d => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Home Port / Hub</label>
                    <select
                      value={editingYacht.hubId || ''}
                      onChange={e => {
                        const hub = cityHubs.find(h => h.id === e.target.value);
                        setEditingYacht({
                          ...editingYacht,
                          hubId: e.target.value,
                          hubName: hub?.name || ''
                        });
                      }}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">-- Choose Hub --</option>
                      {cityHubs
                        .filter(h => !editingYacht.destinationId || h.destinationId === editingYacht.destinationId)
                        .map(h => (
                          <option key={h.id} value={h.id}>{h.name}</option>
                        ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Status</label>
                    <select
                      value={editingYacht.status || 'ACTIVE'}
                      onChange={e => setEditingYacht({ ...editingYacht, status: e.target.value as YachtMaster['status'] })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-semibold"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                      <option value="MAINTENANCE">MAINTENANCE</option>
                    </select>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => {
                      setIsModalOpen(false);
                      setFormError(null);
                    }}
                    className="px-4 py-2 border border-slate-200 rounded-xl font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl hover:bg-[#00b395] cursor-pointer disabled:opacity-60"
                  >
                    {isSaving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {isSaving
                        ? (isEditingExisting ? 'Updating...' : 'Saving...')
                        : (isEditingExisting ? 'Update Yacht' : 'Save Yacht')}
                    </span>
                  </button>
                </div>
              </form>
            )}

            {/* Ferry Form */}
            {editingFerry && (
              <form onSubmit={handleSaveFerry} className="space-y-3 text-xs text-slate-800">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Ferry / Vessel Name *</label>
                    <input
                      type="text"
                      required
                      value={editingFerry.name || ''}
                      onChange={e => setEditingFerry({ ...editingFerry, name: e.target.value })}
                      placeholder="e.g. JR Miyajima Ferry (Nanaura Maru)"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Route *</label>
                    <input
                      type="text"
                      required
                      value={editingFerry.route || ''}
                      onChange={e => setEditingFerry({ ...editingFerry, route: e.target.value })}
                      placeholder="e.g. Miyajimaguchi ↔ Miyajima Island"
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Passenger Capacity *</label>
                    <input
                      type="number"
                      required
                      min="1"
                      value={editingFerry.capacity ?? 500}
                      onChange={e => setEditingFerry({ ...editingFerry, capacity: Number(e.target.value) })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-bold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Operator</label>
                    <input
                      type="text"
                      value={editingFerry.operator || ''}
                      onChange={e => setEditingFerry({ ...editingFerry, operator: e.target.value })}
                      placeholder="e.g. JR West Miyajima Ferry Co."
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-700">Status</label>
                    <select
                      value={editingFerry.status || 'ACTIVE'}
                      onChange={e => setEditingFerry({ ...editingFerry, status: e.target.value as FerryMaster['status'] })}
                      className="w-full p-2 border border-slate-200 rounded-lg text-xs font-semibold"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                      <option value="MAINTENANCE">MAINTENANCE</option>
                    </select>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => {
                      setIsModalOpen(false);
                      setFormError(null);
                    }}
                    className="px-4 py-2 border border-slate-200 rounded-xl font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="flex items-center gap-1.5 px-4 py-2 bg-[#00C6A6] text-slate-950 font-bold rounded-xl hover:bg-[#00b395] cursor-pointer disabled:opacity-60"
                  >
                    {isSaving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {isSaving
                        ? (isEditingExisting ? 'Updating...' : 'Saving...')
                        : (isEditingExisting ? 'Update Ferry / Vessel' : 'Save Ferry / Vessel')}
                    </span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* IN-APP DELETE CONFIRMATION MODAL (IFRAME-SAFE, NO window.confirm) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-rose-50 text-rose-600 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Delete {deleteTarget.kind === 'VEHICLE' ? 'Vehicle' : deleteTarget.kind === 'YACHT' ? 'Yacht' : 'Ferry / Vessel'} Master?
                </h3>
                <p className="text-xs text-slate-600">
                  Are you sure you want to remove <strong>{deleteTarget.name}</strong> (<span className="font-mono">{deleteTarget.id}</span>) from Authoritative Operational Master Inventory? Historical booking and quotation snapshots referencing this ID remain preserved.
                </p>
              </div>
            </div>

            {deleteError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="flex items-center gap-1.5 px-4 py-2 bg-rose-600 text-white rounded-xl text-xs font-bold hover:bg-rose-700 cursor-pointer disabled:opacity-60"
              >
                {isDeleting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{isDeleting ? 'Deleting...' : 'Confirm Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
