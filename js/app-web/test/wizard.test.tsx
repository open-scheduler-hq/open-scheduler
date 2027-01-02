/**
 * A product's wizard and the start page (M10 spec §2.3, §8): the questions and the answers sent, and the first run's
 * steps with the checklist after it.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductStateOut, WizardQuestionOut } from '../src/api/types';
import { readAnswers } from '../src/products/wizard';
import { organizationOut } from './admin';
import { choose, chosen, mouse, setDay } from './controls';
import { type Handler, json } from './fake-api';
import { renderApp } from './render';
import { DESKS, productOut, world } from './shelf';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const NEW_DESKS: ProductStateOut = { ...DESKS, added: false, enabled: null, workspace_id: null };

/** The server's answer about its plugins, held back until `release`: with the texts of the plugin "shelf". */
function lateTexts(messages: Record<string, string>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const plugin = {
    name: 'shelf',
    version: '1.0.0',
    builtin: false,
    routes: false,
    permissions: [],
    field_types: [],
    rule_kinds: [],
    field_types_without_settings: [],
    rule_kinds_without_settings: [],
    templates: [],
    messages,
    notice_kinds: [],
    channels: [],
    ui: null,
  };
  const plugins = async () => {
    await held;
    return json([plugin]);
  };
  return { release: () => release(), plugins };
}

/** An answer held back until `open`. */
function held() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

/** Long enough for every other read to have answered. */
const others = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('the wizard', () => {
  const WIZARD: WizardQuestionOut[] = [
    { key: 'name', kind: 'text', label: 'Board name', help: null, default: 'Board', required: true, options: [] },
    { key: 'rows', kind: 'list', label: 'Rows', help: null, default: ['North'], required: false, options: [] },
    { key: 'start', kind: 'month', label: 'Year starts', help: null, default: 1, required: false, options: [] },
  ];

  it('adds a product through its wizard, then opens it', async () => {
    const added: unknown[] = [];
    const state: { products: ProductStateOut[] } = {
      products: [{ ...DESKS, added: false, enabled: null, workspace_id: null }],
    };
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/app/v1/products': () => json(state.products),
        'GET /api/app/v1/products/{product_id}/wizard': () => json(WIZARD),
        'POST /api/app/v1/products/{product_id}': (request) => {
          added.push(request.body);
          state.products = [DESKS];
          return json(DESKS, 201);
        },
      },
    });
    const app = renderApp('/o/a/admin/products', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    fireEvent.change(await screen.findByLabelText('Rows'), { target: { value: 'East\n\n West ' } });
    fireEvent.change(screen.getByLabelText('Year starts'), { target: { value: '4' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' }).at(-1) as HTMLElement);
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks'));
    expect(added).toEqual([{ answers: { name: 'Board', rows: ['East', 'West'], start: 4 } }]);
  });

  it('takes every kind of answer with a mouse: a list, choices, a day and a time typed key by key', async () => {
    mouse();
    const added: unknown[] = [];
    const question = (key: string, kind: string, label: string, more: Partial<WizardQuestionOut> = {}) =>
      ({ key, kind, label, help: null, default: null, required: false, options: [], ...more }) as WizardQuestionOut;
    const options = (...values: string[]) => values.map((value) => ({ value, label: `The ${value}` }));
    renderApp(
      '/o/a/admin/products',
      world({
        tenantAdmin: true,
        products: [NEW_DESKS],
        more: {
          'GET /api/app/v1/products/{product_id}/wizard': () =>
            json([
              question('month', 'month', 'Year starts', { default: 1 }),
              question('days', 'number', 'Days', { default: 30 }),
              question('week', 'choice', 'Week', { default: 'five', options: options('five', 'six') }),
              question('floor', 'choice', 'Floor', { default: 'a', options: options('a', 'b', 'c', 'd', 'e') }),
              question('from', 'date', 'Starts on'),
              question('opens', 'time', 'Opens at', { default: '08:00' }),
            ]),
          'POST /api/app/v1/products/{product_id}': (request) => {
            added.push(request.body);
            return json(DESKS, 201);
          },
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const form = within(await screen.findByRole('form', { name: 'Desks' }));
    await choose(form.getByLabelText('Year starts'), 'April');
    fireEvent.change(form.getByLabelText('Days'), { target: { value: '28' } });
    const week = within(form.getByRole('group', { name: 'Week' }));
    expect((week.getByRole('radio', { name: 'The five' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(week.getByRole('radio', { name: 'The six' }));
    // What is drawn as chosen, which MUI keeps by itself, is the one that is.
    const drawn = week.getAllByRole('radio').filter((radio) => radio.closest('.Mui-checked'));
    expect(drawn).toEqual([week.getByRole('radio', { name: 'The six' })]);
    await choose(form.getByLabelText('Floor'), 'The c');
    await setDay(form.getByRole('group', { name: 'Starts on' }), '2027-03-04');
    const user = userEvent.setup();
    await user.click(within(form.getByRole('group', { name: 'Opens at' })).getAllByRole('spinbutton')[0] as Element);
    await user.keyboard('0930a'); // a clock of twelve hours: the parts follow each other by themselves
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(added).toEqual([
        { answers: { month: 4, days: 28, week: 'six', floor: 'c', from: '2027-03-04', opens: '09:30' } },
      ]),
    );
  });

  it('asks its questions once the plugin’s texts are read, never by their codes', async () => {
    const texts = lateTexts({ 'shelf.name': 'Desks', 'shelf.board': 'Board name' });
    renderApp(
      '/o/a/admin/products',
      world({
        tenantAdmin: true,
        products: [productOut('shelf.desks', 'shelf.name', { added: false, enabled: null, workspace_id: null })],
        more: {
          'GET /api/v1/plugins': texts.plugins,
          'GET /api/app/v1/products/{product_id}/wizard': () =>
            json([{ ...WIZARD[0], label: 'shelf.board' } as WizardQuestionOut]),
        },
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Products' });
    await others();
    // Nothing to add yet, so no form can open with a question's code in it.
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    expect(document.body.textContent).not.toContain('shelf.');
    texts.release();
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const form = await screen.findByRole('form', { name: 'Desks' });
    expect(within(form).getByLabelText('Board name')).toBeTruthy();
  });

  it('stands in a dialog that leads back without adding: with “Cancel”, its cross and Escape', async () => {
    const user = userEvent.setup();
    const api = world({
      tenantAdmin: true,
      products: [NEW_DESKS],
      more: { 'GET /api/app/v1/products/{product_id}/wizard': () => json(WIZARD) },
    });
    const app = renderApp('/o/a/admin/products', api);
    const ways: ((dialog: HTMLElement) => Promise<void>)[] = [
      (dialog) => user.click(within(dialog).getByRole('button', { name: 'Cancel' })),
      (dialog) => user.click(within(dialog).getByRole('button', { name: 'Close' })),
      () => user.keyboard('{Escape}'),
    ];
    for (const leave of ways) {
      await user.click(await screen.findByRole('button', { name: 'Add' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add Desks' });
      const board = await within(dialog).findByLabelText('Board name');
      // The questions come after the dialog: the keyboard still begins at the first one.
      await waitFor(() => expect(document.activeElement).toBe(board));
      await user.type(board, ' two');
      await leave(dialog);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add' }));
    }
    expect(app.location()).toBe('/o/a/admin/products');
    expect(api.requests.filter((request) => request.method === 'POST')).toEqual([]);
  });

  it('left while it’s being sent, it takes nobody along: the product is in the list, the page stays', async () => {
    const sent = held();
    const state = { products: [NEW_DESKS] };
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/app/v1/products': () => json(state.products),
        'GET /api/app/v1/products/{product_id}/wizard': () => json([]),
        'POST /api/app/v1/products/{product_id}': async () => {
          await sent.opened;
          state.products = [DESKS];
          return json(DESKS, 201);
        },
      },
    });
    const app = renderApp('/o/a/admin/products', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const form = await screen.findByRole('form', { name: 'Desks' });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.requests.some(({ method }) => method === 'POST')).toBe(true));
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    sent.open();
    expect(await screen.findByRole('button', { name: 'Switch off' })).toBeTruthy();
    await others();
    expect(app.location()).toBe('/o/a/admin/products');
  });

  it('can be left when its questions can’t be read', async () => {
    renderApp(
      '/o/a/admin/products',
      world({
        tenantAdmin: true,
        products: [NEW_DESKS],
        more: { 'GET /api/app/v1/products/{product_id}/wizard': () => json({}, 503) },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Desks' }));
    expect(await dialog.findByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks nothing without its questions’ texts, and reads them again on request', async () => {
    const plugin = lateTexts({ 'shelf.desks.name': 'Desks', 'shelf.desks.rows': 'Rows of desks' });
    plugin.release();
    let fails = true;
    const coded = { ...NEW_DESKS, name: 'shelf.desks.name', description: 'shelf.desks.description' };
    renderApp(
      '/o/a/admin/products',
      world({
        tenantAdmin: true,
        products: [coded],
        more: {
          'GET /api/v1/plugins': () => (fails ? json({}, 500) : plugin.plugins()),
          'GET /api/app/v1/products/{product_id}/wizard': () =>
            json([{ ...WIZARD[1], label: 'shelf.desks.rows', help: 'shelf.desks.rows.hint' }]),
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Product' }));
    const failure = 'Some names and settings couldn’t be loaded.';
    expect(await dialog.findByText(failure)).toBeTruthy();
    expect(dialog.queryByRole('textbox')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Add' })).toBeNull();
    expect(screen.getAllByText(failure)).toHaveLength(1);
    fails = false;
    fireEvent.click(dialog.getByRole('button', { name: 'Try again' }));
    expect(await dialog.findByRole('textbox', { name: 'Rows of desks' })).toBeTruthy();
    expect(dialog.queryByText(failure)).toBeNull();
    expect(document.body.textContent).not.toContain('shelf.');
  });

  it('reads a list answer line by line, and leaves out an empty field', () => {
    const data = new FormData();
    data.set('answers.name', '  ');
    data.set('answers.rows', 'a\n\n b \n');
    data.set('answers.start', '12');
    expect(readAnswers(WIZARD, data)).toEqual({ rows: ['a', 'b'], start: 12 });
  });
});

describe('the start page', () => {
  it('asks for the company, then the products, then people, and resumes after a reload', async () => {
    const patched: unknown[] = [];
    const organization = { current: organizationOut() };
    const api = world({
      tenantAdmin: true,
      products: [{ ...DESKS, added: false, enabled: null, workspace_id: null }],
      more: {
        'GET /api/app/v1/organization': () => json(organization.current),
        'PATCH /api/app/v1/organization': (request) => {
          patched.push(request.body);
          organization.current = { ...organization.current, time_zone: 'Europe/Berlin', country: 'DE' };
          return json(organization.current);
        },
        'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'AT' }]),
        'GET /api/v1/holidays/countries/{code}': () =>
          json({ code: 'DE', categories: [], languages: [], regions: [{ code: 'BY', name: 'Bayern' }] }),
      },
    });
    const app = renderApp('/o/a/start', api);
    expect(await screen.findByRole('heading', { level: 2, name: 'Your company' })).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Country (public holidays)'), { target: { value: 'DE' } });
    fireEvent.change(await screen.findByLabelText('Region'), { target: { value: 'BY' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/start?step=products'));
    expect(patched).toEqual([{ country: 'DE', region: 'BY', time_zone: 'Europe/Berlin', language: 'en' }]);
    expect(await screen.findByRole('heading', { level: 2, name: 'Products' })).toBeTruthy();
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps.map((step) => step.getAttribute('aria-current'))).toEqual([null, 'step', null]);
    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy();
    app.go('/o/a/start?step=products'); // a reload resumes here: the company has its time zone
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'People' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Invite people' }).getAttribute('href')).toBe('/o/a/admin/members');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(app.location()).toBe('/o/a'));
  });

  it('doesn’t call back who has gone on to another page before the company was saved', async () => {
    let done = () => {};
    const waits = new Promise<void>((resolve) => {
      done = resolve;
    });
    let asked = false;
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/app/v1/organization': () => json(organizationOut()),
        'PATCH /api/app/v1/organization': async () => {
          asked = true;
          await waits;
          return json({ ...organizationOut(), time_zone: 'Europe/Berlin' });
        },
        'GET /api/v1/holidays/countries': () => json([]),
      },
    });
    const app = renderApp('/o/a/start', api);
    fireEvent.change(await screen.findByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(asked).toBe(true));
    app.go('/account');
    await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Your company' })).toBeNull());
    await act(async () => done());
    expect(app.location()).toBe('/account');
  });

  it('takes the company with a mouse: its country, region, zone and language from their lists', async () => {
    mouse();
    const patched: unknown[] = [];
    const organization = { current: organizationOut() };
    renderApp(
      '/o/a/start',
      world({
        tenantAdmin: true,
        products: [NEW_DESKS],
        more: {
          'GET /api/app/v1/organization': () => json(organization.current),
          'PATCH /api/app/v1/organization': (request) => {
            patched.push(request.body);
            organization.current = { ...organization.current, time_zone: 'Europe/Vienna', country: 'AT' };
            return json(organization.current);
          },
          'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'AT' }]),
          'GET /api/v1/holidays/countries/{code}': (request) =>
            json({
              code: request.params.code,
              categories: [],
              languages: [],
              regions: request.params.code === 'AT' ? [{ code: '9', name: 'Wien' }] : [{ code: 'BY', name: 'Bayern' }],
            }),
        },
      }),
    );
    await choose(await screen.findByLabelText('Country (public holidays)'), 'Austria');
    await choose(await screen.findByLabelText('Region'), 'Wien');
    await choose(screen.getByLabelText('Time zone'), 'Europe/Vienna');
    expect(chosen(screen.getByLabelText('Language'))).toBe('English');
    await choose(screen.getByLabelText('Language'), 'Deutsch');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Products' })).toBeTruthy();
    expect(patched).toEqual([{ country: 'AT', region: '9', time_zone: 'Europe/Vienna', language: 'de' }]);
  });

  it('has one main button: going on, once there is a product, but not while another one is being added', async () => {
    const products = [DESKS, productOut('shelf.rooms', 'Rooms', { added: false, enabled: null, workspace_id: null })];
    renderApp(
      '/o/a/start?step=products',
      world({
        tenantAdmin: true,
        products,
        more: {
          'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }),
          'GET /api/app/v1/products/{product_id}/wizard': () => json([]),
        },
      }),
    );
    const main = () =>
      screen
        .getAllByRole('button')
        .filter((button) => button.className.includes('MuiButton-contained'))
        .map((button) => button.textContent);
    const add = await screen.findByRole('button', { name: 'Add' });
    expect(main()).toEqual(['Continue']);
    fireEvent.click(add);
    await screen.findByRole('form', { name: 'Rooms' });
    expect(main()).toEqual(['Add']);
  });

  it('leads back to the products from a wizard, and on from one that was sent', async () => {
    const state = { products: [NEW_DESKS] };
    renderApp(
      '/o/a/start?step=products',
      world({
        tenantAdmin: true,
        more: {
          'GET /api/app/v1/products': () => json(state.products),
          'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }),
          'GET /api/app/v1/products/{product_id}/wizard': () => json([]),
          'POST /api/app/v1/products/{product_id}': () => {
            state.products = [DESKS];
            return json(DESKS, 201);
          },
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(within(await screen.findByRole('form', { name: 'Desks' })).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Added')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // The button that opened it is gone: the keyboard is where the setup goes on.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Continue' })));
  });

  it('leaves the wizard that is open alone when one left before it is added after all', async () => {
    const sent = held();
    const rooms = (added: boolean) =>
      productOut('shelf.rooms', 'Rooms', added ? {} : { added: false, enabled: null, workspace_id: null });
    const state = { products: [NEW_DESKS, rooms(false)] };
    renderApp(
      '/o/a/start?step=products',
      world({
        tenantAdmin: true,
        more: {
          'GET /api/app/v1/products': () => json(state.products),
          'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }),
          'GET /api/app/v1/products/{product_id}/wizard': () => json([]),
          'POST /api/app/v1/products/{product_id}': async () => {
            await sent.opened;
            state.products = [DESKS, rooms(false)];
            return json(DESKS, 201);
          },
        },
      }),
    );
    const user = userEvent.setup();
    const [desks] = await screen.findAllByRole('button', { name: 'Add' });
    await user.click(desks as HTMLElement);
    const first = await screen.findByRole('form', { name: 'Desks' });
    await user.click(within(first).getByRole('button', { name: 'Add' }));
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getAllByRole('button', { name: 'Add' })[1] as HTMLElement);
    const second = await screen.findByRole('form', { name: 'Rooms' });
    sent.open();
    expect(await screen.findByText('Added')).toBeTruthy();
    await others();
    expect(screen.getByRole('form', { name: 'Rooms' })).toBe(second);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('names the products once their plugins’ texts are read, never by their codes', async () => {
    const texts = lateTexts({ 'shelf.name': 'Desks', 'shelf.about': 'Desks for everyone' });
    const products = [
      productOut('shelf.desks', 'shelf.name', {
        description: 'shelf.about',
        added: false,
        enabled: null,
        workspace_id: null,
      }),
    ];
    const more = { 'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }) };
    const first = renderApp(
      '/o/a/start?step=products',
      world({ tenantAdmin: true, products, more: { ...more, 'GET /api/v1/plugins': texts.plugins } }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Set up your organization' })).toBeTruthy();
    await others();
    expect(document.body.textContent).not.toContain('shelf.');
    texts.release();
    expect(await screen.findByRole('heading', { level: 3, name: 'Desks' })).toBeTruthy();
    expect(screen.getByText('Desks for everyone')).toBeTruthy();
    expect(document.body.textContent).not.toContain('shelf.');
    first.unmount();
    // The texts can't be read: the products can still be set up.
    renderApp(
      '/o/a/start?step=products',
      world({ tenantAdmin: true, products, more: { ...more, 'GET /api/v1/plugins': () => json({}, 500) } }),
    );
    expect(await screen.findByRole('heading', { level: 3, name: 'Product' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('shelf.');
  });

  it('offers importing and adding people right after the company step set People up', async () => {
    let ready = false;
    const organization = { current: organizationOut() };
    const api = world({
      tenantAdmin: true,
      products: [],
      more: {
        'GET /api/app/v1/organization': () => json(organization.current),
        'PATCH /api/app/v1/organization': () => {
          organization.current = { ...organization.current, time_zone: 'Europe/Berlin' };
          ready = true;
          return json(organization.current);
        },
        'GET /api/v1/plugins/products/directory': () => json({ ready, can: ['products.people_write'] }),
        'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }]),
      },
    });
    const app = renderApp('/o/a/start', api);
    fireEvent.change(await screen.findByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/start?step=products'));
    app.go('/o/a/start?step=people');
    expect(await screen.findByRole('link', { name: 'Import a list' })).toBeTruthy();
  });

  it('offers importing, adding and inviting people once People is set up', async () => {
    const api = world({
      tenantAdmin: true,
      products: [],
      more: {
        'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }),
        'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: ['products.people_write'] }),
      },
    });
    renderApp('/o/a/start?step=people', api);
    expect(await screen.findByRole('heading', { level: 2, name: 'People' })).toBeTruthy();
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    await waitFor(() => expect(href('Import a list')).toBe('/o/a/people/import'));
    expect(href('Add people by hand')).toBe('/o/a/people/new');
    expect(href('Invite people')).toBe('/o/a/people');
  });

  it('waits for whether the person is an organization admin before sending them away', async () => {
    let answer: (() => void) | undefined;
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/v1/me': async (request) => {
          const workspace = request.query.get('workspace_id');
          if (workspace === null) await late; // the admin question answers last
          return json({
            user: { id: 'u-alice', display_name: 'Alice', groups: [] },
            tenant_admin: true,
            permissions: workspace === null ? null : [],
          });
        },
        'GET /api/app/v1/organization': () => json(organizationOut()),
        'GET /api/v1/holidays/countries': () => json([]),
      },
    });
    const app = renderApp('/o/a/start', api);
    await waitFor(() => expect(api.requests.some((request) => request.path === '/api/app/v1/products')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(app.location()).toBe('/o/a/start');
    answer?.();
    expect(await screen.findByRole('heading', { level: 2, name: 'Your company' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/start');
  });

  it('shows the checklist on the home page to the organization’s admins until they hide it', async () => {
    renderApp('/o/a/p/shelf.desks', world({ tenantAdmin: true }));
    const list = await screen.findByRole('region', { name: 'Getting started' });
    expect(within(list).getByRole('link', { name: 'Invite people' }).getAttribute('href')).toBe('/o/a/admin/members');
    expect(within(list).getByRole('link', { name: 'Try it with sample data' })).toBeTruthy();
    expect(within(list).queryByText('(done)')).toBeNull();
    // On the page, before its title.
    expect(screen.getByRole('main').contains(list)).toBe(true);
    const title = screen.getByRole('heading', { level: 1 });
    expect(list.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Hide this list' }));
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
    expect(window.localStorage.getItem('os.checklist.u-alice.a')).toBe('dismissed');
  });

  describe('the checklist', () => {
    const MEMBERS = 'GET /api/app/v1/organization/members';
    const SAMPLE = 'GET /api/app/v1/sample-organization';
    const members = (count: number) => () =>
      json({
        items: ['u-alice', 'u-bob'].slice(0, count).map((id) => ({ id, email: `${id}@x.example`, display_name: id })),
        next_cursor: null,
      });
    const sample = (member: boolean) => () =>
      json({ id: null, member, admins: [], may_create: true, offered: true, incomplete: false });
    const list = () => screen.queryByRole('region', { name: 'Getting started' });
    const open = (more: Record<string, Handler>) => {
      const api = world({ tenantAdmin: true, more });
      const app = renderApp('/o/a/p/shelf.desks', api);
      const asked = () =>
        api.requests.filter((request) => /\/(members|sample-organization)$/.test(request.path)).length;
      return { ...app, asked };
    };
    const ready = async (asked: () => number) => {
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(asked()).toBe(2));
      await others();
    };

    it('stays with a tick at what is done while something is left', async () => {
      open({ [MEMBERS]: members(2), [SAMPLE]: sample(false) });
      const shown = await screen.findByRole('region', { name: 'Getting started' });
      expect(within(shown).getByText('(done)').closest('li')?.textContent).toContain('Invite people');
      expect(within(shown).getByRole('link', { name: 'Try it with sample data' })).toBeTruthy();
      expect(window.localStorage.getItem('os.checklist.u-alice.a')).toBeNull();
    });

    it('goes by itself once everything on it is done, and isn’t asked about again', async () => {
      const first = open({ [MEMBERS]: members(2), [SAMPLE]: sample(true) });
      await ready(first.asked);
      expect(list()).toBeNull();
      expect(window.localStorage.getItem('os.checklist.u-alice.a')).toBe('dismissed');
      first.unmount();
      const later = open({ [MEMBERS]: members(2), [SAMPLE]: sample(true) });
      await screen.findByRole('heading', { level: 1 });
      await others();
      expect([list(), later.asked()]).toEqual([null, 0]);
    });

    it('isn’t put away for good by an answer that failed', async () => {
      const first = open({ [MEMBERS]: members(2), [SAMPLE]: () => json({}, 503) });
      await ready(first.asked);
      expect(window.localStorage.getItem('os.checklist.u-alice.a')).toBeNull();
      first.unmount();
      open({ [MEMBERS]: members(2), [SAMPLE]: sample(false) });
      expect(await screen.findByRole('region', { name: 'Getting started' })).toBeTruthy();
    });
  });
});
