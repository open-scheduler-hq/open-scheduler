/**
 * What floats over the page (a dialog, an open list, a calendar, a menu) stands at the end of the document, not in the
 * part that opened it: a click or the focus in it hasn't left that part (`admin/entry-actions.tsx`).
 */

/** On the outermost element of all that floats. */
export const FLOATING = { 'data-floating': '' } as const;

/** Whether `element` is in something that floats. */
export function inFloating(element: Element): boolean {
  return element.closest('[data-floating]') !== null;
}
