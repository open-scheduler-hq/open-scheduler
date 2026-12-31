/**
 * Approvals (`/o/:org/approvals`): the requested series and bookings the person may approve,
 * across the organization's workspaces, series first, then bookings by start. A series' own requested dates show
 * under it, not as rows of their own. Each row approves or declines with an optional comment; a 412 rereads the list.
 * After a decision the header reads its count again, and the focus moves to the next row's first button (else the
 * previous row's, else the status line). With Equipment & rooms among the organization's products, a request with an
 * item out of service in its time says so (M10 spec §6.2): shown, not enforced.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, Series, Translator, User } from '@open-scheduler/core';
import { type ReactNode, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useFocusLater } from '../admin/list';
import { StatusLine } from '../admin/status-line';
import type { ProductsClient } from '../api/clients';
import { unwrap } from '../api/problems';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n, WordsProvider } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useBookingChanged } from '../reads/booking-changed';
import { type Decision, decideBooking, decideSeries } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { DecisionCard } from '../reads/decision-card';
import { Described } from '../reads/describe';
import { type Names, readNames } from '../reads/names';
import { readAll } from '../reads/pages';
import { nextStage, WaitingStage } from '../reads/waiting';
import { useClients } from '../session/session';
import { approvalsChanged } from '../shell/approvals-count';
import { Empty } from '../ui/empty';
import { Folded } from '../ui/folded';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { When } from '../ui/when';
import { personOf, useVisitors, type Visitor, VisitorNote } from '../visitors/people';

export const APPROVALS_LIST_PAGE = 200;

export interface Waiting {
  series: Series[];
  bookings: Booking[];
  /** A listed series' requested dates, by its id. */
  dates: Map<string, Booking[]>;
  names: Names;
}

/** The requested series and bookings, and their names; a series' own dates are kept apart from the rows. `workspace`: only its. */
export async function readWaiting(library: ApiClient, signal: AbortSignal, workspace?: string): Promise<Waiting> {
  const users: User[] = [];
  const within = workspace === undefined ? {} : { workspace_id: workspace };
  const [bookings, series] = await Promise.all([
    readAll(async (cursor) => {
      const page = await unwrap(
        library.GET('/v1/bookings', {
          params: {
            query: {
              ...within,
              approvable: true,
              include: 'allowed,users',
              limit: APPROVALS_LIST_PAGE,
              ...(cursor ? { cursor } : {}),
            },
          },
          signal,
        }),
      );
      users.push(...(page.users ?? []));
      return page;
    }),
    readAll((cursor) =>
      unwrap(
        library.GET('/v1/series', {
          params: { query: { ...within, approvable: true, limit: APPROVALS_LIST_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    ),
  ]);
  const listed = new Set(series.map((item) => item.id));
  const dates = new Map<string, Booking[]>();
  const rows: Booking[] = [];
  for (const item of bookings) {
    if (item.series_id && listed.has(item.series_id)) {
      dates.set(item.series_id, [...(dates.get(item.series_id) ?? []), item]);
    } else rows.push(item);
  }
  rows.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  // A series whose person no booking named: one of its dates names them.
  const known = new Set(users.map((user) => user.id));
  const unnamed = series.filter((item) => item.booked_for !== null && !known.has(item.booked_for));
  const more = await Promise.all(
    unnamed.map((item) =>
      unwrap(
        library.GET('/v1/bookings', {
          params: { query: { approvable: true, series_id: item.id, include: 'users', limit: 1 } },
          signal,
        }),
      ).then((page) => page.users ?? []),
    ),
  );
  users.push(...more.flat());
  const workspaces = [...series, ...rows].map((item) => item.workspace_id);
  const names = await readNames(library, { workspaces, users }, signal);
  return { series, bookings: rows, dates, names };
}

export const EQUIPMENT = 'products.equipment';
/** The most bookings one question about items out of service names. */
export const OUT_OF_SERVICE_ASKED = 50;

/**
 * Which of `bookings` have an item out of service in their time, asked of Equipment's plugin 50 at a time. A question
 * that fails leaves its bookings unmarked: the requests still show.
 */
export async function readOutOfService(
  products: ProductsClient,
  bookings: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(bookings)];
  const chunks = Array.from({ length: Math.ceil(ids.length / OUT_OF_SERVICE_ASKED) }, (_, index) =>
    ids.slice(index * OUT_OF_SERVICE_ASKED, (index + 1) * OUT_OF_SERVICE_ASKED),
  );
  const answers = await Promise.allSettled(
    chunks.map((booking_id) =>
      unwrap(
        products.GET('/v1/plugins/products/equipment/out-of-service', { params: { query: { booking_id } }, signal }),
      ),
    ),
  );
  return new Set(answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value.booking_ids : [])));
}

export function ApprovalsPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { library, products } = useClients();
  const shell = useShell();
  const state = useApi((signal) => readWaiting(library, signal), [library, org]);
  const equipment =
    shell?.products.find((product) => product.id === EQUIPMENT && product.added && product.enabled === true)
      ?.workspace_id ?? null;
  const waiting = state.data;
  // Equipment's requests, and a series' dates: a series is marked when one of its dates is.
  const asked = useApi(
    async (signal): Promise<ReadonlySet<string>> => {
      if (!equipment || !waiting) return new Set();
      const ids = [...waiting.bookings, ...[...waiting.dates.values()].flat()]
        .filter((item) => item.workspace_id === equipment)
        .map((item) => item.id);
      return ids.length === 0 ? new Set() : readOutOfService(products, ids, signal);
    },
    [products, equipment, waiting],
  );
  const out = asked.data ?? new Set<string>();
  const note = (item: Booking | Series) =>
    out.has(item.id) || (waiting?.dates.get(item.id) ?? []).some((date) => out.has(date.id)) ? (
      <Notice kind="warning">{t('app.equipment.approvals.outOfService', { count: item.resources.length })}</Notice>
    ) : null;
  return (
    <Page title={t('app.approvals.title')}>
      <WaitingList organization={org} state={state} none={t('app.approvals.none')} note={note} />
    </Page>
  );
}

/** What a page of its own says of a request (a product's Approvals): its name, and what's under it. */
export type DescribeRequest = (item: Booking | Series, names: Names) => { what: string; body: ReactNode };

/** The requests, each a card of its own with its decision in it; two beside each other where each has all its room. */
const Requests = styled('ul')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(62rem, 100%), 1fr))',
  alignItems: 'start',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

const versionOf = (item: Booking | Series) => `${item.id} ${item.version}`;

/** The rows, their decisions, the note after one and where the focus goes. `none`: the sentence for an empty list. */
export function WaitingList(props: {
  organization: string;
  state: ApiState<Waiting | undefined>;
  none: string;
  describe?: DescribeRequest;
  /** What a row says beside its request, if anything (an item out of service). */
  note?: (item: Booking | Series) => ReactNode;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { organization: org, state } = props;
  // Decided rows, by id and version: a request whose next step waits for the same person comes back as a new version.
  const [done, setDone] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const later = useFocusLater();
  const decided = (item: Booking | Series, decision: Decision, what: string, stage: string | null) => {
    const row = list.current?.querySelector(`li[data-row="${CSS.escape(item.id)}"]`);
    const next = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
    // "Approve", not what unfolds the comment over it.
    const target = next?.querySelector<HTMLElement>('button:not(:disabled):not([aria-expanded])') ?? statusLine.current;
    setDone((before) => new Set(before).add(versionOf(item)));
    if (decision !== 'approve') setNote(t('app.approvals.declined', { what }));
    else setNote(stage ? t('app.approvals.stageApproved', { stage, what }) : t('app.approvals.approved', { what }));
    approvalsChanged();
    later(() => target?.focus());
  };
  /** After a decision that leaves the request at its next step, the list is read again: it may be this person's too. */
  const onward = async <T extends { approval_stage?: string | null }>(decision: Promise<T>) => {
    const answer = await decision;
    if (answer.approval_stage) state.reload();
    return answer;
  };
  const reread = () => {
    setDone(new Set());
    setNote(t('app.approvals.changed'));
    state.reload();
  };
  // Done in an item's details over the list, or in those of a booking of it.
  useBookingChanged(state.reload);
  const data = state.data;
  const { visitors } = useVisitors(data?.bookings);
  const described = {
    ...(props.describe ? { describe: props.describe } : {}),
    ...(props.note ? { note: props.note } : {}),
  };
  const series = data?.series.filter((item) => !done.has(versionOf(item))) ?? [];
  const bookings = data?.bookings.filter((item) => !done.has(versionOf(item))) ?? [];
  return (
    <>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload} kept={data !== undefined}>
        {data && series.length + bookings.length === 0 ? (
          <Empty title={props.none} />
        ) : (
          <Requests ref={list}>
            {data &&
              series.map((item) => (
                <DecisionRow
                  key={item.id}
                  item={item}
                  names={data.names}
                  organization={org}
                  {...described}
                  dates={data.dates.get(item.id) ?? []}
                  decide={(decision, comment) =>
                    onward(decideSeries(library, item.id, decision, item.version, comment))
                  }
                  onDone={decided}
                  onStale={reread}
                />
              ))}
            {data &&
              bookings.map((item) => (
                <DecisionRow
                  key={item.id}
                  item={item}
                  names={data.names}
                  organization={org}
                  {...described}
                  visitor={visitors.get(item.id)}
                  dates={[]}
                  decide={(decision, comment) =>
                    onward(decideBooking(library, item.id, decision, item.version, comment))
                  }
                  onDone={decided}
                  onStale={reread}
                />
              ))}
          </Requests>
        )}
        <Typography variant="body2" sx={{ mt: 2 }}>
          <MuiLink component={Link} to={`/o/${encodeURIComponent(org)}/settings/substitutes`}>
            {t('app.approvals.away')}
          </MuiLink>
        </Typography>
      </Loaded>
    </>
  );
}

/**
 * What a request asks, in a line: its type and whom it is for. For nobody's account (leave of a person without one) it
 * is what is booked, never whoever entered it.
 */
function asked(
  item: Booking | Series,
  type: string,
  names: Names,
  t: Translator['t'],
  visitor: Visitor | undefined,
): string {
  const person = personOf(t, item.booked_for, names.user(item.booked_for), visitor);
  if (person) return t('app.approvals.what', { type, person });
  const booked = item.resources.flatMap((allocation) => names.resource(allocation.resource_id) ?? []);
  if (item.booked_for !== null || booked.length === 0) return type;
  return t('app.approvals.whatOn', { type, names: booked.join(', ') });
}

function DecisionRow(props: {
  item: Booking | Series;
  names: Names;
  organization: string;
  dates: Booking[];
  describe?: DescribeRequest;
  note?: (item: Booking | Series) => ReactNode;
  /** Who asks, when they came through a booking link. */
  visitor?: Visitor | undefined;
  decide(decision: Decision, comment: string): Promise<unknown>;
  /** `stage`: whom it waits for now, after an approval that wasn't the last. */
  onDone(item: Booking | Series, decision: Decision, what: string, stage: string | null): void;
  onStale(): void;
}) {
  const { t } = useI18n();
  const { item, names } = props;
  const bookingType = names.bookingType(item.booking_type_id);
  const type = bookingType?.name ?? t('app.names.unknown');
  const own = props.describe?.(item, names);
  const what = own?.what ?? asked(item, type, names, t, props.visitor);
  const isSeries = 'rule' in item;
  return (
    <DecisionCard
      row={item.id}
      title={
        <>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
            {isSeries ? t('app.approvals.seriesTitle', { what }) : what}
          </Typography>
          <WaitingStage item={item} type={bookingType} />
        </>
      }
      facts={
        <>
          {own ? (
            own.body
          ) : (
            <Described item={item} names={names} organization={props.organization} visitor={props.visitor} />
          )}
          {props.visitor && <VisitorNote visitor={props.visitor} />}
          {props.note?.(item)}
          {props.dates.length > 0 && (
            <Folded summary={t('app.approvals.seriesDates', { count: props.dates.length })}>
              <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                {props.dates.map((date) => (
                  <li key={date.id}>
                    <When start={date.start} end={date.end} days={names.days(date)} />
                  </li>
                ))}
              </Box>
            </Folded>
          )}
        </>
      }
    >
      <WordsProvider days={names.days(item)}>
        <DecisionActions
          canDecide
          canCancel={false}
          decide={props.decide}
          onDecided={(decision, answer) => props.onDone(item, decision, what, nextStage(answer, bookingType))}
          onStale={props.onStale}
        />
      </WordsProvider>
    </DecisionCard>
  );
}
