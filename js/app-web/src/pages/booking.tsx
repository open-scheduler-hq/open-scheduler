/**
 * A booking's page (`/o/:org/bookings/:id`): the booking, its history, a link to its
 * workspace at its date, and approve, decline and cancel as `include=allowed` says on the list around it (* the server
 * still decides, and a refusal shows). A private booking answers 403: the page says the person can't see it. A loan
 * shows its handover, and "Check out" / "Return" when allowed. A product's booking is said in the product's words, and
 * its times are in the product's zone (M10 spec §6.3), not the viewer's: named at the top when it isn't the viewer's,
 * as an item's page does.
 */
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, BookingAction, BookingType, Messages, User } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { unwrap } from '../api/problems';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n, WordsProvider } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { productChangeButton, productWords, useProductOf } from '../products/words';
import { decideBooking } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { HandoverActions, HandoverState } from '../reads/handover-actions';
import { type Names, readNames } from '../reads/names';
import { readAll } from '../reads/pages';
import { StatusChip } from '../reads/rows';
import { bookingTitle } from '../reads/title';
import { useClients, useSignedIn } from '../session/session';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { Quote } from '../ui/quote';
import { Tag } from '../ui/tag';
import { NotFound } from './not-found';

export const HISTORY_PAGE = 200;
const NEIGHBOURS = 1000;

/**
 * The people of a series, for their names: the library names people only on a list (`include=users`). Nothing when
 * that read is refused.
 */
export async function peopleAround(
  library: ApiClient,
  item: { workspace_id: string },
  signal: AbortSignal,
  series: string,
): Promise<User[]> {
  try {
    const query = { workspace_id: item.workspace_id, series_id: series, include: 'users', limit: 1 };
    const page = await unwrap(library.GET('/v1/bookings', { params: { query }, signal }));
    return page.users ?? [];
  } catch {
    return [];
  }
}

/**
 * The list around a booking (its workspace, its time): the people's names, and what the person may do with the
 * booking; null when that's unknown (the read refused, or the booking past the page).
 */
async function around(
  library: ApiClient,
  booking: Booking,
  signal: AbortSignal,
): Promise<{ users: User[]; allowed: readonly BookingAction[] | null }> {
  try {
    const query = {
      workspace_id: booking.workspace_id,
      from: booking.start,
      to: booking.end,
      include: 'allowed,users',
      limit: NEIGHBOURS,
    };
    const page = await unwrap(library.GET('/v1/bookings', { params: { query }, signal }));
    return { users: page.users ?? [], allowed: page.allowed?.[booking.id] ?? null };
  } catch {
    return { users: [], allowed: null };
  }
}

async function readBooking(library: ApiClient, id: string, signal: AbortSignal) {
  const booking = await unwrap(
    library.GET('/v1/bookings/{booking_id}', { params: { path: { booking_id: id } }, signal }),
  );
  // The history names who acted and for whom a substitute did.
  const actors: User[] = [];
  const [history, { users, allowed }] = await Promise.all([
    readAll(async (cursor) => {
      const page = await unwrap(
        library.GET('/v1/bookings/{booking_id}/history', {
          params: {
            path: { booking_id: id },
            query: { limit: HISTORY_PAGE, include: 'users', ...(cursor ? { cursor } : {}) },
          },
          signal,
        }),
      );
      actors.push(...(page.users ?? []));
      return page;
    }),
    around(library, booking, signal),
  ]);
  const names = await readNames(library, { workspaces: [booking.workspace_id], users: [...users, ...actors] }, signal);
  return { booking, history, names, allowed };
}

const NO_WORDS: Messages = {};

/** A product's zone: its workspace's; null when that can't be read (the viewer's zone then). */
async function zoneOf(library: ApiClient, workspace: string, signal: AbortSignal): Promise<string | null> {
  try {
    const read = library.GET('/v1/workspaces/{workspace_id}', {
      params: { path: { workspace_id: workspace } },
      signal,
    });
    return (await unwrap(read)).time_zone;
  } catch {
    return null;
  }
}

export function BookingPage() {
  const { org = '', booking: id = '' } = useParams();
  const { library } = useClients();
  const { language, zone: own } = useI18n();
  const state = useApi((signal) => readBooking(library, id, signal), [library, id]);
  const workspace = state.data?.booking.workspace_id;
  const product = useProductOf(workspace);
  // Only a product's booking reads its zone: a workspace of the organization's own stays in the viewer's.
  const zoned = product && workspace !== undefined ? workspace : null;
  const zone = useApi(
    async (signal) => ({ workspace: zoned, zone: zoned ? await zoneOf(library, zoned, signal) : null }),
    [library, zoned],
  );
  const known = zone.data?.workspace === zoned && !zone.loading;
  const shown = (known && zone.data?.zone) || undefined;
  if (state.problem?.status === 404) return <NotFound />;
  return (
    <WordsProvider messages={product ? productWords(product, language) : NO_WORDS} timeZone={shown}>
      <BookingView
        id={id}
        organization={org}
        state={state}
        zoneless={zoned !== null && !known}
        {...(shown !== undefined && shown !== own ? { zone: shown } : {})}
      />
    </WordsProvider>
  );
}

function BookingView(props: {
  id: string;
  organization: string;
  state: ApiState<Awaited<ReturnType<typeof readBooking>>>;
  /** Its product's zone isn't read yet, so its times can't be shown. */
  zoneless: boolean;
  /** The product's zone its times are in, when it isn't the viewer's: the page names it. */
  zone?: string;
}) {
  const { id, organization: org, state } = props;
  const { t, zone } = useI18n();
  const { session } = useSignedIn();
  const product = useProductOf(state.data?.booking.workspace_id);
  const personless = product === 'products.leave';
  const shell = useShell();
  const { library } = useClients();
  const [changed, setChanged] = useState<Booking | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (state.problem?.status === 403) {
    return (
      <Page title={t('app.booking.title')}>
        <Empty title={t('app.booking.private')} />
      </Page>
    );
  }
  const data = state.data;
  // The decision's answer until a reread brings a version as new (the history comes with the reread).
  const read = data?.booking;
  const booking = changed?.id === id && (!read || changed.version > read.version) ? changed : read;
  // While it's read again it stays: what was pressed keeps the focus.
  const loading = props.zoneless || (state.loading && read?.id !== id);
  // One's own leave that has started is HR's to cancel, as on My leave: it would give back days already taken.
  const forHr =
    personless &&
    booking?.status === 'confirmed' &&
    booking.booked_for === session.user.id &&
    Date.parse(booking.start) <= Date.now() &&
    shell?.shown.some((item) => item.workspace === booking.workspace_id && item.bookOthers) !== true;
  return (
    <Page {...bookingTitle(booking, data?.names, t, t('app.booking.title'))}>
      <StatusLine>{note}</StatusLine>
      <Loaded loading={loading} problem={state.problem} reload={state.reload}>
        {booking && data && (
          <Beside>
            <BookingCard>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                <StatusChip status={booking.status} returned={Boolean(booking.returned_at)} />
                {booking.tentative === true && <Tag tone="warning">{t('app.booking.tentative')}</Tag>}
                {props.zone && (
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {t('app.booking.zone', { zone: props.zone })}
                  </Typography>
                )}
              </Box>
              <HandoverState
                booking={booking}
                who={(person) =>
                  !person
                    ? t('app.history.someone')
                    : person === session.user.id
                      ? session.user.display_name || session.user.email
                      : (data.names.user(person) ?? t('app.history.someone'))
                }
              />
              <Described item={booking} names={data.names} organization={org} personless={personless} />
              <DecisionActions
                // The answer's version is newer than what was read: the next stage may be the reader's too, or not.
                waits={booking !== read}
                canDecide={booking.status === 'requested' && data.allowed?.includes('approve') === true}
                canCancel={
                  (booking.status === 'requested' || booking.status === 'confirmed') &&
                  !booking.returned_at &&
                  !forHr &&
                  (data.allowed === null || data.allowed.includes('cancel'))
                }
                change={productChangeButton(product, data.allowed, zone, {
                  organization: org,
                  booking,
                  nameOf: data.names.resource,
                  onChanged: (result, said) => {
                    setNote(said);
                    setChanged(result);
                    state.reload();
                  },
                  onStale: () => {
                    setChanged(null);
                    setNote(t('app.booking.changed'));
                    state.reload();
                  },
                })}
                decide={(decision, comment) => decideBooking(library, booking.id, decision, booking.version, comment)}
                onDecided={(_, result) => {
                  setNote(null);
                  setChanged(result as Booking);
                  state.reload();
                }}
                onStale={() => {
                  setChanged(null);
                  setNote(t('app.booking.changed'));
                  state.reload();
                }}
              />
              <HandoverActions
                library={library}
                booking={booking}
                // The read's actions once the reread shows the answer's version or a newer one.
                allowed={booking === read ? data.allowed : null}
                onDone={(result) => {
                  setNote(null);
                  setChanged(result);
                  state.reload();
                }}
                onStale={() => {
                  setChanged(null);
                  setNote(t('app.booking.changed'));
                  state.reload();
                }}
              />
            </BookingCard>
            <History history={data.history} names={data.names} type={data.names.bookingType(booking.booking_type_id)} />
          </Beside>
        )}
      </Loaded>
    </Page>
  );
}

/** What it is and what may be done with it; the history stands beside it where the window has the room. */
export const BookingCard = styled(Card)({ display: 'grid', gap: 18, maxWidth: '46rem', padding: 20 });

const Beside = styled('div')(({ theme }) => ({
  display: 'grid',
  gap: 24,
  alignItems: 'start',
  [theme.breakpoints.up('lg')]: { gridTemplateColumns: 'minmax(0, 46rem) minmax(0, 1fr)' },
}));

/** One line down the entries' left, a dot on it for each. */
const Entries = styled('ol')({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  '& > li': { position: 'relative', paddingInlineStart: 22, paddingBottom: 16, overflowWrap: 'anywhere' },
  '& > li:last-of-type': { paddingBottom: 0 },
  '& > li::before': {
    content: '""',
    position: 'absolute',
    insetInlineStart: 0,
    top: 7,
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: 'var(--mui-palette-control-hover)',
  },
  '& > li:not(:last-of-type)::after': {
    content: '""',
    position: 'absolute',
    insetInlineStart: 3.5,
    top: 19,
    bottom: -3,
    width: 1,
    backgroundColor: 'var(--mui-palette-control-quiet)',
  },
});

interface HistoryEntry {
  id: string;
  status: string;
  comment?: string | null;
  user_id?: string | null;
  created_at: string;
  /** The approval stage the action was at (M8 spec §3.1). */
  stage?: string | null;
  /** Whom a substitute acted for (M8 spec §3.3). */
  on_behalf_of?: string | null;
  /** A check-out or a return, which kept the status (M8 spec §5.1). */
  handover?: 'check_out' | 'return' | null;
}

/**
 * The booking's history, oldest first. An approval or decline at a stage of the type's says which ("Carol approved
 * Team lead"), and a substitute's says for whom ("for Dana").
 */
function History(props: { history: HistoryEntry[]; names: Names; type: BookingType | null }) {
  const { t, tag, zone } = useI18n();
  const { session } = useSignedIn();
  if (props.history.length === 0) return null;
  const when = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const who = (id: string | null | undefined) => {
    if (!id) return t('app.history.system');
    if (id === session.user.id) return session.user.display_name || session.user.email;
    return props.names.user(id) ?? t('app.history.someone');
  };
  // Only the type's own stages are named: a type without them has the implicit stage `approval`.
  const stageLabel = (key: string) => props.type?.approval_stages?.find((stage) => stage.key === key)?.label ?? null;
  const said = (entry: HistoryEntry) => {
    const name = who(entry.user_id);
    const stage = entry.stage ? stageLabel(entry.stage) : null;
    const what = entry.handover
      ? t(entry.handover === 'check_out' ? 'app.history.checked_out' : 'app.history.returned', { who: name })
      : stage && (entry.status === 'requested' || entry.status === 'confirmed')
        ? t('app.history.stage_approved', { who: name, stage })
        : stage && entry.status === 'declined'
          ? t('app.history.stage_declined', { who: name, stage })
          : t('app.history.entry', { who: name, status: t(`app.status.${entry.status}`) });
    return entry.on_behalf_of ? `${what} ${t('app.history.on_behalf_of', { name: who(entry.on_behalf_of) })}` : what;
  };
  return (
    <section aria-labelledby="history-title">
      <Typography variant="h2" id="history-title" sx={{ mb: 1.5 }}>
        {t('app.history.title')}
      </Typography>
      {/* Safari reads a list without its numbers as one only when it says so. */}
      <Entries role="list">
        {props.history.map((entry) => (
          <li key={entry.id}>
            <Typography
              component="time"
              variant="body2"
              dateTime={entry.created_at}
              sx={{ display: 'block', color: 'text.secondary' }}
            >
              {when.format(new Date(entry.created_at))}
            </Typography>{' '}
            <span>{said(entry)}</span>
            {entry.comment && <Quote as="blockquote">{entry.comment}</Quote>}
          </li>
        ))}
      </Entries>
    </section>
  );
}
