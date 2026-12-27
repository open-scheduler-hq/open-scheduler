/**
 * What the agenda says beside an entry (M5 spec §11.1), for the day it stands under: the whole day, its times or its half
 * of a day; of several days, when it starts on the first, else until when it goes. Bryntum's own text writes "28 Dec"
 * and "15:00" for everyone.
 */
import { dateFormat } from '@open-scheduler/core';
import { atMidnight, isWholeDays, lastDay } from '../days';

export interface AgendaEntry {
  /** Wall-clock times of the zone the calendar shows, as its stores hold them. */
  readonly start: Date;
  readonly end: Date;
  /** Of a type of half days, in the workspace's zone: a noon is a half's edge, not a time. */
  readonly halves: boolean;
}

export interface AgendaWords {
  readonly locale: string;
  readonly t: (code: string, params?: Readonly<Record<string, unknown>>) => string;
}

export function agendaTime({ start, end, halves }: AgendaEntry, day: Date, { t, locale }: AgendaWords): string {
  const time = dateFormat(locale, { timeStyle: 'short' });
  const last = lastDay(start, end);
  const [first, final] = [sameDay(start, day), sameDay(last, day)];
  const untilLast = () =>
    t('ui.agenda.until', { when: dateFormat(locale, { month: 'short', day: 'numeric' }).format(last) });
  if (isWholeDays(start, end)) return first && final ? t('ui.agenda.all_day') : untilLast();
  // What of this day it takes: from its start on the first, to its end on the last.
  const [fromMidnight, toMidnight] = [!first || atMidnight(start), !final || atMidnight(end)];
  if (halves && !toMidnight) return t('ui.form.morning');
  if (halves && !fromMidnight) return t('ui.form.afternoon');
  // An end at midnight is another date, which `formatRange` would write out with both times.
  if (first && final) {
    return sameDay(start, end) ? time.formatRange(start, end) : `${time.format(start)} – ${time.format(end)}`;
  }
  if (!fromMidnight) return t('ui.agenda.from', { when: time.format(start) });
  return toMidnight ? untilLast() : t('ui.agenda.until', { when: time.format(end) });
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}
