/**
 * @open-scheduler/elements/calendar: everything `@open-scheduler/elements` has, and `<os-calendar>` on Bryntum Calendar
 * Community, an optional peer dependency that only this entry loads (M5 spec §11). Importing it defines every element.
 */
import { OsCalendar } from './os-calendar';

export { CALENDAR_VIEWS, type CalendarOptions, type CalendarView } from '../calendar-options';
export type { OsCalendarEventMap, OsCalendarEventName } from '../events';
export * from '../index';
export { OsCalendar };

/** Defines `<os-calendar>` on `registry` unless it's defined already (e.g. by a second copy of this bundle). */
export function defineCalendar(registry: CustomElementRegistry = customElements): void {
  if (!registry.get('os-calendar')) registry.define('os-calendar', OsCalendar);
}

defineCalendar();
