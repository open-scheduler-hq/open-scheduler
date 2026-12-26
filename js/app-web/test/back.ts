/** The way back to the page a form or a view belongs to: one look and one place on every page (ui/back-link.tsx). */
import { screen } from '@testing-library/react';
import { expect } from 'vitest';

/** The way back called `name`, which stands with its arrow right under the page's title; gives its address. */
export function wayBack(name: string): string | null {
  const link = screen.getByRole('link', { name });
  const place = link.closest('.back-link');
  expect(place, `${name} is the shared way back`).toBeTruthy();
  expect(link.querySelector('svg'), `${name} has the arrow`).toBeTruthy();
  const main = screen.getByRole('main');
  const under = [...main.children].findIndex((part) => part.contains(screen.getByRole('heading', { level: 1 })));
  expect(main.children[under + 1]?.contains(link), `${name} stands right under the title`).toBe(true);
  return link.getAttribute('href');
}
