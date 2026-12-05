/** The attributes of `<os-list>` (M5 spec §12), read into typed options with the documented defaults. */
import type { Locale } from '@open-scheduler/core';
import { parseLocale } from './options';

/** The statuses `status` narrows the list to; `requested` makes it the approvals inbox (spec §12.1). */
export type ListStatus = 'requested' | 'confirmed';

export interface ListOptions {
  /** Where the host mounted the API. */
  apiBase: string;
  workspaceId: string;
  locale: Locale;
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
}

export const LIST_ATTRIBUTES = [
  'api-base',
  'workspace',
  'locale',
  'credentials',
  'time-zone',
  'live',
  'controls',
  'from',
  'to',
  'status',
  'mine',
] as const;

const REQUIRED = ['api-base', 'workspace'] as const;
const STATUSES: readonly ListStatus[] = ['requested', 'confirmed'];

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
      credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
      timeZone: text('time-zone') || null,
      live: !off('live'),
      controls: !off('controls'),
      from: text('from') || null,
      to: text('to') || null,
      status: STATUSES.find((known) => known === status) ?? null,
      mine: read('mine') !== null && !off('mine'),
    },
  };
}
