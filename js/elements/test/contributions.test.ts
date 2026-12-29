import {
  type ActionContribution,
  type BookingContext,
  createRegistry,
  type Registry,
  type ResourceContext,
  type TooltipLine,
} from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barLine, barName, resourceNote, runAction, tooltipLines, visibleActions } from '../src/contributions';

const ACTIVE = new Set(['demo']);
const MARKUP = '<img src=x onerror=alert(1)>';
const ctx = { booking: { id: 'b1', fields: { ticket: 'APO-7' } } } as unknown as BookingContext;

function encode(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fail(): never {
  throw new Error('broken');
}

let registry: Registry;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  registry = createRegistry();
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('barLine', () => {
  it('is the first text a contribution renders, encoded, on a line of its own', () => {
    registry.add('barText', { id: 'none', plugin: 't', render: () => null });
    registry.add('barText', { id: 'blank', plugin: 't', render: () => '  ' });
    registry.add('barText', { id: 'ticket', plugin: 't', render: (c) => String(c.booking.fields.ticket) });
    registry.add('barText', { id: 'later', plugin: 't', render: () => 'Later' });
    expect(barLine(registry, ACTIVE, ctx, encode)).toBe('<div class="os-bar-extra">APO-7</div>');
  });

  it('shows markup as text', () => {
    registry.add('barText', { id: 'markup', plugin: 't', render: () => MARKUP });
    expect(barLine(registry, ACTIVE, ctx, encode)).toBe(`<div class="os-bar-extra">${encode(MARKUP)}</div>`);
  });

  it('skips a contribution that throws or renders something other than text, and logs each once', () => {
    registry.add('barText', { id: 'throws', plugin: 't', render: fail });
    registry.add('barText', { id: 'number', plugin: 't', render: () => 42 as unknown as string });
    registry.add('barText', { id: 'ok', plugin: 't', render: () => 'OK' });
    expect(barLine(registry, ACTIVE, ctx, encode)).toBe('<div class="os-bar-extra">OK</div>');
    barLine(registry, ACTIVE, ctx, encode);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('is empty without a contribution, or when the server lacks the plugin one requires', () => {
    expect(barLine(registry, ACTIVE, ctx, encode)).toBe('');
    registry.add('barText', { id: 'demo', plugin: 't', requires: 'demo', render: () => 'Demo' });
    expect(barLine(registry, new Set(), ctx, encode)).toBe('');
  });
});

describe('barName', () => {
  it('is the first text a contribution renders, as plain text: the bar encodes it with the rest', () => {
    registry.add('barName', { id: 'none', plugin: 't', render: () => null });
    registry.add('barName', { id: 'blank', plugin: 't', render: () => '  ' });
    registry.add('barName', { id: 'ticket', plugin: 't', render: (c) => String(c.booking.fields.ticket) });
    registry.add('barName', { id: 'later', plugin: 't', render: () => 'Later' });
    expect(barName(registry, ACTIVE, ctx)).toBe('APO-7');
    registry.add('barName', { id: 'none', plugin: 't', render: () => MARKUP });
    expect(barName(registry, ACTIVE, ctx)).toBe(MARKUP);
  });

  it('skips a contribution that throws or renders something other than text, and logs each once', () => {
    registry.add('barName', { id: 'throws', plugin: 't', render: fail });
    registry.add('barName', { id: 'number', plugin: 't', render: () => 42 as unknown as string });
    registry.add('barName', { id: 'ok', plugin: 't', render: () => 'OK' });
    expect(barName(registry, ACTIVE, ctx)).toBe('OK');
    barName(registry, ACTIVE, ctx);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('is empty without a contribution, or when the server lacks the plugin one requires: the type names it', () => {
    expect(barName(registry, ACTIVE, ctx)).toBe('');
    registry.add('barName', { id: 'demo', plugin: 't', requires: 'demo', render: () => 'Demo' });
    expect(barName(registry, new Set(), ctx)).toBe('');
  });
});

describe('resourceNote', () => {
  const row = { resource: { id: 'r1', name: 'Old camera', active_until: '2026-12-28' } } as unknown as ResourceContext;

  it('is the first text a contribution renders, as plain text; empty without one', () => {
    expect(resourceNote(registry, ACTIVE, row)).toBe('');
    registry.add('resourceNote', { id: 'throws', plugin: 't', render: fail });
    registry.add('resourceNote', { id: 'none', plugin: 't', render: () => null });
    registry.add('resourceNote', { id: 'until', plugin: 't', render: (c) => `Until ${c.resource.active_until}` });
    registry.add('resourceNote', { id: 'later', plugin: 't', render: () => 'Later' });
    expect(resourceNote(registry, ACTIVE, row)).toBe('Until 2026-12-28');
    resourceNote(registry, ACTIVE, row);
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('tooltipLines', () => {
  it('are every contribution’s pairs as lines, encoded', () => {
    const lines: TooltipLine[] = [
      ['Ticket', 'APO-7'],
      ['Note', MARKUP],
    ];
    registry.add('tooltipLines', { id: 'a', plugin: 't', render: () => lines });
    registry.add('tooltipLines', { id: 'b', plugin: 't', render: () => [] });
    registry.add('tooltipLines', { id: 'c', plugin: 't', render: () => [['', 'Just a value']] });
    expect(tooltipLines(registry, ACTIVE, ctx, encode)).toEqual([
      '<span class="os-tip-label">Ticket</span> APO-7',
      `<span class="os-tip-label">Note</span> ${encode(MARKUP)}`,
      'Just a value',
    ]);
  });

  it('skip a contribution whose lines aren’t pairs of text, or that throws, and log each once', () => {
    registry.add('tooltipLines', { id: 'short', plugin: 't', render: () => [['a']] as never });
    registry.add('tooltipLines', { id: 'text', plugin: 't', render: () => 'a' as never });
    registry.add('tooltipLines', { id: 'number', plugin: 't', render: () => [['a', 1]] as never });
    registry.add('tooltipLines', { id: 'throws', plugin: 't', render: fail });
    registry.add('tooltipLines', { id: 'ok', plugin: 't', render: () => [['Ticket', 'APO-7']] });
    expect(tooltipLines(registry, ACTIVE, ctx, encode)).toEqual(['<span class="os-tip-label">Ticket</span> APO-7']);
    tooltipLines(registry, ACTIVE, ctx, encode);
    expect(error).toHaveBeenCalledTimes(4);
  });

  it('leave out a contribution that requires a plugin the server lacks', () => {
    registry.add('tooltipLines', { id: 'demo', plugin: 't', requires: 'demo', render: () => [['a', 'b']] });
    expect(tooltipLines(registry, new Set(['other']), ctx, encode)).toEqual([]);
  });
});

describe('actions', () => {
  function action(
    id: string,
    extra: Partial<ActionContribution<BookingContext>> = {},
  ): ActionContribution<BookingContext> {
    return { id, plugin: 't', label: `t.${id}`, run: () => undefined, ...extra };
  }

  it('are those whose `visible` says so, or that have none; a `visible` that throws hides its action', () => {
    registry.add('bookingActions', action('always'));
    registry.add('bookingActions', action('ticket', { visible: (c) => c.booking.fields.ticket !== undefined }));
    registry.add('bookingActions', action('never', { visible: () => false }));
    registry.add('bookingActions', action('throws', { visible: fail }));
    const shown = visibleActions(registry, registry.list('bookingActions', ACTIVE), ctx);
    expect(shown.map((a) => a.id)).toEqual(['always', 'ticket']);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('run with the context; a throw or a rejection is logged once per action, and reported every time', async () => {
    const ran: unknown[] = [];
    const onError = vi.fn();
    await runAction(registry, action('ok', { run: (c) => void ran.push(c) }), ctx, onError);
    expect(ran).toEqual([ctx]);
    expect(onError).not.toHaveBeenCalled();
    const rejects = action('rejects', { run: async () => fail() });
    await runAction(registry, action('throws', { run: fail }), ctx, onError);
    await runAction(registry, rejects, ctx, onError);
    await runAction(registry, rejects, ctx, onError);
    expect(onError).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(2);
  });
});
