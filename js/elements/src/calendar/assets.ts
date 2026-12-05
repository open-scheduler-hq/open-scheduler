/**
 * `<os-calendar>`'s CSS (Decision 13): Scheduler's structure, Calendar's thin file (only what Calendar adds to it, 95 KB
 * instead of the full file's 457 KB), the theme, the elements' own rules, then the calendar's. In this order the spike
 * rendered the same as with Calendar's full file. The files the elements already inline are bundled once.
 */
import thin from '@bryntum/calendar-community/calendar.thin.css?inline';
import structural from '@bryntum/scheduler-community/scheduler.css?inline';
import theme from '@bryntum/scheduler-community/svalbard-light.css?inline';
import own from '../styles.css?inline';
import calendar from './calendar.css?inline';

let sheet: CSSStyleSheet | undefined;

/** One parsed stylesheet, adopted by the shadow root of every `<os-calendar>` on the page. */
export function calendarSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(`${structural}\n${thin}\n${theme}\n${own}\n${calendar}`);
  }
  return sheet;
}
