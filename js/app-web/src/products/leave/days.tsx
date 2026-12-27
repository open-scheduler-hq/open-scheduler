/** Leave's dates as days of the company, with their halves in words ("Jan 18 – 20, 2027, to midday"). */
import { useI18n } from '../../i18n/provider';
import { halvesInWords } from '../../ui/when';
import { daysOf } from './dates';

export function LeaveDays(props: { start: string; end: string; zone: string }) {
  const { first, last, firstPart, lastPart } = daysOf(props.start, props.end, props.zone);
  const days = { first, last, late: firstPart === 'pm', early: lastPart === 'am' };
  return <time dateTime={props.start}>{halvesInWords(days, useI18n())}</time>;
}
