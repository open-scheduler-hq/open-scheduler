/**
 * The repeat section's texts and marks (M5 spec §7.2), apart from its controls: "Every" and the unit agree with the
 * number (German "Jede Woche", "Jeden Tag", "Alle 2 Wochen"), and a problem marks only the input it's about.
 */

type T = (code: string, params?: Record<string, unknown>) => string;

/** The words around the interval: before it and after it; a number not typed yet counts as one. */
export function everyTexts(kind: 'daily' | 'weekly', interval: number, t: T): { every: string; unit: string } {
  const count = Number.isFinite(interval) ? interval : 1;
  const unit = kind === 'daily' ? 'days' : 'weeks';
  return {
    every: t('ui.form.repeat_every', { count, unit }),
    unit: t(kind === 'daily' ? 'ui.form.repeat_days_unit' : 'ui.form.repeat_weeks_unit', { count }),
  };
}

/** The section's number and text inputs. */
export type RepeatInput = 'every' | 'monthDay' | 'count' | 'rule';

const INPUTS: Readonly<Record<string, RepeatInput>> = {
  'ui.form.repeat_interval': 'every',
  'ui.form.repeat_day': 'monthDay',
  'ui.form.repeat_count': 'count',
  'ui.form.repeat_rule_empty': 'rule',
};

/**
 * The input a repeat problem is about, which alone is marked invalid; none for the weekdays or the last date, whose
 * controls aren't one of these inputs.
 */
export function invalidInput(problem: string | undefined): RepeatInput | undefined {
  return problem === undefined ? undefined : INPUTS[problem];
}
