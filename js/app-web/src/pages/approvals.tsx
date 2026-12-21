/**
 * Approvals (`/o/:org/approvals`): the requested series and bookings the person may approve,
 * across the organization's workspaces, series first, then bookings by start. A series' own requested dates show
 * under it, not as rows of their own. Each row approves or declines with an optional comment; a 412 rereads the list.
 * After a decision the header reads its count again, and the focus moves to the next row's first button (else the
 * previous row's, else the status line).
 */
import { type ApiClient, type Booking, type Series, type User, waitingFor } from '@open-scheduler/core';
import { type ReactNode, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useFocusLater } from '../admin/list';
import { unwrap } from '../api/problems';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { type Decision, decideBooking, decideSeries } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { type Names, readNames } from '../reads/names';
import { readAll } from '../reads/pages';
import { useClients } from '../session/session';
import { approvalsChanged } from '../shell/approvals-count';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { When } from '../ui/when';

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
  const unnamed = series.filter((item) => {
    const person = item.booked_for ?? item.created_by;
    return person !== null && !known.has(person);
  });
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

export function ApprovalsPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { library } = useClients();
  const state = useApi((signal) => readWaiting(library, signal), [library, org]);
  return (
    <Page title={t('app.approvals.title')}>
      <WaitingList organization={org} state={state} none={t('app.approvals.none')} />
    </Page>
  );
}

/** What a page of its own says of a request (a product's Approvals): its name, and what's under it. */
export type DescribeRequest = (item: Booking | Series, names: Names) => { what: string; body: ReactNode };

const versionOf = (item: Booking | Series) => `${item.id} ${item.version}`;

/** The rows, their decisions, the note after one and where the focus goes. `none`: the sentence for an empty list. */
export function WaitingList(props: {
  organization: string;
  state: ApiState<Waiting | undefined>;
  none: string;
  describe?: DescribeRequest;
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
  const decided = (item: Booking | Series, decision: Decision, what: string) => {
    const row = list.current?.querySelector(`li[data-row="${CSS.escape(item.id)}"]`);
    const next = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
    const target = next?.querySelector<HTMLElement>('button') ?? statusLine.current;
    setDone((before) => new Set(before).add(versionOf(item)));
    setNote(t(decision === 'approve' ? 'app.approvals.approved' : 'app.approvals.declined', { what }));
    approvalsChanged();
    later(() => target?.focus());
  };
  /** After a decision that leaves the request at its next step, the list is read again: it may be this person's too. */
  const onward = async <T extends { approval_stage?: string | null }>(decision: Promise<T>) => {
    const answer = await decision;
    if (answer.approval_stage) state.reload();
  };
  const reread = () => {
    setDone(new Set());
    setNote(t('app.approvals.changed'));
    state.reload();
  };
  const data = state.data;
  const described = props.describe ? { describe: props.describe } : {};
  const series = data?.series.filter((item) => !done.has(versionOf(item))) ?? [];
  const bookings = data?.bookings.filter((item) => !done.has(versionOf(item))) ?? [];
  return (
    <>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <Loaded loading={state.loading && !data} problem={state.problem} reload={state.reload}>
        {data && series.length + bookings.length === 0 ? (
          <p>{props.none}</p>
        ) : (
          <ul className="decisions" ref={list}>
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
                  dates={[]}
                  decide={(decision, comment) =>
                    onward(decideBooking(library, item.id, decision, item.version, comment))
                  }
                  onDone={decided}
                  onStale={reread}
                />
              ))}
          </ul>
        )}
      </Loaded>
    </>
  );
}

function DecisionRow(props: {
  item: Booking | Series;
  names: Names;
  organization: string;
  dates: Booking[];
  describe?: DescribeRequest;
  decide(decision: Decision, comment: string): Promise<unknown>;
  onDone(item: Booking | Series, decision: Decision, what: string): void;
  onStale(): void;
}) {
  const { t } = useI18n();
  const { item, names } = props;
  const bookingType = names.bookingType(item.booking_type_id);
  const type = bookingType?.name ?? t('app.names.unknown');
  const waiting = waitingFor(item, bookingType ?? undefined); // the stage it waits at (decision 28)
  const person = names.user(item.booked_for ?? item.created_by);
  const own = props.describe?.(item, names);
  const what = own?.what ?? (person ? t('app.approvals.what', { type, person }) : type);
  const isSeries = 'rule' in item;
  return (
    <li className="decision" data-row={item.id}>
      <h2 className="decision-title">{isSeries ? t('app.approvals.seriesTitle', { what }) : what}</h2>
      {waiting && (
        <p className="decision-waiting">
          {t('app.approvals.waiting', { stage: waiting.label, index: waiting.index, count: waiting.count })}
        </p>
      )}
      {own ? own.body : <Described item={item} names={names} organization={props.organization} />}
      {props.dates.length > 0 && (
        <details className="decision-dates">
          <summary>{t('app.approvals.seriesDates', { count: props.dates.length })}</summary>
          <ul>
            {props.dates.map((date) => (
              <li key={date.id}>
                <When start={date.start} end={date.end} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <DecisionActions
        canDecide
        canCancel={false}
        decide={props.decide}
        onDecided={(decision) => props.onDone(item, decision, what)}
        onStale={props.onStale}
      />
    </li>
  );
}
