/**
 * @open-scheduler/elements: framework-free web components. Importing this module defines `<os-timeline>`; it needs
 * a browser (it builds on Bryntum Scheduler Community, a peer dependency).
 */
import { OsTimeline } from './os-timeline';

// The registry `<os-timeline>` reads, so a page that loads only this package (e.g. the standalone bundle) registers UI
// plugins where the element sees them (M4 spec §10).
export {
  type ActionContribution,
  type BarTextContribution,
  type BookingContext,
  type Contribution,
  createRegistry,
  type DialogAction,
  type DialogOptions,
  defaultRegistry,
  type MessagesContribution,
  type Point,
  type Points,
  type Registry,
  type ToastKind,
  type TooltipLine,
  type TooltipLinesContribution,
  type UiPlugin,
  type ViewContext,
} from '@open-scheduler/core';
export type { OsTimelineEventMap, OsTimelineEventName } from './events';
export type { TimelineOptions, View } from './options';
export { type HeaderSource, OsTimeline } from './os-timeline';

/** Defines the elements on `registry` unless they're defined already (e.g. by a second copy of this bundle). */
export function defineElements(registry: CustomElementRegistry = customElements): void {
  if (!registry.get('os-timeline')) registry.define('os-timeline', OsTimeline);
}

defineElements();
