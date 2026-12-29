/**
 * What takes no new bookings on Equipment's pages with a plan (M10 spec §6.3), Rooms and All bookings: an item after its
 * last day (retired, §3.15), and one of an archived category. The bookings made before still stand, so it has its row
 * while something is booked in it, which says so; a time drawn there, and a booking dropped there from another row, are
 * refused with a sentence. One already there moves within its row, so that it can be sorted out, but ends no later than
 * it did where that is past the last day. The forms that open there refuse the same. The server would book a retired one
 * (§3.15), but Find & book doesn't offer it either.
 */
import type { Problem } from '@open-scheduler/core';
import { useMemo } from 'react';
import { formatDay } from '../../admin/numbers';
import { useI18n } from '../../i18n/provider';
import { localOf } from '../times';
import type { EquipmentData } from './data';

export interface PlanItem {
  id: string;
  name: string;
  /** Its category's id. */
  category: string;
  /** The last day it can be booked, in Equipment's zone; null: always. */
  activeUntil: string | null;
}

const categoryOf = (data: EquipmentData, item: Pick<PlanItem, 'category'>) =>
  data.allCategories.find(({ id }) => id === item.category);

const isRetired = (item: Pick<PlanItem, 'activeUntil'>, day: string) =>
  item.activeUntil !== null && item.activeUntil < day;

/** Whether `item` can be booked on `day`. */
export const isOffered = (data: EquipmentData, item: Omit<PlanItem, 'id' | 'name'>, day: string): boolean =>
  !isRetired(item, day) && categoryOf(data, item)?.archived === false;

/** The last day that `[…, end)` takes a part of, in `zone`. */
export const lastDayOf = (end: string, zone: string) => localOf(new Date(Date.parse(end) - 1).toISOString(), zone).day;

/** Why `item` takes no booking that ends on `day` (`lastDayOf`): it's past its last one; null when it isn't. */
export function pastLastDay(
  item: { name: string; activeUntil?: string | null },
  day: string,
  tag: string,
): Problem | null {
  if (!item.activeUntil || day <= item.activeUntil) return null;
  const params = { name: item.name, date: formatDay(item.activeUntil, tag) };
  return { status: 409, title: '', detail: '', code: 'app.equipment.plan.retiredDrawn', params };
}

/** What the page says of those of `items` (the same array while they are the same) that aren't offered. */
export function useNotOffered(data: EquipmentData, items: readonly PlanItem[], today: string) {
  const { t, tag } = useI18n();
  /** What stands under the name of one that isn't offered today, by its id. */
  const notes = useMemo(
    () =>
      new Map(
        items.flatMap((item): [string, string][] => {
          if (isOffered(data, item, today)) return [];
          return [[item.id, t(`app.equipment.plan.${isRetired(item, today) ? 'retired' : 'archived'}`)]];
        }),
      ),
    [t, data, items, today],
  );
  /**
   * Why the item `id` takes no booking until `end`; null when it does. `before`: when the booking ends now that is there
   * already, which ends there no later, if that is past the item's last day.
   */
  const refusalOf = (id: string, end: string, before?: string): string | null => {
    const item = items.find((other) => other.id === id);
    if (!item) return null; // the server knows more
    if (before !== undefined && Date.parse(end) <= Date.parse(before)) return null;
    const category = categoryOf(data, item);
    if (category?.archived && before === undefined) {
      return t('app.equipment.plan.archivedDrawn', { name: item.name, category: category.name });
    }
    const why = pastLastDay(item, lastDayOf(end, data.zone), tag);
    return why && t(why.code, why.params);
  };
  return { notes, refusalOf };
}
