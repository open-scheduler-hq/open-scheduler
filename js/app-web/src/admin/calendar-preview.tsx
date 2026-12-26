/**
 * A saved calendar's month: `GET /v1/calendars/{id}/working-time` for the month
 * padded by a day on each side, every interval placed in the answer's time zone (the calendar's own or the one it
 * inherits; never the browser's) and split at its local midnights; a table of the month's days with their working
 * hours and reasons (a weekly day off, a holiday's or an exception's name, the latter also on a day with some hours).
 * In a dialog over the calendars.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { CalendarOut, WorkingTimeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { NARROW_PX } from '../shell/narrow';
import { PartActions } from '../ui/actions';
import { Dialog } from '../ui/dialog';
import { Loaded } from '../ui/loaded';
import { ListCell, ListRow, ListTable } from '../ui/table';

export interface PreviewDay {
  date: string;
  hours: { start: string; end: string }[];
  reasons: { kind: 'off' | 'holiday' | 'exception'; name: string }[];
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** An instant's date and time on the wall clocks of `zone`. */
function wall(instant: string, zone: string): { date: string; time: string } {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(zone, format);
  }
  const parts = format.formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/** `date` (YYYY-MM-DD) moved by `days`. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + days)).toISOString().slice(0, 10);
}

/** The pieces of `[start, end)` on each local day of `zone`: a piece ends at `24:00` where a day ends. */
function pieces(start: string, end: string, zone: string): { date: string; start: string; end: string }[] {
  const from = wall(start, zone);
  const to = wall(end, zone);
  if (from.date === to.date) return from.time < to.time ? [{ date: from.date, start: from.time, end: to.time }] : [];
  const found = [{ date: from.date, start: from.time, end: '24:00' }];
  for (let date = addDays(from.date, 1); date < to.date; date = addDays(date, 1)) {
    found.push({ date, start: '00:00', end: '24:00' });
  }
  if (to.time !== '00:00') found.push({ date: to.date, start: '00:00', end: to.time });
  return found;
}

/** The days of `month` (YYYY-MM) with their working hours and reasons, from a `working-time` answer. */
export function daysOf(answer: WorkingTimeOut, month: string): PreviewDay[] {
  const zone = answer.time_zone;
  const days = new Map<string, PreviewDay>();
  for (let date = `${month}-01`; date.startsWith(month); date = addDays(date, 1)) {
    days.set(date, { date, hours: [], reasons: [] });
  }
  for (const interval of answer.working) {
    for (const piece of pieces(interval.start, interval.end, zone)) {
      days.get(piece.date)?.hours.push({ start: piece.start, end: piece.end });
    }
  }
  const off = new Set<string>();
  for (const stretch of answer.non_working) {
    for (const piece of pieces(stretch.start, stretch.end, zone)) {
      const day = days.get(piece.date);
      if (!day) continue;
      if (stretch.kind === 'off') {
        off.add(piece.date);
      } else if (!day.reasons.some((reason) => reason.kind === stretch.kind && reason.name === stretch.name)) {
        day.reasons.push({ kind: stretch.kind, name: stretch.name });
      }
    }
  }
  for (const day of days.values()) {
    day.hours.sort((a, b) => a.start.localeCompare(b.start));
    // A weekly day off is a reason only for a day without hours or another reason (evenings are off too).
    if (day.hours.length === 0 && day.reasons.length === 0 && off.has(day.date))
      day.reasons.push({ kind: 'off', name: '' });
  }
  return [...days.values()];
}

function thisMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split('-').map(Number);
  const moved = new Date(Date.UTC(year ?? 0, (number ?? 1) - 1 + by, 1));
  return moved.toISOString().slice(0, 7);
}

/** The month and the buttons to the ones around it. */
const Months = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  marginBottom: 12,
});

/** A month has 31 rows: where a list's rows turn into cards, a day stays one line of its own. */
const Days = styled(ListTable)({
  '& tbody th': { whiteSpace: 'nowrap' },
  [`@container (max-width: ${NARROW_PX - 0.02}px)`]: {
    '& tbody tr': { display: 'flex', flexWrap: 'wrap', columnGap: 12, padding: '7px 14px' },
    '& tbody th': { flex: '0 0 6.5rem' },
    '& tbody :is(td, th)[data-label]:not([data-actions])::before': { display: 'none' },
  },
});

export function CalendarPreview(props: { calendar: CalendarOut; onClose(): void }) {
  const { t, tag } = useI18n();
  const { id, name } = props.calendar;
  const { library } = useClients();
  const [month, setMonth] = useState(thisMonth);
  const first = `${month}-01`;
  const last = addDays(shiftMonth(month, 1).concat('-01'), -1);
  const read = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/calendars/{calendar_id}/working-time', {
          params: {
            path: { calendar_id: id },
            query: { from: `${addDays(first, -1)}T00:00:00Z`, to: `${addDays(last, 2)}T00:00:00Z`, locale: tag },
          },
          signal,
        }),
      ),
    [library, id, month, tag],
  );
  const [year, number] = month.split('-').map(Number);
  const caption = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    Date.UTC(year ?? 0, (number ?? 1) - 1, 1),
  );
  const dayFormat = new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const reasonText = (reason: PreviewDay['reasons'][number]) =>
    reason.kind === 'off' ? t('app.calendars.dayOffReason') : reason.name || t(`app.calendars.reason.${reason.kind}`);

  return (
    <Dialog title={t('app.calendars.workingHoursOf', { name })} onClose={props.onClose}>
      <Months>
        <Typography variant="h3" component="p">
          {caption}
        </Typography>
        <PartActions>
          <Button onClick={() => setMonth((value) => shiftMonth(value, -1))}>{t('app.calendars.previousMonth')}</Button>
          <Button onClick={() => setMonth((value) => shiftMonth(value, 1))}>{t('app.calendars.nextMonth')}</Button>
        </PartActions>
      </Months>
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        {read.data && (
          <Days
            label={caption}
            columns={[t('app.calendars.day'), t('app.calendars.workingHours'), t('app.calendars.reasons')]}
          >
            {daysOf(read.data, month).map((day) => {
              const [y, m, d] = day.date.split('-').map(Number);
              return (
                <ListRow key={day.date}>
                  <ListCell label={t('app.calendars.day')} rowHeader>
                    {dayFormat.format(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1))}
                  </ListCell>
                  <ListCell label={t('app.calendars.workingHours')}>
                    {day.hours.length > 0
                      ? day.hours.map((hours) => `${hours.start}–${hours.end}`).join(', ')
                      : t('app.calendars.noHours')}
                  </ListCell>
                  <ListCell label={t('app.calendars.reasons')}>{day.reasons.map(reasonText).join(', ')}</ListCell>
                </ListRow>
              );
            })}
          </Days>
        )}
      </Loaded>
    </Dialog>
  );
}
