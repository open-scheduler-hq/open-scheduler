/**
 * A rule's durations (part H2 plan, decision 6) as a whole number and one unit. The library's form is ISO 8601
 * (`P[n]Y[n]M[n]W[n]D[T[n]H[n]M[n]S]`, whole numbers); the editor offers minutes, hours, days, weeks and months, reads
 * a year as twelve months and a zero as 0 minutes, and leaves any other mix (`P1DT2H`) to be kept as saved.
 */
export type DurationUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months';

export const DURATION_UNITS: readonly DurationUnit[] = ['minutes', 'hours', 'days', 'weeks', 'months'];

const SINGLE = /^P(?:(\d+)([YMWD])|T(\d+)([HMS]))$/;
const ZERO = /^P(?:0[YMWD]|T0[HMS])$/;

export function splitDuration(iso: string): { amount: number; unit: DurationUnit } | null {
  if (ZERO.test(iso)) return { amount: 0, unit: 'minutes' };
  const found = SINGLE.exec(iso);
  if (!found) return null;
  const [, dateAmount, dateUnit, timeAmount, timeUnit] = found;
  if (dateAmount !== undefined) {
    const amount = Number(dateAmount);
    if (dateUnit === 'Y') return { amount: amount * 12, unit: 'months' };
    if (dateUnit === 'M') return { amount, unit: 'months' };
    if (dateUnit === 'W') return { amount, unit: 'weeks' };
    return { amount, unit: 'days' };
  }
  const amount = Number(timeAmount);
  if (timeUnit === 'H') return { amount, unit: 'hours' };
  if (timeUnit === 'M') return { amount, unit: 'minutes' };
  return null; // seconds: no unit the editor offers
}

/** `amount` (a whole number ≥ 0) of `unit` as ISO 8601. */
export function joinDuration(amount: number, unit: DurationUnit): string {
  switch (unit) {
    case 'minutes':
      return `PT${amount}M`;
    case 'hours':
      return `PT${amount}H`;
    case 'days':
      return `P${amount}D`;
    case 'weeks':
      return `P${amount}W`;
    case 'months':
      return `P${amount}M`;
  }
}
