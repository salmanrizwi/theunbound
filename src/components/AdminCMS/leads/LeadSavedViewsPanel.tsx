import React, { useState } from 'react';
import {
  Bookmark,
  Check,
  Columns3,
  Edit3,
  Globe2,
  Kanban,
  LayoutGrid,
  LayoutList,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  LEAD_LIST_COLUMNS,
  LEAD_PRESET_VIEWS,
  LeadPresetView,
  countLeadActiveFilters
} from '../../../services/leadManagementService';
import { getLeadStatusLabel } from '../../../services/crmOperationsEngine';
import type {
  LeadListColumnKey,
  LeadSavedView,
  LeadSavedViewFilters,
  LeadSortDirection,
  LeadSortField,
  LeadWorkspaceViewMode,
  User
} from '../../../types';

export interface LeadSavedViewsPanelProps {
  savedViews: LeadSavedView[];
  activeSavedViewId: string | null;
  currentUser: User | null;
  canManageSharedViews: boolean;
  currentFilters: LeadSavedViewFilters;
  currentSortBy: LeadSortField;
  currentSortDir: LeadSortDirection;
  currentVisibleColumns: LeadListColumnKey[];
  preferredViewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
  onApplyPreset: (preset: LeadPresetView) => void;
  onApplySavedView: (view: LeadSavedView) => void;
  onCreateView: (payload: {
    name: string;
    description?: string;
    visibility: 'PERSONAL' | 'SHARED';
    viewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
    filters: LeadSavedViewFilters;
    sortBy: LeadSortField;
    sortDir: LeadSortDirection;
    visibleColumns: LeadListColumnKey[];
  }) => Promise<{ ok: boolean; error?: string }>;
  onUpdateView: (
    viewId: string,
    patch: {
      name: string;
      description?: string;
      visibility: 'PERSONAL' | 'SHARED';
      viewMode: Exclude<LeadWorkspaceViewMode, 'views'>;
      filters: LeadSavedViewFilters;
      sortBy: LeadSortField;
      sortDir: LeadSortDirection;
      visibleColumns: LeadListColumnKey[];
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteView: (viewId: string) => Promise<{ ok: boolean; error?: string }>;
  onChangeVisibleColumns: (cols: LeadListColumnKey[]) => void;
  onResetColumns: () => void;
}

const VIEW_MODE_META: Record<
  Exclude<LeadWorkspaceViewMode, 'views'>,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  list: { label: 'List View', icon: LayoutList },
  kanban: { label: 'Kanban View', icon: Kanban },
  cards: { label: 'Cards View', icon: LayoutGrid }
};

function summarizeFilters(filters: LeadSavedViewFilters): string {
  const parts: string[] = [];
  if (filters.myLeadsOnly) parts.push('My Leads');
  if (filters.unassignedOnly) parts.push('Unassigned');
  if (filters.followUpDueOnly) parts.push('Follow-up Due');
  if (filters.hasQuotationsOnly) parts.push('Has Quotations');
  if (filters.statuses && filters.statuses.length > 0) {
    parts.push(filters.statuses.map((s) => getLeadStatusLabel(s)).join(', '));
  }
  if (filters.destination && filters.destination !== 'ALL') parts.push(`Dest: ${filters.destination}`);
  if (filters.agency && filters.agency !== 'ALL') parts.push(`Agency: ${filters.agency}`);
  if (filters.source && filters.source !== 'ALL') parts.push(`Source: ${filters.source.replace(/_/g, ' ')}`);
  if (filters.dateFrom || filters.dateTo) {
    parts.push(`Date: ${filters.dateFrom || 'Any'} to ${filters.dateTo || 'Now'}`);
  }
  if (filters.search) parts.push(`Search: "${filters.search}"`);
  return parts.length > 0 ? parts.join(' · ') : 'No active filter constraints';
}

export const LeadSavedViewsPanel: React.FC<LeadSavedViewsPanelProps> = ({
  savedViews,
  activeSavedViewId,
  currentUser,
  canManageSharedViews,
  currentFilters,
  currentSortBy,
  currentSortDir,
  currentVisibleColumns,
  preferredViewMode,
  onApplyPreset,
  onApplySavedView,
  onCreateView,
  onUpdateView,
  onDeleteView,
  onChangeVisibleColumns,
  onResetColumns
}) => {
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingView, setEditingView] = useState<LeadSavedView | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'PERSONAL' | 'SHARED'>('PERSONAL');
  const [viewMode, setViewMode] = useState<Exclude<LeadWorkspaceViewMode, 'views'>>(preferredViewMode);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const personalViews = savedViews.filter((v) => v.visibility === 'PERSONAL');
  const sharedViews = savedViews.filter((v) => v.visibility === 'SHARED');

  const openCreateModal = () => {
    setEditingView(null);
    setName('');
    setDescription('');
    setVisibility('PERSONAL');
    setViewMode(preferredViewMode);
    setFormError(null);
    setIsEditorOpen(true);
  };

  const openEditModal = (view: LeadSavedView) => {
    setEditingView(view);
    setName(view.name);
    setDescription(view.description || '');
    setVisibility(view.visibility);
    setViewMode(view.viewMode === 'views' ? 'list' : view.viewMode);
    setFormError(null);
    setIsEditorOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Please enter a name for this saved view.');
      return;
    }
    setSaving(true);
    setFormError(null);

    const payload = {
      name: trimmed,
      description: description.trim(),
      visibility: canManageSharedViews ? visibility : ('PERSONAL' as const),
      viewMode,
      filters: editingView ? editingView.filters : currentFilters,
      sortBy: editingView ? editingView.sortBy || currentSortBy : currentSortBy,
      sortDir: editingView ? editingView.sortDir || currentSortDir : currentSortDir,
      visibleColumns: currentVisibleColumns
    };

    const res = editingView
      ? await onUpdateView(editingView.id, payload)
      : await onCreateView(payload);

    setSaving(false);
    if (!res.ok) {
      setFormError(res.error || 'Unable to save view.');
      return;
    }
    setIsEditorOpen(false);
    setEditingView(null);
  };

  const handleDelete = async (view: LeadSavedView) => {
    if (!window.confirm(`Delete saved view "${view.name}"?`)) return;
    setDeletingId(view.id);
    await onDeleteView(view.id);
    setDeletingId(null);
  };

  const handleToggleColumn = (colKey: LeadListColumnKey, required?: boolean) => {
    if (required) return;
    if (currentVisibleColumns.includes(colKey)) {
      onChangeVisibleColumns(currentVisibleColumns.filter((k) => k !== colKey));
    } else {
      const ordered = LEAD_LIST_COLUMNS.map((c) => c.key).filter(
        (k) => k === colKey || currentVisibleColumns.includes(k)
      );
      onChangeVisibleColumns(ordered);
    }
  };

  const canModifyView = (view: LeadSavedView): boolean => {
    if (view.visibility === 'SHARED') return canManageSharedViews;
    return Boolean(currentUser?.id && view.ownerUid === currentUser.id) || canManageSharedViews;
  };

  const activeFilterCount = countLeadActiveFilters(currentFilters);

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-950">Saved Views & Workspace Columns</h2>
          <p className="text-xs text-slate-500 mt-1">
            Switch instantly between built-in operational presets, your personal views, and team-wide shared views.
            {activeFilterCount > 0 && (
              <span className="text-slate-700 font-medium">
                {' '}· {activeFilterCount} active filter{activeFilterCount === 1 ? '' : 's'} ready to save.
              </span>
            )}
          </p>
        </div>
        <button
          id="save-current-lead-view-btn"
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Save Current View</span>
        </button>
      </div>

      {/* Section 1: Built-in Operational Presets */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#008f77]" />
            <span>Built-in Operational Presets</span>
          </h3>
          <span className="text-xs text-slate-400 tabular-nums">{LEAD_PRESET_VIEWS.length} presets</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {LEAD_PRESET_VIEWS.map((preset) => {
            const isActive = activeSavedViewId === preset.id;
            const ModeIcon = VIEW_MODE_META[preset.viewMode].icon;
            return (
              <button
                key={preset.id}
                type="button"
                id={`lead-preset-${preset.id}`}
                onClick={() => onApplyPreset(preset)}
                className={`text-left p-4 rounded-xl border transition-all cursor-pointer bg-white hover:border-[#00C6A6] ${
                  isActive
                    ? 'border-[#00C6A6] ring-2 ring-[#00C6A6]/15'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-950 truncate">{preset.name}</span>
                      {isActive && (
                        <span className="text-[10px] font-bold uppercase tracking-wide text-[#008f77] bg-teal-50 px-1.5 py-0.5 rounded">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">{preset.description}</p>
                  </div>
                  <ModeIcon className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                </div>
                <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span className="truncate">{summarizeFilters(preset.filters)}</span>
                  <span className="shrink-0 font-semibold text-slate-700 ml-2">
                    {VIEW_MODE_META[preset.viewMode].label}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 2: Personal & Shared Custom Views */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Personal Views */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              <span>My Personal Views</span>
            </h3>
            <span className="text-xs text-slate-400 tabular-nums">{personalViews.length}</span>
          </div>

          {personalViews.length === 0 ? (
            <div className="py-8 text-center border border-dashed border-slate-200 rounded-xl">
              <Bookmark className="w-5 h-5 text-slate-300 mx-auto mb-1.5" />
              <p className="text-xs font-semibold text-slate-600">No personal saved views yet</p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Apply your preferred filters and click Save Current View.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {personalViews.map((view) => {
                const isActive = activeSavedViewId === view.id;
                const modeKey = view.viewMode === 'views' ? 'list' : view.viewMode;
                return (
                  <div
                    key={view.id}
                    className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => onApplySavedView(view)}
                      className="text-left min-w-0 flex-1 group cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 group-hover:text-[#008f77] truncate">
                          {view.name}
                        </span>
                        {isActive && (
                          <span className="text-[10px] font-bold text-[#008f77] bg-teal-50 px-1.5 py-0.5 rounded">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {VIEW_MODE_META[modeKey].label} · {summarizeFilters(view.filters)}
                      </p>
                    </button>
                    {canModifyView(view) && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditModal(view)}
                          title="Edit view"
                          className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === view.id}
                          onClick={() => handleDelete(view)}
                          title="Delete view"
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Shared Team Views */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
              <Globe2 className="w-3.5 h-3.5 text-[#008f77]" />
              <span>Team Shared Views</span>
            </h3>
            <span className="text-xs text-slate-400 tabular-nums">{sharedViews.length}</span>
          </div>

          {sharedViews.length === 0 ? (
            <div className="py-8 text-center border border-dashed border-slate-200 rounded-xl">
              <Globe2 className="w-5 h-5 text-slate-300 mx-auto mb-1.5" />
              <p className="text-xs font-semibold text-slate-600">No shared team views configured</p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {canManageSharedViews
                  ? 'Administrators can publish shared views visible across all internal teams.'
                  : 'Shared views published by Administrators will appear here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {sharedViews.map((view) => {
                const isActive = activeSavedViewId === view.id;
                const modeKey = view.viewMode === 'views' ? 'list' : view.viewMode;
                return (
                  <div
                    key={view.id}
                    className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => onApplySavedView(view)}
                      className="text-left min-w-0 flex-1 group cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 group-hover:text-[#008f77] truncate">
                          {view.name}
                        </span>
                        {isActive && (
                          <span className="text-[10px] font-bold text-[#008f77] bg-teal-50 px-1.5 py-0.5 rounded">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {VIEW_MODE_META[modeKey].label} · {summarizeFilters(view.filters)}
                      </p>
                    </button>
                    {canModifyView(view) && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditModal(view)}
                          title="Edit shared view"
                          className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === view.id}
                          onClick={() => handleDelete(view)}
                          title="Delete shared view"
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Section 3: List View Column Visibility Configuration */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              <Columns3 className="w-4 h-4 text-[#008f77]" />
              <span>List View Columns</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose which fields are visible in List View. Your selection persists automatically across sessions.
            </p>
          </div>
          <button
            type="button"
            onClick={onResetColumns}
            className="text-xs font-semibold text-slate-600 hover:text-slate-950 underline-offset-2 hover:underline self-start sm:self-auto cursor-pointer"
          >
            Reset to Default Columns
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
          {LEAD_LIST_COLUMNS.map((col) => {
            const checked = currentVisibleColumns.includes(col.key);
            return (
              <button
                key={col.key}
                type="button"
                disabled={col.required}
                onClick={() => handleToggleColumn(col.key, col.required)}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs font-medium transition-colors text-left ${
                  checked
                    ? 'bg-teal-50/60 border-[#00C6A6]/60 text-slate-900'
                    : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300'
                } ${col.required ? 'opacity-75 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                <span className="truncate">{col.label}</span>
                {checked && <Check className="w-3.5 h-3.5 text-[#008f77] shrink-0" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Save / Edit View Modal */}
      {isEditorOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-950">
                {editingView ? 'Edit Saved View' : 'Save Current Lead View'}
              </h3>
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-5 space-y-4">
              {formError && (
                <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">View Name</label>
                <input
                  type="text"
                  maxLength={80}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Q4 Japan Luxury Customisations"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-[#00C6A6]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description (Optional)</label>
                <input
                  type="text"
                  maxLength={240}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Short operational note for this view"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-[#00C6A6]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Default Layout</label>
                  <select
                    value={viewMode}
                    onChange={(e) => setViewMode(e.target.value as Exclude<LeadWorkspaceViewMode, 'views'>)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-[#00C6A6]"
                  >
                    <option value="list">List View</option>
                    <option value="kanban">Kanban View</option>
                    <option value="cards">Cards View</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Visibility</label>
                  <select
                    value={canManageSharedViews ? visibility : 'PERSONAL'}
                    disabled={!canManageSharedViews}
                    onChange={(e) => setVisibility(e.target.value as 'PERSONAL' | 'SHARED')}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-[#00C6A6] disabled:bg-slate-50 disabled:text-slate-500"
                  >
                    <option value="PERSONAL">Personal (Only Me)</option>
                    {canManageSharedViews && <option value="SHARED">Shared (All Internal Staff)</option>}
                  </select>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-[11px] text-slate-600">
                <div className="font-semibold text-slate-800 mb-1">Captured Configuration</div>
                <p className="truncate">{summarizeFilters(editingView ? editingView.filters : currentFilters)}</p>
                <p className="text-slate-400 mt-0.5">
                  {currentVisibleColumns.length} visible columns · Sorted by {currentSortBy} ({currentSortDir})
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsEditorOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-[#00C6A6] hover:bg-[#00b094] text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingView ? 'Save Changes' : 'Save View'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
