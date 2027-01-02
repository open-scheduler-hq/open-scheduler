/**
 * `@open-scheduler/elements/gantt`: registers `<os-gantt>` and nothing else. It needs the optional peer dependency
 * `@bryntum/gantt-community`, so the package's other entries never load this one.
 */
import { OsGantt } from './os-gantt';
import type { OsGanttEventMap, OsGanttEventName } from './types';

export type {
  GanttChanges,
  GanttColumn,
  GanttDone,
  GanttLink,
  GanttLinkType,
  GanttOption,
  GanttPeriod,
  GanttTask,
  GanttUnit,
  GanttWords,
  GanttZoom,
  OsGanttEventMap,
  OsGanttEventName,
} from './types';
export { OsGantt };

/** Defines `<os-gantt>` on `registry` unless it's defined already (e.g. by a second copy of this bundle). */
export function defineGantt(registry: CustomElementRegistry = customElements): void {
  if (!registry.get('os-gantt')) registry.define('os-gantt', OsGantt);
}

defineGantt();

type OsGanttEvents = { [N in OsGanttEventName]: CustomEvent<OsGanttEventMap[N]> };

declare global {
  interface HTMLElementTagNameMap {
    'os-gantt': OsGantt;
  }
  interface HTMLElementEventMap extends OsGanttEvents {}
}
