/**
 * The navigation's icons (M11 spec §4): a product's declaration names one for each page and the API returns it; the app
 * draws the names it knows, and a neutral one for a name from another plugin that it doesn't.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductStateOut } from '../src/api/types';
import { Mark, NavIcon } from '../src/shell/icons';
import { renderPart } from './part';
import { renderApp } from './render';
import { page, productOut, workspaceOut, world } from './shelf';

vi.mock('@open-scheduler/react', () => ({ Timeline: () => null, BookingList: () => null, BookingForm: () => null }));
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => null }));

afterEach(() => vi.restoreAllMocks());

const PRODUCTS = join(import.meta.dirname, '../../../python/open-scheduler-products/src/open_scheduler_products');

/** The pages a built-in product declares: each page's id and its icon's name. */
function declared(product: string): [string, string][] {
  const source = readFileSync(join(PRODUCTS, product, 'product.py'), 'utf8');
  return [...source.matchAll(/^\s+_page\("(\w+)", "([\w-]+)"/gm)].map(([, id = '', icon = '']) => [id, icon]);
}

/** What an icon draws. */
const drawing = (element: Element | null) => element?.querySelector('svg')?.innerHTML;

function drawn(name: string): string | undefined {
  const { container, unmount } = renderPart(<NavIcon name={name} />);
  const found = drawing(container);
  unmount();
  return found;
}

describe('a page’s icon', () => {
  it.each(['leave', 'equipment', 'planning'])('is the one %s declares, on each of its pages', async (name) => {
    const pages = declared(name);
    expect(pages.length).toBeGreaterThan(3);
    const neutral = drawn('a name nobody knows');
    const product: ProductStateOut = productOut(`products.${name}`, 'The product', {
      pages: pages.map(([id, icon]) => ({ ...page(id, `Page ${id}`), icon })),
      home: 'home',
    });
    renderApp(`/o/a/${name}`, world({ products: [product] }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    await waitFor(() => expect(within(nav).getAllByRole('link', { name: /^Page / })).toHaveLength(pages.length));
    for (const [id, icon] of pages) {
      const link = within(nav).getByRole('link', { name: `Page ${id}` });
      expect(drawing(link), `${id}: ${icon}`).toBe(drawn(icon));
      expect(drawing(link), `${id}: ${icon}`).not.toBe(neutral);
      expect(link.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
    // Two names on one product never look the same.
    expect(new Set(pages.map(([, icon]) => drawn(icon))).size).toBe(new Set(pages.map(([, icon]) => icon)).size);
  });

  it.each(['no-such-icon', '', 'constructor', 'toString', '__proto__'])(
    'is the neutral one for the name “%s”, and the page opens as any other',
    async (icon) => {
      const product = productOut('shelf.desks', 'Desks', {
        pages: [
          { ...page('home', 'Desk board'), icon },
          { ...page('book', 'Book a desk'), icon: 'calendar' },
        ],
      });
      renderApp('/o/a/p/shelf.desks', world({ products: [product], workspaces: [workspaceOut('w-shelf.desks', 'D')] }));
      const link = await screen.findByRole('link', { name: 'Desk board' });
      expect(drawing(link)).toBe(drawn('a name nobody knows'));
      expect(drawing(screen.getByRole('link', { name: 'Book a desk' }))).not.toBe(drawing(link));
      expect(await screen.findByRole('heading', { level: 1, name: 'Desk board' })).toBeTruthy();
    },
  );
});

describe('the names a plugin’s author reads', () => {
  it('are those the app draws, and no other is promised', () => {
    const guide = readFileSync(join(import.meta.dirname, '../../../docs/developers/products.md'), 'utf8');
    const said = /A page's `icon` is a name[\s\S]*?\./.exec(guide)?.[0] ?? '';
    const names = [...said.matchAll(/`([a-z]+)`/g)].map((match) => match[1] ?? '').filter((name) => name !== 'icon');
    expect(names.length).toBeGreaterThan(9);
    const neutral = drawn('a name nobody knows');
    for (const name of names) expect(drawn(name), name).not.toBe(neutral);
    for (const product of ['leave', 'equipment', 'planning']) {
      for (const [, icon] of declared(product)) expect(names).toContain(icon);
    }
  });
});

describe('the mark', () => {
  it('is a picture beside the name, as large as asked, and not read out', () => {
    const { container } = renderPart(<Mark size={40} />);
    const picture = container.querySelector('svg');
    expect([picture?.getAttribute('width'), picture?.getAttribute('height')]).toEqual(['40', '40']);
    expect(picture?.getAttribute('aria-hidden')).toBe('true');
  });
});
