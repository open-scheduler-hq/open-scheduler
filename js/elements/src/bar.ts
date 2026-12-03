/**
 * What a booking's bar and tooltip say besides its times (M2 spec §5.1, §7.1): the name, a repeat marker before the
 * name of an occurrence of a series, and the tooltip's lines for a request and an occurrence.
 */

const REPEAT = '↻';

function isOccurrence(seriesId: unknown): boolean {
  return typeof seriesId === 'string' && seriesId !== '';
}

/** The bar's HTML: the name, encoded, after a repeat marker for an occurrence. */
export function barHtml(name: string, seriesId: unknown, encode: (text: string) => string): string {
  const text = encode(name);
  return isOccurrence(seriesId) ? `<span class="os-repeat" aria-hidden="true">${REPEAT}</span>${text}` : text;
}

/** The tooltip's HTML lines under the name: a request waits for approval; an occurrence is part of a series. */
export function markerLines(
  status: unknown,
  seriesId: unknown,
  t: (code: string) => string,
  encode: (text: string) => string,
): string[] {
  const lines: string[] = [];
  if (status === 'requested') lines.push(`<em>${encode(t('ui.pending'))}</em>`);
  if (isOccurrence(seriesId)) lines.push(`${REPEAT} ${encode(t('ui.occurrence'))}`);
  return lines;
}
