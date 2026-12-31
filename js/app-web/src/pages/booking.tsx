/**
 * What a booking is, in a dialog over the list it's in or on its page (`/o/:org/bookings/:id`), where emails lead: the
 * booking, its history, a link to its workspace at its date, and approve, decline and cancel as `include=allowed` says
 * on the list around it (the server still decides, and a refusal shows). A private booking answers 403: the person
 * reads that they can't see it. A loan shows its handover, and "Check out" / "Return" when allowed. A product's booking
 * is said in the product's words, and its times are in the product's zone (M10 spec §6.3), not the viewer's: named at
 * the top when it isn't the viewer's, as an item's page does.
 */
import Box from '@mui/material/Box';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, BookingType, Messages, User } from '@open-scheduler/core';
import { type ReactNode, useId, useState } from 'react';
import { useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n, WordsProvider } from '../i18n/provider';
import { productChangeButton } from '../products/own-buttons';
import { useShell } from '../products/shell-data';
import { productWords, useProductOf } from '../products/words';
import { readAround } from '../reads/around';
import { bookingChanged } from '../reads/booking-changed';
import { decideBooking } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { type Details, noneOf, OnPage } from '../reads/details';
import { HandoverActions, HandoverState } from '../reads/handover-actions';
import { type Names, readNames } from '../reads/names';
import { readAll } from '../reads/pages';
import { StatusChip } from '../reads/rows';
import { myBookingTitle } from '../reads/title';
import { nextStage, WaitingStage } from '../reads/waiting';
import { useClients, useSignedIn } from '../session/session';
import { approvalsChanged } from '../shell/approvals-count';
import { Quote } from '../ui/quote';
import { Tag } from '../ui/tag';
import { actorOf, personOf, useVisitors, type Visitor, VisitorData } from '../visitors/people';

export const HISTORY_PAGE = 200;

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
    readAround(library, booking, signal),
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
  return <BookingDetails id={id} organization={org} frame={(details) => <OnPage {...details} />} />;
}

export function BookingDetails(props: { id: string; organization: string; frame(details: Details): ReactNode }) {
  const { id } = props;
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
  return (
    <WordsProvider
      messages={product ? productWords(product, language) : NO_WORDS}
      timeZone={shown}
      days={state.data?.names.days(state.data.booking) ?? null}
    >
      <BookingView
        {...props}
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
  frame(details: Details): ReactNode;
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
  const data = state.data;
  const { visitors, reload: rereadVisitors } = useVisitors(data ? [data.booking] : undefined);
  const visitor = visitors.get(id);
  // The decision's answer until a reread brings a version as new (the history comes with the reread).
  const read = data?.booking;
  const booking = changed?.id === id && (!read || changed.version > read.version) ? changed : read;
  /** `result`: as it is now; null: somebody else changed it meanwhile. */
  const now = (result: Booking | null, said: string | null) => {
    setChanged(result);
    setNote(result ? said : t('app.booking.changed'));
    state.reload();
    bookingChanged(result, id);
  };
  // One's own approved leave is HR's to change where one can't, as on My leave; also leave HR entered before one had an
  // account. Once it has started, only HR cancels it: that would give back days already taken.
  const isTheirs =
    booking?.booked_for === session.user.id ||
    booking?.resources.some((item) => data?.names.accountOf(item.resource_id) === session.user.id) === true;
  const hrDecides =
    personless &&
    booking?.status === 'confirmed' &&
    isTheirs &&
    shell?.shown.some((item) => item.workspace === booking.workspace_id && item.bookOthers) !== true;
  const forHr = hrDecides && Date.parse(booking.start) <= Date.now();
  const canCancel =
    (booking?.status === 'requested' || booking?.status === 'confirmed') &&
    !booking.returned_at &&
    !forHr &&
    (data?.allowed == null || data.allowed.includes('cancel'));
  const change =
    booking &&
    data &&
    productChangeButton(product, data.allowed, zone, {
      organization: org,
      booking,
      nameOf: data.names.resource,
      onChanged: now,
      onStale: () => now(null, null),
    });
  const type = booking && data?.names.bookingType(booking.booking_type_id);
  const facts = booking && data && (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <StatusChip status={booking.status} returned={Boolean(booking.returned_at)} />
        {booking.tentative === true && <Tag tone="warning">{t('app.booking.tentative')}</Tag>}
        {props.zone && (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('app.booking.zone', { zone: props.zone })}
          </Typography>
        )}
      </Box>
      <WaitingStage item={booking} type={type} />
      <HandoverState
        booking={booking}
        who={(person) =>
          !person
            ? t('app.history.someone')
            : person === session.user.id
              ? session.user.display_name || session.user.email
              : (personOf(t, person, data.names.user(person), visitor) ?? t('app.history.someone'))
        }
      />
      <Described item={booking} names={data.names} organization={org} personless={personless} visitor={visitor} />
      {visitor && (
        <VisitorData
          visitor={visitor}
          onForgotten={(stays) => {
            // Bookings ahead were called off with it. What stays until the item is back says so itself.
            setNote(stays ? null : t('app.visitor.person.forgotten'));
            rereadVisitors();
            state.reload();
            bookingChanged(null, id);
          }}
        />
      )}
      {/* Where the button would be missed: whom to ask. */}
      {hrDecides && !canCancel && (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t(change ? 'app.leave.home.askHrCancel' : 'app.leave.home.askHr')}
        </Typography>
      )}
    </>
  );
  const actions = booking && data && (
    <>
      <HandoverActions
        library={library}
        booking={booking}
        // The read's actions once the reread shows the answer's version or a newer one.
        allowed={booking === read ? data.allowed : null}
        onDone={(result) => now(result, null)}
        onStale={() => now(null, null)}
      />
      <DecisionActions
        // The answer's version is newer than what was read: the next stage may be the reader's too, or not.
        waits={booking !== read}
        canDecide={booking.status === 'requested' && data.allowed?.includes('approve') === true}
        canCancel={canCancel}
        change={change}
        decide={(decision, comment) => decideBooking(library, booking.id, decision, booking.version, comment)}
        onDecided={(decision, result) => {
          const stage = decision === 'approve' ? nextStage(result, type) : null;
          now(result as Booking, stage && t('app.booking.stageApproved', { stage }));
          approvalsChanged();
        }}
        onStale={() => now(null, null)}
      />
    </>
  );
  return props.frame({
    title: myBookingTitle(booking, data?.names, session.user.id, t, t('app.booking.title')),
    note,
    // While it's read again it stays: what was pressed keeps the focus.
    read: { ...state, loading: props.zoneless || (state.loading && read?.id !== id) },
    none: noneOf(state.problem, { private: t('app.booking.private'), gone: t('app.booking.gone') }),
    shown:
      booking && data
        ? {
            facts,
            actions,
            history: (heading) => (
              <History
                heading={heading}
                booking={booking}
                history={data.history}
                names={data.names}
                visitor={visitor}
                type={type ?? null}
              />
            ),
          }
        : null,
  });
}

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
function History(props: {
  booking: Booking;
  history: HistoryEntry[];
  names: Names;
  visitor: Visitor | undefined;
  type: BookingType | null;
  heading: 'h2' | 'h3';
}) {
  const titleId = useId();
  const { t, tag, zone } = useI18n();
  const { session } = useSignedIn();
  if (props.history.length === 0) return null;
  const when = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const who = (actor: string | null | undefined) => {
    const id = actorOf(actor, props.booking);
    if (!id) return t('app.history.system');
    if (id === session.user.id) return session.user.display_name || session.user.email;
    return personOf(t, id, props.names.user(id), props.visitor) ?? t('app.history.someone');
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
    <section aria-labelledby={titleId}>
      <Typography variant={props.heading} component={props.heading} id={titleId} sx={{ mb: 1.5 }}>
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
