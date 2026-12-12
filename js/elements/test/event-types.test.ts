/**
 * The elements' events are typed on `addEventListener` (review M8 of M5 part C): a TypeScript page reads each event's
 * detail without a cast. These checks run in `tsc` (`pnpm typecheck`); at run time they do nothing.
 */
import type { UtilizationMode } from '@open-scheduler/core';
import { describe, expectTypeOf, it } from 'vitest';
import type { OsCalendarEventMap, OsListEventMap, OsTimelineEventMap } from '../src/events';

describe('the events on HTMLElementEventMap', () => {
  it('give os-view-change the detail of whichever element sends it, with the strip’s mode', () => {
    expectTypeOf<HTMLElementEventMap['os-view-change']>().toEqualTypeOf<
      CustomEvent<
        OsTimelineEventMap['os-view-change'] | OsListEventMap['os-view-change'] | OsCalendarEventMap['os-view-change']
      >
    >();
    expectTypeOf<OsTimelineEventMap['os-view-change']['utilization']>().toEqualTypeOf<UtilizationMode>();
    const listen = (element: HTMLElement) =>
      element.addEventListener('os-view-change', (event) => {
        expectTypeOf(event.detail.date).toEqualTypeOf<string>();
      });
    expectTypeOf(listen).toBeFunction();
  });

  it('give the filter’s and the series’ events their details', () => {
    expectTypeOf<HTMLElementEventMap['os-filter-change']>().toEqualTypeOf<
      CustomEvent<OsTimelineEventMap['os-filter-change']>
    >();
    expectTypeOf<HTMLElementEventMap['os-series-saved']>().toEqualTypeOf<
      CustomEvent<OsTimelineEventMap['os-series-saved']>
    >();
    expectTypeOf<HTMLElementEventMap['os-series-deleted']>().toEqualTypeOf<
      CustomEvent<OsTimelineEventMap['os-series-deleted']>
    >();
  });
});
