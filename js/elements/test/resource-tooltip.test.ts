// @vitest-environment happy-dom
/** A resource's tooltip on the timeline (M8 spec §6.1). */
import type { Resource, ResourceType } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { principalNames, resourcePicture, resourceTooltipHtml } from '../src/views/resource-tooltip';

const PHOTO = '0193a0a0-0000-7000-8000-0000000000f1';
const TYPE = {
  id: 'rt-1',
  name: 'Instrument',
  field_defs: [
    { key: 'photo', label: 'Photo', type: 'image' },
    { key: 'room', label: 'Room', type: 'text' },
    { key: 'since', label: 'In service since', type: 'date' },
    { key: 'trained', label: 'Trained users', type: 'principals' },
    { key: 'notes', label: 'Notes', type: 'text' },
  ],
} as unknown as ResourceType;

function scope(fields: Record<string, unknown>, name = 'Microscope 1'): Resource {
  return { id: 'r-1', name, resource_type_id: 'rt-1', fields } as unknown as Resource;
}

const encode = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function drawn(html: string) {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

describe('the resource tooltip', () => {
  it('finds the first picture of a resource, or none', () => {
    expect(resourcePicture(scope({ photo: PHOTO }), [TYPE])).toBe(PHOTO);
    expect(resourcePicture(scope({ room: '4' }), [TYPE])).toBeUndefined();
    expect(resourcePicture(scope({ photo: 7 }), [TYPE])).toBeUndefined();
  });

  it('shows the name, the picture and the fields with values, in the type’s order', () => {
    const host = drawn(
      resourceTooltipHtml(
        scope({ photo: PHOTO, room: 'B 2.14', since: '2024-03-01', trained: [{ kind: 'user', id: 'u-1' }] }),
        [TYPE],
        { locale: 'en', encode, names: new Map([['user:u-1', 'Alice']]) },
        'blob:https://example.test/abc',
      ),
    );
    expect(host.querySelector('.os-resource-tip-name')?.textContent).toBe('Microscope 1');
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:https://example.test/abc');
    expect([...host.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'Room',
      'In service since',
      'Trained users',
    ]);
    expect([...host.querySelectorAll('dd')].map((value) => value.textContent)).toEqual([
      'B 2.14',
      'Mar 1, 2024',
      'Alice',
    ]);
  });

  it('names a principals field’s users and groups from the timeline read, and labels a field by its key without a label', () => {
    const names = principalNames({
      users: [{ id: 'u-1', display_name: 'Alice' }],
      groups: [{ id: 'g-1', name: 'Imaging' }],
    });
    const unlabelled = {
      ...TYPE,
      field_defs: [...TYPE.field_defs, { key: 'bay', label: '', type: 'text' }],
    } as unknown as ResourceType;
    const trained = [
      { kind: 'user', id: 'u-1' },
      { kind: 'group', id: 'g-1' },
    ];
    const host = drawn(
      resourceTooltipHtml(scope({ trained, bay: '3' }), [unlabelled], { locale: 'en', encode, names }),
    );
    expect([...host.querySelectorAll('dt')].map((term) => term.textContent)).toEqual(['Trained users', 'bay']);
    expect(host.querySelector('dd')?.textContent).toBe('Alice, Imaging');
  });

  it('names a resource a field refers to when the timeline has it, and leaves the field out else', () => {
    const type = {
      ...TYPE,
      field_defs: [
        { key: 'manager', label: 'Manager', type: 'resource' },
        { key: 'deputy', label: 'Deputy', type: 'resource' },
      ],
    } as unknown as ResourceType;
    const names = principalNames({ resources: [{ id: PHOTO, name: 'Bob' }] });
    const fields = { manager: PHOTO, deputy: '0193a0a0-0000-7000-8000-0000000000f2' };
    const host = drawn(resourceTooltipHtml(scope(fields), [type], { locale: 'en', encode, names }));
    expect([...host.querySelectorAll('dt, dd')].map((part) => part.textContent)).toEqual(['Manager', 'Bob']);
  });

  it('draws no picture until its URL is there, and only a blob: one', () => {
    expect(
      drawn(resourceTooltipHtml(scope({ photo: PHOTO }), [TYPE], { locale: 'en', encode })).querySelector('img'),
    ).toBeNull();
    const bad = resourceTooltipHtml(scope({ photo: PHOTO }), [TYPE], { locale: 'en', encode }, 'javascript:alert(1)');
    expect(drawn(bad).querySelector('img')).toBeNull();
  });

  it('says in full what a plugin says under the name, which a narrow column or a large text cuts there', () => {
    const tip = (note: string) =>
      drawn(resourceTooltipHtml(scope({ room: 'B 2.14' }), [TYPE], { locale: 'en', encode, note }));
    const said = tip('No longer <offered>');
    expect(said.querySelector('.os-resource-tip-name + .os-resource-tip-note')?.textContent).toBe(
      'No longer <offered>',
    );
    expect(tip('').querySelector('.os-resource-tip-note')).toBeNull();
  });

  it('encodes what the resource says', () => {
    const host = drawn(
      resourceTooltipHtml(scope({ room: '<img src=x onerror=alert(1)>' }, '<b>Scope</b>'), [TYPE], {
        locale: 'en',
        encode,
      }),
    );
    expect(host.querySelector('b')).toBeNull();
    expect(host.querySelectorAll('img')).toHaveLength(0);
    expect(host.querySelector('.os-resource-tip-name')?.textContent).toBe('<b>Scope</b>');
  });
});
