/** Where a list's "New …" stands (`ui/add-button.tsx`): beside the title or under "none yet", and never in neither. */
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useHolds } from '../src/ui/add-button';

/** What `useHolds` says after each step of a list's life. */
function through(...steps: [rows: readonly unknown[] | undefined, filtered: boolean][]): boolean[] {
  const [first = [undefined, false] as const] = steps;
  const { result, rerender } = renderHook(([rows, filtered]) => useHolds(rows, filtered), { initialProps: first });
  return steps.map((step) => {
    rerender(step);
    return result.current;
  });
}

const ROWS = [1, 2];

it('stands beside the title once the list holds something, also while it is read again', () => {
  expect(through([undefined, false], [ROWS, false], [undefined, false])).toEqual([false, true, true]);
});

it('is left to "none yet" by an empty list', () => {
  expect(through([undefined, false], [[], false])).toEqual([false, false]);
});

it('stands beside the title while the list is searched, whatever the search finds', () => {
  // Searched before the list was ever read whole, and in a list without entries: "none found" has no button.
  expect(through([undefined, true], [[], true], [ROWS, true])).toEqual([false, true, true]);
  expect(through([[], false], [undefined, true], [[], true])).toEqual([false, false, true]);
});
