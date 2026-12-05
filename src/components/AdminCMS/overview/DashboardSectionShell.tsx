import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  GripVertical,
  Columns2,
  RectangleHorizontal
} from 'lucide-react';
import {
  DashboardColumnSpan,
  DashboardSectionId
} from '../../../services/dashboardLayoutService';

interface DashboardSectionShellProps {
  sectionId: DashboardSectionId;
  title: string;
  description?: string;
  collapsedSummary?: string;
  headerRight?: React.ReactNode;
  columnSpan: DashboardColumnSpan;
  isExpanded: boolean;
  isLayoutEditMode: boolean;
  isFirst: boolean;
  isLast: boolean;
  isDragging?: boolean;
  isDragOver?: boolean;
  onToggleExpand: (sectionId: DashboardSectionId) => void;
  onMoveUp: (sectionId: DashboardSectionId) => void;
  onMoveDown: (sectionId: DashboardSectionId) => void;
  onChangeColumnSpan: (sectionId: DashboardSectionId, span: DashboardColumnSpan) => void;
  onDragStart?: (sectionId: DashboardSectionId) => void;
  onDragOver?: (e: React.DragEvent, sectionId: DashboardSectionId) => void;
  onDrop?: (e: React.DragEvent, sectionId: DashboardSectionId) => void;
  onDragEnd?: () => void;
  children: React.ReactNode;
}

/**
 * Unified, single-elevation collapsible & configurable dashboard section shell.
 * - Independent expand/collapse per section via right-side chevron control.
 * - Preserves child component state/filters when collapsed (never unmounts children on collapse).
 * - In Layout Edit Mode, exposes drag-and-drop handle, Move Up/Down, and Full/Half width toggles.
 */
export const DashboardSectionShell: React.FC<DashboardSectionShellProps> = ({
  sectionId,
  title,
  description,
  collapsedSummary,
  headerRight,
  columnSpan,
  isExpanded,
  isLayoutEditMode,
  isFirst,
  isLast,
  isDragging = false,
  isDragOver = false,
  onToggleExpand,
  onMoveUp,
  onMoveDown,
  onChangeColumnSpan,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  children
}) => {
  return (
    <section
      id={`dashboard-section-${sectionId}`}
      data-section-id={sectionId}
      data-column-span={columnSpan}
      data-expanded={isExpanded ? 'true' : 'false'}
      draggable={isLayoutEditMode}
      onDragStart={() => isLayoutEditMode && onDragStart?.(sectionId)}
      onDragOver={(e) => {
        if (!isLayoutEditMode) return;
        e.preventDefault();
        onDragOver?.(e, sectionId);
      }}
      onDrop={(e) => {
        if (!isLayoutEditMode) return;
        e.preventDefault();
        onDrop?.(e, sectionId);
      }}
      onDragEnd={() => isLayoutEditMode && onDragEnd?.()}
      className={`bg-white rounded-2xl border transition-all min-w-0 ${
        isDragging
          ? 'opacity-60 border-[#00C6A6] ring-2 ring-[#00C6A6]/30 shadow-md'
          : isDragOver
            ? 'border-[#00C6A6] ring-2 ring-[#00C6A6]/40 bg-[#00C6A6]/[0.02]'
            : isLayoutEditMode
              ? 'border-slate-300 hover:border-[#00C6A6]/70'
              : 'border-slate-200/90'
      }`}
    >
      {/* Section Header Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 ${
          isExpanded ? 'border-b border-slate-100' : ''
        }`}
      >
        {/* Left: Drag Handle (edit mode) + Title + Summary/Description */}
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {isLayoutEditMode && (
            <div
              className="mt-0.5 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-grab active:cursor-grabbing shrink-0"
              title="Drag to reorder section"
              aria-label={`Drag ${title}`}
            >
              <GripVertical className="w-4 h-4" />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h2 className="text-[15px] font-bold text-slate-900 tracking-tight truncate">
                {title}
              </h2>
              {!isExpanded && collapsedSummary && (
                <span className="text-xs text-slate-500 font-medium tabular-nums truncate">
                  · {collapsedSummary}
                </span>
              )}
            </div>
            {isExpanded && description && (
              <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                {description}
              </p>
            )}
          </div>
        </div>

        {/* Right: Layout Edit Controls + Custom Header Actions + Expand/Collapse Chevron */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          {isLayoutEditMode && (
            <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg p-0.5">
              {/* Move Up / Move Down */}
              <button
                type="button"
                id={`layout-move-up-${sectionId}`}
                disabled={isFirst}
                onClick={() => onMoveUp(sectionId)}
                title="Move section up"
                className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                id={`layout-move-down-${sectionId}`}
                disabled={isLast}
                onClick={() => onMoveDown(sectionId)}
                title="Move section down"
                className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>

              <div className="w-px h-4 bg-slate-200 mx-0.5" />

              {/* 1-Column (Full Width) vs 2-Column (Half Width) */}
              <button
                type="button"
                id={`layout-span-full-${sectionId}`}
                onClick={() => onChangeColumnSpan(sectionId, 'full')}
                title="Full Width (1 Column)"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  columnSpan === 'full'
                    ? 'bg-[#00C6A6] text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <RectangleHorizontal className="w-3.5 h-3.5" />
                <span>Full</span>
              </button>
              <button
                type="button"
                id={`layout-span-half-${sectionId}`}
                onClick={() => onChangeColumnSpan(sectionId, 'half')}
                title="Half Width (2 Columns)"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  columnSpan === 'half'
                    ? 'bg-[#00C6A6] text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Half</span>
              </button>
            </div>
          )}

          {isExpanded && headerRight}

          {/* Independent Expand / Collapse Chevron Control */}
          <button
            type="button"
            id={`section-toggle-expand-${sectionId}`}
            onClick={() => onToggleExpand(sectionId)}
            aria-expanded={isExpanded}
            aria-label={isExpanded ? `Collapse ${title}` : `Expand ${title}`}
            title={isExpanded ? 'Collapse section' : 'Expand section'}
            className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {isExpanded ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {/* Body — Kept mounted via CSS hidden when collapsed so filters, dates & pagination never reset */}
      <div className={isExpanded ? 'p-5' : 'hidden'} aria-hidden={!isExpanded}>
        {children}
      </div>
    </section>
  );
};
