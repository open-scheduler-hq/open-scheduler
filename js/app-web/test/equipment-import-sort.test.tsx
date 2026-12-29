/**
 * Importing a file whose rows go to several categories (`?import=all`, M10 spec §6.3), above all the asset report of
 * Snipe-IT, chosen as it was exported: its columns recognized, what is about people neither offered nor sent, archived
 * assets left out, its categories matched or made, its locations found in the tree or added, and the same file again
 * changing the items it made. The files are made up; the import's answers are canned, one row like the other.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readCsv } from '../src/people/csv';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { resourceTypeOut } from './admin';
import { chosen, choose as pick } from './controls';
import { ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { type FakeRequest, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());

const PAGE = '/o/a/equipment/catalogue';
const SERIAL = { key: 'serial_number', label: 'Serial number', type: 'text' as const };
const TYPES = [
  resourceTypeOut({ id: 'rt-instrument', name: 'Instruments', field_defs: [SERIAL] }),
  resourceTypeOut({ id: 'rt-loan', name: 'Loan items', field_defs: [SERIAL] }),
  resourceTypeOut({ id: 'rt-room', name: 'Meeting rooms' }),
];

type PartIn = { category_id?: string; new_category?: { name: string; preset: string }; csv: string };
interface PartsIn {
  parts: PartIn[];
  dry_run?: boolean;
}

/** Answers every row of every part as new, or as `outcome` says by its cells. */
function importer(outcome: (cells: ReadonlyMap<string, string>) => string = () => 'create') {
  return (request: FakeRequest) => {
    const body = request.body as PartsIn;
    const parts = body.parts.map((part) => {
      const table = readCsv(part.csv);
      return {
        category_id: part.category_id ?? null,
        rows: (table?.rows ?? []).map((raw, index) => {
          const said = outcome(new Map(table?.header.map((key, at) => [key, raw[at] ?? ''])));
          const errors = said === 'error' ? [{ code: 'field.required', column: 'name', params: { key: 'name' } }] : [];
          return { row: index + 1, outcome: said, resource_id: null, errors };
        }),
      };
    });
    const clean = parts.every((part) => part.rows.every((row) => row.outcome !== 'error'));
    return json({ applied: clean && body.dry_run !== true, parts });
  };
}

function world(options: { language?: 'en' | 'de'; importer?: ReturnType<typeof importer>; more?: object } = {}) {
  return adminWorld({
    language: options.language ?? 'en',
    more: {
      'GET /api/v1/resource-types': () => json({ items: TYPES, next_cursor: null }),
      'GET /api/v1/resource-types/{resource_type_id}': (request: FakeRequest) =>
        json(TYPES.find((type) => request.path.endsWith(type.id))),
      'POST /api/v1/plugins/products/equipment/import': options.importer ?? importer(),
      ...options.more,
    },
  });
}

const sent = (api: ReturnType<typeof world>) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/equipment/import'))
    .map((request) => request.body as PartsIn);
/** A part as its category and its file's lines. */
const partOf = (part: PartIn | undefined) => {
  const table = readCsv(part?.csv ?? '');
  return [part?.category_id ?? part?.new_category, table?.header, ...(table?.rows ?? [])];
};

async function chooseFile(text: string, label = 'CSV file') {
  const field = (await screen.findByLabelText(label)) as HTMLInputElement;
  fireEvent.change(field, { target: { files: [new File([text], 'assets.csv', { type: 'text/csv' })] } });
}

const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const list = (name: string | RegExp) => screen.getByRole('combobox', { name });
const box = (name: string | RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

const HEADER = {
  en: 'ID,Company,Asset Name,Asset Tag,Model,Category,Manufacturer,Serial,Purchased,Location,Checked Out,Username,Notes,Status,Deleted,Notes',
  de: 'ID,Firma,Asset Name,Asset Tag,Modell,Kategorie,Hersteller,Seriennummer,Gekauft,Standort,Herausgegeben,Username,Notizen,Status,Gelöscht,Notizen',
};
/** Snipe-IT's report as PHP writes it: a mark, commas, CRLF, quotes after a backslash left single. */
const report = (language: 'en' | 'de' = 'en') =>
  [
    `\u{feff}${HEADER[language]}`,
    '1,Example Ltd,Laptop 7,A-7,"Slim 14\\" X",Laptops,Example Computers,SN7,2025-01-31,Lab,Kim Sample,ksample,knows the PIN,"Ready (deployed)",,Blue sleeve',
    '2,Example Ltd,,A-8,Slim 13,Laptops,Example Computers,`-SN8,2025-01-31,Berlin,,,,"Ready (deployable)",,',
    '3,Example Ltd,Old scope,A-9,Axio,Instruments,Example Optics,SN9,2015-01-31,Lab,,,,"Broken (archived)",,',
    '4,Example Ltd,Scope,A-10,Axio,Instruments,Example Optics,SN10,2024-01-31,Berlin,,,,"Ready (deployable)",,',
    '5,Example Ltd,Gone,A-11,Axio,Instruments,Example Optics,SN11,2024-01-31,Berlin,,,,"Ready (deployable)",2026-01-31 10:00:00,',
    '',
  ].join('\r\n');

describe('Snipe-IT’s asset report, as it was exported', () => {
  it.each(['en', 'de'] as const)('becomes items, sorted into categories and places (%s)', async (language) => {
    const words = {
      en: {
        ...{
          file: 'CSV file',
          next: 'Continue',
          check: 'Check',
          apply: 'Import',
          tag: 'Asset Tag',
          name: 'Asset Name',
        },
        ...{
          category: 'Category',
          place: 'Location',
          serial: 'Serial',
          model: 'Model',
          id: 'ID',
          leaveOut: 'Leave out',
        },
        ...{ people: /^Never imported, because they’re about people: Checked Out, Username, Notes\.$/ },
        ...{ found: /^This file comes from Snipe-IT\./, atTop: 'As sites', add: 'Add them', kind: 'Loan items' },
        ...{ newCategory: 'New category: Loan items', summary: '3 new, 0 changed, 0 unchanged.' },
        ...{ made: 'New category: Laptops.', placed: 'New in the tree: Main / Berlin.', inside: 'Inside Main' },
        ...{ left: '2 rows are left out.', done: '3 added, 0 changed.', settings: 'Change them in Settings' },
        ...{ described: 'Model: Slim 14\\" X\nManufacturer: Example Computers\nBlue sleeve' },
        ...{ others: '3 other columns', deleted: 'Also the deleted ones (1)' },
      },
      de: {
        ...{ file: 'CSV-Datei', next: 'Weiter', check: 'Prüfen', apply: 'Importieren', tag: 'Asset Tag' },
        ...{ name: 'Asset Name', category: 'Kategorie', place: 'Standort', serial: 'Seriennummer', model: 'Modell' },
        ...{ id: 'ID', leaveOut: 'Auslassen', found: /^Diese Datei kommt aus Snipe-IT\./, atTop: 'Als Standorte' },
        ...{ people: /^Werden nie importiert, weil .*: Herausgegeben, Username, Notizen\.$/, kind: 'Leihgeräte' },
        ...{ add: 'Orte hinzufügen', newCategory: 'Neue Kategorie: Leihgeräte', inside: 'In Main' },
        ...{ summary: '3 neu, 0 geändert, 0 unverändert.', made: 'Neue Kategorie: Laptops.' },
        ...{ placed: 'Neu im Baum: Main / Berlin.', left: '2 Zeilen werden ausgelassen.' },
        ...{ done: '3 hinzugefügt, 0 geändert.', settings: 'In den Einstellungen ändern' },
        ...{ described: 'Modell: Slim 14\\" X\nHersteller: Example Computers\nBlue sleeve' },
        ...{ others: '3 weitere Spalten', deleted: 'Auch die gelöschten (1)' },
      },
    }[language];
    const api = world({ language });
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile(report(language), words.file);

    expect(await screen.findByText(words.found)).toBeTruthy();
    expect(chosen(list(words.tag))).toBe('ID');
    expect(chosen(list(words.name))).toBe('Name');
    expect((list(words.category) as HTMLSelectElement).value).toBe('category');
    expect((list(words.place) as HTMLSelectElement).value).toBe('path');
    expect((list(words.serial) as HTMLSelectElement).value).toBe('field.serial_number');
    expect((list(words.model) as HTMLSelectElement).value).toBe('description');
    // What is about the person who has it can't be chosen at all; what the import makes nothing of is folded away.
    expect(screen.getByText(words.people)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Username' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: words.others }));
    expect(chosen(await screen.findByRole('combobox', { name: words.id }))).toBe(words.leaveOut);
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);

    await press(words.next);
    expect(await screen.findByRole('checkbox', { name: 'Ready (deployable) (3)' })).toBeTruthy();
    expect(box('Ready (deployed) (1)').checked).toBe(true);
    expect(box('Broken (archived) (1)').checked).toBe(false);
    expect(box(words.deleted).checked).toBe(false);
    expect(chosen(list('Instruments (1)'))).toBe('Instruments');
    expect(chosen(list('Laptops (2)'))).toBe(words.newCategory);
    expect(chosen(list(words.add))).toBe(words.atTop);
    await pick(list(words.add), words.inside);
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);

    await press(words.check);
    expect(await screen.findByText(words.summary)).toBeTruthy();
    for (const said of [words.made, words.placed, words.left]) expect(screen.getByText(said)).toBeTruthy();
    const [check] = sent(api);
    expect(check?.dry_run).toBe(true);
    expect(check?.parts.map(partOf)).toEqual([
      [
        { name: 'Laptops', preset: 'loan', language },
        ['external_id', 'name', 'path', 'description', 'field.serial_number'],
        ['A-7', 'Laptop 7', 'Main / Lab', words.described, 'SN7'],
        ['A-8', 'A-8', 'Main / Berlin', expect.stringContaining('Slim 13'), '-SN8'],
      ],
      [
        'rt-instrument',
        ['external_id', 'name', 'path', 'description', 'field.serial_number'],
        ['A-10', 'Scope', 'Main / Berlin', expect.stringContaining('Axio'), 'SN10'],
      ],
    ]);
    for (const personal of ['Kim', 'ksample', 'PIN', '2025-01-31']) {
      expect(JSON.stringify(check)).not.toContain(personal);
    }
    // Each row by its line in the file.
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual(['2', '3', '5']);
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);

    await press(words.apply);
    expect(await screen.findByText(words.done)).toBeTruthy();
    expect(sent(api)[1]).toEqual({ parts: check?.parts });
    expect(screen.getByRole('link', { name: words.settings }).getAttribute('href')).toBe('/o/a/equipment/settings');
  });

  it('takes what the person ticks and picks instead', async () => {
    const api = world();
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile(report());
    await press('Continue');
    expect(
      await screen.findByText(/^What is gone or can’t be lent starts out unticked: .* Tick a status/),
    ).toBeTruthy();
    fireEvent.click(box('Broken (archived) (1)'));
    fireEvent.click(box('Also the deleted ones (1)'));
    await pick(list('Laptops (2)'), 'Leave out');
    await pick(list('Instruments (3)'), 'New category: Meeting rooms');
    await pick(list('Add them'), 'Don’t add them: their new items go to the top level');
    await press('Check');
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    const [part, ...others] = sent(api)[0]?.parts ?? [];
    expect(others).toEqual([]);
    expect(part?.new_category).toMatchObject({ name: 'Instruments', preset: 'room' });
    const table = readCsv(part?.csv ?? '');
    expect(table?.rows.map((row) => row[0])).toEqual(['A-9', 'A-10', 'A-11']);
    expect(table?.rows.map((row) => row[2])).toEqual(['Main / Lab', '', '']);
    // A room has no serial number: it goes to the description, so nothing is lost.
    expect(table?.rows[0]?.[3]).toContain('Serial: SN9');
    // Back from the check, what was chosen is still chosen.
    await press('Back to categories and places');
    expect(chosen(await screen.findByRole('combobox', { name: 'Laptops (2)' }))).toBe('Leave out');
    expect(box('Broken (archived) (1)').checked).toBe(true);
  });

  it('chosen again changes its items, each in the category it is in', async () => {
    const [instrument, loan] = ADMIN_RESOURCES;
    const there = [
      { ...instrument, external_id: 'A-10', name: 'Scope' },
      { ...loan, external_id: 'A-8', name: 'The spare laptop' },
    ] as typeof ADMIN_RESOURCES;
    const api = world({
      importer: importer(() => 'update'),
      more: { 'GET /api/v1/resources': resourcesAnswer(there) },
    });
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile(report());
    await press('Continue');
    // Its items' category is another one's name now: no category is made anew.
    expect(chosen(await screen.findByRole('combobox', { name: 'Laptops (2)' }))).toBe('Loan items');
    await press('Check');
    expect(await screen.findByText('0 new, 3 changed, 0 unchanged.')).toBeTruthy();
    const parts = sent(api)[0]?.parts ?? [];
    expect(parts.map((part) => part.category_id)).toEqual(['rt-loan', 'rt-instrument']);
    // A row without a name leaves the item the one it was given here.
    expect(readCsv(parts[0]?.csv ?? '')?.rows[1]?.slice(0, 2)).toEqual(['A-8', 'The spare laptop']);
  });

  it('also opens in a category, where rows without one go', async () => {
    const api = world();
    renderApp(`${PAGE}?import=rt-loan`, api);
    await chooseFile('Asset Tag,Model,Category,Status\nT-1,Tripod,,Ready\nT-2,Zoom,Instruments,Lost/Stolen\n');
    await press('Continue');
    expect(chosen(await screen.findByRole('combobox', { name: 'Without a category (1)' }))).toBe('Loan items');
    expect(box('Lost/Stolen (1)').checked).toBe(false);
    await press('Check');
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.parts.map(partOf)).toEqual([
      ['rt-loan', ['external_id', 'name', 'description'], ['T-1', 'T-1', 'Tripod']],
    ]);
  });

  it.each([
    ['nothing tells whose they are', 'Checked Out,Notes', 'Kim Sample,likes blue'],
    ['they stand where the report has the person’s', 'Notes,Status', 'likes blue,Ready (deployed)'],
  ])('says so when its only notes may be a person’s, and leaves them out: %s', async (_, header, cells) => {
    const api = world();
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile(`Asset Tag,Model,Serial,Category,${header}\nT-1,Tripod,S1,Instruments,${cells}\n`);
    expect(await screen.findByText(/^“Notes” may be about the person who has the asset/)).toBeTruthy();
    expect(chosen(list('Notes'))).toBe('Leave out');
    await press('Continue');
    await press('Check');
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(JSON.stringify(sent(api))).toContain('Tripod');
    expect(JSON.stringify(sent(api))).not.toContain('likes blue');
  });
});

describe('any other file with categories', () => {
  it('is sorted too, and one without them goes to the category chosen', async () => {
    const api = world();
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile('Name;Kategorie;Serial number\nTripod;loan items;S1\nBeamer;AV;S2\n');
    expect((await screen.findByRole('combobox', { name: 'Kategorie' })) as HTMLSelectElement).toHaveProperty(
      'value',
      'category',
    );
    expect(screen.queryByText(/Snipe-IT/)).toBeNull();
    await press('Continue');
    expect(chosen(await screen.findByRole('combobox', { name: 'loan items (1)' }))).toBe('Loan items');
    expect(chosen(list('AV (1)'))).toBe('New category: Loan items');
    await press('Back to the columns');

    await pick(await screen.findByRole('combobox', { name: 'Kategorie' }), 'Leave out');
    await press('Continue');
    const all = await screen.findByRole('combobox', { name: 'All 2 items go to' });
    expect(chosen(all)).toBe('Choose a category');
    await press('Check');
    expect(await screen.findByText('Every row is left out. Choose a category for at least one.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
    await pick(all, 'Instruments');
    await press('Check');
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.parts.map((part) => part.category_id)).toEqual(['rt-instrument']);
  });

  it('names a problem’s row by its line, and a refusal as a sentence', async () => {
    const api = world({ importer: importer((cells) => (cells.get('name') === '' ? 'error' : 'create')) });
    renderApp(`${PAGE}?import=all`, api);
    await chooseFile('Name,Category\nTripod,AV\nScope,Instruments\n,AV\n');
    await press('Continue');
    await press('Check');
    expect(await screen.findByText('“Name” is required.')).toBeTruthy();
    const [row, ...others] = screen.getAllByRole('row').slice(1);
    expect(others).toEqual([]);
    expect(within(row as HTMLElement).getAllByRole('cell')[0]?.textContent).toBe('4');
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);

    api.route('POST /api/v1/plugins/products/equipment/import', () =>
      refused(409, 'products.category_name_taken', { params: { name: 'AV' } }),
    );
    await press('Back to categories and places');
    await press('Check');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The name “AV” is in use already. Choose another name.',
    );
  });

  it('says how many rows get an ID, and that the same file would add them again', async () => {
    const said = 'Importing the same file again would add';
    renderApp(`${PAGE}?import=all`, world());
    await chooseFile('ID,Name,Category\nT-1,Tripod,AV\n,Lamp,AV\n,Scope,Instruments\n');
    await press('Continue');
    await press('Check');
    expect(await screen.findByText(`2 rows have no ID and get new ones. ${said} them once more.`)).toBeTruthy();
    await press('Back to categories and places');
    await pick(await screen.findByRole('combobox', { name: 'AV (2)' }), 'Leave out');
    await press('Check');
    expect(await screen.findByText(`1 row has no ID and gets a new one. ${said} it once more.`)).toBeTruthy();
    await press('Choose another file');
    await chooseFile('ID,Name,Category\nT-1,Tripod,AV\n');
    await press('Continue');
    await press('Check');
    expect(await screen.findByText('New category: AV.')).toBeTruthy();
    expect(screen.queryByText(new RegExp(said))).toBeNull();
  });

  it('names the first twenty new places and categories, and how many more there are', async () => {
    renderApp(`${PAGE}?import=all`, world());
    const rows = Array.from({ length: 23 }, (_, at) => `Item ${at + 1},Kind ${at + 1},Shelf ${at + 1}`);
    await chooseFile(['Name,Category,Place', ...rows].join('\n'));
    await press('Continue');
    await press('Check');
    const listed = (word: string) => Array.from({ length: 20 }, (_, at) => `${word} ${at + 1}`).join(', ');
    expect(await screen.findByText(`New in the tree: ${listed('Shelf')} and 3 more.`)).toBeTruthy();
    expect(screen.getByText(`New categories: ${listed('Kind')} and 3 more.`)).toBeTruthy();
    await press('Import');
    expect(await screen.findByText(new RegExp(`^The categories ${listed('Kind')} and 3 more are new,`))).toBeTruthy();
  });

  it('asks which column was meant when there are too many categories', async () => {
    renderApp(`${PAGE}?import=all`, world());
    const rows = Array.from({ length: 101 }, (_, index) => `Item ${index},Kind ${index}`);
    await chooseFile(['Name,Category', ...rows].join('\n'));
    await press('Continue');
    expect(await screen.findByText(/^That is more than 100 different categories or statuses\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
  });
});

it('opens from the Catalogue', async () => {
  renderApp(PAGE, world());
  const link = await screen.findByRole('link', { name: 'Import a CSV file' });
  expect(link.getAttribute('href')).toBe(`${PAGE}?import=all`);
});
