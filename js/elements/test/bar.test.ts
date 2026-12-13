import { describe, expect, it } from 'vitest';
import { barHtml, isInert, markerLines, privateName, workspaceLine } from '../src/bar';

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

  it('stacks a plugin’s line under the name: Bryntum lays the bar’s content out in a row', () => {
    const line = '<div class="os-bar-extra">APO-7</div>';
    expect(barHtml('Session', 's1', encode, line)).toBe(
      '<div class="os-bar-lines"><div class="os-bar-name"><span class="os-repeat" aria-hidden="true">↻</span>Session</div>' +
        '<div class="os-bar-extra">APO-7</div></div>',
    );
    expect(barHtml('Session', null, encode, '')).toBe('Session');
  });

  it('on one line, puts the name in a box that can cut it off with an ellipsis', () => {
    expect(barHtml('Sick <leave>', null, encode, '', true)).toBe('<div class="os-bar-name">Sick &lt;leave></div>');
    expect(barHtml('Session', 's1', encode, '<i>x</i>', true)).toBe(barHtml('Session', 's1', encode, '<i>x</i>'));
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

describe('bars that aren’t the workspace’s bookings (M3 spec §4.7)', () => {
  const words = (code: string, params: Record<string, unknown> = {}): string =>
    ({ 'ui.private': 'Private', 'ui.other_workspace': `Workspace: ${String(params.name)}` })[code] ?? code;

  it('are inert: busy blocks, private blocks and other workspaces’ bookings', () => {
    expect(isInert(true, undefined)).toBe(true);
    expect(isInert(false, 'private')).toBe(true);
    expect(isInert(false, 'other')).toBe(true);
    expect(isInert(false, undefined)).toBe(false);
    expect(isInert(undefined, null)).toBe(false);
  });

  it('name a private block by its label, or the word for "Private"', () => {
    expect(privateName('Absent', words)).toBe('Absent');
    expect(privateName('', words)).toBe('Private');
    expect(privateName(undefined, words)).toBe('Private');
  });

  it('say in the tooltip which workspace another workspace’s booking is in, encoded', () => {
    expect(workspaceLine('Lab <1>', words, encode)).toEqual(['Workspace: Lab &lt;1>']);
    expect(workspaceLine(undefined, words, encode)).toEqual([]);
  });
});

describe('a tentative booking’s marker', () => {
  const words = (code: string): string => (code === 'ui.tentative' ? 'Tentative' : t(code));

  it('says "Tentative" after the status line and before the series', () => {
    expect(markerLines('confirmed', null, words, encode, '', true)).toEqual(['<em>Tentative</em>']);
    expect(markerLines('requested', 's1', words, encode, '', true)).toEqual([
      '<em>Waiting for approval</em>',
      '<em>Tentative</em>',
      '↻ Part of a repeating series',
    ]);
    expect(markerLines('confirmed', null, words, encode, '', false)).toEqual([]);
  });
});
