/**
 * What a booking's bar and tooltip say besides its times (M2 spec §5.1, §7.1): the name, a repeat marker before the
 * name of an occurrence of a series, and the tooltip's lines for a request and an occurrence. Bars that aren't the
 * workspace's bookings the user may view (M3 spec §4.7) are inert, and say what they are.
 */

const REPEAT = '↻';

function isOccurrence(seriesId: unknown): boolean {
  return typeof seriesId === 'string' && seriesId !== '';
}

/**
 * The bar's HTML: the name, encoded, after a repeat marker for an occurrence; and under it `line`, a plugin's second
 * line (M4 spec §10.2), already HTML. Bryntum lays the bar's content out in a row, so the two go in a column of their
 * own. With `oneLine` (the timeline's bars) a name too long for its bar ends in an ellipsis, which the row alone
 * wouldn't give it; without, it may wrap (the calendar's).
 */
export function barHtml(
  name: string,
  seriesId: unknown,
  encode: (text: string) => string,
  line = '',
  oneLine = false,
): string {
  const text = encode(name);
  const named = isOccurrence(seriesId) ? `<span class="os-repeat" aria-hidden="true">${REPEAT}</span>${text}` : text;
  const cut = `<div class="os-bar-name">${named}</div>`;
  if (line !== '') return `<div class="os-bar-lines">${cut}${line}</div>`;
  return oneLine ? cut : named;
}

/**
 * The tooltip's HTML lines under the name: a request waits for approval, or, given `waiting`, at the stage it names
 * (M8 spec §3.5); a tentative booking isn't firm yet (M8 spec §7.1); an occurrence is part of a series.
 */
export function markerLines(
  status: unknown,
  seriesId: unknown,
  t: (code: string) => string,
  encode: (text: string) => string,
  waiting = '',
  tentative: unknown = false,
): string[] {
  const lines: string[] = [];
  if (status === 'requested') lines.push(`<em>${encode(waiting || t('ui.pending'))}</em>`);
  if (tentative === true) lines.push(`<em>${encode(t('ui.tentative'))}</em>`);
  if (isOccurrence(seriesId)) lines.push(`${REPEAT} ${encode(t('ui.occurrence'))}`);
  return lines;
}

/**
 * Whether a bar is read-only whatever the user may do (M3 spec §4.7): a busy block, a private block or another
 * workspace's booking. It can't be dragged or resized, and opens no editor and no menu.
 */
export function isInert(busy: unknown, kind: unknown): boolean {
  return busy === true || kind === 'private' || kind === 'other';
}

/** A private block's name: its type's label, or the word for "Private". */
export function privateName(label: unknown, t: (code: string) => string): string {
  return typeof label === 'string' && label !== '' ? label : t('ui.private');
}

/** The tooltip's HTML line that names the workspace of another workspace's booking. */
export function workspaceLine(
  name: unknown,
  t: (code: string, params?: Record<string, unknown>) => string,
  encode: (text: string) => string,
): string[] {
  return typeof name === 'string' && name !== '' ? [encode(t('ui.other_workspace', { name }))] : [];
}
