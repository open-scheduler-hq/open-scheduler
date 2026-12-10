/** The form's resource picker (M5 spec §4.3 item 2): the tree as a list, search by name, and the amount rows. */
import type { BookingType, Timeline } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { amountShown, matching, pickerItems } from '../src/form/resources';

const T = '2026-12-01T00:00:00Z';

function resource(id: string, name: string, capacity = 100) {
  return {
    id,
    resource_type_id: 'device',
    name,
    capacity,
    fields: {},
    calendar_id: null,
    user_id: null,
    description: null,
    metadata: {},
    external_id: null,
    created_at: T,
    updated_at: T,
  };
}

function node(id: string, parent: string | null, position: number, resourceId: string | null, label: string | null) {
  return { id, workspace_id: 'ws', parent_id: parent, resource_id: resourceId, label, position };
}

/** Imaging → [Microscope 2, Microscope 1]; Ana → [Ben]; a node whose resource left the read. */
const read = {
  nodes: [
    node('n-r1', 'g', 1, 'r1', null),
    node('g', null, 0, null, 'Imaging'),
    node('n-r3', null, 1, 'r3', null),
    node('n-r2', 'g', 0, 'r2', null),
    node('n-r4', 'n-r3', 0, 'r4', null),
    node('n-gone', null, 2, 'gone', null),
  ],
  resources: [
    resource('r1', 'Microscope 1'),
    resource('r2', 'Microscope 2'),
    resource('r3', 'Ana'),
    resource('r4', 'Bén', 1),
  ],
} as unknown as Pick<Timeline, 'nodes' | 'resources'>;

describe('pickerItems', () => {
  it('lists the tree in order, groups as headings, with each item’s depth', () => {
    expect(pickerItems(read).map((item) => [item.kind, item.id, item.name, item.depth])).toEqual([
      ['group', 'g', 'Imaging', 0],
      ['resource', 'r2', 'Microscope 2', 1],
      ['resource', 'r1', 'Microscope 1', 1],
      ['resource', 'r3', 'Ana', 0],
      ['resource', 'r4', 'Bén', 1],
    ]);
  });
});

describe('pickerItems with pictures (M8 part E plan decision 19)', () => {
  it('carries the file id of each resource’s first picture, from its type', () => {
    const photo = '0193a0a0-0000-7000-8000-0000000000f1';
    const withTypes = {
      ...read,
      resources: read.resources.map((one) => (one.id === 'r1' ? { ...one, fields: { photo } } : one)),
      resource_types: [{ id: 'device', field_defs: [{ key: 'photo', label: 'Photo', type: 'image' }] }],
    } as unknown as Pick<Timeline, 'nodes' | 'resources' | 'resource_types'>;
    const images = Object.fromEntries(pickerItems(withTypes).map((item) => [item.id, item.image]));
    expect(images).toEqual({ g: undefined, r2: undefined, r1: photo, r3: undefined, r4: undefined });
  });
});

describe('matching', () => {
  const items = pickerItems(read);

  it('finds resources by any part of their name, ignoring case and accents, with the items above them', () => {
    expect(matching(items, 'scope 1').map((item) => item.id)).toEqual(['g', 'r1']);
    expect(matching(items, 'BEN').map((item) => item.id)).toEqual(['r3', 'r4']); // Ana, above Bén, stays bookable
  });

  it('finds a group by its name with everything in it', () => {
    expect(matching(items, 'imag').map((item) => item.id)).toEqual(['g', 'r2', 'r1']);
  });

  it('keeps every item for no text', () => {
    expect(matching(items, '  ')).toEqual(items);
  });
});

describe('amountShown', () => {
  const type = (default_amount: number | null) => ({ default_amount }) as BookingType;

  it('hides the amount where there’s nothing to choose: capacity 1 and no default other than 1', () => {
    expect(amountShown({ capacity: 1 }, type(null))).toBe(false);
    expect(amountShown({ capacity: 1 }, type(1))).toBe(false);
    expect(amountShown({ capacity: 1 }, type(0.5))).toBe(true);
    expect(amountShown({ capacity: 100 }, type(null))).toBe(true);
    expect(amountShown({ capacity: 1 }, undefined)).toBe(false);
  });
});
