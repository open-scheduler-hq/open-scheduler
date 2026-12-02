/**
 * Bookings of day-based types as days (M2 spec §10.4): a booking of December 24 runs from its midnight to the next,
 * and reads "Dec 24" in tooltips and the editor, which shows the last day included. These helpers work on the Dates
 * the timeline shows, whose local fields are the display zone's wall clock.
 */

export interface Span {
  start: Date;
  end: Date;
}

/** Calendar days, so a day across a daylight-saving change still starts at midnight. */
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function startOfDay(date: Date): Date {
  return addDays(date, 0);
}

function atMidnight(date: Date): boolean {
  return date.getTime() === startOfDay(date).getTime();
}

/** The last day a booking includes, at its midnight: the day before an end at midnight, never before the first day. */
export function lastDay(start: Date, end: Date): Date {
  const last = atMidnight(end) ? addDays(end, -1) : startOfDay(end);
  return new Date(Math.max(last.getTime(), startOfDay(start).getTime()));
}

/** The end of a booking whose last day is the day of `day`: the next midnight. */
export function endAfter(day: Date): Date {
  return addDays(day, 1);
}

/**
 * A booking of a day-based type for a tooltip: whole days as the dates they include ("Dec 24 – 26, 2026"); a time
 * that isn't midnight, such as a half day's noon, with its time.
 */
export function daysText(start: Date, end: Date, locale: string): string {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  if (atMidnight(start) && atMidnight(end)) return date.formatRange(start, lastDay(start, end));
  if (!atMidnight(end)) return dateTime.formatRange(start, end);
  return `${dateTime.format(start)} – ${date.format(lastDay(start, end))}`;
}

/**
 * What a day type's editor fields show for a booking: the end as the last day included. Its time stays hidden, and
 * is never before the start, so the end field's minimum (the start) holds.
 */
export function daysFields(span: Span): Span {
  const last = lastDay(span.start, span.end);
  return { start: span.start, end: last < span.start ? new Date(span.start.getTime()) : last };
}

/**
 * The times an editor's fields mean. With `opened` (an edit of a booking: the fields as the editor opened and the
 * booking's times), a field the user left alone keeps the booking's time. Otherwise, for a day type (`days`) the
 * start field means its day's midnight and the end field the midnight after its day; for other types, the times
 * themselves.
 */
export function spanFromFields(fields: Span, days: boolean, opened?: { fields: Span; span: Span }): Span {
  const meant = days ? { start: startOfDay(fields.start), end: endAfter(fields.end) } : fields;
  const kept = (field: 'start' | 'end') =>
    opened !== undefined && fields[field].getTime() === opened.fields[field].getTime();
  return {
    start: kept('start') && opened ? opened.span.start : meant.start,
    end: kept('end') && opened ? opened.span.end : meant.end,
  };
}

/**
 * The editor's fields after its booking type changes to (`toDays`) or from (`fromDays`) a day type: the start goes to
 * its day's midnight and the end becomes the last day included, or the end goes back to the midnight after it.
 */
export function refitFields(fields: Span, fromDays: boolean, toDays: boolean): Span {
  if (fromDays === toDays) return fields;
  if (toDays) return daysFields({ start: startOfDay(fields.start), end: fields.end });
  return { start: fields.start, end: endAfter(fields.end) };
}
