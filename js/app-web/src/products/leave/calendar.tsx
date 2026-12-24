/**
 * Leave's Team calendar (M10 spec §5.3): who is off today, and everyone's leave on the timeline, by month at first, in
 * the company's zone. A phone gets the timeline too, under the list. Drawing on it asks with Leave's own form, which
 * says the working days and records leave for the person drawn on, never for whoever draws. The toolbar's Subscribe is
 * the ICS plugin's; it has no Utilization, which is Planning's (§7.2).
 */
import type { Booking, Filter, Problem } from '@open-scheduler/core';
import { Timeline } from '@open-scheduler/react';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { dayStart, nextDay } from '../../admin/zoned';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/workspace';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { readWorkspaceUrl } from '../../pages/workspace-url';
import { usePlugins } from '../../plugins/load';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { type Away, awayIn, readTimeline } from './away';
import { type LeaveData, type LeavePerson, useLeave } from './data';
import { daysOf } from './dates';
import { NotInPeople } from './not-in-people';
import type { BuiltinPageProps } from './pages';
import { RequestDialog, type RequestInitial, savedText } from './request';
import { leaveRegistry } from './words';

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;

export function CalendarPage(props: BuiltinPageProps) {
  const leave = useLeave(props.workspace);
  return (
    <Page title={props.title} className="workspace-page leave-calendar">
      <Loaded loading={leave.loading && !leave.data} problem={leave.problem} reload={leave.reload}>
        {leave.data && <Calendar {...props} data={leave.data} />}
      </Loaded>
    </Page>
  );
}

function Calendar(props: BuiltinPageProps & { data: LeaveData }) {
  const { t, tag } = useI18n();
  const { library, connection } = useClients();
  const { registry } = usePlugins(props.organization);
  const { data, workspace } = props;
  const [search, setSearch] = useSearchParams();
  const url = readWorkspaceUrl(search, false, 'timeline', ['timeline']);
  const [asking, setAsking] = useState<RequestInitial | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter | null>(null);
  const mayAsk = data.own !== null || data.can.bookOthers;
  const today = useWorkspaceToday(data.zone);
  const off = useApi(
    async (signal): Promise<Away[]> => {
      if (!today) return [];
      const span = { start: dayStart(today, data.zone), end: dayStart(nextDay(today), data.zone) };
      return awayIn(await readTimeline(library, workspace, span, signal), span).filter((item) => !item.requested);
    },
    [library, workspace, data.zone, today],
  );

  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const refused = useCallback(
    async (event: CustomEvent<{ problem: Problem; message: string }>) => {
      const { problem, message } = event.detail;
      if ((await connection.answered(problem.status, problem)) !== 'handled') setRefusal(message);
    },
    [connection],
  );
  const drawn = (event: Drawn) => {
    event.preventDefault();
    if (!mayAsk) return;
    const { resources, start, end } = event.detail;
    // A double click names an instant: the day it's in.
    const last = end > start ? end : new Date(start.getTime() + 1);
    const days = daysOf(start.toISOString(), last.toISOString(), data.zone);
    const oneDay = end <= start && { firstPart: 'day' as const, lastPart: 'day' as const };
    const person = data.can.bookOthers ? resources[0] : undefined;
    setAsking({ days: { ...days, ...oneDay }, ...(person ? { personId: person } : {}) });
  };
  const viewChanged = (event: CustomEvent<{ view: string; date: string }>) => {
    const { view, date } = event.detail;
    if (view === url.scale && date === url.date) return;
    setSearch({ scale: view, date }, { replace: true });
  };
  const changed = () => {
    setRefusal(null);
    off.reload();
  };
  const saved = (booking: Booking, person: LeavePerson) => {
    setAsking(null);
    setNote(savedText(t, booking, person, data.own));
    changed();
  };

  return (
    <>
      <section className="leave-today">
        <h2 id="leave-today">{t('app.leave.calendar.today')}</h2>
        <Loaded loading={off.loading && !off.data} problem={off.problem} reload={off.reload}>
          {off.data?.length === 0 ? (
            <p>{t('app.leave.calendar.nobody')}</p>
          ) : (
            <ul aria-labelledby="leave-today">
              {off.data?.map((item) => (
                <li key={`${item.personId} ${item.label}`}>
                  <AwayText away={item} today={today} />
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </section>
      {!data.own && <NotInPeople organization={props.organization} />}
      <p className="list-note" role="status">
        {note}
      </p>
      {mayAsk && (
        <div className="workspace-toolbar">
          <button type="button" className="button primary" onClick={() => setAsking({})}>
            {t(data.can.bookOthers ? 'app.leave.home.record' : 'app.leave.home.request')}
          </button>
        </div>
      )}
      <Timeline
        workspace={workspace}
        apiBase={API_BASE}
        locale={tag}
        theme="auto"
        timeZone={data.zone}
        registry={leaveRegistry(registry)}
        getHeaders={getHeaders}
        filter={filter}
        utilization="none"
        className="workspace-view"
        view={(url.scale ?? 'month') as 'month'}
        {...(url.date ? { date: url.date } : {})}
        onFilterChange={(event: CustomEvent<{ filter: Filter }>) => setFilter(event.detail.filter)}
        onViewChange={viewChanged}
        onNewBooking={drawn}
        onBookingSaved={changed}
        onBookingDeleted={changed}
        onBookingRejected={refused}
        onError={refused}
      />
      {refusal && (
        <p className="notice problem" role="alert">
          {refusal}
        </p>
      )}
      {asking && (
        <RequestDialog
          organization={props.organization}
          workspace={workspace}
          data={data}
          initial={asking}
          onClose={() => setAsking(null)}
          onSaved={saved}
        />
      )}
    </>
  );
}

/** "Ben, Vacation, until Jan 13": the day only when it isn't `today`. */
export function AwayText(props: { away: Away; today: string | null }) {
  const { t, tag } = useI18n();
  const { away } = props;
  const words = { name: away.name, type: away.label || t('app.leave.privateLabel') };
  if (away.until === props.today) return <>{t('app.leave.calendar.away', words)}</>;
  const day = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${away.until}T00:00:00Z`),
  );
  return <>{t('app.leave.calendar.awayUntil', { ...words, day })}</>;
}
