import { QuoteItem } from '../types';

export interface CalendarDayRef {
  dayNumber: number;
  dateString: string;
}

export function parseDayNumberFromDayId(dayId?: string | null): number | undefined {
  if (!dayId || typeof dayId !== 'string') return undefined;
  const match = dayId.trim().match(/^day[-_]?(\d+)$/i);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

/**
 * Resolves the authoritative itinerary dayNumber for a QuoteItem within calendarDays.
 * Priority:
 *  1. Explicit item.dayNumber / item.metadata.dayNumber / item.itineraryDayId / item.dayId
 *     when it maps to a valid day in calendarDays (if calendarDays is non-empty).
 *  2. Exact item.travelDate match against calendarDays.
 *  3. Explicit positive integer dayNumber even if calendarDays is empty or not yet expanded.
 *
 * Never defaults unassigned items to Day 1, and never allows a stale/default travelDate
 * (such as Japan Rail's default "tomorrow" date) to pull a Day 3/4/5 item onto Day 1.
 */
export function resolveQuoteItemDayNumber(
  item: Partial<QuoteItem> | null | undefined,
  calendarDays: CalendarDayRef[] = []
): number | undefined {
  if (!item) return undefined;
  const itemAny = item as any;
  const meta = (itemAny.metadata || {}) as Record<string, any>;
  const cfg = (itemAny.configuration_snapshot || {}) as Record<string, any>;
  const sel = (itemAny.selected_options || itemAny.selectedOptions || {}) as Record<string, any>;

  const dayIdNum =
    parseDayNumberFromDayId(itemAny.itineraryDayId) ??
    parseDayNumberFromDayId(itemAny.dayId) ??
    parseDayNumberFromDayId(meta.itineraryDayId) ??
    parseDayNumberFromDayId(meta.dayId) ??
    parseDayNumberFromDayId(cfg.itineraryDayId) ??
    parseDayNumberFromDayId(cfg.dayId);

  const rawExplicitNum =
    itemAny.dayNumber ??
    meta.dayNumber ??
    cfg.dayNumber ??
    sel.dayNumber ??
    dayIdNum;

  const explicitDayNum =
    rawExplicitNum !== undefined && rawExplicitNum !== null && String(rawExplicitNum).trim() !== ''
      ? Number(rawExplicitNum)
      : undefined;

  const hasValidExplicitDay =
    typeof explicitDayNum === 'number' &&
    Number.isInteger(explicitDayNum) &&
    explicitDayNum >= 1;

  if (calendarDays.length > 0) {
    if (hasValidExplicitDay && calendarDays.some(d => d.dayNumber === explicitDayNum)) {
      return explicitDayNum;
    }
    if (item.travelDate) {
      const normalizedDate = String(item.travelDate).slice(0, 10);
      const byDate = calendarDays.find(d => d.dateString === normalizedDate);
      if (byDate) {
        return byDate.dayNumber;
      }
    }
    if (hasValidExplicitDay) {
      return explicitDayNum;
    }
    return undefined;
  }

  return hasValidExplicitDay ? explicitDayNum : undefined;
}
