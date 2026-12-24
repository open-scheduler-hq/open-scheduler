/**
 * My leave (M10 spec §5.3), Leave's home page: the person's balances, their coming and waiting leave, and the form to
 * ask for more, filled in from a sentence when the organization's AI books. The list is of the person in People
 * (`resource_id`), so leave HR recorded for them is in it, and leave they recorded for others isn't.
 */
import type { Problem } from '@open-scheduler/core';
import { type Booking, type BookingAction, waitingFor, waitingText } from '@open-scheduler/core';
import { Balances } from '@open-scheduler/react';
import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useFocusLater } from '../../admin/list';
import { dayStart } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import type { AiProposeOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { BookIt, draftLine } from '../../pages/book-it';
import { API_BASE } from '../../pages/workspace';
import { dateIn } from '../../pages/workspace-today';
import { usePlugins } from '../../plugins/load';
import { decideBooking, stale } from '../../reads/decide';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { type LeaveData, type LeavePerson, useLeave } from './data';
import { daysOf } from './dates';
import { LeaveDays } from './days';
import { NotInPeople } from './not-in-people';
import type { BuiltinPageProps } from './pages';
import { RequestDialog, type RequestInitial, savedText } from './request';
import { leaveRegistry } from './words';

/** The library's widest window. */
const AHEAD_DAYS = 400;

interface Mine {
  booking: Booking;
  allowed: readonly BookingAction[];
}

export function HomePage(props: BuiltinPageProps) {
  const { t, tag, zone } = useI18n();
  const { library, ai, connection } = useClients();
  const { registry } = usePlugins(props.organization);
  const leave = useLeave(props.workspace);
  const { data } = leave;
  const own = data?.own ?? null;
  const [asking, setAsking] = useState<RequestInitial | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const aiStatus = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  const getHeaders = useCallback(() => connection.headers(), [connection]);

  const mine = useApi(
    async (signal): Promise<Mine[]> => {
      if (!data || !own) return [];
      const from = dayStart(dateIn(data.zone), data.zone);
      const to = new Date(Date.parse(from) + AHEAD_DAYS * 86_400_000).toISOString();
      const allowed: Record<string, readonly BookingAction[]> = {};
      const items = await readAll(async (cursor) => {
        const page = await unwrap(
          library.GET('/v1/bookings', {
            params: {
              query: {
                workspace_id: props.workspace,
                resource_id: own.id,
                status: ['requested', 'confirmed'],
                from,
                to,
                include: 'allowed',
                ...(cursor ? { cursor } : {}),
              },
            },
            signal,
          }),
        );
        Object.assign(allowed, page.allowed);
        return page;
      });
      return items
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .map((booking) => ({ booking, allowed: allowed[booking.id] ?? [] }));
    },
    [library, props.workspace, data?.zone, own?.id],
  );

  const drafted = ({ draft, labels }: AiProposeOut) => {
    if (!data || !draft) return;
    const line = draftLine({ draft, labels }, t, tag, data.zone, zone);
    // Leave for others is HR's to record: an employee's draft is their own, whoever it names.
    const person = data.can.bookOthers ? draft.resources[0]?.resource_id : undefined;
    setAsking({
      typeId: draft.booking_type_id,
      ...(person ? { personId: person } : {}),
      days: daysOf(draft.start, draft.end, data.zone),
      ...(draft.description ? { note: draft.description } : {}),
      fields: draft.fields,
      intro: draft.rule ? t('app.leave.home.firstDatesOnly', { line }) : line,
    });
  };
  const saved = (booking: Booking, person: LeavePerson) => {
    setAsking(null);
    setNote(savedText(t, booking, person, own));
    mine.reload();
  };

  return (
    <Page title={props.title} className="leave-home">
      <p className="list-note" role="status" tabIndex={-1} ref={status}>
        {note}
      </p>
      <Loaded loading={leave.loading && !data} problem={leave.problem} reload={leave.reload}>
        {data && (
          <>
            {!own && <NotInPeople organization={props.organization} />}
            {(own || data.can.bookOthers) && (
              <div className="leave-home-ask">
                <button type="button" className="button primary" onClick={() => setAsking({})}>
                  {t(data.can.bookOthers ? 'app.leave.home.record' : 'app.leave.home.request')}
                </button>
                {aiStatus.data?.booking === true && <BookIt workspace={props.workspace} onDraft={drafted} />}
              </div>
            )}
            {own && (
              <>
                <Balances
                  workspace={props.workspace}
                  resource={own.id}
                  apiBase={API_BASE}
                  locale={tag}
                  theme="auto"
                  getHeaders={getHeaders}
                  registry={leaveRegistry(registry)}
                  live
                  bridgeDays
                  className="workspace-balances"
                />
                <h2 id="leave-upcoming">{t('app.leave.home.upcoming')}</h2>
                <Loaded loading={mine.loading && !mine.data} problem={mine.problem} reload={mine.reload}>
                  <Upcoming
                    rows={mine.data ?? []}
                    data={data}
                    organization={props.organization}
                    onChanged={(text) => {
                      setNote(text);
                      mine.reload();
                    }}
                    onLast={() => status.current?.focus()}
                  />
                </Loaded>
              </>
            )}
            {asking && (
              <RequestDialog
                organization={props.organization}
                workspace={props.workspace}
                data={data}
                initial={asking}
                onClose={() => setAsking(null)}
                onSaved={saved}
              />
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}

function Upcoming(props: {
  rows: readonly Mine[];
  data: LeaveData;
  organization: string;
  /** The list says something else now: what to tell, and it's read again. */
  onChanged(text: string): void;
  /** The row that had the focus is gone, and no other can take it. */
  onLast(): void;
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { data } = props;
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const later = useFocusLater();
  const rows = props.rows.filter((row) => !gone.has(row.booking.id));

  const cancel = async (booking: Booking) => {
    setBusy(booking.id);
    setRefusal(null);
    try {
      await decideBooking(library, booking.id, 'cancel', booking.version);
      const row = list.current?.querySelector(`li[data-row="${CSS.escape(booking.id)}"]`);
      const buttons = [...(list.current?.querySelectorAll<HTMLElement>('li > button') ?? [])];
      const after = (button: HTMLElement) =>
        row ? (row.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : false;
      const others = buttons.filter((button) => !row?.contains(button));
      const target = others.find(after) ?? others.at(-1);
      setGone((before) => new Set([...before, booking.id]));
      props.onChanged(t(booking.status === 'requested' ? 'app.leave.home.withdrawn' : 'app.leave.home.cancelled'));
      later(() => (target ? target.focus() : props.onLast()));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (stale(found.problem)) props.onChanged(t('app.leave.home.changed'));
      else setRefusal({ id: booking.id, problem: found.problem });
    } finally {
      setBusy(null);
    }
  };

  if (rows.length === 0) return <p>{t('app.leave.home.none')}</p>;
  return (
    <ul className="booking-list" aria-labelledby="leave-upcoming" ref={list}>
      {rows.map(({ booking, allowed }) => {
        const type = data.types.find((item) => item.id === booking.booking_type_id);
        // Managers can't see private leave, so whatever the step is called, HR approves it.
        const waiting = waitingFor(booking, type);
        const waits = waiting && type?.privacy === 'private' ? t('app.leave.home.waitsHr') : waitingText(waiting, t);
        const requested = booking.status === 'requested';
        // Leave that has started is HR's to change: cancelling it would give back days already taken.
        const mayCancel = allowed.includes('cancel') && (requested || Date.parse(booking.start) > Date.now());
        return (
          <li key={booking.id} className="booking-row" data-row={booking.id}>
            <div className="booking-row-main">
              <Link
                to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(booking.id)}`}
                className="booking-row-title"
              >
                {type?.name ?? t('app.names.unknown')}
              </Link>
              <LeaveDays start={booking.start} end={booking.end} zone={data.zone} />
              <span className={`booking-status status-${booking.status}`}>{t(`app.status.${booking.status}`)}</span>
              {waits && <span className="leave-waits">{waits}</span>}
            </div>
            {mayCancel && (
              <ConfirmButton
                label={t(requested ? 'app.leave.home.withdraw' : 'app.booking.cancel')}
                confirm={t(requested ? 'app.leave.home.withdrawConfirm' : 'app.booking.cancelConfirm')}
                disabled={busy !== null}
                onConfirm={() => void cancel(booking)}
              />
            )}
            {refusal?.id === booking.id && (
              <p className="notice problem" role="alert">
                {translator.formatProblem(refusal.problem)}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
