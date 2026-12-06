import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db as firestoreDb } from './firebase';

/**
 * Stable, authoritative Section IDs for the Admin CMS Home Business Command Centre.
 * Reordering or toggling width/collapse NEVER creates duplicate widgets or mutates data.
 */
export type DashboardSectionId =
  | 'key_business_metrics'
  | 'b2b_agent_activity'
  | 'needs_attention'
  | 'business_performance'
  | 'financial_snapshot'
  | 'operational_horizon'
  | 'team_workload'
  | 'quick_actions'
  | 'quotation_operations'
  | 'audit_stream';

export type DashboardColumnSpan = 'full' | 'half';

export interface DashboardSectionDefinition {
  id: DashboardSectionId;
  title: string;
  description: string;
  defaultColumnSpan: DashboardColumnSpan;
  defaultExpanded: boolean;
  /** Recommends full-width for dense tables/charts while still allowing explicit Admin half-width override */
  denseDataVisual?: boolean;
}

export interface DashboardSectionLayoutItem {
  sectionId: DashboardSectionId;
  order: number;
  columnSpan: DashboardColumnSpan;
  isExpanded: boolean;
}

export interface DashboardLayoutConfig {
  layoutVersion: number;
  sections: DashboardSectionLayoutItem[];
  updatedAt: string;
  updatedByUid: string;
}

export interface DashboardLayoutRow {
  rowKey: string;
  isTwoColumn: boolean;
  items: DashboardSectionLayoutItem[];
}

export const DASHBOARD_LAYOUT_VERSION = 1;
const LOCAL_STORAGE_PREFIX = 'theunbound_admin_dashboard_layout_v1_';

export const DASHBOARD_SECTION_DEFINITIONS: ReadonlyArray<DashboardSectionDefinition> = Object.freeze([
  {
    id: 'key_business_metrics',
    title: 'Operations & Business Command Centre',
    description: 'Authoritative business KPIs, transactional volumes, confirmed revenue, and partner health.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'b2b_agent_activity',
    title: 'B2B Agent Activity & Performance',
    description: 'Monitor live agent activity, account registrations and booking performance.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'needs_attention',
    title: 'Needs Attention',
    description: 'Actionable exceptions grouped by urgency with direct record navigation.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'business_performance',
    title: 'Business Performance & Conversion Funnel',
    description: 'Unified interval reporting across demand trajectory, lead-to-booking funnel, and rankings.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'financial_snapshot',
    title: 'Authoritative Financial Snapshot',
    description: 'Confirmed booking value, verified receipts, outstanding balances, and instalment due schedule.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'operational_horizon',
    title: 'Operational Horizon & Ground Dispatch Desk',
    description: 'Scheduled service items synced to Product Management categories and supplier confirmations.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'team_workload',
    title: 'Team Workload & Operational Task Backlog',
    description: 'Individual internal team member distribution across pending leads, total leads, bookings, and tasks.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: true
  },
  {
    id: 'quick_actions',
    title: 'Quick Action Launchpad',
    description: 'Grouped shortcuts to core Admin CMS execution modules.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: false
  },
  {
    id: 'quotation_operations',
    title: 'Quotation Operations Launchpad',
    description: 'Searchable quotation actions, proposal previews, PDF/WhatsApp dispatch, and booking conversion.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: false
  },
  {
    id: 'audit_stream',
    title: 'Live Operational Audit Stream',
    description: 'Authoritative transaction logs, pricing overrides, and operational status changes.',
    defaultColumnSpan: 'full',
    defaultExpanded: true,
    denseDataVisual: false
  }
]);

export const DASHBOARD_SECTION_MAP: Record<DashboardSectionId, DashboardSectionDefinition> =
  DASHBOARD_SECTION_DEFINITIONS.reduce((acc, def) => {
    acc[def.id] = def;
    return acc;
  }, {} as Record<DashboardSectionId, DashboardSectionDefinition>);

const VALID_SECTION_ID_SET = new Set<string>(DASHBOARD_SECTION_DEFINITIONS.map((d) => d.id));

/**
 * Generates the default full-width-first dashboard layout configuration.
 */
export function createDefaultDashboardLayoutConfig(uid = 'anonymous'): DashboardLayoutConfig {
  return {
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    sections: DASHBOARD_SECTION_DEFINITIONS.map((def, idx) => ({
      sectionId: def.id,
      order: idx,
      columnSpan: def.defaultColumnSpan,
      isExpanded: def.defaultExpanded
    })),
    updatedAt: new Date().toISOString(),
    updatedByUid: uid || 'anonymous'
  };
}

/**
 * Normalizes and validates any persisted layout configuration:
 * - Deduplicates stable section IDs
 * - Strips unknown IDs
 * - Appends any newly added sections at the end using their full-width default
 * - Re-indexes `order` strictly from 0..N-1
 */
export function normalizeDashboardLayoutConfig(
  raw: unknown,
  fallbackUid = 'anonymous'
): DashboardLayoutConfig {
  const defaults = createDefaultDashboardLayoutConfig(fallbackUid);
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const obj = raw as Record<string, any>;
  const rawSections = Array.isArray(obj.sections) ? obj.sections : [];
  const seen = new Set<DashboardSectionId>();
  const normalized: DashboardSectionLayoutItem[] = [];

  const sortedRaw = [...rawSections]
    .filter((item) => item && typeof item === 'object' && VALID_SECTION_ID_SET.has(String(item.sectionId)))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : 999;
      const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : 999;
      return ao - bo;
    });

  for (const item of sortedRaw) {
    const id = item.sectionId as DashboardSectionId;
    if (seen.has(id)) continue;
    seen.add(id);
    const def = DASHBOARD_SECTION_MAP[id];
    const span: DashboardColumnSpan = item.columnSpan === 'half' ? 'half' : 'full';
    const isExpanded = typeof item.isExpanded === 'boolean' ? item.isExpanded : def.defaultExpanded;
    normalized.push({
      sectionId: id,
      order: normalized.length,
      columnSpan: span,
      isExpanded
    });
  }

  // Append any missing canonical sections with their defaults
  for (const def of DASHBOARD_SECTION_DEFINITIONS) {
    if (!seen.has(def.id)) {
      seen.add(def.id);
      normalized.push({
        sectionId: def.id,
        order: normalized.length,
        columnSpan: def.defaultColumnSpan,
        isExpanded: def.defaultExpanded
      });
    }
  }

  return {
    layoutVersion:
      typeof obj.layoutVersion === 'number' && obj.layoutVersion >= 1
        ? obj.layoutVersion
        : DASHBOARD_LAYOUT_VERSION,
    sections: normalized.map((s, idx) => ({ ...s, order: idx })),
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
    updatedByUid: typeof obj.updatedByUid === 'string' && obj.updatedByUid ? obj.updatedByUid : fallbackUid
  };
}

/**
 * Pure reorder helper supporting Move Up, Move Down, and Drag-and-Drop target placement.
 */
export function reorderDashboardSections(
  config: DashboardLayoutConfig,
  sectionId: DashboardSectionId,
  targetIndex: number,
  actorUid?: string
): DashboardLayoutConfig {
  const ordered = [...config.sections].sort((a, b) => a.order - b.order);
  const currentIdx = ordered.findIndex((s) => s.sectionId === sectionId);
  if (currentIdx === -1) return config;

  const clampedTarget = Math.max(0, Math.min(ordered.length - 1, targetIndex));
  if (clampedTarget === currentIdx) return config;

  const [moved] = ordered.splice(currentIdx, 1);
  ordered.splice(clampedTarget, 0, moved);

  return {
    ...config,
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    sections: ordered.map((s, idx) => ({ ...s, order: idx })),
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid || config.updatedByUid
  };
}

export function moveDashboardSectionByDelta(
  config: DashboardLayoutConfig,
  sectionId: DashboardSectionId,
  delta: -1 | 1,
  actorUid?: string
): DashboardLayoutConfig {
  const ordered = [...config.sections].sort((a, b) => a.order - b.order);
  const idx = ordered.findIndex((s) => s.sectionId === sectionId);
  if (idx === -1) return config;
  return reorderDashboardSections(config, sectionId, idx + delta, actorUid);
}

export function setDashboardSectionColumnSpan(
  config: DashboardLayoutConfig,
  sectionId: DashboardSectionId,
  columnSpan: DashboardColumnSpan,
  actorUid?: string
): DashboardLayoutConfig {
  return {
    ...config,
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    sections: config.sections.map((s) =>
      s.sectionId === sectionId ? { ...s, columnSpan } : s
    ),
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid || config.updatedByUid
  };
}

export function toggleDashboardSectionExpanded(
  config: DashboardLayoutConfig,
  sectionId: DashboardSectionId,
  explicitState?: boolean,
  actorUid?: string
): DashboardLayoutConfig {
  return {
    ...config,
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    sections: config.sections.map((s) =>
      s.sectionId === sectionId
        ? { ...s, isExpanded: typeof explicitState === 'boolean' ? explicitState : !s.isExpanded }
        : s
    ),
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid || config.updatedByUid
  };
}

export function setAllDashboardSectionsExpanded(
  config: DashboardLayoutConfig,
  isExpanded: boolean,
  actorUid?: string
): DashboardLayoutConfig {
  return {
    ...config,
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    sections: config.sections.map((s) => ({ ...s, isExpanded })),
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid || config.updatedByUid
  };
}

/**
 * Groups ordered sections into explicit responsive layout rows:
 * - Full-width sections always occupy their own dedicated row (`isTwoColumn: false`).
 * - Two consecutive half-width sections pair side-by-side (`isTwoColumn: true`, 2 items).
 * - A lone half-width section renders in a 2-column grid slot (`isTwoColumn: true`, 1 item)
 *   so it never stretches or distorts unexpectedly into full width.
 */
export function buildDashboardLayoutRows(sections: DashboardSectionLayoutItem[]): DashboardLayoutRow[] {
  const ordered = [...sections].sort((a, b) => a.order - b.order);
  const rows: DashboardLayoutRow[] = [];

  let idx = 0;
  while (idx < ordered.length) {
    const current = ordered[idx];
    if (current.columnSpan === 'full') {
      rows.push({
        rowKey: `row-full-${current.sectionId}`,
        isTwoColumn: false,
        items: [current]
      });
      idx += 1;
    } else {
      const next = ordered[idx + 1];
      if (next && next.columnSpan === 'half') {
        rows.push({
          rowKey: `row-pair-${current.sectionId}-${next.sectionId}`,
          isTwoColumn: true,
          items: [current, next]
        });
        idx += 2;
      } else {
        rows.push({
          rowKey: `row-half-${current.sectionId}`,
          isTwoColumn: true,
          items: [current]
        });
        idx += 1;
      }
    }
  }

  return rows;
}

/**
 * Compares two layout configs ignoring timestamp differences to detect unsaved layout edits.
 */
export function areDashboardLayoutsEqual(a: DashboardLayoutConfig, b: DashboardLayoutConfig): boolean {
  if (a.sections.length !== b.sections.length) return false;
  for (let i = 0; i < a.sections.length; i++) {
    const sa = a.sections[i];
    const sb = b.sections[i];
    if (
      sa.sectionId !== sb.sectionId ||
      sa.order !== sb.order ||
      sa.columnSpan !== sb.columnSpan ||
      sa.isExpanded !== sb.isExpanded
    ) {
      return false;
    }
  }
  return true;
}

// ============================================================================
// PERSISTENCE LAYER (LOCAL CACHE + FIRESTORE USER PROFILE PREFERENCE)
// ============================================================================

export function loadLocalDashboardLayout(uid?: string | null): DashboardLayoutConfig | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`${LOCAL_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return normalizeDashboardLayoutConfig(parsed, uid);
  } catch {
    return null;
  }
}

export function saveLocalDashboardLayout(uid: string | null | undefined, config: DashboardLayoutConfig): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    const sanitized = normalizeDashboardLayoutConfig(config, uid);
    window.localStorage.setItem(`${LOCAL_STORAGE_PREFIX}${uid}`, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors in restricted browsers
  }
}

/**
 * Loads the persisted Admin CMS Home layout configuration from the authenticated
 * user's Firestore profile (`/users/{uid}.adminDashboardLayout`), reconciling cleanly
 * with local cache by `updatedAt` timestamp so preferences survive refresh, logout, and login.
 */
export async function loadDashboardLayoutPreferenceAsync(
  uid?: string | null
): Promise<{ config: DashboardLayoutConfig; source: 'firestore' | 'local' | 'default' }> {
  const cleanUid = String(uid || '').trim();
  const local = loadLocalDashboardLayout(cleanUid);

  if (!cleanUid) {
    return { config: createDefaultDashboardLayoutConfig('anonymous'), source: 'default' };
  }

  try {
    const userRef = doc(firestoreDb, 'users', cleanUid);
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data() as Record<string, any>;
      if (data && data.adminDashboardLayout) {
        const remote = normalizeDashboardLayoutConfig(data.adminDashboardLayout, cleanUid);
        // Prefer the more recent timestamp if local also exists
        if (local && local.updatedAt > remote.updatedAt) {
          return { config: local, source: 'local' };
        }
        saveLocalDashboardLayout(cleanUid, remote);
        return { config: remote, source: 'firestore' };
      }
    }
  } catch (err) {
    console.warn('[DashboardLayoutService] Could not load remote layout preference from Firestore; using local cache:', err);
  }

  if (local) {
    return { config: local, source: 'local' };
  }
  return { config: createDefaultDashboardLayoutConfig(cleanUid), source: 'default' };
}

/**
 * Persists the Admin CMS Home layout configuration to BOTH local cache (instant hydration)
 * and the authenticated user's Firestore profile (`/users/{uid}.adminDashboardLayout`).
 * Strictly writes ONLY the non-privileged `adminDashboardLayout` preference field.
 */
export async function saveDashboardLayoutPreferenceAsync(
  uid: string | null | undefined,
  config: DashboardLayoutConfig
): Promise<{ savedLocally: boolean; savedRemotely: boolean; config: DashboardLayoutConfig; error?: string }> {
  const cleanUid = String(uid || '').trim();
  const normalized: DashboardLayoutConfig = {
    ...normalizeDashboardLayoutConfig(config, cleanUid || 'anonymous'),
    layoutVersion: DASHBOARD_LAYOUT_VERSION,
    updatedAt: new Date().toISOString(),
    updatedByUid: cleanUid || 'anonymous'
  };

  if (cleanUid) {
    saveLocalDashboardLayout(cleanUid, normalized);
  }

  if (!cleanUid) {
    return {
      savedLocally: false,
      savedRemotely: false,
      config: normalized,
      error: 'No authenticated user UID available for remote preference persistence.'
    };
  }

  try {
    const userRef = doc(firestoreDb, 'users', cleanUid);
    await updateDoc(userRef, {
      adminDashboardLayout: normalized
    });
    return { savedLocally: true, savedRemotely: true, config: normalized };
  } catch (err: any) {
    console.warn('[DashboardLayoutService] Remote Firestore save skipped or denied; retained in local preference cache:', err?.message || err);
    return {
      savedLocally: true,
      savedRemotely: false,
      config: normalized,
      error: err?.message || 'Remote Firestore preference sync unavailable.'
    };
  }
}
