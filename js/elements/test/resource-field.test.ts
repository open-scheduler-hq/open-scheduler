// @vitest-environment happy-dom
/**
 * A `resource` field's editor (M10 spec §3.4): a choice of the resources of the field's types, with an empty choice;
 * without the form's resources, the stored id, read-only.
 */
import { createRegistry, createTranslator, type FieldDef, NO_SERVER_PLUGINS } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { buildField, CORE_TYPES, type FieldOptions } from '../src/form/fields';

const translator = createTranslator('en');

function options(extra: Partial<FieldOptions> = {}): FieldOptions {
  return {
    registry: createRegistry(),
    serverPlugins: NO_SERVER_PLUGINS,
    initial: undefined,
    context: { locale: 'en', translator, t: (code, params) => translator.t(code, params), readOnly: false },
    document,
    ...extra,
  };
}

const LEAD: FieldDef = { key: 'lead', label: 'Lead', type: 'resource', resource_type_ids: ['member'] };
const RESOURCES = [
  { id: 'r-ann', name: 'Ann', resource_type_id: 'member' },
  { id: 'r-lea', name: 'Lea', resource_type_id: 'member' },
  { id: 'r-court', name: 'Court', resource_type_id: 'court' },
];

describe('the resource editor', () => {
  it('is a core type', () => {
    expect(CORE_TYPES).toContain('resource');
  });

  it('lists the resources of its types and an empty choice, and its value round-trips', () => {
    const slot = buildField(LEAD, options({ initial: 'r-lea', resources: RESOURCES }));
    expect(slot.source).toBe('core');
    const select = slot.editor.element as HTMLSelectElement;
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ['', ''],
      ['r-ann', 'Ann'],
      ['r-lea', 'Lea'],
    ]);
    expect(slot.editor.value).toBe('r-lea');
    select.value = 'r-ann';
    select.dispatchEvent(new Event('change'));
    expect(slot.read()).toBe('r-ann');
    select.value = '';
    select.dispatchEvent(new Event('change'));
    expect(slot.read()).toBeNull();
  });

  it('lists every resource for a field of any type', () => {
    const any: FieldDef = { key: 'lead', label: 'Lead', type: 'resource' };
    const select = buildField(any, options({ resources: RESOURCES })).editor.element as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(['', 'r-ann', 'r-lea', 'r-court']);
  });

  it('keeps a stored resource the list doesn’t hold', () => {
    const slot = buildField(LEAD, options({ initial: 'r-court', resources: RESOURCES }));
    expect(slot.read()).toBe('r-court');
  });

  it('shows the stored id read-only without the form’s resources', () => {
    const slot = buildField(LEAD, options({ initial: 'r-ann' }));
    expect(slot.read()).toBe('r-ann');
    expect((slot.editor.element as HTMLInputElement).disabled).toBe(true);
  });
});
