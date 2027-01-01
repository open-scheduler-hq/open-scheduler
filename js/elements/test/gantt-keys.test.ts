/** Everything a hand does on the chart can be done with the keyboard (M12 spec §5.1). */
import { describe, expect, it } from 'vitest';
import { keyAction } from '../src/gantt/keys';

const press = (key: string, held: Partial<Record<'alt' | 'shift' | 'ctrl' | 'meta', boolean>> = {}) => ({
  key,
  altKey: false,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  ...Object.fromEntries(Object.entries(held).map(([name, on]) => [`${name}Key`, on])),
});

describe('a key', () => {
  it('folds a group: Space, on a cell or a bar', () => {
    expect(keyAction(press(' '), 'cell')).toEqual({ do: 'fold' });
    expect(keyAction(press(' '), 'bar')).toEqual({ do: 'fold' });
    expect(keyAction(press(' ', { shift: true }), 'cell')).toBe(undefined);
  });

  it('with Alt and Shift moves the row', () => {
    const held = { alt: true, shift: true };
    expect(keyAction(press('ArrowRight', held), 'cell')).toEqual({ do: 'move', how: 'in' });
    expect(keyAction(press('ArrowLeft', held), 'bar')).toEqual({ do: 'move', how: 'out' });
    expect(keyAction(press('ArrowUp', held), 'cell')).toEqual({ do: 'move', how: 'up' });
    expect(keyAction(press('ArrowDown', held), 'cell')).toEqual({ do: 'move', how: 'down' });
  });

  it('with Alt moves the task by one unit', () => {
    expect(keyAction(press('ArrowRight', { alt: true }), 'bar')).toEqual({ do: 'shift', by: 1 });
    expect(keyAction(press('ArrowLeft', { alt: true }), 'cell')).toEqual({ do: 'shift', by: -1 });
    expect(keyAction(press('ArrowUp', { alt: true }), 'cell')).toBe(undefined);
  });

  it('Enter opens from a bar, and edits or opens from a cell', () => {
    expect(keyAction(press('Enter'), 'bar')).toEqual({ do: 'open' });
    expect(keyAction(press('Enter'), 'cell')).toEqual({ do: 'edit' });
    expect(keyAction(press('F2'), 'cell')).toEqual({ do: 'edit' });
  });

  it('a letter or digit on a cell begins to write into it', () => {
    expect(keyAction(press('a'), 'cell')).toEqual({ do: 'type' });
    expect(keyAction(press('Ä', { shift: true }), 'cell')).toEqual({ do: 'type' });
    expect(keyAction(press('7'), 'cell')).toEqual({ do: 'type' });
    expect(keyAction(press('a'), 'bar')).toBe(undefined);
    expect(keyAction(press('c', { meta: true }), 'cell')).toBe(undefined);
    expect(keyAction(press('F5'), 'cell')).toBe(undefined);
  });

  it('Delete deletes, as does a Mac’s only such key', () => {
    expect(keyAction(press('Delete'), 'bar')).toEqual({ do: 'delete' });
    expect(keyAction(press('Backspace'), 'cell')).toEqual({ do: 'delete' });
  });

  it('with anything else held is the browser’s or Bryntum’s', () => {
    expect(keyAction(press('ArrowRight', { alt: true, ctrl: true }), 'bar')).toBe(undefined);
    expect(keyAction(press('Delete', { meta: true }), 'bar')).toBe(undefined);
    expect(keyAction(press('Enter', { shift: true }), 'cell')).toBe(undefined);
    expect(keyAction(press('ArrowDown'), 'cell')).toBe(undefined);
  });
});
