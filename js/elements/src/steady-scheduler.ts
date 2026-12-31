import { Scheduler } from '@bryntum/scheduler-community';

/** How many screens of days are ready on either side of those shown. */
const SCREENS_READY = 5;

/** A screen counts as at least a 4K one, in px: a window may be moved from a laptop to one while its days are open. */
const WIDE_SCREEN = 3840;

/** The ticks of an axis, at most: beyond 10,000 Bryntum takes it for a mistake and says so in the console. */
const MOST_TICKS = 9000;

interface Span {
  startDate: Date;
  endDate: Date;
}

/**
 * Bryntum's scheduler, whose days stay where they are as its element gets another width. With infinite scroll Bryntum
 * has some days ready on either side of those shown, and once the scroll comes near the last of them it puts others
 * around the place. It counts both by the width the axis has at that moment. A phone-wide window made as wide as a
 * screen therefore had too few days ready all at once, and the move that followed, made while the axis was still as
 * long as before, landed months away.
 *
 * Here both count by the screen, which stays as it is while a window on it is dragged: as many days are ready at any
 * width, and what is left beyond the last day shown when they are moved doesn't depend on the width either. So a new
 * width alone never moves them. A window moved from a laptop to a wide screen keeps its days as well, as every screen
 * counts as a wide one. Only the days shown are drawn and loaded, however many are ready.
 */
export class SteadyScheduler extends Scheduler {
  static override $name = 'SteadyScheduler';

  /** The view the days ready are being counted for, while they are. Bryntum's constructor counts them too. */
  declare countedFor?: { tickSize: number } | undefined;

  /** Bryntum's own, which asks for `bufferCoef` before it goes to `preset`: the view left is still the scheduler's. */
  calculateInfiniteScrollingDateRange(date: Date, centered?: boolean, preset?: { tickSize: number }): Span {
    this.countedFor = preset;
    try {
      const bryntums = Scheduler.prototype as unknown as Pick<SteadyScheduler, 'calculateInfiniteScrollingDateRange'>;
      return bryntums.calculateInfiniteScrollingDateRange.call(this, date, centered, preset);
    } finally {
      this.countedFor = undefined;
    }
  }

  /** The days ready on either side, in widths of the axis. */
  get bufferCoef(): number {
    const { width, ready } = sizes(this);
    return ready / width;
  }

  set bufferCoef(_: number) {
    // Bryntum sets its default, which counts by the axis's width.
  }

  /** The part of them that is left on a side when others are put around the place shown. */
  get bufferThreshold(): number {
    const { width, screen, ready } = sizes(this);
    return (2 * screen - width) / ready;
  }

  set bufferThreshold(_: number) {
    // As above.
  }
}

/**
 * The axis's width as Bryntum counts it, and the screen's longer side, as a phone may be turned; a window over two
 * screens, or zoomed out, is wider still. `ready`: what is asked for on either side, which Bryntum turns into ticks of
 * the preset's width, 3 px for a year's day, however wide it is drawn.
 */
function sizes(scheduler: SteadyScheduler): { width: number; screen: number; ready: number } {
  const { availableSpace, tickSize, originalTickSize, viewPreset } = scheduler.timeAxisViewModel as unknown as {
    availableSpace: number;
    tickSize: number;
    originalTickSize: number;
    viewPreset?: { tickSize: number };
  };
  const width = Math.max(availableSpace || 0, 1); // hidden, it has none
  const wide = Math.max(window.screen.width, window.screen.height, width, WIDE_SCREEN);
  // Leaving the year, Bryntum counts the ticks ready by the width of the year's days for a moment: a few px, or the 3 px
  // they are asked for, once they no longer fit the axis.
  const tick = Math.min(tickSize, originalTickSize);
  const most = tick > 0 ? (MOST_TICKS * tick - width) / (2 * SCREENS_READY) : wide;
  const longer = Math.max(width, Math.min(wide, most));
  const least = (scheduler.countedFor ?? viewPreset)?.tickSize;
  const asked = least ? (MOST_TICKS * least - width) / 2 : Infinity;
  return { width, screen: longer, ready: Math.max(width, Math.min(SCREENS_READY * longer, asked)) };
}
