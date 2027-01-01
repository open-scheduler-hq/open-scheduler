import DateField from '@bryntum/core-community/lib/Core/widget/DateField.js';
import { readDay, SAMPLE_DAY } from './edits';

// None of these is in Bryntum's typings.
type Read = (this: DateField, value: unknown, checkBounds?: boolean) => Date | null;
const { transformDateValue: inherited } = DateField.prototype as unknown as { transformDateValue: Read };
type Formats = { dateHelper: { format(day: Date, format: string): string } };
type Registers = { initClass(): void };

/** Bryntum's date field takes 30 February for 2 March, and "19 Feb" for 19 January. This one can't read them. */
class DayField extends DateField {
  static override readonly $name = 'OsGanttDay';
  static override readonly type = 'osganttday';

  /** The year of a date typed without one. */
  declare thisYear?: number;

  transformDateValue(value: unknown, checkBounds?: boolean): Date | null {
    if (typeof value !== 'string') return inherited.call(this, value, checkBounds);
    const sample = (this as unknown as Formats).dateHelper.format(SAMPLE_DAY, this.format);
    return inherited.call(this, readDay(value, sample, this.thisYear ?? new Date().getFullYear()), checkBounds);
  }
}

(DayField as unknown as Registers).initClass();
