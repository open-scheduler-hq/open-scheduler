/**
 * Admin → Products (M10 spec §2.5, §8.2): switching a product off, deleting its data, who may, and the sample company.
 * Adding a product runs its wizard: wizard.test.tsx.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { organizationOut, pluginOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { renderApp, sessionOut } from './render';
import { DESKS, world } from './shelf';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Admin → Products', () => {
  it('switches a product off after asking, and deletes its data once its name is typed', async () => {
    const sent: { method: string; body: unknown }[] = [];
    const api = world({
      tenantAdmin: true,
      more: {
        'PATCH /api/app/v1/products/{product_id}': (request) => {
          sent.push({ method: 'PATCH', body: request.body });
          return json({ ...DESKS, enabled: false });
        },
        'DELETE /api/app/v1/products/{product_id}': () => {
          sent.push({ method: 'DELETE', body: null });
          return new Response(null, { status: 204 });
        },
      },
    });
    renderApp('/o/a/admin/products', api);
    const off = await screen.findByRole('button', { name: 'Switch off' });
    const card = within(off.closest('li') as HTMLElement);
    expect(card.getByRole('heading', { level: 2, name: 'Desks' })).toBeTruthy(); // under the page's own
    fireEvent.click(off);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, switch off' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', body: { enabled: false } }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the product’s data' })); // once the answer shows
    const dialog = await screen.findByRole('dialog');
    const remove = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type the product’s name: Desks'), { target: { value: 'Desks' } });
    fireEvent.click(remove);
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'DELETE', body: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['en', 'Set up your organization', 'Add'],
    ['de', 'Ihre Organisation einrichten', 'Hinzufügen'],
  ] as const)('asks where the company is before a product is added (%s)', async (language, first, add) => {
    const more = {
      'GET /api/app/v1/organization': () => json(organizationOut({ time_zone: null })),
      'GET /api/app/v1/products': () => json([{ ...DESKS, added: false, enabled: false }]),
    };
    renderApp(
      '/o/a/admin/products',
      world({ tenantAdmin: true, more, session: sessionOut({ user: { ...sessionOut().user, locale: language } }) }),
    );
    const on = await screen.findByRole('link', { name: first });
    expect(on.getAttribute('href')).toBe('/o/a/start');
    expect(screen.queryByRole('button', { name: add })).toBeNull();
  });

  it('offers products to add once the time zone is known, and says nothing of it', async () => {
    const more = {
      'GET /api/app/v1/organization': () => json(organizationOut({ time_zone: 'Europe/Berlin' })),
      'GET /api/app/v1/products': () => json([{ ...DESKS, added: false, enabled: false }]),
    };
    renderApp('/o/a/admin/products', world({ tenantAdmin: true, more }));
    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Set up your organization' })).toBeNull();
  });

  it('still offers them where the organization can’t be read', async () => {
    const more = {
      'GET /api/app/v1/organization': () => refused(500, 'internal'),
      'GET /api/app/v1/products': () => json([{ ...DESKS, added: false, enabled: false }]),
    };
    renderApp('/o/a/admin/products', world({ tenantAdmin: true, more }));
    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy();
  });

  it('says all of what a product switched off is, also where the line is short', async () => {
    const more = { 'GET /api/app/v1/products': () => json([{ ...DESKS, enabled: false }]) };
    renderApp('/o/a/admin/products', world({ tenantAdmin: true, more }));
    const said = await screen.findByText('Switched off: its pages are hidden, its data stays.');
    expect(getComputedStyle(said).whiteSpace).toBe('normal'); // a chip's words are cut off otherwise
  });

  it('says in the dialog why the data can’t be deleted, and lets the person try again', async () => {
    let denied = true;
    const api = world({
      tenantAdmin: true,
      more: {
        'DELETE /api/app/v1/products/{product_id}': () =>
          denied ? refused(403, 'forbidden') : new Response(null, { status: 204 }),
      },
    });
    renderApp('/o/a/admin/products', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the product’s data' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Type the product’s name: Desks'), { target: { value: 'Desks' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('You don’t have permission to do that.');
    denied = false;
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('names a product once its plugin’s texts are read, and never by its message’s code', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const messages = { 'shelf.desks.name': 'Desks', 'shelf.desks.text': 'Who sits where.' };
    const texts = () => held.then(() => json([pluginOut('shelf', { messages })]));
    const named = { ...DESKS, name: 'shelf.desks.name', description: 'shelf.desks.text' };
    const api = world({ tenantAdmin: true, products: [named], more: { 'GET /api/v1/plugins': texts } });
    renderApp('/o/a/admin/products', api);
    await screen.findByRole('heading', { level: 1, name: 'Products' });
    await waitFor(() => expect(api.requests.some((request) => request.path === '/api/app/v1/products')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50)); // the products are there, their texts not
    expect(screen.queryByText(/shelf\.desks/)).toBeNull();
    release();
    const card = within((await screen.findByText('Who sits where.')).closest('li') as HTMLElement);
    expect(card.getByRole('heading', { level: 2, name: 'Desks' })).toBeTruthy();
    expect(screen.queryByText(/shelf\.desks/)).toBeNull();
  });

  it('is for the organization’s administrators only', async () => {
    renderApp('/o/a/admin/products', world({ workspaceAdmin: true }));
    expect(await screen.findByText("Only the organization's administrators can open this.")).toBeTruthy();
  });
});

describe('the sample company (M10 spec §8.2)', () => {
  type Sample = {
    id: string | null;
    member: boolean;
    admins: string[];
    may_create: boolean;
    offered: boolean;
    incomplete?: boolean;
  };
  const sampleApi = (sample: Sample, more: Record<string, Handler> = {}) =>
    world({
      tenantAdmin: true,
      more: { 'GET /api/app/v1/sample-organization': () => json({ incomplete: false, ...sample }), ...more },
    });

  it('makes it, reads the session again and opens it', async () => {
    const made = { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: false };
    let sessions = 0;
    const api = sampleApi(
      { id: null, member: false, admins: [], may_create: true, offered: true },
      {
        'POST /api/app/v1/sample-organization': () => json(made, 201),
        'GET /api/app/v1/session': () => {
          sessions += 1;
          return json(sessionOut());
        },
      },
    );
    const app = renderApp('/o/a/admin/products', api);
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    await waitFor(() => expect(sessions).toBeGreaterThan(0));
    const before = sessions;
    fireEvent.click(within(panel).getByRole('button', { name: 'Try it with sample data' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-sample'));
    // It opens on Resource planning's Schedule: the product it starts with, while it shows (else the first by id).
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBe('products.planning');
    expect(sessions).toBeGreaterThan(before);
    expect(
      api.requests.find((request) => request.path === '/api/app/v1/sample-organization' && request.method === 'POST')
        ?.body,
    ).toEqual({ language: 'en' });
  });

  it('says when not all of it could be made, and finishes it when asked', async () => {
    const answers = [
      { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: true },
      { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: false },
    ];
    let posts = 0;
    const api = sampleApi(
      { id: null, member: false, admins: [], may_create: true, offered: true },
      { 'POST /api/app/v1/sample-organization': () => json(answers[posts++], posts === 1 ? 201 : 200) },
    );
    const app = renderApp('/o/a/admin/products', api);
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Try it with sample data' }));
    expect(
      await within(panel).findByText('The sample company is there, but not everything in it could be made.'),
    ).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/products');
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBeNull(); // not opened: nothing to start on
    expect(within(panel).getByRole('link', { name: 'Open the sample company' }).getAttribute('href')).toBe(
      '/o/o-sample',
    );
    fireEvent.click(within(panel).getByRole('button', { name: 'Finish setting it up' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-sample'));
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBe('products.planning');
    expect(posts).toBe(2);
  });

  it('offers its member to finish a sample left incomplete', async () => {
    renderApp(
      '/o/a/admin/products',
      sampleApi({ id: 'o-s', member: true, admins: [], may_create: true, offered: true, incomplete: true }),
    );
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    expect(await within(panel).findByRole('button', { name: 'Finish setting it up' })).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Open the sample company' })).toBeTruthy();
  });

  it('links a member to it, and names its admins to anyone else', async () => {
    const first = renderApp(
      '/o/a/admin/products',
      sampleApi({ id: 'o-s', member: true, admins: [], may_create: true, offered: true }),
    );
    expect((await screen.findByRole('link', { name: 'Open the sample company' })).getAttribute('href')).toBe('/o/o-s');
    first.unmount();
    renderApp(
      '/o/a/admin/products',
      sampleApi({ id: null, member: false, admins: ['Bob', 'Carol'], may_create: true, offered: true }),
    );
    expect(await screen.findByText('The sample company is there already. Ask Bob, Carol to add you.')).toBeTruthy();
  });

  it('is not offered without products, nor to someone who may not create organizations', async () => {
    for (const sample of [
      { id: null, member: false, admins: [], may_create: true, offered: false },
      { id: null, member: false, admins: [], may_create: false, offered: true },
    ]) {
      let answered = false;
      const api = sampleApi(sample, {
        'GET /api/app/v1/sample-organization': () => {
          answered = true;
          return json({ incomplete: false, ...sample });
        },
      });
      const shown = renderApp('/o/a/admin/products', api);
      await screen.findByRole('heading', { level: 1, name: 'Products' });
      await waitFor(() => expect(answered).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole('region', { name: 'Try it with sample data' })).toBeNull();
      shown.unmount();
    }
  });
});
