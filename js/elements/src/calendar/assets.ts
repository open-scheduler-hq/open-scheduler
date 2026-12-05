/**
 * `<os-calendar>`'s CSS (Decision 13): Scheduler's structure, Calendar's thin file (only what Calendar adds to it, 95 KB
 * instead of the full file's 457 KB), the theme, the elements' own rules, then the calendar's. In this order the spike
 * rendered the same as with Calendar's full file. The files the elements already inline are bundled once, and each
 * sheet is parsed once per page.
 */
import thin from '@bryntum/calendar-community/calendar.thin.css?inline';
import { ownSheet, sharedSheet, structureSheet } from '../assets';
import { type Theme, themeSheet } from '../theme';
import calendar from './calendar.css?inline';

/** What `<os-calendar>` adopts for `theme`. */
export function calendarSheets(theme: Theme): CSSStyleSheet[] {
  return [
    structureSheet(),
    sharedSheet('calendar-thin', thin),
    themeSheet(theme),
    ownSheet(),
    sharedSheet('calendar-own', calendar),
  ];
}
