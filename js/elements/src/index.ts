/**
 * @open-scheduler/elements: framework-free web components. Importing this module defines `<os-timeline>`; it needs
 * a browser (it builds on Bryntum Scheduler Community, a peer dependency).
 */
import { OsTimeline } from './os-timeline';

export type { OsTimelineEventMap, OsTimelineEventName } from './events';
export type { TimelineOptions, View } from './options';
export { type HeaderSource, OsTimeline } from './os-timeline';

/** Defines the elements on `registry` unless they're defined already (e.g. by a second copy of this bundle). */
export function defineElements(registry: CustomElementRegistry = customElements): void {
  if (!registry.get('os-timeline')) registry.define('os-timeline', OsTimeline);
}

defineElements();
