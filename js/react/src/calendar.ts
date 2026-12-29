'use client';
/** @open-scheduler/react/calendar: `<Calendar>`, on Bryntum Calendar Community (an optional peer dependency). */
import type { CalendarView, OsCalendarEventMap } from '@open-scheduler/elements/calendar';
import { component } from './component.js';
import type { CommonProps, EventProps, MoveAttributes, ViewAttributes, ViewProperties } from './types.js';

export type CalendarProps = CommonProps &
  ViewAttributes &
  MoveAttributes &
  ViewProperties &
  EventProps<OsCalendarEventMap> & {
    view?: CalendarView;
    date?: string;
    /** The resources shown: an array of ids, or comma-separated; none means all. */
    resources?: string | readonly string[];
  };

/** `<os-calendar>`: the bookings by day, week, month, year or as an agenda. */
export const Calendar = component<CalendarProps>('os-calendar', () => import('@open-scheduler/elements/calendar'), [
  'registry',
  'getHeaders',
  'filter',
]);
