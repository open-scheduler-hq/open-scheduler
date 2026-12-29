import { Scheduler } from '@bryntum/scheduler-community';

/** How many screens of days are ready on either side of those shown. */
const SCREENS_READY = 5;

/**
 * Bryntum's scheduler, whose days stay where they are as its element gets another width. With infinite scroll Bryntum
 * has some days ready on either side of those shown, and once the scroll comes near the last of them it puts others
 * around the place. It counts both by the width the axis has at that moment. A phone-wide window made as wide as a
 * screen therefore had too few days ready all at once, and the move that followed, made while the axis was still as
 * long as before, landed months away.
 *
 * Here both count by the screen, which stays as it is while a window on it is dragged: as many days are ready at any
 * width, and what is left beyond the last day shown when they are moved doesn't depend on the width either. So a new
 * width alone never moves them, and in a window as wide as the screen it is all as Bryntum has it.
 */
export class SteadyScheduler extends Scheduler {
  static override $name = 'SteadyScheduler';

  /** The days ready on either side, in widths of the axis. */
  get bufferCoef(): number {
    const { width, screen } = sizes(this);
    return (SCREENS_READY * screen) / width;
  }

  set bufferCoef(_: number) {
    // Bryntum sets its default, which counts by the axis's width.
  }

  /** The part of them that is left on a side when others are put around the place shown. */
  get bufferThreshold(): number {
    const { width, screen } = sizes(this);
    return (2 * screen - width) / (SCREENS_READY * screen);
  }

  set bufferThreshold(_: number) {
    // As above.
  }
}

/**
 * The axis's width as Bryntum counts it, and the screen's longer side, as a phone may be turned; a window over two
 * screens, or zoomed out, is wider still.
 */
function sizes(scheduler: Scheduler): { width: number; screen: number } {
  const { availableSpace } = scheduler.timeAxisViewModel as unknown as { availableSpace: number };
  const width = Math.max(availableSpace || 0, 1); // hidden, it has none
  return { width, screen: Math.max(window.screen.width, window.screen.height, width) };
}
