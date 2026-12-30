/** The attributes of `<os-timeline>` (spec §6.3, M2 spec §10.2), read into typed options with the documented defaults. */
import { browserZone, canonicalLocale, displayZone, type UtilizationMode, wallClock } from '@open-scheduler/core';
import { parseTheme, type Theme } from './theme';

/** Extra request headers for a view's or a form's requests, e.g. `() => ({ Authorization: 'Bearer …' })`. */
export type HeaderSource = () => Record<string, string> | Promise<Record<string, string>>;

export type View = 'day' | 'week' | 'month' | 'year';
export const VIEWS: readonly View[] = ['day', 'week', 'month', 'year'];

export interface TimelineOptions {
  /** Where the host mounted the API. */
  apiBase: string;
  workspaceId: string;
  /** A canonical BCP 47 tag (M5 spec §15.1): its language picks our messages, the whole tag the formats. */
  locale: string;
  /** `light` (default), `dark` or `auto`, which follows the system (M5 spec §16.3). */
  theme: Theme;
  view: View;
  /** Local midnight of the day to start at. */
  date: Date;
  /** Whether the page names the day; otherwise it is today, by the clock of the zone shown once that is known. */
  dateGiven: boolean;
  credentials: RequestCredentials;
  /** The zone to show: an IANA name, or `local` for the browser's; null shows the workspace's zone. */
  timeZone: string | null;
  /** Whether to follow the workspace's changes as they happen (M3 spec §6.6): on unless `false` or `off`. */
  live: boolean;
  /** Whether the toolbar shows our controls (navigation, grouping, filter): on unless `false` or `off`. */
  controls: boolean;
  /**
   * What each row's utilization strip says (M5 spec §14): `off`, `percent` (the attribute
   * empty, `on` or `true`) or `left`; null without the attribute: the workspace's `views.utilization`, else off.
   */
  utilization: UtilizationMode | null;
  /**
   * Whether the toolbar offers the Utilization toggle: not when `utilization` is `none`, for a page where capacity
   * means nothing (a leave calendar), which also keeps the strip off.
   */
  utilizationToggle: boolean;
  /** Whether the page named a `view`: without one, the workspace's `views.range` picks it (decision 21). */
  viewGiven: boolean;
  /** The resources whose rows show, in the attribute's order without repeats; none: all of the workspace's. */
  resources: string[];
  /** The resources whose rows show only while something is booked in them in the days shown; none unless named. */
  resourcesIfBooked: string[];
  /** Whether a resource's name is one to press, which tells the page (`os-open-resource`): off unless present. */
  openResources: boolean;
  /** Whether a dragged booking, or one whose edge was pulled, moves only after a question: off unless present. */
  confirmMoves: boolean;
  /** Whether a booking's menu offers Delete, to who may: on unless `false` or `off`. */
  deletable: boolean;
}

/** The `utilization` attribute's value as a mode (`none`: off); null when it's absent. */
export function parseUtilization(value: string | null): UtilizationMode | null {
  if (value === null) return null;
  const text = value.trim().toLowerCase();
  if (text === 'false' || text === 'off' || text === 'none') return 'off';
  return text === 'left' ? 'left' : 'percent';
}

/** A property's value as a mode: `true` is percent, `false` off, a string as the attribute reads it. */
export function utilizationValue(value: unknown): UtilizationMode {
  if (value === true) return 'percent';
  if (typeof value !== 'string') return 'off';
  return parseUtilization(value) ?? 'off';
}

export const ATTRIBUTES = [
  'api-base',
  'workspace',
  'locale',
  'theme',
  'view',
  'date',
  'credentials',
  'time-zone',
  'live',
  'controls',
  'utilization',
  'resources',
  'resources-if-booked',
  'open-resources',
  'confirm-moves',
  'deletable',
] as const;

const REQUIRED = ['api-base', 'workspace'] as const;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type ReadResult = { options: TimelineOptions } | { missing: string[] };

/** The tag as a canonical one (`de-at` → `de-AT`, `en_GB` → `en-GB`); a missing or broken one is `en`. */
export function parseLocale(value: string | null): string {
  return canonicalLocale(value);
}

/** Comma-separated ids: trimmed, without empty ones or repeats. */
export function parseIds(value: string | null): string[] {
  const ids = (value ?? '').split(',').map((id) => id.trim());
  return [...new Set(ids.filter((id) => id !== ''))];
}

/** `YYYY-MM-DD` as local midnight; null for anything else, including impossible dates. */
function namedDay(value: string | null): Date | null {
  const match = DATE.exec(value?.trim() ?? '');
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return date;
  }
  return null;
}

/** `YYYY-MM-DD` as local midnight; anything else (including impossible dates) means today. */
export function parseDate(value: string | null, today: Date): Date {
  return namedDay(value) ?? new Date(today.getFullYear(), today.getMonth(), today.getDate());
}

/**
 * The day the tag names, or else today in the zone shown: its `time-zone`, or the workspace's (`known`), which only a
 * read tells; until then by the browser's clock.
 */
export function readDay(
  read: (name: string) => string | null,
  now: Date,
  known: string = browserZone(),
): { date: Date; dateGiven: boolean } {
  const today = wallClock(now, displayZone(read('time-zone'), known));
  return { date: parseDate(read('date'), today), dateGiven: namedDay(read('date')) !== null };
}

/**
 * Whether the page asks for another day than before: it names another, names one at last, or takes its day away. Without
 * a `date`, only the clock moves the day: that asks nothing.
 */
export function dayAsked(
  before: { date: Date; dateGiven: boolean },
  after: { date: Date; dateGiven: boolean },
): boolean {
  if (!before.dateGiven && !after.dateGiven) return false;
  return before.dateGiven !== after.dateGiven || before.date.getTime() !== after.date.getTime();
}

/** Whether an attribute that is off unless present is on: with any value but `false` and `off`. */
export function present(value: string | null): boolean {
  return value !== null && !['false', 'off'].includes(value.trim().toLowerCase());
}

/** `known`: the workspace's zone, once a read has told it. */
export function readOptions(read: (name: string) => string | null, now: Date = new Date(), known?: string): ReadResult {
  const text = (name: string) => read(name)?.trim() ?? '';
  const missing = REQUIRED.filter((name) => text(name) === '');
  if (missing.length > 0) return { missing };
  return {
    options: {
      apiBase: text('api-base'),
      workspaceId: text('workspace'),
      locale: parseLocale(read('locale')),
      theme: parseTheme(read('theme')),
      view: VIEWS.find((view) => view === text('view').toLowerCase()) ?? 'month',
      ...readDay(read, now, known),
      credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
      timeZone: text('time-zone') || null,
      live: !['false', 'off'].includes(text('live').toLowerCase()),
      controls: !['false', 'off'].includes(text('controls').toLowerCase()),
      utilization: parseUtilization(read('utilization')),
      utilizationToggle: text('utilization').toLowerCase() !== 'none',
      viewGiven: VIEWS.some((view) => view === text('view').toLowerCase()),
      resources: parseIds(read('resources')),
      resourcesIfBooked: parseIds(read('resources-if-booked')),
      openResources: present(read('open-resources')),
      confirmMoves: present(read('confirm-moves')),
      deletable: !['false', 'off'].includes(text('deletable').toLowerCase()),
    },
  };
}
