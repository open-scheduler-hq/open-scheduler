/**
 * Utilization in the timeline (M5 spec §13, §14): the read, the bucket each view uses, groups added up in the client,
 * the cell's level and hover text, and `UtilizationFeed`, which keeps a strip fresh.
 */
import type { ApiClient } from '../api/client';
import { networkProblem, ProblemError, problemFromResponse } from '../api/problem';
import type { Utilization, UtilizationValue } from '../api/types';
import type { Translator } from '../i18n';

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

/** The bucket of a view (spec §14): a day in the day, week and month views, a week in the year. */
export function utilizationStep(view: string): UtilizationStep {
  return view === 'year' ? 'week' : 'day';
}

/**
 * The workspace's utilization over `window`, in buckets of `step`; weeks start on `weekStart` (1 Monday to 7 Sunday).
 * Rejects with a `ProblemError`.
 */
export async function readUtilization(
  source: { readonly client: ApiClient; readonly workspaceId: string },
  window: UtilizationWindow,
  step: UtilizationStep,
  weekStart: number,
): Promise<Utilization> {
  let answer: { data?: Utilization; error?: unknown; response: Response };
  try {
    answer = await source.client.GET('/v1/workspaces/{workspace_id}/utilization', {
      params: {
        path: { workspace_id: source.workspaceId },
        query: { from: window.start.toISOString(), to: window.end.toISOString(), step, week_start: weekStart },
      },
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
      const sum = (key: 'present' | 'available' | 'booked') => working.reduce((total, value) => total + value[key], 0);
      const available = sum('available');
      return {
        state: 'working',
        present: sum('present'),
        available,
        booked: sum('booked'),
        ratio: available > 0 ? sum('booked') / available : null,
      };
    }
    const state = values.some((value) => value.state === 'away') ? 'away' : 'off';
    return { state, present: 0, available: 0, booked: 0, ratio: null };
  });
}

/** How a cell is drawn (spec §14). */
export function utilizationLevel(value: UtilizationValue): UtilizationLevel {
  if (value.state !== 'working' || value.ratio === null) return value.state === 'away' ? 'away' : 'off';
  if (value.ratio <= CALM_UP_TO) return 'calm';
  return value.ratio <= FULL_UP_TO ? 'full' : 'over';
}

/** The ratio as the locale writes a whole percentage: "120%", "120 %". */
export function utilizationPercent(locale: string, ratio: number): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(ratio);
}

/**
 * The hover text of a cell (spec §14). A resource's names the average load while it's there against what it has, in
 * its unit: "Alice, Wed, Dec 9: 120 of 100 % booked (120%)". A group's (no capacity: its members' units may differ)
 * names the share: "Engineering, week 2: 85% booked". "…: Away" when away; '' when off.
 */
export function utilizationText(
  translator: Translator,
  subject: { readonly name: string; readonly capacity?: number; readonly unit?: string },
  period: string,
  value: UtilizationValue,
): string {
  if (value.state === 'off') return '';
  const { name } = subject;
  if (value.state === 'away' || value.ratio === null) return translator.t('ui.utilization.away', { name, period });
  const percent = utilizationPercent(translator.locale, value.ratio);
  if (subject.capacity === undefined || value.present <= 0) {
    return translator.t('ui.utilization.group', { name, period, percent });
  }
  const amount = new Intl.NumberFormat(translator.locale, { maximumFractionDigits: 1 });
  const per = (hours: number) => amount.format((hours / value.present) * (subject.capacity ?? 0));
  return translator.t('ui.utilization.cell', {
    name,
    period,
    booked: per(value.booked),
    available: per(value.available),
    unit: subject.unit ?? '',
    percent,
  });
}

/** A cell: a bucket, at its instants shown in the display zone (`toDisplay`), with its value. */
export interface UtilizationCell {
  readonly start: Date;
  readonly end: Date;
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
    return value ? [{ start: toDisplay(new Date(bucket.start)), end: toDisplay(new Date(bucket.end)), value }] : [];
  });
}

/**
 * Keeps a strip fresh (spec §14): `show(window)` reads at once; `changed()` reads again `delay` ms after the last of a
 * burst of changes. Only the answer to the latest read paints; a failed read paints null, so no stale cells stay.
 * `stop()` cancels the wait and drops a pending answer until the next `show`.
 */
export class UtilizationFeed {
  readonly #read: (window: UtilizationWindow) => Promise<Utilization>;
  readonly #paint: (data: Utilization | null, window: UtilizationWindow) => void;
  readonly #delay: number;
  #window: UtilizationWindow | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #token = 0;

  constructor(
    read: (window: UtilizationWindow) => Promise<Utilization>,
    paint: (data: Utilization | null, window: UtilizationWindow) => void,
    options: { delay?: number } = {},
  ) {
    this.#read = read;
    this.#paint = paint;
    this.#delay = options.delay ?? UTILIZATION_DELAY_MS;
  }

  /** The window shown now; read it at once. */
  show(window: UtilizationWindow): void {
    this.#window = window;
    this.#cancel();
    this.#fetch();
  }

  /** Something that may touch the window changed: read again once changes have stopped for `delay` ms. */
  changed(): void {
    if (!this.#window) return;
    this.#cancel();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#fetch();
    }, this.#delay);
  }

  /** No more reads or paints until `show`. */
  stop(): void {
    this.#window = undefined;
    this.#cancel();
    this.#token += 1;
  }

  #cancel(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #fetch(): void {
    const window = this.#window;
    if (!window) return;
    const token = ++this.#token;
    this.#read(window).then(
      (data) => {
        if (token === this.#token) this.#paint(data, window);
      },
      () => {
        if (token === this.#token) this.#paint(null, window);
      },
    );
  }
}
