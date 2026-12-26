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
 * (`<Loaded … kept={list.data !== undefined}>`), or it jumps to its top. A row that isn't there then, as it was deleted
 * or the list's search leaves it out, gives the focus to `statusLine`, which says what was done.
 */
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { firstControl } from './focus';

export function useFocusRow(data: unknown, statusLine?: RefObject<HTMLElement | null>): (key: string) => void {
  const shown = useRef(data);
  shown.current = data;
  const wanted = useRef<{ key: string; before: unknown } | null>(null);

  useEffect(() => {
    // The reader went on by themselves: the focus is theirs.
    const drop = () => {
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
    const target = (row && firstControl(row)) ?? statusLine?.current;
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  });

  return useCallback((key) => {
    wanted.current = { key, before: shown.current };
  }, []);
}
