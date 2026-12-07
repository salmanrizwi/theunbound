import { QuoteItem } from '../types';
import { resolveQuoteItemDayNumber } from '../utils/quoteDayResolution';

export type QuoteItemMoveDirection = 'UP' | 'DOWN';

export interface QuoteOrderCalendarDay {
  dayNumber: number;
  dateString: string;
}

export interface ReorderQuoteItemOptions {
  /**
   * Ordered IDs of the exact UI group currently displayed (e.g. a single day's productItems
   * in Step 4, the Visa & Ancillary list in Step 5, or a single day's services in Step 6).
   * When provided, swaps are strictly restricted to adjacent items within this group.
   */
  scopeItemIds?: string[];
  /**
   * Calendar days of the quotation so within-day sequence metadata (`dayItemSequence`)
   * can be kept cleanly synchronized and cross-day swaps can be prevented when `enforceSameDay` is true.
   */
  calendarDays?: QuoteOrderCalendarDay[];
  /**
   * When true (default when `calendarDays` is supplied and `allowCrossDayInScope` is not set),
   * refuses to swap two items that belong to different resolved itinerary days.
   */
  enforceSameDay?: boolean;
}

export interface ReorderQuoteItemResult {
  items: QuoteItem[];
  changed: boolean;
  movedItemId?: string;
  swappedWithItemId?: string;
  previousIndexInGroup: number;
  newIndexInGroup: number;
}

export interface QuoteItemMoveBounds {
  canMoveUp: boolean;
  canMoveDown: boolean;
  index: number;
  total: number;
}

/**
 * Pure helper to determine Move Up / Move Down button enabled states for an item
 * within its ordered display group.
 */
export function getQuoteItemMoveBounds(
  groupItems: ReadonlyArray<{ id: string }>,
  itemId: string
): QuoteItemMoveBounds {
  const total = groupItems.length;
  const index = groupItems.findIndex(it => it.id === itemId);
  if (index < 0 || total <= 1) {
    return {
      canMoveUp: false,
      canMoveDown: false,
      index,
      total
    };
  }
  return {
    canMoveUp: index > 0,
    canMoveDown: index < total - 1,
    index,
    total
  };
}

/**
 * Returns a stable display-ordered shallow copy of QuoteItems honoring manual
 * `builderDisplayOrder` when present, falling back cleanly to current array order.
 */
export function sortQuoteItemsByBuilderOrder(items: QuoteItem[]): QuoteItem[] {
  if (!Array.isArray(items) || items.length <= 1) return items;
  const hasExplicitOrder = items.some(
    it => typeof it.builderDisplayOrder === 'number' && Number.isFinite(it.builderDisplayOrder)
  );
  if (!hasExplicitOrder) return items;
  return items
    .map((it, idx) => ({ it, idx }))
    .sort((a, b) => {
      const ordA =
        typeof a.it.builderDisplayOrder === 'number' && Number.isFinite(a.it.builderDisplayOrder)
          ? a.it.builderDisplayOrder
          : Number.MAX_SAFE_INTEGER;
      const ordB =
        typeof b.it.builderDisplayOrder === 'number' && Number.isFinite(b.it.builderDisplayOrder)
          ? b.it.builderDisplayOrder
          : Number.MAX_SAFE_INTEGER;
      if (ordA !== ordB) return ordA - ordB;
      return a.idx - b.idx;
    })
    .map(entry => entry.it);
}

/**
 * Recalculates contiguous 1-based `dayItemSequence` (within each resolved itinerary day),
 * `quotationSequence` (1..N in array order), and `builderDisplayOrder` (1..N) WITHOUT
 * mutating any other item field:
 * - Preserves `id`, `quotationItemId`, `product`, `travelDate`, `dayNumber`, `itineraryDayId`,
 *   `pax`, `calculation`, `pricing`, `options`, `supplier`, `serviceTime`, `notes`, etc.
 */
export function normalizeQuoteItemsSequenceMetadata(
  items: QuoteItem[],
  calendarDays: QuoteOrderCalendarDay[] = []
): QuoteItem[] {
  const perDayCounter = new Map<number, number>();

  return items.map((item, globalIdx) => {
    const resolvedDayNum = resolveQuoteItemDayNumber(item, calendarDays);
    const quotationSequence = globalIdx + 1;
    const builderDisplayOrder = globalIdx + 1;

    if (resolvedDayNum === undefined) {
      if (
        item.quotationSequence === quotationSequence &&
        item.builderDisplayOrder === builderDisplayOrder
      ) {
        return item;
      }
      return {
        ...item,
        quotationSequence,
        builderDisplayOrder
      };
    }

    const dayItemSequence = (perDayCounter.get(resolvedDayNum) || 0) + 1;
    perDayCounter.set(resolvedDayNum, dayItemSequence);

    if (
      item.dayItemSequence === dayItemSequence &&
      item.quotationSequence === quotationSequence &&
      item.builderDisplayOrder === builderDisplayOrder
    ) {
      return item;
    }

    return {
      ...item,
      dayItemSequence,
      quotationSequence,
      builderDisplayOrder
    };
  });
}

/**
 * Pure, deterministic within-group adjacent reorder for Quote Builder items.
 *
 * Guarantees:
 * - Locates items strictly by stable `item.id` (never by array index).
 * - Swaps ONLY the target item and its immediate adjacent sibling in the same ordering group.
 * - Leaves all other items in other days/groups at their exact original positions.
 * - Never moves an item to a different itinerary day when `enforceSameDay` is enabled.
 * - Never mutates product ID, quotation/service item ID, category, destination/hub,
 *   dates/times, passenger counts, pricing/margins, currency, options, or supplier info.
 * - Never duplicates or drops any item.
 * - Returns `{ items, changed: false }` (same array reference) on boundary or invalid moves.
 */
export function reorderQuoteItemInList(
  items: QuoteItem[],
  itemId: string,
  direction: QuoteItemMoveDirection,
  options: ReorderQuoteItemOptions = {}
): ReorderQuoteItemResult {
  if (!Array.isArray(items) || items.length < 2 || !itemId) {
    return {
      items,
      changed: false,
      previousIndexInGroup: -1,
      newIndexInGroup: -1
    };
  }

  const calendarDays = options.calendarDays || [];
  const enforceSameDay = options.enforceSameDay ?? (calendarDays.length > 0 && !options.scopeItemIds);

  // Align base working order with builderDisplayOrder when performing flat/cross-day swaps
  // (e.g. after reloading a draft whose saved items were persisted in day-wise order).
  const workingItems = enforceSameDay ? items : sortQuoteItemsByBuilderOrder(items);

  // Build the ordered list of master indices belonging to the target reorder group
  let groupMasterIndices: number[];

  if (options.scopeItemIds && options.scopeItemIds.length > 0) {
    const scopeIdSet = new Set(options.scopeItemIds);
    groupMasterIndices = [];
    workingItems.forEach((it, idx) => {
      if (scopeIdSet.has(it.id)) {
        groupMasterIndices.push(idx);
      }
    });
  } else if (calendarDays.length > 0) {
    const targetItem = workingItems.find(it => it.id === itemId);
    if (!targetItem) {
      return {
        items,
        changed: false,
        previousIndexInGroup: -1,
        newIndexInGroup: -1
      };
    }
    const targetDay = resolveQuoteItemDayNumber(targetItem, calendarDays);
    groupMasterIndices = [];
    workingItems.forEach((it, idx) => {
      const itDay = resolveQuoteItemDayNumber(it, calendarDays);
      if (itDay === targetDay) {
        groupMasterIndices.push(idx);
      }
    });
  } else {
    groupMasterIndices = workingItems.map((_, idx) => idx);
  }

  const currentGroupPos = groupMasterIndices.findIndex(
    masterIdx => workingItems[masterIdx]?.id === itemId
  );

  if (currentGroupPos < 0) {
    return {
      items,
      changed: false,
      previousIndexInGroup: -1,
      newIndexInGroup: -1
    };
  }

  const delta = direction === 'UP' ? -1 : 1;
  const targetGroupPos = currentGroupPos + delta;

  if (targetGroupPos < 0 || targetGroupPos >= groupMasterIndices.length) {
    return {
      items,
      changed: false,
      previousIndexInGroup: currentGroupPos,
      newIndexInGroup: currentGroupPos
    };
  }

  const masterIdxA = groupMasterIndices[currentGroupPos];
  const masterIdxB = groupMasterIndices[targetGroupPos];
  const itemA = workingItems[masterIdxA];
  const itemB = workingItems[masterIdxB];

  if (!itemA || !itemB || itemA.id === itemB.id) {
    return {
      items,
      changed: false,
      previousIndexInGroup: currentGroupPos,
      newIndexInGroup: currentGroupPos
    };
  }

  if (enforceSameDay && calendarDays.length > 0) {
    const dayA = resolveQuoteItemDayNumber(itemA, calendarDays);
    const dayB = resolveQuoteItemDayNumber(itemB, calendarDays);
    if (dayA !== dayB) {
      return {
        items,
        changed: false,
        previousIndexInGroup: currentGroupPos,
        newIndexInGroup: currentGroupPos
      };
    }
  }

  // Perform pure adjacent swap inside working array without disturbing any other item
  const nextItems = [...workingItems];
  nextItems[masterIdxA] = itemB;
  nextItems[masterIdxB] = itemA;

  const normalized = normalizeQuoteItemsSequenceMetadata(nextItems, calendarDays);

  return {
    items: normalized,
    changed: true,
    movedItemId: itemA.id,
    swappedWithItemId: itemB.id,
    previousIndexInGroup: currentGroupPos,
    newIndexInGroup: targetGroupPos
  };
}
