/**
 * The form's picker offers the resources of the types a booking type books (M10 spec §3.6): others are left out but
 * for those the booking already holds; a left-out resource with children stays as a heading; empty groups go.
 */
import type { Timeline } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { pickerItems } from '../src/form/resources';

const T = '2026-12-01T00:00:00Z';

function resource(id: string, name: string, type: string) {
  return {
    id,
    resource_type_id: type,
    name,
    capacity: 1,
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

/** Rooms → [Hall (a room) → [Projector (a device)]]; Devices → [Laptop]; Team → [Ana (a person)]. */
const read = {
  nodes: [
    node('g-rooms', null, 0, null, 'Rooms'),
    node('n-hall', 'g-rooms', 0, 'hall', null),
    node('n-projector', 'n-hall', 0, 'projector', null),
    node('g-devices', null, 1, null, 'Devices'),
    node('n-laptop', 'g-devices', 0, 'laptop', null),
    node('g-team', null, 2, null, 'Team'),
    node('n-ana', 'g-team', 0, 'ana', null),
  ],
  resources: [
    resource('hall', 'Hall', 'room'),
    resource('projector', 'Projector', 'device'),
    resource('laptop', 'Laptop', 'device'),
    resource('ana', 'Ana', 'person'),
  ],
} as unknown as Pick<Timeline, 'nodes' | 'resources'>;

const shape = (items: ReturnType<typeof pickerItems>) => items.map((item) => [item.kind, item.name, item.depth]);

describe('pickerItems by resource type', () => {
  it('without types, lists everything as before', () => {
    expect(pickerItems(read, [])).toEqual(pickerItems(read));
    expect(pickerItems(read).length).toBe(7);
  });

  it('leaves out other types, keeping a left-out resource with children as a heading and dropping empty groups', () => {
    expect(shape(pickerItems(read, ['device']))).toEqual([
      ['group', 'Rooms', 0],
      ['group', 'Hall', 1],
      ['resource', 'Projector', 2],
      ['group', 'Devices', 0],
      ['resource', 'Laptop', 1],
    ]);
  });

  it('keeps the resources the booking holds', () => {
    expect(shape(pickerItems(read, ['device'], ['ana']))).toEqual([
      ['group', 'Rooms', 0],
      ['group', 'Hall', 1],
      ['resource', 'Projector', 2],
      ['group', 'Devices', 0],
      ['resource', 'Laptop', 1],
      ['group', 'Team', 0],
      ['resource', 'Ana', 1],
    ]);
  });

  it('a heading made of a resource can’t be picked: its id is its node’s', () => {
    const hall = pickerItems(read, ['device']).find((item) => item.name === 'Hall');
    expect(hall?.id).toBe('n-hall');
  });
});
