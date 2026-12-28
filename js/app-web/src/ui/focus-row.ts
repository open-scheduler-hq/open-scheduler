/**
 * Where the focus goes after a dialog has saved: to the row of what it saved, edited or new, once the list shows it.
 *
 *     const focusRow = useFocusRow(list.data, statusLine);   // in the part that draws the dialog
 *     …
 *     list.reload();
 *     focusRow(made.id);                                      // in `onSubmit`, before the dialog closes
 *
 * `data` is what the list is drawn from: another object once it was read again. Its rows are marked `data-row`, as
 * those of `AdminList` are; a tree or cards mark theirs the same way. The list must stay drawn while it is read again
 * (`<Loaded … kept={list.data !== undefined}>`), or it jumps to its top. When the row isn't there then (it was
 * deleted, or the list's search leaves it out) or stands in a folded part, `statusLine` gets the focus: it says what
 * was done.
 */
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { firstControl } from './focus';

/** Gives `target` the focus, in view, where the browser lets it have it: nothing in a folded part does. */
function takesFocus(target: HTMLElement | null | undefined): boolean {
  target?.focus({ preventScroll: true });
  if (!target || document.activeElement !== target) return false;
  target.scrollIntoView({ block: 'nearest' });
  return true;
}

export function useFocusRow(data: unknown, statusLine?: RefObject<HTMLElement | null>): (key: string) => void {
  const shown = useRef(data);
  shown.current = data;
  /** `from`: the dialog that saved. */
  const wanted = useRef<{ key: string; before: unknown; from: Element | null } | null>(null);

  useEffect(() => {
    // The reader went on by themselves: the focus is theirs. A press in the dialog that saved isn't that: the second of
    // a double click on its button may come after the server's answer.
    const drop = (event: Event) => {
      if (event.target instanceof Node && wanted.current?.from?.contains(event.target)) return;
      wanted.current = null;
    };
    document.addEventListener('pointerdown', drop, true);
    document.addEventListener('keydown', drop, true);
    return () => {
      document.removeEventListener('pointerdown', drop, true);
      document.removeEventListener('keydown', drop, true);
    };
  }, []);

  // After every drawing: the list may be read before the dialog has gone, or after.
  useEffect(() => {
    const next = wanted.current;
    if (!next || data === next.before || document.querySelector('.dialog')) return;
    wanted.current = null;
    const rows = document.querySelectorAll<HTMLElement>('main [data-row]');
    const row = [...rows].find((each) => each.dataset.row === next.key);
    if (!(row && takesFocus(firstControl(row)))) takesFocus(statusLine?.current);
  });

  return useCallback((key) => {
    // The last one stands over the others.
    wanted.current = { key, before: shown.current, from: [...document.querySelectorAll('.dialog')].at(-1) ?? null };
  }, []);
}
