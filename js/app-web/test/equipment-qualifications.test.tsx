/**
 * Equipment's Qualifications (M10 spec §6.1, §6.2, §6.3): who may use what, until when, for its admins. Those ending in
 * the next 30 days first, then the current ones, soonest to end first, 100 a page; the ended ones on request, marked by
 * Equipment's day; filtered by person, category or item; given, changed and removed, and how many of the person's
 * bookings ahead that leaves uncovered.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { choose, chosen, mouse, setDay } from './controls';
import { adminWorld, pageText } from './equipment-admin';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

// April 1 has begun in Berlin (00:30), Equipment's zone, while it is still March 31 in the browser's.
const NOW = new Date('2027-03-31T22:30:00Z');
const TODAY = '2027-04-01';
const ZONE = process.env.TZ;
const PATH = '/api/v1/plugins/products/equipment/qualifications';
const RESOURCES = 'GET /api/v1/resources';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  process.env.TZ = 'America/Los_Angeles'; // the browser's zone never shows through
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
});

interface Qualification {
  id: string;
  user_id: string;
  target_kind: 'item' | 'category';
  target_id: string;
  valid_until: string | null;
}

const ANNA_MICROSCOPE: Qualification = {
  id: 'q-anna',
  user_id: 'u-anna',
  target_kind: 'item',
  target_id: 'r-microscope',
  valid_until: '2027-04-20',
};
const BOB_LOANS: Qualification = {
  id: 'q-bob',
  user_id: 'u-bob',
  target_kind: 'category',
  target_id: 'rt-loan',
  valid_until: null,
};
const CAROL_ENDED: Qualification = {
  id: 'q-carol',
  user_id: 'u-carol',
  target_kind: 'category',
  target_id: 'rt-instrument',
  valid_until: '2027-03-31',
};

const NAMES: Record<string, string> = { 'u-anna': 'Anna', 'u-bob': 'Bob', 'u-carol': 'Carol' };
const PEOPLE = Object.entries(NAMES).map(([id, display_name]) => ({ id, display_name }));

const day = (text: string, days: number) =>
  new Date(Date.parse(`${text}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The plugin's list over `all`, as the server reads its query: Equipment's day is April 1. */
function qualificationsAnswer(all: readonly Qualification[]): Handler {
  return (request: FakeRequest) => {
    const { query } = request;
    const user = query.get('user_id');
    const target = query.get('target_id');
    const expiring = query.get('expiring_days');
    const current = query.get('current') === 'true';
    const sorted = [...all].sort(
      (a, b) => (a.valid_until ?? '9999').localeCompare(b.valid_until ?? '9999') || a.id.localeCompare(b.id),
    );
    const found = sorted.filter(
      (item) =>
        (user === null || item.user_id === user) &&
        (target === null || item.target_id === target) &&
        (expiring === null ||
          (item.valid_until !== null &&
            item.valid_until >= TODAY &&
            item.valid_until <= day(TODAY, Number(expiring)))) &&
        (!current || item.valid_until === null || item.valid_until >= TODAY),
    );
    const size = Number(query.get('limit') ?? '100');
    const at = Number(query.get('cursor') ?? '0');
    return json({
      items: found.slice(at, at + size),
      next_cursor: at + size < found.length ? String(at + size) : null,
    });
  };
}

function world(options: { all?: Qualification[]; language?: 'en' | 'de'; more?: Record<string, Handler> } = {}) {
  return adminWorld({
    ...(options.language ? { language: options.language } : {}),
    more: {
      'GET /api/v1/plugins/products/equipment/qualifications': qualificationsAnswer(
        options.all ?? [ANNA_MICROSCOPE, BOB_LOANS, CAROL_ENDED],
      ),
      'GET /api/v1/principals': (request) =>
        json(
          request.query.getAll('principal').map((key) => {
            const id = key.slice('user:'.length);
            return { kind: 'user', id, name: NAMES[id] ?? id, known: id in NAMES };
          }),
        ),
      'GET /api/app/v1/organization/people': (request) => {
        const q = (request.query.get('q') ?? '').toLowerCase();
        return json({
          items: PEOPLE.filter((person) => person.display_name.toLowerCase().includes(q)),
          next_cursor: null,
        });
      },
      ...(options.more ?? {}),
    },
  });
}

async function open(api = world(), path = '/o/a/equipment/qualifications') {
  const view = renderApp(path, api);
  await screen.findByRole('region', { name: 'All qualifications' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return { ...view, api };
}

const region = (name: string | RegExp) => within(screen.getByRole('region', { name }));
const lists = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method === 'GET' && request.path === PATH);
const lastList = (api: ReturnType<typeof world>, expiring: boolean) =>
  lists(api)
    .filter((request) => request.query.has('expiring_days') === expiring)
    .at(-1) as FakeRequest;
/** A row's cells' texts, in order (the list's last column holds the actions). */
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent ?? '');
const bodyRows = (scope: ReturnType<typeof region>) => scope.getAllByRole('row').slice(1);

describe('the lists', () => {
  it('shows those ending in the next 30 days first, then the other current ones, soonest to end first', async () => {
    const later = { ...BOB_LOANS, id: 'q-later', user_id: 'u-carol', valid_until: '2027-06-30' };
    const { api } = await open(world({ all: [ANNA_MICROSCOPE, BOB_LOANS, CAROL_ENDED, later] }));
    const soon = region('Ending in the next 30 days');
    await soon.findByText('Anna');
    expect(bodyRows(soon).map(cells)).toEqual([
      ['Anna', 'MicroscopeInstruments', 'until Apr 20, 2027', expect.any(String)],
    ]);
    const all = region('All qualifications');
    await all.findByText('Bob');
    // Anna's is above, with its actions: not again here.
    expect(bodyRows(all).map((row) => cells(row).slice(0, 3))).toEqual([
      ['Carol', 'Loan itemsWhole category', 'until Jun 30, 2027'],
      ['Bob', 'Loan itemsWhole category', 'no end'],
    ]);
    const expiring = lastList(api, true).query;
    expect([expiring.get('expiring_days'), expiring.get('limit'), expiring.has('current')]).toEqual([
      '30',
      '100',
      false,
    ]);
    const current = lastList(api, false).query;
    expect([current.get('current'), current.get('limit')]).toEqual(['true', '100']);
  });

  it('says what they are for while there is none at all, with the button for the first and nothing to filter', async () => {
    renderApp('/o/a/equipment/qualifications', world({ all: [] }));
    expect(await screen.findByText('There are no qualifications yet.')).toBeTruthy();
    expect(
      screen.getByText(/^Items and categories that need a qualification can be booked only for people who have one\./),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Give a qualification' })).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'All qualifications' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Show ended ones too' })).toBeNull();
  });

  it('says that nobody has a current one, and still shows the ended ones on request', async () => {
    await open(world({ all: [CAROL_ENDED] }));
    expect(region('Ending in the next 30 days').getByText('Nothing ends in the next 30 days.')).toBeTruthy();
    expect(region('All qualifications').getByText('Nobody has a current qualification.')).toBeTruthy();
    expect(screen.queryByText('There are no qualifications yet.')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show ended ones too' }));
    expect(await region('All qualifications').findByText('Carol')).toBeTruthy();
  });

  it.each([
    ['none at all', [], 'There are no qualifications yet.', 0],
    ['ended ones only', [CAROL_ENDED], 'Nobody has a current qualification.', 1],
  ] as const)(
    'shows nothing to filter or to press before it is known what there is: %s',
    async (_, all, said, filters) => {
      const answer = qualificationsAnswer(all);
      const path = `GET ${PATH}`;
      renderApp(
        '/o/a/equipment/qualifications',
        world({
          more: {
            // The question whether there are ended ones takes longest.
            [path]: async (request) => {
              await new Promise((resolve) => setTimeout(resolve, request.query.get('limit') === '1' ? 60 : 30));
              return answer(request);
            },
          },
        }),
      );
      const seen = new Set<string>();
      const watch = () => {
        const boxes = screen.queryAllByRole('checkbox', { name: 'Show ended ones too' }).length;
        const buttons = screen.queryAllByRole('button', { name: 'Give a qualification' }).length;
        if (!screen.queryByText(said)) seen.add(`${boxes} ${buttons}`);
      };
      const watcher = new MutationObserver(watch);
      watcher.observe(document.body, { childList: true, subtree: true });
      await screen.findByText(said);
      watcher.disconnect();
      expect([...seen]).toEqual(['0 0']);
      expect(screen.queryAllByRole('checkbox', { name: 'Show ended ones too' })).toHaveLength(filters);
      await waitFor(() => expect(screen.getAllByRole('button', { name: 'Give a qualification' })).toHaveLength(1));
    },
  );

  it('keeps its filters, and the focus in them, when the ended ones are hidden again', async () => {
    await open(world({ all: [CAROL_ENDED] }));
    const box = screen.getByRole('checkbox', { name: 'Show ended ones too' });
    box.focus();
    fireEvent.click(box);
    expect(await region('All qualifications').findByText('Carol')).toBeTruthy();
    fireEvent.click(box);
    expect(await region('All qualifications').findByText('Nobody has a current qualification.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Show ended ones too' })).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it('says that every one ends soon when all of them are in the list above', async () => {
    await open(world({ all: [ANNA_MICROSCOPE] }));
    expect(await region('Ending in the next 30 days').findByText('Anna')).toBeTruthy();
    const all = region('All qualifications');
    expect(all.queryByText('Anna')).toBeNull();
    expect(all.getByText('Every one ends in the next 30 days: they are above.')).toBeTruthy();
    expect(all.queryByText('There are no qualifications yet.')).toBeNull();
  });

  it('shows the ended ones on request, marked by Equipment’s day, never the browser’s', async () => {
    const { api } = await open();
    expect(region('All qualifications').queryByText('Carol')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show ended ones too' }));
    const all = region('All qualifications');
    await all.findByText('Carol');
    expect(lastList(api, false).query.has('current')).toBe(false);
    const [carol, bob] = bodyRows(all);
    // Its last day was March 31: over in Berlin, though not yet in the browser's zone; shown as the date it is.
    expect(cells(carol as HTMLElement).slice(0, 3)).toEqual([
      'Carol',
      'InstrumentsWhole category',
      'until Mar 31, 2027 Ended',
    ]);
    expect(cells(bob as HTMLElement)[2]).toBe('no end');
    expect(cells(bodyRows(region('Ending in the next 30 days'))[0] as HTMLElement)[2]).toBe('until Apr 20, 2027');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show ended ones too' }));
    await waitFor(() => expect(region('All qualifications').queryByText('Carol')).toBeNull());
    expect(lastList(api, false).query.get('current')).toBe('true');
  });

  it('names a person the organization no longer has as a former member', async () => {
    await open(world({ all: [{ ...BOB_LOANS, user_id: 'u-gone' }] }));
    expect(await region('All qualifications').findByText('Former member')).toBeTruthy();
  });

  it('reads 100 at a time, and the next 100 with “Show more”', async () => {
    const many = Array.from({ length: 150 }, (_, index) => ({
      ...BOB_LOANS,
      id: `q-${String(index).padStart(3, '0')}`,
    }));
    const { api } = await open(world({ all: many }));
    const all = region('All qualifications');
    await waitFor(() => expect(bodyRows(all)).toHaveLength(100));
    fireEvent.click(all.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows(region('All qualifications'))).toHaveLength(150));
    expect(lastList(api, false).query.get('cursor')).toBe('100');
    expect(region('All qualifications').queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('says what went wrong reading them, with “Try again”', async () => {
    let calls = 0;
    const answer = qualificationsAnswer([BOB_LOANS]);
    const api = world({
      more: {
        'GET /api/v1/plugins/products/equipment/qualifications': (request) => {
          calls += 1;
          return calls <= 2 ? refused(403, 'forbidden') : answer(request);
        },
      },
    });
    renderApp('/o/a/equipment/qualifications', api);
    // Both lists are refused, each at its own time.
    const retry = () => screen.getAllByRole('button', { name: 'Try again' });
    await waitFor(() => expect(retry()).toHaveLength(2));
    for (const button of retry()) fireEvent.click(button);
    expect(await region('All qualifications').findByText('Bob')).toBeTruthy();
  });
});

describe('the filters', () => {
  it('filters by person, by category and by item, in the address', async () => {
    const view = await open();
    fireEvent.change(screen.getByRole('combobox', { name: 'Person' }), { target: { value: 'Ann' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Anna' }));
    await waitFor(() => expect(lastList(view.api, false).query.get('user_id')).toBe('u-anna'));
    expect(lastList(view.api, true).query.get('user_id')).toBe('u-anna');
    expect(view.location()).toBe('/o/a/equipment/qualifications?user=u-anna');
    expect(screen.getByText('Anna', { selector: '[data-chosen] *' })).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Category or item' }), { target: { value: 'rt-loan' } });
    await waitFor(() => expect(lastList(view.api, false).query.get('target_id')).toBe('rt-loan'));

    const filters = within(screen.getByRole('group', { name: 'Filters' }));
    fireEvent.change(filters.getByRole('combobox', { name: 'Find an item' }), { target: { value: 'micro' } });
    fireEvent.click(screen.getByRole('option', { name: /^Microscope/ }));
    await waitFor(() => expect(lastList(view.api, false).query.get('target_id')).toBe('r-microscope'));
    expect((screen.getByRole('combobox', { name: 'Category or item' }) as HTMLSelectElement).value).toBe(
      'r-microscope',
    );
    expect(view.location()).toBe('/o/a/equipment/qualifications?user=u-anna&target=r-microscope');

    fireEvent.click(screen.getByRole('button', { name: 'Show everyone' }));
    await waitFor(() => expect(lastList(view.api, false).query.has('user_id')).toBe(false));
    fireEvent.change(screen.getByRole('combobox', { name: 'Category or item' }), { target: { value: '' } });
    await waitFor(() => expect(lastList(view.api, false).query.has('target_id')).toBe(false));
  });

  it('opens with the filters a link names, the person by name', async () => {
    const { api } = await open(world(), '/o/a/equipment/qualifications?user=u-carol&target=rt-instrument&ended=1');
    expect(await screen.findByText('Carol', { selector: '[data-chosen] *' })).toBeTruthy();
    const query = lastList(api, false).query;
    expect([query.get('user_id'), query.get('target_id'), query.has('current')]).toEqual([
      'u-carol',
      'rt-instrument',
      false,
    ]);
    expect((screen.getByRole('checkbox', { name: 'Show ended ones too' }) as HTMLInputElement).checked).toBe(true);
  });
});

it('has its button beside the title, as every page has', async () => {
  await open();
  const head = screen.getByRole('heading', { level: 1, name: 'Qualifications' }).parentElement?.parentElement;
  expect(within(head as HTMLElement).getByRole('button', { name: 'Give a qualification' })).toBeTruthy();
});

it('has no button while it can’t read the items, which its dialog offers', async () => {
  const refuse: Handler = () => refused(503, 'unavailable');
  renderApp('/o/a/equipment/qualifications', world({ more: { [RESOURCES]: refuse } }));
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Give a qualification' })).toBeNull();
});

async function giveDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Give a qualification' }));
  const dialog = await screen.findByRole('dialog', { name: 'Give a qualification' });
  return within(dialog);
}

async function pickPerson(dialog: ReturnType<typeof within>, name: string) {
  fireEvent.change(dialog.getByRole('combobox', { name: 'Person' }), { target: { value: name.slice(0, 3) } });
  fireEvent.click(await screen.findByRole('option', { name }));
}

describe('giving a qualification', () => {
  it('gives one for an item, until a last day, and shows it in its list with the focus on it', async () => {
    const posted = vi.fn((_: FakeRequest) => json({ ...ANNA_MICROSCOPE, id: 'q-new', valid_until: '2027-06-30' }, 201));
    const { api } = await open(world({ more: { 'POST /api/v1/plugins/products/equipment/qualifications': posted } }));
    const before = lists(api).length;
    const dialog = await giveDialog();
    await pickPerson(dialog, 'Anna');
    expect(dialog.getByText('Anna')).toBeTruthy();
    fireEvent.change(dialog.getByRole('combobox', { name: 'Find an item' }), { target: { value: 'micro' } });
    fireEvent.click(screen.getByRole('option', { name: /^Microscope/ }));
    expect((dialog.getByRole('combobox', { name: 'Qualified for' }) as HTMLSelectElement).value).toBe('r-microscope');
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-06-30' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await screen.findByText('Given: Anna, Microscope.')).toBeTruthy();
    expect(posted.mock.calls[0]?.[0].body).toEqual({
      user_id: 'u-anna',
      target_kind: 'item',
      target_id: 'r-microscope',
      valid_until: '2027-06-30',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    // On top of the list it belongs to, and the lists weren't read again for it.
    const [first] = bodyRows(region('All qualifications'));
    expect(cells(first as HTMLElement).slice(0, 3)).toEqual(['Anna', 'MicroscopeInstruments', 'until Jun 30, 2027']);
    await waitFor(() => expect(first?.contains(document.activeElement)).toBe(true));
    expect(lists(api).length).toBe(before);
  });

  it('gives the first from the page that has none, and shows its lists then', async () => {
    const given = { ...BOB_LOANS, id: 'q-first' };
    renderApp('/o/a/equipment/qualifications', world({ all: [], more: { [`POST ${PATH}`]: () => json(given, 201) } }));
    await screen.findByText('There are no qualifications yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Give a qualification' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Give a qualification' }));
    fireEvent.change(dialog.getByRole('combobox', { name: 'Person' }), { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
    fireEvent.change(dialog.getByRole('combobox', { name: 'Qualified for' }), {
      target: { value: BOB_LOANS.target_id },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const row = (await region('All qualifications').findByText('Bob')).closest('tr') as HTMLElement;
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    expect(screen.queryByText('There are no qualifications yet.')).toBeNull();
    // Beside the title now, as over every list that holds something.
    expect(screen.getAllByRole('button', { name: 'Give a qualification' })).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: 'Show ended ones too' })).toBeTruthy();
  });

  it('with a mouse, takes the only item found with Enter, and a last day typed key by key', async () => {
    mouse();
    const posted = vi.fn((_: FakeRequest) =>
      json({ ...ANNA_MICROSCOPE, id: 'q-new', target_id: 'r-old', valid_until: '2027-06-30' }, 201),
    );
    await open(world({ more: { 'POST /api/v1/plugins/products/equipment/qualifications': posted } }));
    const dialog = await giveDialog();
    await pickPerson(dialog, 'Anna');
    await choose(dialog.getByRole('combobox', { name: 'Qualified for' }), 'Loan items');
    const find = dialog.getByRole('combobox', { name: 'Find an item' });
    // Of several, Enter takes none: the person says which.
    fireEvent.change(find, { target: { value: 'micro' } });
    expect(await screen.findAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(chosen(dialog.getByRole('combobox', { name: 'Qualified for' }))).toBe('Loan items');
    fireEvent.change(find, { target: { value: 'old micro' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(chosen(dialog.getByRole('combobox', { name: 'Qualified for' }))).toBe('Old microscope');
    expect(posted).not.toHaveBeenCalled(); // Enter picked, and sent nothing
    await setDay(dialog.getByLabelText('Last day'), '2027-06-30');
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await screen.findByText('Given: Anna, Old microscope.')).toBeTruthy();
    expect(posted.mock.calls.map(([request]) => request.body)).toEqual([
      { user_id: 'u-anna', target_kind: 'item', target_id: 'r-old', valid_until: '2027-06-30' },
    ]);
  });

  it('gives one for a whole category without an end', async () => {
    const posted = vi.fn((_: FakeRequest) => json({ ...BOB_LOANS, id: 'q-new' }, 201));
    await open(world({ more: { 'POST /api/v1/plugins/products/equipment/qualifications': posted } }));
    const dialog = await giveDialog();
    await pickPerson(dialog, 'Bob');
    fireEvent.change(dialog.getByRole('combobox', { name: 'Qualified for' }), { target: { value: 'rt-loan' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await screen.findByText('Given: Bob, Loan items.')).toBeTruthy();
    expect(posted.mock.calls[0]?.[0].body).toEqual({ user_id: 'u-bob', target_kind: 'category', target_id: 'rt-loan' });
  });

  it('says what is missing at its field, and sends nothing', async () => {
    const posted = vi.fn((_: FakeRequest) => json(BOB_LOANS, 201));
    await open(world({ more: { 'POST /api/v1/plugins/products/equipment/qualifications': posted } }));
    const dialog = await giveDialog();
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await dialog.findByText('Find the person to qualify.')).toBeTruthy();
    expect(dialog.getByText('Choose a category or find an item.')).toBeTruthy();
    expect(posted).not.toHaveBeenCalled();
  });

  it('says a person the organization no longer has at the person', async () => {
    const api = world({
      more: {
        'POST /api/v1/plugins/products/equipment/qualifications': () =>
          refused(422, 'validation_failed', {
            errors: [{ code: 'reference.not_found', path: ['body', 'user_id'], params: { id: 'u-anna' } }],
          }),
      },
    });
    await open(api);
    const dialog = await giveDialog();
    await pickPerson(dialog, 'Anna');
    fireEvent.change(dialog.getByRole('combobox', { name: 'Qualified for' }), { target: { value: 'rt-loan' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await dialog.findByText('This person can’t be found any more.')).toBeTruthy();
  });

  it('says that one exists already, with a link that shows it, ended or not', async () => {
    const view = await open(
      world({
        more: {
          'POST /api/v1/plugins/products/equipment/qualifications': () => refused(409, 'products.qualification_exists'),
        },
      }),
    );
    const dialog = await giveDialog();
    await pickPerson(dialog, 'Carol');
    fireEvent.change(dialog.getByRole('combobox', { name: 'Qualified for' }), { target: { value: 'rt-instrument' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Give' }));
    expect(await dialog.findByText('This person already has this qualification: change its end instead.')).toBeTruthy();
    // What was entered is lost on the way there: the dialog asks once.
    fireEvent.click(dialog.getByRole('link', { name: 'Show it' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(view.location()).toBe('/o/a/equipment/qualifications?user=u-carol&target=rt-instrument&ended=1');
    expect(await region('All qualifications').findByText('Carol')).toBeTruthy();
    expect(bodyRows(region('All qualifications'))).toHaveLength(1);
  });
});

/** Review focus: one booking ahead that the qualification no longer covers stays, and the page says so. */
const ONE_AHEAD =
  'Anna has 1 booking ahead that this no longer covers. It stays; moving or extending it is checked again.';
const NOT_COVERED = {
  en: { one: `Saved. ${ONE_AHEAD}`, removed: `Removed. ${ONE_AHEAD}` },
  de: {
    one:
      'Gespeichert. Anna hat 1 Buchung in der Zukunft, die diese Einweisung nicht mehr abdeckt. Sie bleibt bestehen; ' +
      'wird sie verschoben oder verlängert, wird das erneut geprüft.',
    removed:
      'Entfernt. Anna hat 1 Buchung in der Zukunft, die diese Einweisung nicht mehr abdeckt. Sie bleibt bestehen; ' +
      'wird sie verschoben oder verlängert, wird das erneut geprüft.',
  },
} as const;

const TEXTS = {
  en: {
    all: 'All qualifications',
    soon: 'Ending in the next 30 days',
    change: 'Change the last day',
    last: 'Last day',
    save: 'Save',
    remove: 'Remove',
    yes: 'Yes, remove it',
    ended: 'Show ended ones too',
    give: 'Give a qualification',
    submit: 'Give',
    find: 'Find an item',
  },
  de: {
    all: 'Alle Einweisungen',
    soon: 'Enden in den nächsten 30 Tagen',
    last: 'Letzter Tag',
    ended: 'Auch beendete anzeigen',
    give: 'Einweisung erteilen',
    submit: 'Erteilen',
    find: 'Gegenstand suchen',
    change: 'Letzten Tag ändern',
    save: 'Speichern',
    remove: 'Entfernen',
    yes: 'Ja, entfernen',
  },
} as const;

describe('changing and removing one', () => {
  it.each(['en', 'de'] as const)(
    'ends one before the person’s booking next month ends: says the booking isn’t covered, and stays (%s)',
    async (language) => {
      const patched = vi.fn((request: FakeRequest) =>
        json({ ...ANNA_MICROSCOPE, ...(request.body as object), future_bookings: 1 }),
      );
      const text = TEXTS[language];
      renderApp(
        '/o/a/equipment/qualifications',
        world({
          language,
          more: { 'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': patched },
        }),
      );
      const soon = within(await screen.findByRole('region', { name: text.soon }));
      await soon.findByText('Anna');
      const anna = bodyRows(soon)[0] as HTMLElement;
      fireEvent.click(within(anna).getByRole('button', { name: text.change }));
      const dialog = within(await screen.findByRole('dialog', { name: text.change }));
      const field = dialog.getByLabelText(text.last) as HTMLInputElement;
      expect([field.type, field.value]).toEqual(['date', '2027-04-20']);
      fireEvent.change(field, { target: { value: '2027-04-10' } });
      fireEvent.click(dialog.getByRole('button', { name: text.save }));
      expect(await screen.findByText(NOT_COVERED[language].one)).toBeTruthy();
      expect(patched.mock.calls[0]?.[0].params.qualification_id).toBe('q-anna');
      expect(patched.mock.calls[0]?.[0].body).toEqual({ valid_until: '2027-04-10' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    },
  );

  it('with a mouse, takes a last day typed key by key, and none once it is cleared', async () => {
    mouse();
    const patched = vi.fn((request: FakeRequest) =>
      json({ ...ANNA_MICROSCOPE, ...(request.body as object), future_bookings: 0 }),
    );
    await open(
      world({ more: { 'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': patched } }),
    );
    const change = async () => {
      await region('Ending in the next 30 days').findByText('Anna');
      const anna = bodyRows(region('Ending in the next 30 days'))[0] as HTMLElement;
      fireEvent.click(within(anna).getByRole('button', { name: 'Change the last day' }));
      return within(await screen.findByRole('dialog', { name: 'Change the last day' }));
    };
    let dialog = await change();
    await setDay(dialog.getByLabelText('Last day'), '2027-04-10');
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await change();
    fireEvent.click(dialog.getByRole('button', { name: 'Clear' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toHaveBeenCalledTimes(2));
    expect(patched.mock.calls.map(([request]) => request.body)).toEqual([
      { valid_until: '2027-04-10' },
      { valid_until: null },
    ]);
  });

  it('moves one to the list it belongs to now, with the focus on it', async () => {
    const { api } = await open(
      world({
        more: {
          'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': (request) =>
            json({ ...ANNA_MICROSCOPE, ...(request.body as object), future_bookings: 0 }),
        },
      }),
    );
    await region('Ending in the next 30 days').findByText('Anna');
    const before = lists(api).length;
    const end = async (list: string, day: string) => {
      const anna = region(list).getByText('Anna').closest('tr') as HTMLElement;
      fireEvent.click(within(anna).getByRole('button', { name: 'Change the last day' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Change the last day' }));
      fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: day } });
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    await end('Ending in the next 30 days', '2027-12-31');
    expect(region('Ending in the next 30 days').queryByText('Anna')).toBeNull();
    const row = region('All qualifications').getByText('Anna').closest('tr') as HTMLElement;
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    // One that ended yesterday is in neither, as those aren't shown: the line that says so has the focus.
    await end('All qualifications', '2027-03-31');
    expect(screen.queryByText('Anna')).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
    expect(lists(api).length).toBe(before);
  });

  it('counts several bookings in the plural, and gives an end back by leaving the day empty', async () => {
    const patched = vi.fn((_: FakeRequest) => json({ ...ANNA_MICROSCOPE, valid_until: null, future_bookings: 2 }));
    await open(
      world({ more: { 'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': patched } }),
    );
    await region('Ending in the next 30 days').findByText('Anna');
    const anna = bodyRows(region('Ending in the next 30 days'))[0] as HTMLElement;
    fireEvent.click(within(anna).getByRole('button', { name: 'Change the last day' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Change the last day' }));
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'Saved. Anna has 2 bookings ahead that this no longer covers. ' +
          'They stay; moving or extending them is checked again.',
      ),
    ).toBeTruthy();
    expect(patched.mock.calls[0]?.[0].body).toEqual({ valid_until: null });
  });

  it('changes or removes nobody’s before the page can say whose it is', async () => {
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = world({
      all: [ANNA_MICROSCOPE],
      more: {
        'GET /api/v1/principals': async () => {
          await waiting;
          return json([{ kind: 'user', id: 'u-anna', name: 'Anna', known: true }]);
        },
        'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': () =>
          json({ ...ANNA_MICROSCOPE, future_bookings: 1 }),
      },
    });
    await open(api);
    const soon = region('Ending in the next 30 days');
    const press = (name: string) => fireEvent.click(soon.getByRole('button', { name }));
    press('Remove');
    // Never “Remove ’s qualification for Microscope?”.
    expect(soon.queryByText(/’s qualification for Microscope/)).toBeNull();
    press('Change the last day');
    expect(screen.queryByRole('dialog')).toBeNull();
    answer();
    await soon.findByText('Anna');
    press('Change the last day');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Anna · Microscope')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(NOT_COVERED.en.one)).toBeTruthy();
  });

  it('says “Saved.” alone when every booking ahead is still covered', async () => {
    await open(
      world({
        more: {
          'PATCH /api/v1/plugins/products/equipment/qualifications/{qualification_id}': () =>
            json({ ...ANNA_MICROSCOPE, future_bookings: 0 }),
        },
      }),
    );
    await region('Ending in the next 30 days').findByText('Anna');
    fireEvent.click(
      within(bodyRows(region('Ending in the next 30 days'))[0] as HTMLElement).getByRole('button', {
        name: 'Change the last day',
      }),
    );
    await screen.findByRole('dialog', { name: 'Change the last day' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it.each(['en', 'de'] as const)(
    'removes one after one question, and says what it leaves uncovered (%s)',
    async (language) => {
      const removed = vi.fn((_: FakeRequest) => json({ future_bookings: 1 }));
      const text = TEXTS[language];
      renderApp(
        '/o/a/equipment/qualifications',
        world({
          language,
          more: { 'DELETE /api/v1/plugins/products/equipment/qualifications/{qualification_id}': removed },
        }),
      );
      const soon = within(await screen.findByRole('region', { name: text.soon }));
      await soon.findByText('Anna');
      const anna = bodyRows(soon)[0] as HTMLElement;
      fireEvent.click(within(anna).getByRole('button', { name: text.remove }));
      expect(removed).not.toHaveBeenCalled();
      fireEvent.click(within(anna).getByRole('button', { name: text.yes }));
      expect(await screen.findByText(NOT_COVERED[language].removed)).toBeTruthy();
      expect(removed.mock.calls[0]?.[0].params.qualification_id).toBe('q-anna');
    },
  );

  it('says “Removed.” alone when nothing ahead needed it', async () => {
    await open(
      world({
        more: {
          'DELETE /api/v1/plugins/products/equipment/qualifications/{qualification_id}': () =>
            json({ future_bookings: 0 }),
        },
      }),
    );
    await region('All qualifications').findByText('Bob');
    const bob = bodyRows(region('All qualifications'))[0] as HTMLElement;
    fireEvent.click(within(bob).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(bob).getByRole('button', { name: 'Yes, remove it' }));
    expect(await screen.findByText('Removed.')).toBeTruthy();
  });

  it('says why a removal was refused', async () => {
    await open(
      world({
        more: {
          'DELETE /api/v1/plugins/products/equipment/qualifications/{qualification_id}': () =>
            refused(404, 'products.not_a_qualification'),
        },
      }),
    );
    await region('All qualifications').findByText('Bob');
    const bob = bodyRows(region('All qualifications'))[0] as HTMLElement;
    fireEvent.click(within(bob).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(bob).getByRole('button', { name: 'Yes, remove it' }));
    expect((await screen.findByRole('alert')).textContent).toBe('There’s no such qualification.');
  });
});

describe('the page', () => {
  it.each(['en', 'de'] as const)('says none of the engine’s words, its dialogs open too (%s)', async (language) => {
    const text = TEXTS[language];
    renderApp('/o/a/equipment/qualifications', world({ language }));
    await screen.findByText('Bob');
    fireEvent.click(screen.getByRole('checkbox', { name: text.ended }));
    await screen.findByText('Carol');
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: text.give }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('combobox', { name: text.find }), { target: { value: 'o' } });
    fireEvent.click(within(dialog).getByRole('button', { name: text.submit }));
    await within(dialog).findAllByText(/./, { selector: '.field-error' });
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it('lays out for a phone: its lists turn into cards, its filters stack', async () => {
    await open();
    const list = within(screen.getByRole('region', { name: 'All qualifications' })).getByRole('table');
    const cells = within(list).getAllByRole('cell');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell.getAttribute('data-label')).toBeTruthy();
    const filters = getComputedStyle(screen.getByRole('group', { name: 'Filters' }));
    expect(filters.display).toBe('grid');
    expect(filters.gridTemplateColumns).toMatch(/^repeat\(auto-fit, minmax\(min\(\d+rem, 100%\), 1fr\)\)$/);
  });
});
