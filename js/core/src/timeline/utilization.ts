/**
 * Utilization in the timeline (M5 spec §13, §14): the read, the bucket each view uses, groups added up in the client,
 * the cell's level and hover text, and `UtilizationFeed`, which keeps a strip fresh.
 */
import type { ApiClient } from '../api/client';
import { networkProblem, ProblemError, problemFromResponse } from '../api/problem';
import type { Utilization, UtilizationValue } from '../api/types';
import type { Translator } from '../i18n';
import { type CapacityUnit, unitLabel } from '../units';

/** The buckets the timeline reads: days, or weeks in the year view. */
export type UtilizationStep = 'day' | 'week';
/** How a cell is drawn: `calm` up to 80 %, `full` up to 100 %, `over` above; `away` hatched; `off` not at all. */
export type UtilizationLevel = 'off' | 'away' | 'calm' | 'full' | 'over';
/** A window as instants. */
export interface UtilizationWindow {
  readonly start: Date;
  readonly end: Date;
}

/** Up to this ratio a cell is calm; up to `FULL_UP_TO` full; above, over. */
export const CALM_UP_TO = 0.8;
export const FULL_UP_TO = 1;
/** How long the feed waits after the last change before it reads again (spec §14). */
export const UTILIZATION_DELAY_MS = 500;
/** How long the feed waits before it tries a failed read once more. */
export const UTILIZATION_RETRY_MS = 3_000;

/** The bucket of a view (spec §14): a day in the day, week and month views, a week in the year. */
export function utilizationStep(view: string): UtilizationStep {
  return view === 'year' ? 'week' : 'day';
}

/**
 * The workspace's utilization over `window`, in buckets of `step`; weeks start on `weekStart` (1 Monday to 7 Sunday).
 * `signal` aborts the request. Rejects with a `ProblemError`.
 */
export async function readUtilization(
  source: { readonly client: ApiClient; readonly workspaceId: string },
  window: UtilizationWindow,
  step: UtilizationStep,
  weekStart: number,
  signal?: AbortSignal,
): Promise<Utilization> {
  let answer: { data?: Utilization; error?: unknown; response: Response };
  try {
    answer = await source.client.GET('/v1/workspaces/{workspace_id}/utilization', {
      params: {
        path: { workspace_id: source.workspaceId },
        query: { from: window.start.toISOString(), to: window.end.toISOString(), step, week_start: weekStart },
      },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new ProblemError(networkProblem(error));
  }
  if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
  return answer.data;
}

/**
 * A group's values, bucket by bucket (spec §13.2): `Σ booked ÷ Σ available` over its members that are working, so each
 * counts by the time they're there and the group's ratio lies between theirs. Away when none works and one is away;
 * off when all are off.
 */
export function groupUtilization(members: readonly (readonly UtilizationValue[])[]): UtilizationValue[] {
  const length = Math.max(0, ...members.map((values) => values.length));
  return Array.from({ length }, (_, index) => {
    const values = members.flatMap((member) => {
      const value = member[index];
      return value ? [value] : [];
    });
    const working = values.filter((value) => value.state === 'working');
    if (working.length > 0) {
      const sum = (key: 'present' | 'available' | 'booked' | 'tentative') =>
        working.reduce((total, value) => total + (value[key] ?? 0), 0);
      const available = sum('available');
      const tentative = sum('tentative');
      return {
        state: 'working',
        present: sum('present'),
        available,
        booked: sum('booked'),
        ratio: available > 0 ? sum('booked') / available : null,
        ...(tentative > 0 ? { tentative } : {}),
      };
    }
    const state = values.some((value) => value.state === 'away') ? 'away' : 'off';
    return { state, present: 0, available: 0, booked: 0, ratio: null };
  });
}

/** How a cell is drawn (spec §14). */
export function utilizationLevel(value: UtilizationValue): UtilizationLevel {
  if (value.state !== 'working' || value.ratio === null) return value.state === 'away' ? 'away' : 'off';
  return ratioLevel(value.ratio);
}

function ratioLevel(ratio: number): Exclude<UtilizationLevel, 'away' | 'off'> {
  if (ratio <= CALM_UP_TO) return 'calm';
  return ratio <= FULL_UP_TO ? 'full' : 'over';
}

/**
 * A "units left" cell's level (M8 part D decision 26; final review I3): the most units out at once (`peak`) against
 * the capacity, so all 5 laptops out for two hours of a day is full, whatever the day's average.
 */
export function peakLevel(peak: number, capacity: number): Exclude<UtilizationLevel, 'away' | 'off'> {
  return ratioLevel(capacity > 0 ? peak / capacity : 0);
}

const percents = new Map<string, Intl.NumberFormat>();

/**
 * The ratio as the locale writes a whole percentage: "120%", "120 %". One formatter a locale: a strip writes a
 * percentage or two per cell, and making a formatter costs ten times as much as the rest of the cell.
 */
export function utilizationPercent(locale: string, ratio: number): string {
  let format = percents.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
    percents.set(locale, format);
  }
  return format.format(ratio);
}

/**
 * The hover text of a cell (spec §14). A resource's names the average load while it's there against what it has, in
 * its unit (which agrees with what it has): "Alice, Wed, Dec 9: 120 of 100 % booked (120%)". A group's (no capacity:
 * its members' units may differ) names the share: "Engineering, week 2: 85% booked". "…: Away" when away; '' when off.
 */
export function utilizationText(
  translator: Translator,
  subject: { readonly name: string; readonly capacity?: number; readonly unit?: string | CapacityUnit },
  period: string,
  value: UtilizationValue,
): string {
  if (value.state === 'off') return '';
  const { name } = subject;
  if (value.state === 'away' || value.ratio === null) return translator.t('ui.utilization.away', { name, period });
  const percent = utilizationPercent(translator.locale, value.ratio);
  // The tentative part of what's booked (M8 spec §7.1), as the cell's band shows it: "…, of which 25% tentative".
  const tentative = value.tentative ?? 0;
  const held = (text: string) =>
    tentative > 0 && value.booked > 0
      ? translator.t('ui.utilization.tentative', {
          text,
          percent: utilizationPercent(translator.locale, tentative / value.booked),
        })
      : text;
  if (subject.capacity === undefined || value.present <= 0) {
    return held(translator.t('ui.utilization.group', { name, period, percent }));
  }
  const amount = new Intl.NumberFormat(translator.locale, { maximumFractionDigits: 1 });
  const share = (hours: number) => Math.round((hours / value.present) * (subject.capacity ?? 0) * 10) / 10;
  const { unit = '' } = subject;
  return held(
    translator.t('ui.utilization.cell', {
      name,
      period,
      booked: amount.format(share(value.booked)),
      available: amount.format(share(value.available)),
      unit: typeof unit === 'string' ? unit : unitLabel(unit, translator.locale, share(value.available)),
      percent,
    }),
  );
}

/**
 * A cell in words, for who can't see its colour or its text: "Alice, Wed, Dec 9: 120% booked, over capacity", "…: Away";
 * `left` is the units left as the cell writes them ("3 of 5"), in "units left" mode. Shorter than the hover's text and
 * cheap, since every cell has one.
 */
export function utilizationAlt(
  translator: Translator,
  name: string,
  period: string,
  value: UtilizationValue,
  level: UtilizationLevel,
  left?: string,
): string {
  if (level === 'away' || value.ratio === null) return translator.t('ui.utilization.away', { name, period });
  const tentative = value.booked > 0 ? (value.tentative ?? 0) / value.booked : 0;
  return translator.t('ui.utilization.alt', {
    name,
    period,
    percent: utilizationPercent(translator.locale, value.ratio),
    hasLeft: left === undefined ? 'no' : 'yes',
    left: left ?? '',
    hasTentative: tentative > 0 ? 'yes' : 'no',
    tentative: tentative > 0 ? utilizationPercent(translator.locale, tentative) : '',
    over: level === 'over' ? 'yes' : 'no',
  });
}

/** What a strip's cells say (M8 spec §5.2): nothing (`off`), the share booked (`percent`) or the units left (`left`). */
export type UtilizationMode = 'off' | 'percent' | 'left';

/** A unit that reads as time or as a share ("%", "h/day", "hours", "Stunden", "min"): its rows show percent. */
const TIME_OR_SHARE = /%|percent|prozent|\bh\b|^h\/|hour|stunde|\bstd\b|\bmin/i;

/**
 * Whether a row can say how many units are left (part D plan decision 26): a whole-number capacity counted in a unit
 * that isn't time or a share. Other rows fall back to percent.
 */
export function leftApplies(capacity: number, unit: string | null | undefined): boolean {
  return Number.isInteger(capacity) && capacity > 0 && !TIME_OR_SHARE.test(unit ?? '');
}

/**
 * The units a cell leaves free: its capacity less the most in use at once (`peak`), never below zero; null when the
 * cell has no peak (no working time).
 */
export function unitsLeft(capacity: number, value: Pick<UtilizationValue, 'peak'>): number | null {
  if (value.peak === null || value.peak === undefined) return null;
  return Math.max(0, capacity - value.peak);
}

/**
 * A group row's units (decision 26): its members' left and capacity summed, bucket by bucket, over the members that
 * can say it; null where none has a peak.
 */
export function groupLeft(
  members: readonly { readonly capacity: number; readonly values: readonly UtilizationValue[] }[],
): ({ left: number; capacity: number } | null)[] {
  const length = Math.max(0, ...members.map((member) => member.values.length));
  return Array.from({ length }, (_, index) => {
    let [left, capacity, any] = [0, 0, false];
    for (const member of members) {
      const value = member.values[index];
      const free = value ? unitsLeft(member.capacity, value) : null;
      if (free === null) continue;
      [left, capacity, any] = [left + free, capacity + member.capacity, true];
    }
    return any ? { left, capacity } : null;
  });
}

/** "3 of 5", as the strip writes a cell's units left (the locale's digits). */
export function utilizationLeft(translator: Translator, left: number, capacity: number): string {
  const amount = new Intl.NumberFormat(translator.locale, { maximumFractionDigits: 1 });
  return translator.t('ui.utilization.left', { left: amount.format(left), capacity: amount.format(capacity) });
}

/**
 * A cell: a bucket, at its instants shown in the display zone (`toDisplay`), with its value. `day` is the bucket's
 * first day as the workspace's zone writes it (`YYYY-MM-DD`): the day or week it names, wherever it's shown.
 */
export interface UtilizationCell {
  readonly start: Date;
  readonly end: Date;
  readonly day: string;
  readonly value: UtilizationValue;
}

/** The buckets of `data` paired with `values`, each at its real time in the display zone. */
export function utilizationCells(
  data: Utilization,
  values: readonly UtilizationValue[],
  toDisplay: (utc: Date) => Date,
): UtilizationCell[] {
  return data.buckets.slice(0, values.length).flatMap((bucket, index) => {
    const value = values[index];
    // The API writes a bucket's start in the workspace's zone, with its offset: its date is the workspace's day.
    const day = bucket.start.slice(0, 10);
    return value
      ? [{ start: toDisplay(new Date(bucket.start)), end: toDisplay(new Date(bucket.end)), day, value }]
      : [];
  });
}

/** What a `UtilizationFeed` may be told: its delays, and whom to tell when a read failed twice. */
export interface UtilizationFeedOptions {
  /** After the last of a burst of changes; `UTILIZATION_DELAY_MS` by default. */
  readonly delay?: number;
  /** Before a failed read is tried once more; `UTILIZATION_RETRY_MS` by default. */
  readonly retryDelay?: number;
  /** The read failed, and so did its second try: the error of the second. */
  readonly failed?: (error: unknown) => void;
}

/**
 * Keeps a strip fresh (spec §14): `show(window)` reads at once; `changed()` reads again `delay` ms after the last of a
 * burst of changes. Only the answer to the latest read paints, and a newer read or `stop()` aborts an older one. A
 * failed read is tried once more after `retryDelay` ms, with the cells shown kept meanwhile; when that fails too, it
 * paints null, so no stale cells stay, tells `failed`, and waits for the next change. `stop()` cancels the wait and
 * drops a pending answer until the next `show`.
 */
export class UtilizationFeed {
  readonly #read: (window: UtilizationWindow, signal: AbortSignal) => Promise<Utilization>;
  readonly #paint: (data: Utilization | null, window: UtilizationWindow) => void;
  readonly #delay: number;
  readonly #retryDelay: number;
  readonly #failed: ((error: unknown) => void) | undefined;
  #window: UtilizationWindow | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #token = 0;
  #reading: AbortController | undefined;

  constructor(
    read: (window: UtilizationWindow, signal: AbortSignal) => Promise<Utilization>,
    paint: (data: Utilization | null, window: UtilizationWindow) => void,
    options: UtilizationFeedOptions = {},
  ) {
    this.#read = read;
    this.#paint = paint;
    this.#delay = options.delay ?? UTILIZATION_DELAY_MS;
    this.#retryDelay = options.retryDelay ?? UTILIZATION_RETRY_MS;
    this.#failed = options.failed;
  }

  /** The window shown now; read it at once. */
  show(window: UtilizationWindow): void {
    this.#window = window;
    this.#cancel();
    this.#fetch(false);
  }

  /** Something that may touch the window changed: read again once changes have stopped for `delay` ms. */
  changed(): void {
    if (!this.#window) return;
    this.#cancel();
    this.#wait(this.#delay, false);
  }

  /** No more reads or paints until `show`. */
  stop(): void {
    this.#window = undefined;
    this.#cancel();
    this.#token += 1;
    this.#abort();
  }

  #cancel(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #abort(): void {
    this.#reading?.abort();
    this.#reading = undefined;
  }

  #wait(delay: number, retry: boolean): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#fetch(retry);
    }, delay);
  }

  #fetch(retry: boolean): void {
    const window = this.#window;
    if (!window) return;
    const token = ++this.#token;
    this.#abort();
    const reading = new AbortController();
    this.#reading = reading;
    this.#read(window, reading.signal).then(
      (data) => {
        if (token !== this.#token) return;
        this.#reading = undefined;
        this.#paint(data, window);
      },
      (error: unknown) => {
        if (token !== this.#token) return;
        this.#reading = undefined;
        if (!retry) {
          this.#wait(this.#retryDelay, true);
          return;
        }
        this.#paint(null, window);
        this.#failed?.(error);
      },
    );
  }
}
