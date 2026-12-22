/**
 * A booking's page (`/o/:org/bookings/:id`): the booking, its history, a link to its
 * workspace at its date, and approve, decline and cancel as `include=allowed` says on the list around it (* the server
 * still decides, and a refusal shows). A private booking answers 403: the page says the person can't see it. A loan
 * shows its handover, and "Check out" / "Return" when allowed. A product's booking is said in the product's words, and
 * its times are in the product's zone (M10 spec §6.3), not the viewer's: named at the top when it isn't the viewer's,
 * as an item's page does.
 */
import type { ApiClient, Booking, BookingAction, BookingType, Messages, User } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n, WordsProvider } from '../i18n/provider';
import { productWords, useProductOf } from '../products/words';
import { decideBooking } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { HandoverActions, HandoverState } from '../reads/handover-actions';
import { type Names, readNames } from '../reads/names';
import { readAll } from '../reads/pages';
import { useClients, useSignedIn } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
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
        state={zoned && !known ? { ...state, loading: true } : state}
        {...(shown !== undefined && shown !== own ? { zone: shown } : {})}
      />
    </WordsProvider>
  );
}

function BookingView(props: {
  id: string;
  organization: string;
  state: ApiState<Awaited<ReturnType<typeof readBooking>>>;
  /** The product's zone its times are in, when it isn't the viewer's: the page names it. */
  zone?: string;
}) {
  const { id, organization: org, state } = props;
  const { t } = useI18n();
  const { session } = useSignedIn();
  const personless = useProductOf(state.data?.booking.workspace_id) === 'products.leave';
  const { library } = useClients();
  const [changed, setChanged] = useState<Booking | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (state.problem?.status === 403) {
    return (
      <Page title={t('app.booking.title')}>
        <p>{t('app.booking.private')}</p>
      </Page>
    );
  }
  const data = state.data;
  // The decision's answer until a reread brings a version as new (the history comes with the reread).
  const read = data?.booking;
  const booking = changed?.id === id && (!read || changed.version > read.version) ? changed : read;
  const title =
    booking && data
      ? (data.names.bookingType(booking.booking_type_id)?.name ?? t('app.booking.title'))
      : t('app.booking.title');
  return (
    <Page title={title}>
      <p className="list-note" role="status">
        {note}
      </p>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {booking && data && (
          <>
            {props.zone && <p className="field-hint">{t('app.booking.zone', { zone: props.zone })}</p>}
            <p>
              <span className={`booking-status status-${booking.status}`}>{t(`app.status.${booking.status}`)}</span>
              {booking.tentative === true && <span className="tag">{t('app.booking.tentative')}</span>}
            </p>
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
              canDecide={booking.status === 'requested' && data.allowed?.includes('approve') === true}
              canCancel={
                (booking.status === 'requested' || booking.status === 'confirmed') &&
                (data.allowed === null || data.allowed.includes('cancel'))
              }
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
            <History history={data.history} names={data.names} type={data.names.bookingType(booking.booking_type_id)} />
          </>
        )}
      </Loaded>
    </Page>
  );
}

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
    <section className="history">
      <h2>{t('app.history.title')}</h2>
      <ol>
        {props.history.map((entry) => (
          <li key={entry.id}>
            <time dateTime={entry.created_at}>{when.format(new Date(entry.created_at))}</time> {said(entry)}
            {entry.comment && <blockquote>{entry.comment}</blockquote>}
          </li>
        ))}
      </ol>
    </section>
  );
}
