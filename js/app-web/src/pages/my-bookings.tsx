/**
 * My bookings (`/o/:org/my`): the person's bookings from today to 400 days ahead (the library's widest window), by
 * start, with their status, their workspace, and "Cancel booking" where the server allows it.
 */
import type { ApiClient, Booking, BookingAction, Problem, User } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { AiProposalSummary } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { decideBooking } from '../reads/decide';
import { workspaceLink } from '../reads/describe';
import { type Names, readNames } from '../reads/names';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { When, windowFromToday } from '../ui/when';
import { useDiscard } from './proposal';

export const MY_WINDOW_DAYS = 400;
export const MY_PAGE = 100;

/** A page of the person's bookings (`mine`), as the library sends it, with what they may do with each. */
export interface MinePage {
  items: Booking[];
  allowed: Readonly<Record<string, readonly BookingAction[]>>;
  users: User[];
  next_cursor: string | null;
}

/**
 * A page of the person's bookings from the start of today in `zone` to `MY_WINDOW_DAYS` ahead; `workspace`: only its;
 * `overdue`: instead, the loans out past their end, whenever they began.
 */
export async function readMine(
  library: ApiClient,
  options: { zone: string; workspace?: string; overdue?: boolean; cursor?: string | null },
  signal: AbortSignal,
): Promise<MinePage> {
  const when = options.overdue ? { overdue: true } : windowFromToday(options.zone, MY_WINDOW_DAYS);
  const page = await unwrap(
    library.GET('/v1/bookings', {
      params: {
        query: {
          mine: true,
          ...when,
          ...(options.workspace ? { workspace_id: options.workspace } : {}),
          include: 'allowed,users',
          limit: MY_PAGE,
          ...(options.cursor ? { cursor: options.cursor } : {}),
        },
      },
      signal,
    }),
  );
  return {
    items: page.items,
    allowed: page.allowed ?? {},
    users: page.users ?? [],
    next_cursor: page.next_cursor ?? null,
  };
}

export interface MyRow {
  booking: Booking;
  allowed: readonly BookingAction[];
  names: Names;
}

export function MyBookingsPage() {
  const { t, zone } = useI18n();
  const { org = '' } = useParams();
  const { library } = useClients();
  const paged = usePaged<MyRow>(
    async (cursor, signal) => {
      const page = await readMine(library, { zone, cursor }, signal);
      const names = await readNames(
        library,
        { workspaces: page.items.map((item) => item.workspace_id), users: page.users },
        signal,
      );
      const items = [...page.items]
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .map((booking) => ({ booking, allowed: page.allowed[booking.id] ?? [], names }));
      return { items, next_cursor: page.next_cursor };
    },
    [library, org, zone],
  );
  const items = paged.items ?? [];
  return (
    <Page title={t('app.my.title')}>
      <Proposals organization={org} />
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {items.length === 0 ? (
          <p>{t('app.my.none')}</p>
        ) : (
          <ul className="booking-list">
            {items.map((row) => (
              <MyBookingRow key={row.booking.id} row={row} organization={org} />
            ))}
          </ul>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}

/**
 * A row of the person's bookings: its type, linked to its page, its time, its status and its workspace, and "Cancel
 * booking" where the server allows it, saying a refusal under it. A product's page names its own `title` and `when`,
 * adds a `note`, leaves out the workspace, or offers no Cancel (`cancel: false`).
 */
export function MyBookingRow(props: {
  row: MyRow;
  organization: string;
  title?: string;
  when?: ReactNode;
  note?: ReactNode;
  workspace?: boolean;
  cancel?: boolean;
}) {
  const { t, translator, zone } = useI18n();
  const { library } = useClients();
  const [booking, setBooking] = useState(props.row.booking);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { names, allowed } = props.row;
  const org = encodeURIComponent(props.organization);
  const cancel = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      setBooking(await decideBooking(library, booking.id, 'cancel', booking.version));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  const type = props.title ?? names.bookingType(booking.booking_type_id)?.name ?? t('app.names.unknown');
  const mayCancel =
    props.cancel !== false &&
    allowed.includes('cancel') &&
    booking.status !== 'cancelled' &&
    booking.status !== 'declined';
  return (
    <li className="booking-row">
      <div className="booking-row-main">
        <Link to={`/o/${org}/bookings/${encodeURIComponent(booking.id)}`} className="booking-row-title">
          {type}
        </Link>
        {props.when ?? <When start={booking.start} end={booking.end} />}
        <span className={`booking-status status-${booking.status}`}>{t(`app.status.${booking.status}`)}</span>
        {props.note}
        {props.workspace !== false && (
          <Link to={workspaceLink(props.organization, booking.workspace_id, booking.start, zone)}>
            {names.workspace(booking.workspace_id) ?? t('app.names.unknown')}
          </Link>
        )}
      </div>
      {mayCancel && (
        <ConfirmButton
          label={t('app.booking.cancel')}
          confirm={t('app.booking.cancelConfirm')}
          disabled={busy}
          onConfirm={() => void cancel()}
        />
      )}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </li>
  );
}

/**
 * An assistant's open proposals, when there are any: each one's summary, "Open" (its
 * workspace's page, which shows it) and "Discard". Nothing without the AI plugin.
 */
function Proposals(props: { organization: string }) {
  const { t } = useI18n();
  const { ai } = useClients();
  const discard = useDiscard();
  const read = useApi(
    async (signal) => {
      const answer = await ai.GET('/v1/plugins/ai/proposals', { signal });
      return answer.data?.items ?? [];
    },
    [ai],
  );
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const items = (read.data ?? []).filter((item: AiProposalSummary) => !dropped.has(item.id));
  if (items.length === 0) return null;
  const org = encodeURIComponent(props.organization);
  const drop = async (id: string) => {
    setDropped((before) => new Set([...before, id]));
    await discard(id);
  };
  return (
    <section className="proposals" aria-labelledby="proposals-title">
      <h2 id="proposals-title">{t('app.proposals.title', { count: items.length })}</h2>
      <p className="hint">{t('app.proposals.note')}</p>
      <ul className="booking-list">
        {items.map((item) => (
          <li key={item.id} className="proposal-row">
            <span className="proposal-summary">{item.summary}</span>
            <Link
              to={`/o/${org}/w/${encodeURIComponent(item.workspace_id)}?proposal=${encodeURIComponent(item.id)}`}
              className="button"
            >
              {t('app.proposals.open')}
            </Link>
            <button type="button" className="button" onClick={() => void drop(item.id)}>
              {t('app.proposal.discard')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
