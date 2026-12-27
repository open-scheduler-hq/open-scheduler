/** A field's value as text (M5 spec §12's list cells: shared by the tooltip and the page). */
import { describe, expect, it } from 'vitest';
import type { FieldDef } from '../src/api/types';
import { fieldValueText } from '../src/views/list';

const def = (type: string, extra: Partial<FieldDef> = {}): FieldDef => ({ key: 'k', label: 'K', type, ...extra });

describe('fieldValueText', () => {
  it('writes each core type as the locale does', () => {
    const select = def('select', { options: [{ value: 'lab', label: 'Laboratory' }] });
    expect(fieldValueText(def('text'), 'Room 4', 'en')).toBe('Room 4');
    expect(fieldValueText(def('number'), 1234.5, 'de')).toBe('1.234,5');
    expect(fieldValueText(def('boolean'), true, 'en')).toBe('✓');
    expect(fieldValueText(def('date'), '2026-12-09', 'de')).toBe('09.12.2026');
    expect(fieldValueText(select, 'lab', 'en')).toBe('Laboratory');
    expect(fieldValueText(select, ['lab', 'other'], 'en')).toBe('Laboratory, other');
  });

  it('names users and groups it knows, and leaves the others out (part E)', () => {
    const names = new Map([['user:u-1', 'Alice']]);
    const value = [
      { kind: 'user', id: 'u-1' },
      { kind: 'group', id: 'g-9' },
    ];
    expect(fieldValueText(def('principals'), value, 'en', names)).toBe('Alice');
  });

  it('names what a field keeps by its id, and never writes the id', () => {
    const [known, unknown] = ['0193a0a0-0000-7000-8000-000000000001', '0193a0a0-0000-7000-8000-000000000002'];
    const names = new Map([
      [`resource:${known}`, 'Bob'],
      [`products.location:${known}`, 'Munich'],
    ]);
    expect(fieldValueText(def('resource'), known, 'en', names)).toBe('Bob');
    expect(fieldValueText(def('resource'), unknown, 'en', names)).toBe('');
    expect(fieldValueText(def('products.location'), known, 'en', names)).toBe('Munich');
    expect(fieldValueText(def('products.location'), unknown, 'en', names)).toBe('');
    // A plugin's own type may keep a text, and a text field whatever somebody typed.
    expect(fieldValueText(def('acme.badge'), 'Gold', 'en')).toBe('Gold');
    expect(fieldValueText(def('text'), unknown, 'en')).toBe(unknown);
  });

  it('gives no text for a picture, which is drawn instead (part E)', () => {
    expect(fieldValueText(def('image'), '0193a0a0-0000-7000-8000-000000000001', 'en')).toBe('');
  });
});
