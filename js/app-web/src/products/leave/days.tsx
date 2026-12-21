/** Leave's dates as days of the company, with their halves in words ("Jan 18 – 20, 2027, to midday"). */
import type { Translator } from '@open-scheduler/core';
import { useI18n } from '../../i18n/provider';
import { daysOf } from './dates';

/** `first` to `last` (`YYYY-MM-DD`) in the reader's language. */
export function dayRange(first: string, last: string, tag: string): string {
  const format = new Intl.DateTimeFormat(tag, { timeZone: 'UTC', dateStyle: 'medium' });
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  return first === last ? format.format(at(first)) : format.formatRange(at(first), at(last));
}

export function leaveDays(start: string, end: string, zone: string, i18n: { t: Translator['t']; tag: string }): string {
  const found = daysOf(start, end, zone);
  const days = dayRange(found.first, found.last, i18n.tag);
  const late = found.firstPart === 'pm';
  const early = found.lastPart === 'am';
  if (found.first === found.last) {
    return found.firstPart === 'day' ? days : i18n.t(`app.leave.days.${found.firstPart}`, { days });
  }
  if (late && early) return i18n.t('app.leave.days.middayToMidday', { days });
  if (late) return i18n.t('app.leave.days.fromMidday', { days });
  return early ? i18n.t('app.leave.days.toMidday', { days }) : days;
}

export function LeaveDays(props: { start: string; end: string; zone: string }) {
  const i18n = useI18n();
  return <time dateTime={props.start}>{leaveDays(props.start, props.end, props.zone, i18n)}</time>;
}
