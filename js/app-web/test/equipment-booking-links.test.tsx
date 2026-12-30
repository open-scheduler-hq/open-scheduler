/**
 * An item's or a category's booking link (M10 spec §6.5), for Equipment's admins: the dialog that makes it, shows its
 * address and QR code and changes it, from the Catalogue, an item's page and the list in Settings.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { sent } from './admin';
import { menuEntry, openRowMenu, setDay } from './controls';
import { adminWorld, pageText } from './equipment-admin';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type Link = components['schemas']['BookingLinkOut'];
type Links = components['schemas']['BookingLinks'];

const LINKS = '/api/v1/plugins/products/equipment/links';
const CATALOGUE = '/o/a/equipment/catalogue';
const OF_LAPTOP = `${CATALOGUE}?link=item:r-laptop`;
const OF_MICROSCOPE = `${CATALOGUE}?link=item:r-microscope`;
const OF_LOANS = `${CATALOGUE}?link=category:rt-loan`;
const code = (letter: string) => letter.repeat(22);
const addressOf = (letter: string) => `https://plan.example/book#link=${code(letter)}`;

function linkOut(more: Partial<Link> = {}): Link {
  return {
    id: 'l-1',
    kind: 'item',
    target_id: 'r-laptop',
    name: 'Laptop',
    url: addressOf('A'),
    active: true,
    ended: null,
    closed: null,
    needs_approval: true,
    category_needs_approval: false,
    qualification_required: false,
    max_minutes: null,
    max_days_ahead: null,
    last_day: null,
    privacy_url: null,
    waiting: 0,
    created_by: 'u-alice',
    created_at: '2026-12-29T09:00:00Z',
    ...more,
  };
}

/** Equipment for an admin, whose links change as they are written. */
function world(options: { links?: Link[]; state?: Partial<Links>; language?: 'en' | 'de'; more?: object } = {}) {
  let links = options.links ?? [];
  const change = (id: string | undefined, how: Partial<Link>) => {
    links = links.map((link) => (link.id === id ? { ...link, ...how } : link));
    return json(links.find((link) => link.id === id));
  };
  return adminWorld({
    language: options.language,
    more: {
      [`GET ${LINKS}`]: () => json({ offered: true, email_ready: true, items: links, ...options.state }),
      [`POST ${LINKS}`]: (request: FakeRequest) => {
        const made = linkOut({ id: 'l-new', ...(request.body as Partial<Link>) });
        links = [...links, made];
        return json(made, 201);
      },
      [`PATCH ${LINKS}/{link_id}`]: (request: FakeRequest) =>
        change(request.params.link_id, request.body as Partial<Link>),
      [`POST ${LINKS}/{link_id}/new-address`]: (request: FakeRequest) =>
        change(request.params.link_id, { url: addressOf('B') }),
      [`DELETE ${LINKS}/{link_id}`]: (request: FakeRequest) => {
        links = links.filter((link) => link.id !== request.params.link_id);
        return new Response(null, { status: 204 });
      },
      'POST /api/app/v1/qr.svg': () =>
        new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'content-type': 'image/svg+xml' } }),
      ...(options.more as Record<string, Handler> | undefined),
    },
  });
}

const dialog = async (name: string) => within(await screen.findByRole('dialog', { name }));
const described = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
const tick = (part: Awaited<ReturnType<typeof dialog>>, name: string) =>
  part.getByRole('checkbox', { name }) as HTMLInputElement;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('making a link', () => {
  it('asks for approval at first, takes the limits, and then shows the address and its code', async () => {
    const api = world();
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Booking link: Laptop');
    const approval = await form.findByRole('checkbox', { name: 'Each booking needs approval' });
    expect((approval as HTMLInputElement).checked).toBe(true);
    expect(described(approval)).toMatch(/the equipment admins decide/);
    expect(form.getByText(/nothing of who booked it/)).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Delete the link' })).toBeNull();
    type(form.getByRole('textbox', { name: /^Longest booking/ }), '1.5');
    type(form.getByRole('textbox', { name: /days ahead/ }), '14');
    await setDay(form.getByLabelText('Last day'), '2027-06-30');
    type(form.getByRole('textbox', { name: /privacy notice/ }), 'https://acme.example/privacy');
    fireEvent.click(form.getByRole('button', { name: 'Make the link' }));
    expect(await form.findByText('The link is made.')).toBeTruthy();
    expect(sent(api.requests, 'POST', LINKS).map((request) => request.body)).toEqual([
      {
        kind: 'item',
        target_id: 'r-laptop',
        needs_approval: true,
        max_minutes: 90,
        max_days_ahead: 14,
        last_day: '2027-06-30',
        privacy_url: 'https://acme.example/privacy',
      },
    ]);
    expect((form.getByRole('textbox', { name: 'Address' }) as HTMLInputElement).value).toBe(addressOf('A'));
    const picture = await form.findByRole('img', { name: 'QR code of the booking link of Laptop' });
    expect(picture.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/);
    const drawn = sent(api.requests, 'POST', '/api/app/v1/qr.svg');
    expect(drawn.map((request) => request.body)).toEqual([{ path: `book#link=${code('A')}` }]);
    expect(api.requests.every((request) => !request.query.toString().includes(code('A')))).toBe(true);
    expect(form.getByRole('button', { name: 'Save the QR code' })).toBeTruthy();
    expect(form.getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(document.activeElement).toBe(form.getByRole('textbox', { name: 'Address' }));
    // It stays: the address is what was wanted.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByRole('dialog', { name: 'Booking link: Laptop' })).toBeTruthy();
    // What was entered is in the link now: nothing is lost by closing.
    fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps approval on where the category needs it, and where no email confirms who asks', async () => {
    const api = world();
    const view = renderApp(OF_MICROSCOPE, api);
    let form = await dialog('Booking link: Microscope');
    let approval = (await form.findByRole('checkbox', { name: 'Each booking needs approval' })) as HTMLInputElement;
    expect([approval.checked, approval.disabled]).toEqual([true, true]);
    expect(described(approval)).toMatch(/this category’s bookings need approval/);
    view.unmount();
    const silent = world({ state: { email_ready: false } });
    renderApp(OF_LAPTOP, silent);
    form = await dialog('Booking link: Laptop');
    approval = (await form.findByRole('checkbox', { name: 'Each booking needs approval' })) as HTMLInputElement;
    expect([approval.checked, approval.disabled]).toEqual([true, true]);
    expect(described(approval)).toMatch(/sends no email/);
    fireEvent.click(form.getByRole('button', { name: 'Make the link' }));
    await form.findByText('The link is made.');
    expect(sent(silent.requests, 'POST', LINKS)[0]?.body).toMatchObject({ needs_approval: true });
  });

  it('says what a limit has to be at its field, and sends nothing', async () => {
    const api = world();
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Booking link: Laptop');
    const longest = await form.findByRole('textbox', { name: /^Longest booking/ });
    type(longest, 'two');
    type(form.getByRole('textbox', { name: /days ahead/ }), '0');
    fireEvent.click(form.getByRole('button', { name: 'Make the link' }));
    await waitFor(() => expect(described(longest)).toMatch('Enter hours, such as 4 or 1.5.'));
    expect(described(form.getByRole('textbox', { name: /days ahead/ }))).toMatch('Enter a whole number of days');
    expect(sent(api.requests, 'POST', LINKS)).toHaveLength(0);
  });

  it('says why an item that needs a qualification gets none', async () => {
    renderApp(OF_LAPTOP, world({ more: { [`POST ${LINKS}`]: () => refused(409, 'products.link_qualified') } }));
    const form = await dialog('Booking link: Laptop');
    fireEvent.click(await form.findByRole('button', { name: 'Make the link' }));
    expect((await form.findByRole('alert')).textContent).toMatch(/qualif/i);
    expect(form.queryByRole('textbox', { name: 'Address' })).toBeNull();
  });

  it('offers nothing where the server takes no visitors', async () => {
    renderApp(OF_LAPTOP, world({ state: { offered: false } }));
    const form = await dialog('Booking link: Laptop');
    expect(await form.findByText('This server takes no bookings from people without an account.')).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Make the link' })).toBeNull();
  });
});

describe('a link there is', () => {
  const LIMITED = linkOut({ max_minutes: 90, max_days_ahead: 7, last_day: '2027-06-30', waiting: 2 });

  it('shows its limits, and saves what changed and whether it works', async () => {
    const api = world({ links: [LIMITED] });
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Booking link: Laptop');
    const longest = (await form.findByRole('textbox', { name: /^Longest booking/ })) as HTMLInputElement;
    expect(longest.value).toBe('1.5');
    expect(form.getByText('2 requests wait')).toBeTruthy();
    expect(tick(form, 'The link is switched on').checked).toBe(true);
    fireEvent.click(tick(form, 'The link is switched on'));
    fireEvent.click(tick(form, 'Each booking needs approval'));
    expect(described(tick(form, 'Each booking needs approval'))).toMatch(/as soon as they confirm/);
    type(longest, '');
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [change] = api.requests.filter((request) => request.method === 'PATCH');
    expect(change?.path).toBe(`${LINKS}/l-1`);
    expect(change?.body).toEqual({
      active: false,
      needs_approval: false,
      max_minutes: null,
      max_days_ahead: 7,
      last_day: '2027-06-30',
      privacy_url: null,
    });
  });

  it('reads and writes its hours in German with a comma', async () => {
    const api = world({ links: [LIMITED], language: 'de' });
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Buchungslink: Laptop');
    const longest = (await form.findByRole('textbox', { name: /^Längste Buchung/ })) as HTMLInputElement;
    expect(longest.value).toBe('1,5');
    type(longest, '2,25');
    fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [change] = api.requests.filter((request) => request.method === 'PATCH');
    expect(change?.body).toMatchObject({ max_minutes: 135 });
  });

  it('gets a new address only when asked twice, and draws its code anew', async () => {
    const api = world({ links: [LIMITED] });
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Booking link: Laptop');
    fireEvent.click(await form.findByRole('button', { name: 'New address' }));
    expect(form.getByText(/on a poster too, stops working at once/)).toBeTruthy();
    expect(api.requests.some((request) => request.path.endsWith('/new-address'))).toBe(false);
    fireEvent.click(form.getByRole('button', { name: 'Yes, make a new one' }));
    expect(await form.findByText('This is the new address. The old one no longer works.')).toBeTruthy();
    expect((form.getByRole('textbox', { name: 'Address' }) as HTMLInputElement).value).toBe(addressOf('B'));
    await waitFor(() =>
      expect(sent(api.requests, 'POST', '/api/app/v1/qr.svg').at(-1)?.body).toEqual({
        path: `book#link=${code('B')}`,
      }),
    );
  });

  it('is deleted only when asked twice, and the dialog closes', async () => {
    const api = world({ links: [LIMITED] });
    renderApp(OF_LAPTOP, api);
    const form = await dialog('Booking link: Laptop');
    fireEvent.click(await form.findByRole('button', { name: 'Delete the link' }));
    expect(form.getByText(/^The address stops working at once, and requests not confirmed yet end\./)).toBeTruthy();
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    fireEvent.click(form.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.requests.filter((request) => request.method === 'DELETE').map((request) => request.path)).toEqual([
      `${LINKS}/l-1`,
    ]);
  });

  it('says when its address can’t be shown, or its item needs a qualification meanwhile', async () => {
    renderApp(OF_LAPTOP, world({ links: [linkOut({ url: null, qualification_required: true })] }));
    const form = await dialog('Booking link: Laptop');
    expect(await form.findByText(/The address can’t be shown any more/)).toBeTruthy();
    expect(form.getByText(/needs a qualification since the link was made/)).toBeTruthy();
    expect(form.queryByRole('textbox', { name: 'Address' })).toBeNull();
    expect(form.getByRole('button', { name: 'New address' })).toBeTruthy();
  });
});

describe.each(['en', 'de'] as const)('a link nobody can book through (%s)', (language) => {
  const en = language === 'en';
  /** How it stands, its tag in the list, and what its dialog says; of one switched off, the switch says it. */
  const states: [Partial<Link>, string, RegExp | null][] = en
    ? [
        [{}, '', null],
        [{ active: false }, 'Off', null],
        [{ ended: 'link', last_day: '2026-12-01' }, 'Ended', /^The link’s last day is over, so nobody can book/],
        [{ ended: 'item' }, 'Ended', /^The item is no longer offered, so nobody can book/],
        [{ closed: 'archived' }, 'Category archived', /^The category is archived, so nobody can book/],
        [{ closed: 'prototype' }, 'Category takes no bookings', /^The category takes no bookings, so nobody/],
        [{ qualification_required: true }, 'Needs a qualification', /^It needs a qualification since the link/],
      ]
    : [
        [{}, '', null],
        [{ active: false }, 'Aus', null],
        [{ ended: 'link', last_day: '2026-12-01' }, 'Abgelaufen', /^Der letzte Tag des Links ist vorbei\. Über den/],
        [{ ended: 'item' }, 'Abgelaufen', /^Der Gegenstand wird nicht mehr angeboten\. Über den Link/],
        [{ closed: 'archived' }, 'Kategorie archiviert', /^Die Kategorie ist archiviert\. Über den Link/],
        [{ closed: 'prototype' }, 'Kategorie nimmt keine Buchungen an', /^Die Kategorie nimmt keine Buchungen an\. /],
        [{ qualification_required: true }, 'Einweisung nötig', /^Inzwischen ist eine Einweisung nötig\. Über/],
      ];

  it.each(states)('says why in the list and in its dialog: %o', async (state, tag, sentence) => {
    renderApp('/o/a/equipment/settings', world({ links: [linkOut(state)], language }));
    const heading = await screen.findByRole('heading', { level: 2, name: en ? 'Booking links' : 'Buchungslinks' });
    const list = within(heading.closest('section') as HTMLElement);
    const row = await list.findByRole('listitem');
    expect(row.textContent).toBe(`Laptop${en ? 'Item' : 'Gegenstand'}${tag}`);
    fireEvent.click(within(row).getByRole('link', { name: 'Laptop' }));
    const form = await dialog(en ? 'Booking link: Laptop' : 'Buchungslink: Laptop');
    const on = (await form.findByRole('checkbox', {
      name: en ? 'The link is switched on' : 'Der Link ist eingeschaltet',
    })) as HTMLInputElement;
    expect(on.checked).toBe(state.active !== false);
    if (sentence) expect(form.getByText(sentence)).toBeTruthy();
    const said = en ? /nobody can book through the link\./g : /Über den Link kann deshalb niemand buchen\./g;
    expect(screen.getByRole('dialog').textContent?.match(said) ?? []).toHaveLength(sentence ? 1 : 0);
    expect(forbiddenIn(pageText(), language)).toEqual([]);
  });

  it('says every reason there is, each once', async () => {
    const all = { active: false, ended: 'item', closed: 'archived', qualification_required: true } as const;
    renderApp(OF_LAPTOP, world({ links: [linkOut(all)], language }));
    const form = await dialog(en ? 'Booking link: Laptop' : 'Buchungslink: Laptop');
    const said = await form.findAllByText(en ? /nobody can book through the link\.$/ : /niemand buchen\.$/);
    expect(said).toHaveLength(3);
  });

  it('says so in its dialog, where nothing says that it works', async () => {
    const made = linkOut({ kind: 'category', target_id: 'rt-loan', name: 'Loan items', closed: 'archived', url: null });
    renderApp(OF_LOANS, world({ language, more: { [`POST ${LINKS}`]: () => json(made, 201) } }));
    const form = await dialog(en ? 'Booking link: Loan items' : 'Buchungslink: Loan items');
    fireEvent.click(await form.findByRole('button', { name: en ? 'Make the link' : 'Link anlegen' }));
    const said = en ? /^The category is archived, so nobody can book/ : /^Die Kategorie ist archiviert\. Über den Link/;
    expect(await form.findByText(said)).toBeTruthy();
    expect(form.getByText(en ? 'The link is made.' : 'Der Link ist angelegt.')).toBeTruthy();
    const on = tick(form, en ? 'The link is switched on' : 'Der Link ist eingeschaltet');
    expect(on.checked).toBe(true);
    expect(described(on)).toMatch(en ? /^Switched off, nobody can book/ : /^Ausgeschaltet kann niemand/);
    expect(form.getByText(en ? /^The address can’t be shown any more/ : /^Die Adresse lässt sich nicht/)).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/ works|funktioniert/);
  });
});

describe('where it is opened', () => {
  it('is in the Catalogue’s menu of an item, and a category’s dialog says it is for its items', async () => {
    const view = renderApp(CATALOGUE, world());
    const laptop = await waitFor(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-entry="item"]')].find((entry) =>
        entry.textContent?.includes('Laptop'),
      );
      if (!row) throw new Error('no Laptop yet');
      return row;
    });
    fireEvent.click(within(laptop).getByRole('button', { name: 'Actions for Laptop' }));
    const link = await within(laptop).findByRole('link', { name: 'Booking link' });
    link.focus();
    fireEvent.click(link);
    expect(await dialog('Booking link: Laptop')).toBeTruthy();
    // The link is hidden with the other actions by then: the way back is the button that shows them.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(within(laptop).getByRole('button', { name: 'Actions for Laptop' }));
    view.unmount();
    renderApp(OF_LOANS, world());
    const form = await dialog('Booking link: Loan items');
    expect(await form.findByText(/any item of this category/)).toBeTruthy();
  });

  it('is in the Catalogue’s menu of a category', async () => {
    renderApp(CATALOGUE, world());
    const row = (await screen.findByRole('link', { name: 'Loan items' })).closest('li, tr') as HTMLElement;
    await openRowMenu(row);
    const link = menuEntry('Booking link');
    expect(link?.getAttribute('href')).toBe(`${CATALOGUE}?link=category%3Art-loan`);
  });

  it.each(['en', 'de'] as const)('lists every link in Settings, how it stands, and opens it (%s)', async (language) => {
    const links = [
      linkOut({ waiting: 1 }),
      linkOut({ id: 'l-2', kind: 'category', target_id: 'rt-loan', name: 'Loan items', active: false }),
    ];
    const api = world({ links, language });
    renderApp('/o/a/equipment/settings', api);
    const en = language === 'en';
    const heading = await screen.findByRole('heading', { level: 2, name: en ? 'Booking links' : 'Buchungslinks' });
    const list = within(heading.closest('section') as HTMLElement);
    const rows = (await list.findAllByRole('listitem')).map((row) => row.textContent);
    expect(rows[0]).toContain(en ? '1 request waits' : '1 Anfrage wartet');
    expect(rows[1]).toContain(en ? 'Off' : 'Aus');
    expect(forbiddenIn(pageText(), language)).toEqual([]);
    fireEvent.click(list.getByRole('link', { name: 'Loan items' }));
    const form = await dialog(en ? 'Booking link: Loan items' : 'Buchungslink: Loan items');
    fireEvent.click(await form.findByRole('button', { name: en ? 'Delete the link' : 'Link löschen' }));
    fireEvent.click(form.getByRole('button', { name: en ? 'Yes, delete it' : 'Ja, löschen' }));
    await waitFor(() => expect(list.getAllByRole('listitem')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
