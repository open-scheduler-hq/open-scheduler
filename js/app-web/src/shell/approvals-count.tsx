/**
 * The approvals' count (part F plan, decision 9): one page of 100 requested bookings and one of 100 series the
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

export function ApprovalsLink(props: { organization: string; count: string | null }) {
  const { t } = useI18n();
  const waiting = props.count && props.count !== '0' ? props.count : null;
  return (
    <Link
      to={`/o/${encodeURIComponent(props.organization)}/approvals`}
      className="header-link"
      aria-label={waiting ? t('app.shell.approvalsWaiting', { count: waiting }) : undefined}
    >
      {t('app.shell.approvals')}
      {waiting && (
        <span className="badge" aria-hidden="true">
          {waiting}
        </span>
      )}
    </Link>
  );
}
