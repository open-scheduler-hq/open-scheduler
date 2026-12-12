/**
 * The form's repeat choices and the rules they stand for (M5 spec §7.2). A choice the form shows is one of four;
 * any other rule the server accepts stays a `rule` choice that keeps its text, which the form shows and saves
 * unchanged unless the user edits it.
 */
import { naiveMs } from '../time/zone';

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
/** `until`: the last local day, `YYYY-MM-DD`, in the series' zone. A series needs one or the other (M2 §7.2). */
export type RepeatEnd = { readonly count: number } | { readonly until: string };
export type Repeat =
  | { readonly kind: 'none' }
  | { readonly kind: 'daily'; readonly interval: number; readonly end: RepeatEnd }
  | { readonly kind: 'weekly'; readonly interval: number; readonly days: readonly Weekday[]; readonly end: RepeatEnd }
  | { readonly kind: 'monthly'; readonly day: number; readonly end: RepeatEnd }
  | { readonly kind: 'rule'; readonly text: string };

/** The week, Monday first (the form's order until part F brings the locale's first day). */
export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** How many times a new choice repeats. */
const FIRST_COUNT = 10;
/** How far after the start's day an end date first goes. */
const FIRST_UNTIL_DAYS = 28;
const UNTIL = /^(\d{4})(\d{2})(\d{2})$/;
const POSITIVE = /^[1-9]\d*$/;

function endParts(end: RepeatEnd): string {
  return 'count' in end ? `COUNT=${end.count}` : `UNTIL=${end.until.replaceAll('-', '')}`;
}

function interval(n: number): string {
  return n === 1 ? '' : `;INTERVAL=${n}`;
}

/**
 * The rule as the server writes it back: FREQ, COUNT or UNTIL, INTERVAL when not 1, BYDAY in week order, BYMONTHDAY;
 * null for "Doesn't repeat". A `rule` choice is its text as typed.
 */
export function ruleText(repeat: Repeat): string | null {
  switch (repeat.kind) {
    case 'none':
      return null;
    case 'daily':
      return `FREQ=DAILY;${endParts(repeat.end)}${interval(repeat.interval)}`;
    case 'weekly': {
      const days = WEEKDAYS.filter((day) => repeat.days.includes(day));
      return `FREQ=WEEKLY;${endParts(repeat.end)}${interval(repeat.interval)};BYDAY=${days.join(',')}`;
    }
    case 'monthly':
      return `FREQ=MONTHLY;${endParts(repeat.end)};BYMONTHDAY=${repeat.day}`;
    case 'rule':
      return repeat.text;
  }
}

/**
 * The local date and weekday of `start` in `zone`, whatever the process's own zone: the fields of the wall clock,
 * read as UTC.
 */
function localDay(start: Date, zone: string): { date: string; weekday: Weekday; day: number } {
  const local = new Date(naiveMs(start.getTime(), zone));
  const weekday = WEEKDAYS[(local.getUTCDay() + 6) % 7] as Weekday;
  return { date: local.toISOString().slice(0, 10), weekday, day: local.getUTCDate() };
}

/** A first end date, `YYYY-MM-DD`: four weeks after the start's day in `zone`. */
export function firstUntil(start: Date, zone: string): string {
  const local = new Date(naiveMs(start.getTime(), zone));
  local.setUTCDate(local.getUTCDate() + FIRST_UNTIL_DAYS);
  return local.toISOString().slice(0, 10);
}

/** The rule's parts, by name, in upper case; undefined when a part repeats or isn't `NAME=value`. */
function parts(text: string): Map<string, string> | undefined {
  const found = new Map<string, string>();
  for (const part of text.toUpperCase().split(';')) {
    const [name, value, ...rest] = part.split('=');
    if (!name || !value || rest.length > 0 || found.has(name)) return undefined;
    found.set(name, value);
  }
  return found;
}

function endOf(found: Map<string, string>): RepeatEnd | undefined {
  const count = found.get('COUNT');
  const until = found.get('UNTIL');
  if ((count === undefined) === (until === undefined)) return undefined;
  if (count !== undefined) return POSITIVE.test(count) ? { count: Number(count) } : undefined;
  const match = UNTIL.exec(until ?? '');
  return match ? { until: `${match[1]}-${match[2]}-${match[3]}` } : undefined;
}

/**
 * The choice a rule is. A weekly or monthly rule without BYDAY or BYMONTHDAY repeats on the start's weekday or day in
 * the series' `zone`, as the server expands it. Anything the four choices can't say is a `rule` choice with the text.
 */
export function repeatOf(rule: string, start: Date, zone: string): Repeat {
  const asText: Repeat = { kind: 'rule', text: rule };
  const found = parts(rule);
  const end = found && endOf(found);
  if (!found || !end) return asText;
  const freq = found.get('FREQ');
  const wkst = found.get('WKST');
  if (wkst !== undefined && wkst !== 'MO') return asText;
  const every = found.get('INTERVAL') ?? '1';
  if (!POSITIVE.test(every)) return asText;
  const allowed = new Set(['FREQ', 'COUNT', 'UNTIL', 'INTERVAL', 'WKST']);
  const local = localDay(start, zone);
  if (freq === 'DAILY') {
    if ([...found.keys()].some((name) => !allowed.has(name))) return asText;
    return { kind: 'daily', interval: Number(every), end };
  }
  if (freq === 'WEEKLY') {
    if ([...found.keys()].some((name) => !allowed.has(name) && name !== 'BYDAY')) return asText;
    const byDay = found.get('BYDAY');
    const listed = byDay === undefined ? [local.weekday] : byDay.split(',');
    if (!listed.every((day): day is Weekday => (WEEKDAYS as readonly string[]).includes(day))) return asText;
    if (new Set(listed).size !== listed.length) return asText;
    return { kind: 'weekly', interval: Number(every), days: WEEKDAYS.filter((day) => listed.includes(day)), end };
  }
  if (freq === 'MONTHLY') {
    if (every !== '1') return asText; // "Monthly on day D" has no interval (spec §7.2)
    if ([...found.keys()].some((name) => !allowed.has(name) && name !== 'BYMONTHDAY')) return asText;
    const byMonthDay = found.get('BYMONTHDAY') ?? String(local.day);
    if (!POSITIVE.test(byMonthDay) || Number(byMonthDay) > 31) return asText;
    return { kind: 'monthly', day: Number(byMonthDay), end };
  }
  return asText;
}

/** A new choice of `kind`: every 1, on the start's weekday or day (in `zone`), 10 times; `rule` starts as weekly's. */
export function startRepeat(kind: 'daily' | 'weekly' | 'monthly' | 'rule', start: Date, zone: string): Repeat {
  const end = { count: FIRST_COUNT };
  const local = localDay(start, zone);
  switch (kind) {
    case 'daily':
      return { kind, interval: 1, end };
    case 'weekly':
      return { kind, interval: 1, days: [local.weekday], end };
    case 'monthly':
      return { kind, day: local.day, end };
    case 'rule':
      return { kind, text: ruleText({ kind: 'weekly', interval: 1, days: [local.weekday], end }) ?? '' };
  }
}

/**
 * The choice after the start moved from `from` to `to` (in `zone`): a weekly choice on the old start's weekday alone
 * moves to the new start's, a monthly one on the old start's day to the new start's, as `startRepeat` would pick
 * them; a weekday or day the user picked, and any other choice, stays.
 */
export function followStart(repeat: Repeat, from: Date, to: Date, zone: string): Repeat {
  const before = localDay(from, zone);
  const after = localDay(to, zone);
  if (repeat.kind === 'weekly' && repeat.days.length === 1 && repeat.days[0] === before.weekday) {
    return repeat.days[0] === after.weekday ? repeat : { ...repeat, days: [after.weekday] };
  }
  if (repeat.kind === 'monthly' && repeat.day === before.day) {
    return repeat.day === after.day ? repeat : { ...repeat, day: after.day };
  }
  return repeat;
}

/** A rule's parts in a fixed order, for comparing; the text itself when it isn't `NAME=value` parts. */
function normal(text: string | null): string | null {
  if (text === null) return null;
  const found = parts(text);
  if (!found) return text;
  return [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join(';');
}

/** Whether two choices give the same rule, whatever its case or the order of its parts. */
export function sameRepeat(a: Repeat, b: Repeat): boolean {
  return normal(ruleText(a)) === normal(ruleText(b));
}

function whole(n: number, min: number, max = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isInteger(n) && n >= min && n <= max;
}

/**
 * What's wrong with a choice before the server is asked, as a message code; undefined when nothing is. The server
 * checks the rest, and the dry run says what it finds.
 */
export function repeatProblem(repeat: Repeat, start: Date, zone: string): string | undefined {
  if (repeat.kind === 'none') return undefined;
  if (repeat.kind === 'rule') return repeat.text.trim() === '' ? 'ui.form.repeat_rule_empty' : undefined;
  if (repeat.kind !== 'monthly' && !whole(repeat.interval, 1, 999)) return 'ui.form.repeat_interval';
  if (repeat.kind === 'weekly' && repeat.days.length === 0) return 'ui.form.repeat_days';
  if (repeat.kind === 'monthly' && !whole(repeat.day, 1, 31)) return 'ui.form.repeat_day';
  if ('count' in repeat.end) return whole(repeat.end.count, 1, 500) ? undefined : 'ui.form.repeat_count';
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(repeat.end.until);
  return valid && repeat.end.until >= localDay(start, zone).date ? undefined : 'ui.form.repeat_until';
}
