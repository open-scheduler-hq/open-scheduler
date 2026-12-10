// @vitest-environment happy-dom
/** A resource's tooltip on the timeline (M8 spec §6.1; part E plan decision 18). */
import type { Resource, ResourceType } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { resourcePicture, resourceTooltipHtml } from '../src/views/resource-tooltip';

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

  it('draws no picture until its URL is there, and only a blob: one', () => {
    expect(
      drawn(resourceTooltipHtml(scope({ photo: PHOTO }), [TYPE], { locale: 'en', encode })).querySelector('img'),
    ).toBeNull();
    const bad = resourceTooltipHtml(scope({ photo: PHOTO }), [TYPE], { locale: 'en', encode }, 'javascript:alert(1)');
    expect(drawn(bad).querySelector('img')).toBeNull();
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
