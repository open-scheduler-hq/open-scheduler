import { describe, expect, it } from 'vitest';
import { barHtml, markerLines } from '../src/bar';

const encode = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const t = (code: string): string =>
  ({ 'ui.pending': 'Waiting for approval', 'ui.occurrence': 'Part of a repeating series' })[code] ?? code;

describe('a booking bar', () => {
  it('shows the name, encoded', () => {
    expect(barHtml('Calibration <x> & co', null, encode)).toBe('Calibration &lt;x> &amp; co');
  });

  it('puts a repeat marker before the name of an occurrence', () => {
    expect(barHtml('Session', 's1', encode)).toBe('<span class="os-repeat" aria-hidden="true">↻</span>Session');
  });
});

describe('the tooltip’s marker lines', () => {
  it('says a request waits for approval and an occurrence is part of a series', () => {
    expect(markerLines('confirmed', null, t, encode)).toEqual([]);
    expect(markerLines('requested', null, t, encode)).toEqual(['<em>Waiting for approval</em>']);
    expect(markerLines('confirmed', 's1', t, encode)).toEqual(['↻ Part of a repeating series']);
    expect(markerLines('requested', 's1', t, encode)).toEqual([
      '<em>Waiting for approval</em>',
      '↻ Part of a repeating series',
    ]);
  });

  it('encodes the messages', () => {
    expect(markerLines('requested', 's1', () => 'a < b', encode)).toEqual(['<em>a &lt; b</em>', '↻ a &lt; b']);
  });
});
