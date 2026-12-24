import type { Scheduler } from '@bryntum/scheduler-community';

/** The user's hold on a bar, which `abort` ends as Escape does: the bar goes back, and nothing is sent. */
export interface Gesture {
  abort(): unknown;
}

/** What we read of Bryntum's features (docs/bryntum.md): the typings leave out how far a gesture is. */
interface Features {
  eventDrag?: { drag?: Gesture & { context?: { started?: boolean; finalizing?: boolean; aborted?: boolean } | null } };
  eventResize?: Sizing;
  eventDragCreate?: Sizing;
}

interface Sizing {
  dragging?: (Gesture & { started: boolean; completed: boolean }) | null;
}

/** The drag, resize or drawing of a bar that's on: from its first move until the user lets go or it's aborted. */
export function gestureOn(scheduler: Scheduler): Gesture | undefined {
  const { eventDrag, eventResize, eventDragCreate } = scheduler.features as unknown as Features;
  const drag = eventDrag?.drag;
  const context = drag?.context;
  if (context?.started && !context.finalizing && !context.aborted) return drag;
  for (const sizing of [eventResize?.dragging, eventDragCreate?.dragging]) {
    if (sizing?.started && !sizing.completed) return sizing;
  }
  return undefined;
}
