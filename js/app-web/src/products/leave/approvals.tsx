/**
 * Leave's Approvals (M10 spec §5.3): the requests in Leave the person may decide, as the organization's Approvals shows
 * them, each with its days, its note and who else in the team is away then. The requests' spans are read in as few
 * timeline windows as fit; a window that can't be read hides that line, never a request.
 */
import { styled } from '@mui/material/styles';
import type { Booking, Series } from '@open-scheduler/core';
import { useId } from 'react';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readWaiting, WaitingList } from '../../pages/approvals';
import type { Names } from '../../reads/names';
import { useClients } from '../../session/session';
import { Page, Readable } from '../../ui/page';
import { awayIn, readTimeline, type Span, type TimelineOut } from './away';
import { type LeaveData, useLeave } from './data';
import { LeaveDays } from './days';
import { AwayText } from './off-today';
import type { BuiltinPageProps } from './pages';
import { paletteOf } from './parts';

/** The timeline's widest window. */
const WINDOW_MS = 400 * 86_400_000;

/** The spans of `items`, by start, joined while they fit in one timeline read. */
export function windowsOf(items: readonly Span[]): Span[] {
  const windows: Span[] = [];
  const sorted = [...items].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  for (const { start, end } of sorted) {
    const last = windows.at(-1);
    const latest = last && Date.parse(last.end) > Date.parse(end) ? last.end : end;
    if (last && Date.parse(latest) - Date.parse(last.start) <= WINDOW_MS) last.end = latest;
    else windows.push({ start, end });
  }
  return windows;
}

const covers = (window: Span, item: Span) =>
  Date.parse(window.start) <= Date.parse(item.start) && Date.parse(window.end) >= Date.parse(item.end);

export function LeaveApprovalsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, organization } = props;
  const leave = useLeave(workspace);
  const waiting = useApi((signal) => readWaiting(library, signal, workspace), [library, workspace]);
  const requests = waiting.data;
  const reads = useApi(
    async (signal) => {
      const windows = windowsOf(requests ? [...requests.series, ...requests.bookings] : []);
      const answers = await Promise.allSettled(
        windows.map((window) => readTimeline(library, workspace, window, signal)),
      );
      return answers.flatMap((answer, index) => {
        const window = windows[index];
        return window && answer.status === 'fulfilled' ? [{ window, read: answer.value }] : [];
      });
    },
    [library, workspace, requests],
  );
  const state: ApiState<typeof requests> = {
    ...waiting,
    loading: waiting.loading || leave.loading,
    data: leave.data ? waiting.data : undefined,
    problem: waiting.problem ?? leave.problem,
    reload: () => {
      if (leave.problem) leave.reload();
      waiting.reload();
    },
  };
  const describe = (item: Booking | Series, names: Names) => {
    // Whose leave it is, not who it's booked for: that's nobody for a person without an account.
    const person = names.resource(item.resources[0]?.resource_id ?? '') ?? t('app.names.unknown');
    const type = names.bookingType(item.booking_type_id)?.name ?? t('app.names.unknown');
    const read = reads.data?.find((found) => covers(found.window, item))?.read ?? null;
    return {
      what: t('app.approvals.what', { type, person }),
      body: leave.data ? <Request item={item} data={leave.data} read={read} /> : null,
    };
  };
  return (
    <Page wide title={props.title}>
      <Readable>
        <WaitingList organization={organization} state={state} none={t('app.approvals.none')} describe={describe} />
      </Readable>
    </Page>
  );
}

/** Each fact's name at the left, muted, and the fact beside it, as the organization's Approvals has them. */
const Facts = styled('dl')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'fit-content(40%) minmax(0, 1fr)',
  gap: '6px 20px',
  margin: 0,
  '& > dt': { color: paletteOf(theme).text.secondary },
  '& > dd': { gridColumn: 2, margin: 0, overflowWrap: 'anywhere' },
  '& ul': { margin: 0, padding: 0, listStyle: 'none' },
}));

function Request(props: { item: Booking | Series; data: LeaveData; read: TimelineOut | null }) {
  const { t } = useI18n();
  const id = useId();
  const { item, read } = props;
  const person = item.resources[0]?.resource_id;
  const also = read && person ? awayIn(read, item, { teamOf: person }) : null;
  return (
    <Facts>
      <dt>{t('app.booking.when')}</dt>
      <dd>
        <LeaveDays start={item.start} end={item.end} zone={props.data.zone} />
      </dd>
      {item.description && (
        <>
          <dt>{t('app.leave.approvals.note')}</dt>
          <dd>{item.description}</dd>
        </>
      )}
      {also && (
        <>
          <dt id={id}>{t('app.leave.approvals.also')}</dt>
          <dd>
            {also.length === 0 ? (
              t('app.leave.approvals.nobody')
            ) : (
              <ul aria-labelledby={id}>
                {also.map((away) => (
                  <li key={`${away.personId} ${away.label} ${away.requested}`}>
                    <AwayText away={away} today={null} />
                    {away.requested && ` ${t('app.leave.approvals.requested')}`}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </>
      )}
    </Facts>
  );
}
