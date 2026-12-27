/**
 * My bookings (`/o/:org/my`): the person's bookings from today to 400 days ahead (the library's widest window), by
 * start, with their status, their workspace, and "Cancel booking" where the server allows it. One of a series says that
 * it repeats, and its "Cancel booking" asks which ones.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, BookingAction, Problem, User } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import type { AiProposalSummary } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { readAround } from '../reads/around';
import { useBookingChanged } from '../reads/booking-changed';
import { CancelRepeated } from '../reads/cancel-repeated';
import { decideBooking, stale } from '../reads/decide';
import { workspaceLink } from '../reads/describe';
import { type Names, readNames } from '../reads/names';
import { Rows, RowText, StatusChip } from '../reads/rows';
import { myBookingTitle } from '../reads/title';
import { useBookingDialog } from '../routing/dialog-address';
import { useClients, useSignedIn } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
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
    ({ booking }) => booking.id,
  );
  const items = paged.items ?? [];
  const changes = useRef(0);
  useBookingChanged(async ({ booking, id }) => {
    const row = items.find((item) => item.booking.id === id);
    if (!row) return paged.again();
    changes.current += 1;
    const change = changes.current;
    // In its place at once, then with what the person may still do with it.
    if (booking) paged.replace({ ...row, booking });
    try {
      const path = { booking_id: row.booking.id };
      const now = booking ?? (await unwrap(library.GET('/v1/bookings/{booking_id}', { params: { path } })));
      const { allowed } = await readAround(library, now);
      if (change === changes.current) paged.replace({ ...row, booking: now, allowed: allowed ?? row.allowed });
    } catch {
      paged.again();
    }
  });
  const [said, setSaid] = useState<{ text: string } | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  // The row is drawn anew: the line that says why takes the focus.
  useEffect(() => {
    if (said) line.current?.focus();
  }, [said]);
  return (
    <Page title={t('app.my.title')}>
      <Proposals organization={org} />
      <StatusLine ref={line}>{said?.text ?? null}</StatusLine>
      <Loaded loading={paged.loading} problem={paged.problem} reload={paged.again} kept={paged.items !== undefined}>
        {items.length === 0 ? (
          <Empty title={t('app.my.none')} />
        ) : (
          <Rows>
            {items.map((row) => (
              <MyBookingRow
                key={row.booking.id}
                row={row}
                organization={org}
                onOutdated={(text) => {
                  setSaid({ text });
                  paged.reload();
                }}
              />
            ))}
          </Rows>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}

/**
 * A row of the person's bookings: what is booked, which opens its details, and its type, or the type alone for the person's
 * own time; its time, its status and its workspace, and "Cancel booking" where the server allows it, saying a refusal
 * under it. A product's page names its own `title` and `when`, puts a `picture` before them, adds a `note`, leaves out
 * the workspace, offers a `change` before Cancel, or no Cancel (`cancel: false`). One of a series says "Repeats", and
 * its Cancel asks which ones.
 */
export function MyBookingRow(props: {
  row: MyRow;
  organization: string;
  title?: string;
  when?: ReactNode;
  picture?: ReactNode;
  note?: ReactNode;
  workspace?: boolean;
  /** A button, there until the booking is cancelled. */
  change?: ReactNode;
  cancel?: boolean;
  /**
   * The list is no longer so: all of a series are cancelled, others of the list too, or somebody else changed this one
   * meanwhile. The page reads it again, and says `said`.
   */
  onOutdated(said: string): void;
}) {
  const { t, translator, zone } = useI18n();
  const { library } = useClients();
  const { session } = useSignedIn();
  /** As it was answered here, until the list has it as new. */
  const [answered, setAnswered] = useState<Booking | null>(null);
  const booking = answered && answered.version > props.row.booking.version ? answered : props.row.booking;
  const details = useBookingDialog();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { names, allowed } = props.row;
  const cancel = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      setAnswered(await decideBooking(library, booking.id, 'cancel', booking.version));
    } catch (error) {
      const found = problemOf(error);
      if (stale(found.problem)) props.onOutdated(t('app.booking.changed'));
      else if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  const { title, subtitle } =
    props.title === undefined ? myBookingTitle(booking, names, session.user.id, t) : { title: props.title };
  const live = booking.status !== 'cancelled' && booking.status !== 'declined' && !booking.returned_at;
  const mayCancel = props.cancel !== false && allowed.includes('cancel') && live;
  const series = booking.series_id;
  const when = props.when ?? <When start={booking.start} end={booking.end} dayZone={names.dayZone(booking)} />;
  const line = (
    <>
      <RowText title={title} link={details.link(booking.id)}>
        {subtitle && <span>{subtitle}</span>}
        {when}
        {props.workspace !== false && (
          <MuiLink component={Link} to={workspaceLink(props.organization, booking.workspace_id, booking.start, zone)}>
            {names.workspace(booking.workspace_id) ?? t('app.names.unknown')}
          </MuiLink>
        )}
      </RowText>
      {props.note}
      {series && <Tag>{t('app.my.repeats')}</Tag>}
      <StatusChip status={booking.status} returned={Boolean(booking.returned_at)} />
      {live && (props.change || mayCancel) && (
        // Together: on a phone both go under the status.
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {props.change}
          {mayCancel && series && <Button onClick={() => setAsking(true)}>{t('app.booking.cancel')}</Button>}
          {mayCancel && !series && (
            <ConfirmButton
              label={t('app.booking.cancel')}
              confirm={t('app.booking.cancelConfirm')}
              disabled={busy}
              onConfirm={() => void cancel()}
            />
          )}
        </Box>
      )}
      {asking && series && (
        <CancelRepeated
          booking={booking}
          series={series}
          title={title}
          when={when}
          onOne={(cancelled) => {
            setAsking(false);
            setAnswered(cancelled);
          }}
          onAll={() => {
            setAsking(false);
            props.onOutdated(t('app.my.cancelledAll'));
          }}
          onStale={() => {
            setAsking(false);
            props.onOutdated(t('app.booking.changed'));
          }}
          onClose={() => setAsking(false)}
        />
      )}
      {refusal && (
        <Box sx={{ flexBasis: '100%' }}>
          <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
        </Box>
      )}
    </>
  );
  return (
    <li>
      {props.picture ? (
        <>
          <Box sx={{ alignSelf: { xs: 'flex-start', sm: 'center' } }}>{props.picture}</Box>
          {/* Beside the picture: on a phone the chip and the button wrap under the title, not under the picture. */}
          <Box
            sx={{
              flex: '1 1 0',
              minWidth: 0,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '8px 16px',
            }}
          >
            {line}
          </Box>
        </>
      ) : (
        line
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
    <Box component="section" aria-labelledby="proposals-title" sx={{ mb: 4 }}>
      <Typography variant="h2" id="proposals-title">
        {t('app.proposals.title', { count: items.length })}
      </Typography>
      <Typography sx={{ mt: 0.5, mb: 1.5, color: 'text.secondary' }}>{t('app.proposals.note')}</Typography>
      <Rows>
        {items.map((item) => (
          <li key={item.id}>
            <Box sx={{ flex: '1 1 16rem', minWidth: 0, overflowWrap: 'anywhere' }}>{item.summary}</Box>
            <Actions>
              <Button
                component={Link}
                to={`/o/${org}/w/${encodeURIComponent(item.workspace_id)}?proposal=${encodeURIComponent(item.id)}`}
              >
                {t('app.proposals.open')}
              </Button>
              <Button onClick={() => void drop(item.id)}>{t('app.proposal.discard')}</Button>
            </Actions>
          </li>
        ))}
      </Rows>
    </Box>
  );
}
