/**
 * The chart's own keys (M12 spec §5.1). Arrows, Tab and Escape are Bryntum's: they go from cell to cell and bar to bar,
 * finish an edit and leave.
 */
import type { Direction } from './edits';

export type KeyAction =
  | { do: 'move'; how: Direction }
  | { do: 'shift'; by: 1 | -1 }
  | { do: 'open' }
  | { do: 'edit' }
  | { do: 'type' }
  | { do: 'delete' }
  | { do: 'fold' };

type Pressed = Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;

const MOVES: Readonly<Record<string, Direction>> = {
  ArrowRight: 'in',
  ArrowLeft: 'out',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/** What `event` does on a cell of the table, or on a bar; undefined: nothing of ours. */
export function keyAction(event: Pressed, on: 'cell' | 'bar'): KeyAction | undefined {
  const { key, altKey, shiftKey } = event;
  if (event.ctrlKey || event.metaKey) return undefined;
  if (altKey) {
    const how = MOVES[key];
    if (shiftKey) return how && { do: 'move', how };
    if (how === 'in') return { do: 'shift', by: 1 };
    return how === 'out' ? { do: 'shift', by: -1 } : undefined;
  }
  // As in a spreadsheet, a letter or digit on a cell begins to write into it.
  if (on === 'cell' && [...key].length === 1 && key !== ' ') return { do: 'type' };
  if (shiftKey) return undefined;
  if (key === 'Enter') return on === 'bar' ? { do: 'open' } : { do: 'edit' };
  if (key === ' ') return { do: 'fold' };
  if (key === 'F2') return on === 'cell' ? { do: 'edit' } : undefined;
  return key === 'Delete' || key === 'Backspace' ? { do: 'delete' } : undefined;
}
