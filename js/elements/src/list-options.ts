/** The attributes of `<os-list>` (M5 spec §12), read into typed options with the documented defaults. */
import { parseLocale } from './options';
import { parseTheme, type Theme } from './theme';

/** The statuses `status` narrows the list to; `requested` makes it the approvals inbox (spec §12.1). */
/** `overdue`: the loans out past their end (M8 part D decision 29), whatever their status. */
export type ListStatus = 'requested' | 'confirmed' | 'overdue';

export interface ListOptions {
  /** Where the host mounted the API. */
  apiBase: string;
  workspaceId: string;
  /** A canonical BCP 47 tag (M5 spec §15.1). */
  locale: string;
  /** `light` (default), `dark` or `auto`, which follows the system (M5 spec §16.3). */
  theme: Theme;
  credentials: RequestCredentials;
  /** The zone to show: an IANA name, or `local` for the browser's; null shows the workspace's zone. */
  timeZone: string | null;
  /** Whether to follow the workspace's changes as they happen: on unless `false` or `off`. */
  live: boolean;
  /** Whether the toolbar shows our controls (navigation and the filter): on unless `false` or `off`. */
  controls: boolean;
  /** The window's first and last days (`YYYY-MM-DD`) as written; the window reads them (Decision 7). */
  from: string | null;
  to: string | null;
  /** Only bookings with this status; null: every status the list shows. */
  status: ListStatus | null;
  /** Only the bookings the user is involved in (spec §8.1): a boolean attribute, on unless `false` or `off`. */
  mine: boolean;
  /** The columns the rows sort by, in order, each ascending (M8 part G decision 17); null: by start. */
  sort: string[] | null;
}

/** A Grid sorter: a field and its direction. */
export interface ListSorter {
  field: string;
  ascending: boolean;
}

/** The sorters for `sort`'s column ids: each known column's field, ascending; none known, or no `sort`, is by start. */
export function listSorters(
  sort: readonly string[] | null,
  columns: readonly { id: string; field: string }[],
): ListSorter[] {
  const fields = (sort ?? []).flatMap((id) => {
    const column = columns.find((known) => known.id === id);
    return column ? [{ field: column.field, ascending: true }] : [];
  });
  return fields.length > 0 ? fields : [{ field: 'start', ascending: true }];
}

export const LIST_ATTRIBUTES = [
  'api-base',
  'workspace',
  'locale',
  'theme',
  'credentials',
  'time-zone',
  'live',
  'controls',
  'from',
  'to',
  'status',
  'mine',
  'sort',
] as const;

const REQUIRED = ['api-base', 'workspace'] as const;
const STATUSES: readonly ListStatus[] = ['requested', 'confirmed', 'overdue'];

/** `sort`'s column ids, trimmed, empty ones left out; none is null. */
export function parseSort(value: string): string[] | null {
  const ids = value
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  return ids.length > 0 ? ids : null;
}

export type ListReadResult = { options: ListOptions } | { missing: string[] };

export function readListOptions(read: (name: string) => string | null): ListReadResult {
  const text = (name: string) => read(name)?.trim() ?? '';
  const missing = REQUIRED.filter((name) => text(name) === '');
  if (missing.length > 0) return { missing };
  const off = (name: string) => ['false', 'off'].includes(text(name).toLowerCase());
  const status = text('status').toLowerCase();
  return {
    options: {
      apiBase: text('api-base'),
      workspaceId: text('workspace'),
      locale: parseLocale(read('locale')),
      theme: parseTheme(read('theme')),
      credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
      timeZone: text('time-zone') || null,
      live: !off('live'),
      controls: !off('controls'),
      from: text('from') || null,
      to: text('to') || null,
      status: STATUSES.find((known) => known === status) ?? null,
      mine: read('mine') !== null && !off('mine'),
      sort: parseSort(text('sort')),
    },
  };
}
