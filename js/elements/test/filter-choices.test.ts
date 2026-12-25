import type { Timeline } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { filterChoices } from '../src/filter-choices';

const select = (key: string, ...values: string[]) => ({
  key,
  label: key,
  type: 'select',
  private: false,
  options: values.map((value) => ({ value, label: value })),
});
const read = {
  users: [
    { id: 'u1', display_name: 'Alice' },
    { id: 'u2', display_name: 'Bob' },
  ],
  nodes: [
    { id: 'n0', parent_id: null, resource_id: null, name: 'Berlin' },
    { id: 'n1', parent_id: 'n0', resource_id: 'room' },
    { id: 'n2', parent_id: 'n0', resource_id: 'hall' },
    { id: 'n3', parent_id: 'n0', resource_id: 'camera' },
    { id: 'n4', parent_id: 'n0', resource_id: 'empty' },
  ],
  resources: [
    {
      id: 'room',
      resource_type_id: 'rooms',
      name: 'Room 1',
      fields: { floor: 'first', keepers: [{ kind: 'user', id: 'u1' }] },
    },
    {
      id: 'hall',
      resource_type_id: 'rooms',
      name: 'Hall',
      fields: { floor: 'ground', keepers: [{ kind: 'user', id: 'u2' }] },
    },
    { id: 'camera', resource_type_id: 'things', name: 'Camera', fields: { lens: 'zoom' } },
    { id: 'empty', resource_type_id: 'things', name: 'Tripod', fields: {} },
  ],
  resource_types: [
    {
      id: 'rooms',
      field_defs: [
        select('floor', 'ground', 'first', 'second'),
        { key: 'keepers', label: 'keepers', type: 'principals', private: false },
      ],
    },
    { id: 'things', field_defs: [select('lens', 'zoom', 'fixed')] },
  ],
  booking_types: [{ id: 't1', name: 'Booking', color: '#123456' }],
} as unknown as Timeline;

/** Each field's key with the values it offers. */
const offered = (...args: Parameters<typeof filterChoices>) =>
  Object.fromEntries(filterChoices(...args).fields.map((field) => [field.key, field.options.map((o) => o.value)]));

describe('filterChoices', () => {
  it('offers every field and value of the tree’s types where the page limits nothing', () => {
    expect(offered(read)).toEqual({
      floor: ['ground', 'first', 'second'],
      keepers: ['user:u1', 'user:u2'],
      lens: ['zoom', 'fixed'],
    });
  });

  it('offers only what the page’s rows have', () => {
    expect(offered(read, ['room'])).toEqual({ floor: ['first'], keepers: ['user:u1'] });
    expect(offered(read, ['camera'])).toEqual({ lens: ['zoom'] });
    expect(offered(read, ['empty'])).toEqual({});
    expect(filterChoices(read, ['room']).types.map((type) => type.id)).toEqual(['t1']);
  });

  it('keeps a value the filter names, though none of the rows has it', () => {
    expect(offered(read, ['room'], { fields: { floor: ['ground'] } }).floor).toEqual(['ground', 'first']);
  });

  it('offers nothing before the first read', () => {
    expect(filterChoices(undefined, ['room'])).toEqual({ fields: [], types: [] });
  });
});
