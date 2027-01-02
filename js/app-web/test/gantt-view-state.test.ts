/**
 * What a person chose to see of a plan, before anything is drawn (M12 spec §5.1): the view they have and what they
 * changed in it, kept in their browser; which columns that is, and what the colors mean.
 */
import { describe, expect, it } from 'vitest';
import type { FieldDef, ViewSettings } from '../src/products/gantt/rows';
import {
  asItIs,
  changedBy,
  columnsOf,
  countOn,
  currentOf,
  differs,
  forSaving,
  isStandard,
  isWhole,
  type Kept,
  keep,
  NOTHING,
  offered,
  PALETTE,
  passes,
  pulled,
  readKept,
  withoutRows,
} from '../src/products/gantt/view-state';

const FIELDS: FieldDef[] = [
  { key: 'cost', label: 'Cost', type: 'number' },
  { key: 'risk', label: 'Risk', type: 'select', options: [{ value: 'low', label: 'Low' }] },
];
const PLAIN = asItIs('day');
const view = (more: Partial<ViewSettings> = {}): ViewSettings => ({ ...PLAIN, ...more });
const paint = { text: 'paint', match: 'all', conditions: [] } as ViewSettings['filter'];

describe('the plan as it is', () => {
  it('has every column and every task, in the colors of the statuses', () => {
    expect(isWhole(PLAIN)).toBe(true);
    expect(columnsOf(PLAIN, FIELDS)).toEqual([
      ...['number', 'name', 'start', 'end', 'duration', 'progress', 'status'],
      ...['field:cost', 'field:risk'],
    ]);
    expect([PLAIN.colorBy, PLAIN.zoom, asItIs('time').zoom]).toEqual(['status', 'week', 'hour']);
  });

  it('is no longer whole with a filter, an order or groups, and is again without them', () => {
    for (const more of [{ filter: paint }, { sort: [{ key: 'end', down: true }] }, { groupBy: 'status' }] as const) {
      const now = view({ ...more, sort: 'sort' in more ? [{ key: 'end', down: true }] : [] });
      expect(isWhole(now)).toBe(false);
      expect(isWhole({ ...now, ...withoutRows() })).toBe(true);
    }
    // What isn't filled in yet asks nothing.
    const begun = view({ filter: { text: ' ', match: 'all', conditions: [{ key: 'name', op: 'contains' }] } });
    expect(isWhole(begun)).toBe(true);
    expect(isWhole(view({ colorBy: 'critical', zoom: 'year', critical: true, columns: [{ key: 'name' }] }))).toBe(true);
  });
});

describe('the columns', () => {
  it('are those the view names, after the number and the name, which always stay', () => {
    expect(columnsOf(view({ columns: [{ key: 'field:cost' }, { key: 'name' }, { key: 'slack' }] }), FIELDS)).toEqual([
      'number',
      'name',
      'field:cost',
      'slack',
    ]);
  });

  it('can be ours, those of the plan, and what marks a task', () => {
    expect(offered(FIELDS)).toEqual([
      ...['number', 'name', 'start', 'end', 'duration', 'progress', 'status', 'field:cost', 'field:risk'],
      ...['deadline', 'slack', 'critical', 'late', 'parked', 'milestone'],
    ]);
  });

  it('stay as wide as they were pulled: in the view, or beside the plan as it is', () => {
    expect(pulled(PLAIN, { ...NOTHING }, 'start', 180, FIELDS)).toEqual({ widths: { start: 180 } });
    // A saved view names its columns then: all of them, also the one that a small chart has no room for.
    const chosen: Kept = { ...NOTHING, view: 'v' };
    expect(pulled(PLAIN, chosen, 'start', 180, FIELDS)).toEqual({
      changed: {
        columns: [
          ...[{ key: 'number' }, { key: 'name' }, { key: 'start', width: 180 }, { key: 'end' }, { key: 'duration' }],
          ...[{ key: 'progress' }, { key: 'status' }, { key: 'field:cost' }, { key: 'field:risk' }],
        ],
      },
    });
    const named = view({ columns: [{ key: 'name' }, { key: 'end', width: 90 }] });
    expect(pulled(named, chosen, 'name', 300, FIELDS)).toEqual({
      changed: { columns: [{ key: 'number' }, { key: 'name', width: 300 }, { key: 'end', width: 90 }] },
    });
  });

  it('are written out with their widths when the plan as it is becomes a view', () => {
    const { columns } = forSaving(PLAIN, { start: 180 }, FIELDS);
    expect(columns).toHaveLength(9);
    expect(columns[2]).toEqual({ key: 'start', width: 180 });
    expect(forSaving(PLAIN, {}, FIELDS).columns).toEqual([]);
  });

  it('are those of the plan as it is as long as nobody chose others or another order', () => {
    const every = columnsOf(PLAIN, FIELDS).map((key) => ({ key }));
    expect(isStandard(PLAIN, FIELDS)).toBe(true);
    expect(isStandard(view({ columns: every.map((each) => ({ ...each, width: 90 })) }), FIELDS)).toBe(true);
    expect(isStandard(view({ columns: every.slice(0, -1) }), FIELDS)).toBe(false);
    expect(isStandard(view({ columns: [...every.slice(0, -2), ...every.slice(-2).reverse()] }), FIELDS)).toBe(false);
  });
});

describe('what was changed in a view', () => {
  const saved = view({ filter: paint, sort: [{ key: 'end', down: false }], colorBy: 'none' });

  it('is only what differs from it', () => {
    const changed = changedBy(saved, {}, { colorBy: 'critical' });
    expect(changed).toEqual({ colorBy: 'critical' });
    expect(changedBy(saved, changed, { colorBy: 'none' })).toEqual({});
    expect(changedBy(saved, changed, { sort: [{ down: false, key: 'end' }] })).toEqual({ colorBy: 'critical' });
  });

  it('stands over what the view says now, and the rest comes in from it', () => {
    const changed = changedBy(saved, {}, { colorBy: 'critical' });
    const theirs = { ...saved, colorBy: 'status' as const, groupBy: 'status' as const };
    const now = currentOf(theirs, changed, FIELDS);
    expect([now.colorBy, now.groupBy]).toEqual(['critical', 'status']);
  });

  it('leaves out fields that are gone', () => {
    const now = currentOf(saved, { groupBy: 'field:gone', sort: [{ key: 'field:gone', down: true }] }, FIELDS);
    expect([now.groupBy, now.sort]).toEqual([null, []]);
  });

  it('isn’t said of the zoom, the critical path and what isn’t filled in yet', () => {
    expect(differs(saved, { ...saved, zoom: 'year', critical: true })).toBe(false);
    const begun = { ...saved, filter: { ...paint, conditions: [{ key: 'status' as const, op: 'is' as const }] } };
    expect(differs(saved, begun)).toBe(false);
    expect(differs(saved, { ...saved, colorBy: 'status' })).toBe(true);
    expect(differs(saved, { ...saved, columns: [{ key: 'name', width: 300 }] })).toBe(true);
  });
});

describe('what goes on all the time', () => {
  it('is the zoom, the critical path and a column pulled wider, and no other change', () => {
    const before: Kept = { ...NOTHING, changed: { groupBy: 'status' } };
    const changed = (more: Kept['changed']) => passes(before, { ...before, changed: { ...before.changed, ...more } });
    expect(changed({ zoom: 'year', critical: true })).toBe(true);
    expect(passes(before, { ...before, widths: { name: 300 } })).toBe(true);
    expect(changed({ groupBy: null })).toBe(false);
    expect(changed({ filter: paint })).toBe(false);
    expect(passes(before, { ...before, view: 'v' })).toBe(false);
  });
});

describe('the filter', () => {
  it('counts what it asks: the search, and each condition that is filled in', () => {
    const conditions: ViewSettings['filter']['conditions'] = [
      { key: 'status', op: 'is', value: ['todo'] },
      { key: 'status', op: 'is', value: [] },
      { key: 'deadline', op: 'empty' },
      { key: 'name', op: 'contains', value: ' ' },
      { key: 'progress', op: 'less', value: 0 },
      { key: 'critical', op: 'is', value: false },
    ];
    expect(countOn({ text: ' ', match: 'all', conditions })).toBe(4);
    expect(countOn({ text: 'wall', match: 'all', conditions })).toBe(5);
    const { filter } = forSaving(view({ filter: { text: ' wall ', match: 'any', conditions } }), {}, FIELDS);
    expect(filter).toEqual({
      text: 'wall',
      match: 'any',
      conditions: [conditions[0], conditions[2], conditions[4], conditions[5]],
    });
  });
});

describe('what the browser keeps', () => {
  const storage = () => {
    const held = new Map<string, string>();
    return {
      held,
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    };
  };

  it('is the view and what was changed in it, for each person and plan', () => {
    const at = storage();
    const kept: Kept = { view: 'v1', changed: { groupBy: 'status' }, widths: { name: 300 } };
    keep(at, 'u-alice', 'p1', kept);
    expect(readKept(at, 'u-alice', 'p1')).toEqual(kept);
    expect(readKept(at, 'u-bob', 'p1')).toEqual(NOTHING);
    expect(readKept(at, 'u-alice', 'p2')).toEqual(NOTHING);
    keep(at, 'u-alice', 'p1', NOTHING);
    expect(at.held.size).toBe(0);
  });

  it.each([
    ['no JSON', '{"view'],
    ['a list', '[1]'],
    ['nothing', 'null'],
    ['a text', '"v1"'],
    ['parts that are none', '{"view":7,"changed":"all","widths":[3]}'],
  ])('is nothing where it is broken: %s', (_, text) => {
    const at = storage();
    at.held.set('os.gantt-view.u.p', text);
    expect(readKept(at, 'u', 'p')).toEqual(NOTHING);
  });

  it('takes only what it knows from an entry of another version', () => {
    const at = storage();
    const changed = { colorBy: 'critical', shape: 'round', columns: [{ key: 'name', width: 'wide' }, 7], filter: null };
    at.held.set('os.gantt-view.u.p', JSON.stringify({ view: 'v', changed, widths: { start: 90, end: '9', name: 0 } }));
    const kept = readKept(at, 'u', 'p');
    expect(kept.widths).toEqual({ start: 90 });
    const now = currentOf(PLAIN, kept.changed, FIELDS);
    expect([now.colorBy, now.columns, now.filter.conditions]).toEqual(['critical', [{ key: 'name' }], []]);
  });

  it('is nothing where the browser lets nobody keep anything', () => {
    const throws = () => {
      throw new Error('denied');
    };
    const at = { getItem: throws, setItem: throws, removeItem: throws };
    expect(readKept(at, 'u', 'p')).toEqual(NOTHING);
    expect(() => keep(at, 'u', 'p', { ...NOTHING, view: 'v' })).not.toThrow();
    expect(readKept(null, 'u', 'p')).toEqual(NOTHING);
  });
});

describe('the colors of choices', () => {
  const light = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
      const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [light(a), light(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };

  it.each(PALETTE)('%s stands out on a light page and on a dark one', (color) => {
    for (const page of ['#FFFFFF', '#17191E']) expect(contrast(color, page)).toBeGreaterThan(3);
  });

  it('are all different', () => {
    expect(new Set(PALETTE).size).toBe(PALETTE.length);
  });
});
