/**
 * `<os-gantt>`'s CSS: Scheduler's structure, the Gantt's thin file (what it adds: 11 KB), the theme (the Gantt's own
 * is the same file as Scheduler's), the elements' rules, then the chart's. Each sheet is parsed once per page and
 * shared with the other elements.
 */
import thin from '@bryntum/gantt-community/gantt.thin.css?inline';
import { ownSheet, sharedSheet, structureSheet } from '../assets';
import { type Theme, themeSheet } from '../theme';
import gantt from './gantt.css?inline';

/** What `<os-gantt>` adopts for `theme`. */
export function ganttSheets(theme: Theme): CSSStyleSheet[] {
  return [
    structureSheet(),
    sharedSheet('gantt-thin', thin),
    themeSheet(theme),
    ownSheet(),
    sharedSheet('gantt-own', gantt),
  ];
}
