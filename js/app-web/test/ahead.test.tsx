/** What comes before somebody presses what needs it (src/products/ahead.ts): which parts of the app, and when. */
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGES } from '../src/pages/pages';
import { PRODUCT_PARTS } from '../src/products/ahead';
import { json } from './fake-api';
import { heldPart } from './held-part';
import { renderApp } from './render';
import { DESKS, productOut, world } from './shelf';

const LEAVE = productOut('products.leave', 'Leave');
const PLANNING = productOut('products.planning', 'Planning');

let pages: ReturnType<typeof heldPart>;
let products: Record<string, ReturnType<typeof heldPart>>;
/** The products whose script was asked for. */
const asked = () => Object.keys(products).filter((id) => (products[id]?.asked() ?? 0) > 0);

beforeEach(() => {
  window.localStorage.clear();
  pages = heldPart(PAGES);
  products = Object.fromEntries(Object.entries(PRODUCT_PARTS).map(([id, part]) => [id, heldPart(part)]));
});
afterEach(() => vi.restoreAllMocks());

/** An answer the test gives when it wants to. */
function late(answer: () => Response) {
  let give = () => {};
  const given = new Promise<void>((resolve) => {
    give = resolve;
  });
  return { answers: () => given.then(answer), give: () => act(async () => give()) };
}

describe('ahead of a press', () => {
  it('come the details and the pages of the products the person sees, and no others', async () => {
    renderApp('/o/a/workspaces', world({ products: [DESKS, LEAVE, PLANNING] }));
    await screen.findByRole('heading', { level: 1, name: 'Workspaces' });
    await waitFor(() => expect(asked()).toEqual(['products.leave', 'products.planning']));
    expect(pages.asked()).toBe(1);
  });

  it('comes nothing on the account’s own pages', async () => {
    renderApp('/settings/profile', world({ products: [LEAVE] }));
    await screen.findByRole('link', { name: 'Leave home' }); // the shell is read
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect([asked(), pages.asked()]).toEqual([[], 0]);
  });
});

describe('while the products are still read', () => {
  it('comes the one the address leads to', async () => {
    const read = late(() => json([LEAVE, PLANNING]));
    renderApp('/o/a/leave', world({ more: { 'GET /api/app/v1/products': read.answers } }));
    await waitFor(() => expect(asked()).toEqual(['products.leave']));
    expect(pages.asked()).toBe(0); // the page itself first
    await read.give();
    await waitFor(() => expect(pages.asked()).toBe(1));
  });

  it('comes the one used last, at the organization’s own address', async () => {
    window.localStorage.setItem('os.product.u-alice.a', 'products.planning');
    const read = late(() => json([LEAVE, PLANNING]));
    renderApp('/o/a', world({ more: { 'GET /api/app/v1/products': read.answers } }));
    await waitFor(() => expect(asked()).toEqual(['products.planning']));
    await read.give();
  });
});
