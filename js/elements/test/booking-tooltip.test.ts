import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { bookingTooltip, type TipDeps, type TipRecord } from '../src/views/booking-tooltip';

const encode = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const t = (code: string, params?: Record<string, unknown>) =>
  params ? `[${code} ${JSON.stringify(params)}]` : `[${code}]`;

function tip(overrides: Partial<TipRecord> = {}): TipRecord {
  return {
    name: 'Calibration',
    busy: false,
    load: undefined,
    kind: 'booking',
    workspaceName: undefined,
    status: 'confirmed',
    seriesId: null,
    bookingTypeId: 'type',
    startDate: new Date(2026, 11, 14, 9, 0),
    endDate: new Date(2026, 11, 14, 11, 0),
    description: '',
    approvalStage: null,
    ...overrides,
  };
}

function deps(overrides: Partial<TipDeps> = {}): TipDeps {
  return { t, locale: 'en', encode, dayBased: () => false, pluginLines: () => [], ...overrides };
}

describe('bookingTooltip', () => {
  it('says the load of a busy block', () => {
    expect(bookingTooltip(tip({ busy: true, load: 50 }), deps())).toBe('[ui.busy_load {"load":50}]');
  });

  it('names a booking, then its times, then its description, encoded', () => {
    const html = bookingTooltip(tip({ name: '<b>Cal</b>', description: 'Check & clean' }), deps());
    const lines = html.split('<br>');
    expect(lines[0]).toBe('<strong>&lt;b&gt;Cal&lt;/b&gt;</strong>');
    expect(lines[1]).toMatch(/9:00.*11:00/);
    expect(lines[2]).toBe('Check &amp; clean');
  });

  it('marks a request and an occurrence', () => {
    const lines = bookingTooltip(tip({ status: 'requested', seriesId: 'series' }), deps()).split('<br>');
    expect(lines[1]).toBe('<em>[ui.pending]</em>');
    expect(lines[2]).toContain('[ui.occurrence]');
  });

  it('names the stage a request waits at, for a type with stages (M8 spec §3.5)', () => {
    const staged = {
      approval: 'required',
      approval_stages: [
        { key: 'lead', label: 'Team lead' },
        { key: 'hr', label: 'HR' },
      ],
    };
    const typeOf = (id: unknown) => (id === 'type' ? staged : undefined);
    const lines = bookingTooltip(tip({ status: 'requested', approvalStage: 'lead' }), deps({ typeOf })).split('<br>');
    expect(lines[1]).toBe('<em>[ui.waiting_for {"stage":"Team lead","index":1,"count":2}]</em>');
    const english = (code: string, params?: Record<string, unknown>) => createTranslator('en').t(code, params);
    const said = bookingTooltip(tip({ status: 'requested', approvalStage: 'lead' }), deps({ typeOf, t: english }));
    expect(said.split('<br>')[1]).toBe('<em>Waiting for: Team lead (1 of 2)</em>');
    const plain = bookingTooltip(tip({ status: 'requested', approvalStage: 'lead' }), deps()).split('<br>');
    expect(plain[1]).toBe('<em>[ui.pending]</em>'); // a view that knows no types: as before
  });

  it("names another workspace's booking's workspace; a private block says its label and times only", () => {
    const other = bookingTooltip(tip({ kind: 'other', workspaceName: 'Office' }), deps()).split('<br>');
    expect(other[1]).toBe('[ui.other_workspace {"name":"Office"}]');
    const blocked = bookingTooltip(tip({ kind: 'private', name: 'Away', description: undefined }), deps()).split(
      '<br>',
    );
    expect(blocked).toHaveLength(2);
  });

  it('reads a day-based booking as the days it includes', () => {
    const days = tip({ startDate: new Date(2026, 11, 14), endDate: new Date(2026, 11, 16) });
    const lines = bookingTooltip(days, deps({ dayBased: (id) => id === 'type' })).split('<br>');
    expect(lines[1]).toMatch(/^Dec 14\s–\s15, 2026$/);
  });

  it('adds the plugins’ lines last', () => {
    const lines = bookingTooltip(tip(), deps({ pluginLines: () => ['<i>one</i>', 'two'] })).split('<br>');
    expect(lines.slice(-2)).toEqual(['<i>one</i>', 'two']);
  });
});

describe('a tentative booking’s tooltip (M8 part F plan decision 10)', () => {
  it('says it isn’t firm yet', () => {
    const lines = bookingTooltip(tip({ tentative: true }), deps()).split('<br>');
    expect(lines[1]).toBe('<em>[ui.tentative]</em>');
    const firm = bookingTooltip(tip(), deps()).split('<br>');
    expect(firm).not.toContain('<em>[ui.tentative]</em>');
    expect(bookingTooltip(tip({ tentative: true }), deps({ t: (code) => createTranslator('de').t(code) }))).toContain(
      'Vorläufig',
    );
  });
});
