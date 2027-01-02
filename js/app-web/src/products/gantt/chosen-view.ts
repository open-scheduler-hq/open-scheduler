/**
 * The view a plan's page shows now (M12 spec §5.1): the chosen one with what was changed in it, what it makes of the
 * plan, and what the reader can do with it. What they change shows at once and stays theirs until they save it.
 */
import { useCallback, useMemo, useState } from 'react';
import type { OpenPlan } from './data';
import type { Key, ViewSettings } from './rows';
import { type Colors, colorsOf, type Plans, type Shown, shownBy } from './shown';
import type { SavedView, Views } from './use-views';
import {
  asItIs,
  changedBy,
  columnsOf,
  currentOf,
  differs,
  filledIn,
  forSaving,
  isStandard,
  type Kept,
  named,
  pulled,
  withoutRows,
} from './view-state';
import type { Words } from './words';

export const NO_SETTINGS: OpenPlan['settings'] = { fields: [], totals: {}, statuses: [], words: {}, own_tasks: false };

/** `value`, the same object as long as it says the same. */
function useSame<Of>(value: Of): Of {
  const said = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it says is what counts.
  return useMemo(() => value, [said]);
}

export interface ChosenView {
  /** The saved one; none: the plan as it is. */
  chosen: SavedView | undefined;
  now: ViewSettings;
  /** Whether something isn't saved, besides the zoom and the critical path. */
  changed: boolean;
  /** What of a plan shows: for the same tasks the same object. */
  of(plan: Plans): Shown;
  colors: Colors;
  columns: readonly Key[];
  widths: Kept['widths'];
  /** Whether its columns are those of the plan as it is, which nobody chose. */
  standard: boolean;
  /** What is sent to save it. */
  settings(): ViewSettings;
  change(patch: Partial<ViewSettings>): void;
  /** These columns, in this order. */
  name(keys: readonly Key[]): void;
  /** Every task again, in the plan's own order; the columns and the colors stay. */
  showAll(): void;
  /** The reader made a column as wide as this. */
  pull(key: Key, width: number): void;
  choose(id: string | null): void;
  discard(): void;
  /** What was left behind with the last choice and isn't saved; null: nothing. */
  dropped: { name: string | null; bringBack(): void } | null;
  /** Somebody deleted the one that was chosen; `bringBack`, where something was changed in it, has that again. */
  gone: { bringBack: (() => void) | null } | null;
}

export function useChosenView(views: Views, plan: OpenPlan | null, words: Words): ChosenView {
  const { kept, keep } = views;
  const settings = plan?.settings ?? NO_SETTINGS;
  const { fields } = settings;
  const { unit } = words;
  const chosen = views.list.find(({ id }) => id === kept.view);
  const saved = useSame(chosen?.settings ?? asItIs(unit));
  const now = useSame(useMemo(() => currentOf(saved, kept.changed, fields), [saved, kept.changed, fields]));
  /** What of it says which rows there are: for anything else they stay as they are. */
  const rows = useSame({ filter: filledIn(now.filter), sort: now.sort, groupBy: now.groupBy });
  const of = useMemo(() => shownBy({ ...asItIs(words.unit), ...rows }, words), [rows, words]);
  const colors = useMemo(() => colorsOf(now.colorBy, settings, words), [now.colorBy, settings, words]);
  const columns = useMemo(() => columnsOf(now, fields), [now, fields]);
  const widths = useSame(kept.widths);
  const changed = differs(currentOf(saved, {}, fields), now);
  const [dropped, setDropped] = useState<{ name: string | null; kept: Kept } | null>(null);

  const change = useCallback(
    (patch: Partial<ViewSettings>) => {
      setDropped(null);
      keep((before) => ({ ...before, changed: changedBy(saved, before.changed, patch) }));
    },
    [keep, saved],
  );
  const whole = asItIs(unit);
  const { gone } = views;
  const leave = (next: Kept) => {
    setDropped(changed ? { name: chosen?.name ?? null, kept } : null);
    keep(() => next);
  };
  return {
    chosen,
    now,
    changed,
    of,
    colors,
    columns,
    widths,
    standard: isStandard(now, fields),
    settings: () => forSaving(now, chosen ? {} : kept.widths, fields),
    change,
    name: (keys) => change({ columns: named(keys, saved, now, chosen ? {} : kept.widths, fields) }),
    showAll: () => change(withoutRows()),
    pull: (key, width) => {
      const next = pulled(now, kept, key, width, fields);
      if ('changed' in next) change(next.changed);
      else keep((before) => ({ ...before, ...next }));
    },
    choose: (id) => leave({ view: id, changed: {}, widths: kept.widths }),
    discard: () => leave({ ...kept, changed: {} }),
    dropped: dropped && {
      name: dropped.name,
      bringBack: () => {
        setDropped(null);
        keep(() => dropped.kept);
      },
    },
    gone: gone && {
      // In the plan as it is now, beside what was changed there since.
      bringBack: differs(whole, currentOf(whole, gone, fields))
        ? () => keep((before) => ({ ...before, changed: changedBy(whole, gone, before.changed) }))
        : null,
    },
  };
}
