/** The attributes of `<os-calendar>` (M5 spec §11), read into typed options with the documented defaults. */
import { parseDate, parseLocale } from './options';
import { parseTheme, type Theme } from './theme';

/** Bryntum Calendar Community's modes the calendar offers (spec §11.1). */
export type CalendarView = 'day' | 'week' | 'month' | 'year' | 'agenda';
export const CALENDAR_VIEWS: readonly CalendarView[] = ['day', 'week', 'month', 'year', 'agenda'];

export interface CalendarOptions {
  /** Where the host mounted the API. */
  apiBase: string;
  workspaceId: string;
  /** A canonical BCP 47 tag (M5 spec §15.1). */
  locale: string;
  /** `light` (default), `dark` or `auto`, which follows the system (M5 spec §16.3). */
  theme: Theme;
  /** The view asked for; null: `week`, or `agenda` when the element is under 600 px wide at its first render. */
  view: CalendarView | null;
  /** Local midnight of the day to start at. */
  date: Date;
  credentials: RequestCredentials;
  /** The zone to show: an IANA name, or `local` for the browser's; null shows the workspace's zone. */
  timeZone: string | null;
  /** Whether to follow the workspace's changes as they happen: on unless `false` or `off`. */
  live: boolean;
  /** Whether the toolbar shows our controls: on unless `false` or `off`. */
  controls: boolean;
  /** The resources whose bookings show (Decision 4), in the attribute's order without repeats; none: all of them. */
  resources: string[];
}

export const CALENDAR_ATTRIBUTES = [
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
  'resources',
] as const;

const REQUIRED = ['api-base', 'workspace'] as const;

export type CalendarReadResult = { options: CalendarOptions } | { missing: string[] };

/** Comma-separated ids: trimmed, without empty ones or repeats. */
export function parseIds(value: string | null): string[] {
  const ids = (value ?? '').split(',').map((id) => id.trim());
  return [...new Set(ids.filter((id) => id !== ''))];
}

export function readCalendarOptions(
  read: (name: string) => string | null,
  today: Date = new Date(),
): CalendarReadResult {
  const text = (name: string) => read(name)?.trim() ?? '';
  const missing = REQUIRED.filter((name) => text(name) === '');
  if (missing.length > 0) return { missing };
  const off = (name: string) => ['false', 'off'].includes(text(name).toLowerCase());
  const view = text('view').toLowerCase();
  return {
    options: {
      apiBase: text('api-base'),
      workspaceId: text('workspace'),
      locale: parseLocale(read('locale')),
      theme: parseTheme(read('theme')),
      view: CALENDAR_VIEWS.find((known) => known === view) ?? null,
      date: parseDate(read('date'), today),
      credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
      timeZone: text('time-zone') || null,
      live: !off('live'),
      controls: !off('controls'),
      resources: parseIds(read('resources')),
    },
  };
}
