/**
 * Leave's Team calendar (M10 spec §5.3): who is off today and next week, and everyone's leave on the timeline, by month at first, in
 * the company's zone. A phone gets the timeline too, under the list. Drawing on it asks with Leave's own form, which
 * says the working days and records leave for the person drawn on, never for whoever draws; who may not record leave
 * for others draws on their own row only. Leave the reader may change opens in that form too, with one click as well;
 * leave it can't show (several people's, repeating) and leave they only read opens in the timeline's own. The toolbar's Subscribe is the ICS plugin's; it has no Utilization, which is
 * Planning's (§7.2). While nobody is in People, the page says so instead, with the way to add people.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import type { Booking, BookingAction, Filter, Problem } from '@open-scheduler/core';
import { Timeline } from '@open-scheduler/react';
import { useCallback, useState } from 'react';
import { StatusLine } from '../../admin/status-line';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/new-booking';
import { readWorkspaceUrl } from '../../pages/workspace-url';
import { NobodyYet } from '../../people/nobody-yet';
import { usePlugins } from '../../plugins/load';
import { useBookingChanged } from '../../reads/booking-changed';
import { useSettled } from '../../reads/use-settled';
import { useBookingDialog, usePageQuery, useResourceDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { barOf, FromBar } from '../parts/from-bar';
import { type LeaveData, type LeavePerson, useLeave } from './data';
import { daysOf } from './dates';
import { NotInPeople } from './not-in-people';
import { OffNextWeekStrip, OffTodayStrip, Strips, useOffNextWeek, useOffToday } from './off-today';
import type { BuiltinPageProps } from './pages';
import { ChangeDialog, changedText, fitsForm, RequestDialog, type RequestInitial, savedText } from './request';
import { leaveRegistry } from './words';

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;
type Opened = CustomEvent<{ booking: Booking; allowed: readonly BookingAction[] }>;

export function CalendarPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const leave = useLeave(props.workspace);
  const [asking, setAsking] = useState<RequestInitial | null>(null);
  const { data } = leave;
  return (
    <Page
      wide
      title={props.title}
      actions={
        data?.anyone &&
        mayAsk(data) && (
          <Button variant="contained" color="primary" startIcon={<AddOutlined />} onClick={() => setAsking({})}>
            {t(data.can.bookOthers ? 'app.leave.home.record' : 'app.leave.home.request')}
          </Button>
        )
      }
    >
      <Loaded loading={leave.loading && !data} problem={leave.problem} reload={leave.reload}>
        {data?.anyone && <Calendar {...props} data={data} asking={asking} onAsk={setAsking} />}
        {data && !data.anyone && (
          <NobodyYet
            organization={props.organization}
            workspace={props.workspace}
            text={t('app.leave.calendar.addPeople')}
            otherwise={t('app.leave.calendar.hrAddsPeople')}
            reload={leave.reload}
          />
        )}
      </Loaded>
    </Page>
  );
}

const mayAsk = (data: LeaveData) => data.own !== null || data.can.bookOthers;

function Calendar(
  props: BuiltinPageProps & {
    data: LeaveData;
    /** What the form starts with while it's open. */
    asking: RequestInitial | null;
    onAsk(next: RequestInitial | null): void;
  },
) {
  const { t, tag } = useI18n();
  const { connection } = useClients();
  const { registry } = usePlugins(props.organization);
  const { data, workspace, asking, onAsk } = props;
  const [search, setSearch] = usePageQuery();
  const url = readWorkspaceUrl(search, false, 'timeline', ['timeline']);
  /** The leave in the form that changes it, as it was when that opened. */
  const [changing, setChanging] = useState<{ booking: Booking; bar: HTMLElement | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter | null>(null);
  const off = useOffToday(workspace, data.zone);
  const nextWeek = useOffNextWeek(workspace, data.zone, off.today);
  const second = nextWeek.problem || nextWeek.data?.length ? '40px' : '0px';
  const readOff = () => {
    off.read.reload();
    nextWeek.reload();
  };
  // Who is off follows the timeline's stream: one of its own would be a second one for the same workspace.
  const changedElsewhere = useSettled(readOff);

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
    if (!mayAsk(data)) return;
    const { resources, start, end } = event.detail;
    // Someone else's row is theirs: a form opened from it would ask for the reader's own leave.
    if (!data.can.bookOthers && resources[0] !== data.own?.id) {
      setNote(t('app.leave.calendar.onlyOwn', { name: data.own?.name ?? '' }));
      return;
    }
    setNote(null);
    // A double click names an instant: the day it's in.
    const last = end > start ? end : new Date(start.getTime() + 1);
    const days = daysOf(start.toISOString(), last.toISOString(), data.zone);
    const oneDay = end <= start && { firstPart: 'day' as const, lastPart: 'day' as const };
    const person = data.can.bookOthers ? resources[0] : undefined;
    onAsk({ days: { ...days, ...oneDay }, ...(person ? { personId: person } : {}) });
  };
  /** Whether Leave's form took the leave. */
  const takes = (event: Opened) => {
    const { booking, allowed } = event.detail;
    if (!allowed.includes('update') || !fitsForm(booking, data.zone)) return false;
    setNote(null);
    setChanging({ booking, bar: barOf(event) });
    return true;
  };
  const opened = (event: Opened) => {
    if (takes(event)) event.preventDefault();
  };
  // One's own leave, and for HR anyone's; a colleague's opens as the timeline opens it.
  const clicked = (event: Opened) => {
    const { booking } = event.detail;
    if (takes(event)) return;
    if (!data.can.bookOthers && !booking.resources.some((item) => item.resource_id === data.own?.id)) return;
    (event.currentTarget as unknown as { openBooking(id: string): void }).openBooking(booking.id);
  };
  const viewChanged = (event: CustomEvent<{ view: string; date: string }>) => {
    const { view, date } = event.detail;
    if (view === url.scale && date === url.date) return;
    const next = new URLSearchParams(search);
    next.set('scale', view);
    next.set('date', date);
    setSearch(next);
  };
  const changed = () => {
    setRefusal(null);
    readOff();
  };
  useBookingChanged(changed);
  const details = useBookingDialog();
  const resourceDetails = useResourceDialog();
  const saved = (booking: Booking, person: LeavePerson) => {
    onAsk(null);
    setNote(savedText(t, booking, person, data.own));
    changed();
  };

  return (
    <>
      <Strips>
        <OffTodayStrip off={off} data={data} />
        <OffNextWeekStrip read={nextWeek} />
      </Strips>
      {!data.own && (
        <Box sx={{ mb: 2 }}>
          <NotInPeople organization={props.organization} />
        </Box>
      )}
      <StatusLine>{note}</StatusLine>
      {refusal && (
        <Box sx={{ mb: 2 }}>
          <Notice kind="error">{refusal}</Notice>
        </Box>
      )}
      <Card
        sx={{
          overflow: 'hidden',
          // To the window's end: the line about next week takes its height from the timeline.
          height: { xs: `calc(100dvh - 19.5rem - ${second})`, md: `calc(100dvh - 13rem - ${second})` },
          minHeight: 360,
          '& > os-timeline': { display: 'block', height: '100%' },
        }}
      >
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
          view={(url.scale ?? 'month') as 'month'}
          {...(url.date ? { date: url.date } : {})}
          onFilterChange={(event: CustomEvent<{ filter: Filter }>) => setFilter(event.detail.filter)}
          onViewChange={viewChanged}
          onNewBooking={drawn}
          onOpenBooking={opened}
          onBookingClick={clicked}
          openResources
          onOpenResource={(event) => resourceDetails.open(event.detail.resource)}
          onBookingSaved={changed}
          onBookingDeleted={changed}
          onLiveChange={changedElsewhere}
          onBookingRejected={refused}
          onError={refused}
        />
      </Card>
      {asking && (
        <RequestDialog
          organization={props.organization}
          workspace={workspace}
          data={data}
          initial={asking}
          onClose={() => onAsk(null)}
          onSaved={saved}
        />
      )}
      {changing && (
        <FromBar bar={changing.bar}>
          <ChangeDialog
            organization={props.organization}
            workspace={workspace}
            data={data}
            booking={changing.booking}
            page={details.link(changing.booking.id)}
            onClose={() => setChanging(null)}
            onChanged={(booking) => {
              setChanging(null);
              setNote(changedText(t, changing.booking, booking));
              changed();
            }}
            onStale={() => {
              setChanging(null);
              setNote(t('app.leave.calendar.changed'));
              changed();
            }}
          />
        </FromBar>
      )}
    </>
  );
}
