/**
 * The approvals' count: one page of 100 requested bookings and one of 100 series the
 * person may approve; past 99 it shows as `99+`.
 */
import type { ApiClient } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';

export const APPROVALS_PAGE = 100;

/** Sent on the window when the person decided a request here, so the header reads its approvals' count again. */
export const APPROVALS_CHANGED = 'os-app:approvals-changed';

export function approvalsChanged(): void {
  window.dispatchEvent(new Event(APPROVALS_CHANGED));
}

/** Calls `changed` whenever the person decided a request on this page. */
export function useApprovalsChanged(changed: () => void): void {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(APPROVALS_CHANGED, listener);
    return () => window.removeEventListener(APPROVALS_CHANGED, listener);
  }, []);
}

/** How many wait for the person's decision: a number up to 99, or `99+`. */
export async function readApprovalsCount(library: ApiClient): Promise<string> {
  const query = { approvable: true, limit: APPROVALS_PAGE };
  const [bookings, series] = await Promise.all([
    unwrap(library.GET('/v1/bookings', { params: { query } })),
    unwrap(library.GET('/v1/series', { params: { query } })),
  ]);
  // A listed series' own dates count once, as the series (the approvals page shows them under it).
  const listed = new Set(series.items.map((item) => item.id));
  const alone = bookings.items.filter((item) => !(item.series_id && listed.has(item.series_id)));
  const count = alone.length + series.items.length;
  return bookings.next_cursor || series.next_cursor || count > 99 ? '99+' : String(count);
}

/**
 * The link to the approvals: its word and the count beside it; `narrow`, an icon with the count, named in words, so a
 * phone's header keeps one line (M10 spec §2.4).
 */
export function ApprovalsLink(props: { organization: string; count: string | null; narrow?: boolean }) {
  const { t } = useI18n();
  const waiting = props.count && props.count !== '0' ? props.count : null;
  const named = waiting ? t('app.shell.approvalsWaiting', { count: waiting }) : t('app.shell.approvals');
  const to = `/o/${encodeURIComponent(props.organization)}/approvals`;
  const badge = waiting && (
    <span className="badge" aria-hidden="true">
      {waiting}
    </span>
  );
  if (props.narrow) {
    return (
      <Link to={to} className="header-link header-icon-link" aria-label={named} title={named}>
        {/* A clipboard with a tick. */}
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
          <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 4H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2" />
            <path d="M10 2.5h4a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1Z" />
            <path d="m8.5 13.5 2.5 2.5 4.5-4.5" />
          </g>
        </svg>
        {badge}
      </Link>
    );
  }
  return (
    <Link to={to} className="header-link" aria-label={waiting ? named : undefined}>
      {t('app.shell.approvals')}
      {badge}
    </Link>
  );
}
