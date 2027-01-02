/**
 * A category's items as a CSV file and back (M10 spec §6.3, §3.13): "Download CSV" writes them in the browser in the
 * UI's language, once every item of the category has an ID; the import (`?import=<category id>`) reads a file here,
 * matches its columns, gives rows without an ID a fresh one, sends only the matched columns for a dry run, says each
 * row's outcome and problems as sentences, by the line of the chosen file, and imports once every row is clean.
 *
 * The fake import below answers canned outcomes: it tests the page, and says nothing of what the server answers. That
 * a downloaded file imports back unchanged is held against the real import: the files the download writes for a fixed
 * tree, and the files the page sends for them, are fixtures in `python/open-scheduler-products/tests/fixtures/`, compared
 * here byte for byte and imported there by `test_equipment_items_csv_roundtrip.py`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import MenuList from '@mui/material/MenuList';
import type { Schemas } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import { readCsv } from '../src/people/csv';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import type { EquipmentCategory } from '../src/products/equipment/data';
import { itemsCsv } from '../src/products/equipment/items-csv';
import { DownloadItemsEntry } from '../src/products/equipment/items-download';
import { buildTree, type EquipmentTree } from '../src/products/equipment/tree';
import { resourceOut, resourceTypeOut } from './admin';
import { choose as chooseIn, chosen, mouse } from './controls';
import { adminWorld, EQUIPMENT_DATA, pageText, resourcesAnswer } from './equipment-admin';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp, renderTree } from './render';

const downloads: { blob: Blob; name: string }[] = [];
/** The category's menu, closed. */
const closed = vi.fn();
vi.mock('@open-scheduler/elements/plugins', async (original) => ({
  ...(await original<object>()),
  saveDownload: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => {
  window.localStorage.clear();
  downloads.length = 0;
  closed.mockClear();
});

const IMPORT = 'POST /api/v1/plugins/products/equipment/items/import';
const IDS = 'POST /api/v1/plugins/products/equipment/categories/{resource_type_id}/ids';
const PAGE = '/o/a/equipment/catalogue';
const IMPORT_PAGE = `${PAGE}?import=rt-loan`;
const LANGUAGES = ['en', 'de'] as const;
type Language = (typeof LANGUAGES)[number];

/** The category's menu, with the download in it. */
const CategoryMenu = (props: { tree: EquipmentTree }) => (
  <MenuList>
    <DownloadItemsEntry category={LOANS} tree={props.tree} close={closed} />
  </MenuList>
);

/** The fixtures the server's round-trip test imports (`tests/fixtures/` of the products package). */
const FIXTURES = join(import.meta.dirname, '..', '..', '..', 'python', 'open-scheduler-products', 'tests', 'fixtures');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const LOAN_TYPE = resourceTypeOut({
  id: 'rt-loan',
  name: 'Loan items',
  field_defs: [
    { key: 'image', label: 'Picture', type: 'image' },
    { key: 'serial_number', label: 'Serial number', type: 'text' },
    { key: 'weight', label: 'Weight', type: 'number' },
    {
      key: 'condition',
      label: 'Condition',
      type: 'select',
      options: [
        { value: 'good', label: 'Good' },
        { value: 'worn', label: 'Worn' },
      ],
    },
    { key: 'calibrated', label: 'Calibrated', type: 'date' },
    { key: 'spare', label: 'Spare', type: 'boolean' },
    { key: 'responsible', label: 'Responsible', type: 'principals' },
  ],
});

// The fixed tree of the round trip; `test_equipment_items_csv_roundtrip.py` makes the same items in the same places.
const LAPTOP = resourceOut({
  id: 'r-laptop',
  name: 'Laptop',
  resource_type_id: 'rt-loan',
  capacity: 5,
  external_id: 'eq-00000000a1',
  description: 'With charger; spare cable',
  fields: {
    image: 'f-1',
    serial_number: '=SN 1',
    weight: 1.5,
    condition: 'worn',
    calibrated: '2026-11-30',
    spare: true,
    responsible: [{ kind: 'user', id: 'u-bo' }],
  },
});
const ADAPTER = resourceOut({
  id: 'r-adapter',
  name: 'Adapter, USB-C',
  resource_type_id: 'rt-loan',
  external_id: 'eq-00000000a3',
  fields: { condition: 'good', spare: false },
});
const PANEL = resourceOut({
  id: 'r-panel',
  name: 'Patch panel',
  resource_type_id: 'rt-loan',
  capacity: 2,
  external_id: 'eq-00000000a4',
  description: 'Rack 1\nPort "3"',
  fields: { serial_number: 'PP-24', weight: 12 },
});
const CABLE = resourceOut({ id: 'r-cable', name: 'Spare cable', resource_type_id: 'rt-loan', external_id: 'eq-a2' });
const RESOURCES = [LAPTOP, ADAPTER, PANEL, CABLE];

function place(id: string, parent: string | null, position: number, what: string): Schemas['NodeOut'] {
  const item = what.startsWith('r-');
  return {
    id,
    workspace_id: 'w-equipment',
    parent_id: parent,
    resource_id: item ? what : null,
    label: item ? null : what,
    position,
  };
}

/** Main (Lab (Adapter), Laptop), I/O (Patch panel), Spare cable: every item in a place, a group's name with a "/". */
const NODES: Schemas['NodeOut'][] = [
  place('n-main', null, 0, 'Main'),
  place('n-lab', 'n-main', 0, 'Lab'),
  place('n-adapter', 'n-lab', 0, 'r-adapter'),
  place('n-laptop', 'n-main', 1, 'r-laptop'),
  place('n-io', null, 1, 'I/O'),
  place('n-panel', 'n-io', 0, 'r-panel'),
  place('n-cable', null, 2, 'r-cable'),
];
const TREE = buildTree(NODES, RESOURCES, EQUIPMENT_DATA);
const LOANS = EQUIPMENT_DATA.allCategories.find((category) => category.id === 'rt-loan') as EquipmentCategory;

interface ImportBody {
  category_id: string;
  csv: string;
  dry_run?: boolean;
  columns?: unknown;
}

type Issue = { code: string; column: string | null; params: Record<string, unknown> };
type Answer = { outcome: string; resource_id: string | null; errors: Issue[] };

/** A new item, or a How many that isn't a number refused, as the server words that refusal. */
function newOrUnreadable(cells: ReadonlyMap<string, string>): Answer {
  const capacity = cells.get('capacity') ?? '';
  return capacity && !/^\d+$/.test(capacity)
    ? {
        outcome: 'error',
        resource_id: null,
        errors: [{ code: 'value.invalid', column: 'capacity', params: { reason: 'number' } }],
      }
    : { outcome: 'create', resource_id: null, errors: [] };
}

/** A canned import: each row of the file sent answered by `answer`, its cells by the sent file's keys. */
function cannedImport(answer: (cells: ReadonlyMap<string, string>) => Answer = newOrUnreadable) {
  return (request: FakeRequest) => {
    const body = request.body as ImportBody;
    const table = readCsv(body.csv);
    if (!table) return refused(422, 'validation_failed');
    const rows = table.rows.map((raw, index) => ({
      row: index + 1,
      ...answer(new Map(table.header.map((key, column) => [key, raw[column] ?? '']))),
    }));
    const clean = rows.every((row) => row.outcome !== 'error');
    return json({ applied: clean && body.dry_run !== true, rows });
  };
}

function world(
  language: Language = 'en',
  importer: Handler = cannedImport(),
  options: { nodes?: Schemas['NodeOut'][]; resources?: Schemas['ResourceOut'][] } = {},
) {
  return adminWorld({
    language,
    more: {
      'GET /api/v1/resource-types/{resource_type_id}': () => json(LOAN_TYPE),
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(options.nodes ?? NODES),
      'GET /api/v1/resources': resourcesAnswer(options.resources ?? RESOURCES),
      [IMPORT]: importer,
    },
  });
}

const sent = (api: ReturnType<typeof world>) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/items/import'))
    .map((request) => request.body as ImportBody);

const WORDS = {
  en: {
    file: 'CSV file',
    check: 'Check',
    apply: 'Import',
    otherFile: 'Choose another file',
    name: 'Name',
    place: 'Place',
    capacity: 'How many',
    download: 'Download CSV',
    zwei: 'How many: “zwei” isn’t a number.',
    problems: '1 row has a problem, so nothing is imported. Fix the file and choose it again.',
    fresh: '300 new, 0 changed, 0 unchanged.',
    done: '300 added, 0 changed.',
    unchanged: '0 new, 0 changed, 4 unchanged.',
    noId: 'Without an ID column, every row is a new item and gets an ID of its own.',
    changed: 'Changed',
    changedTop: 'Changed: placed at the top level',
  },
  de: {
    file: 'CSV-Datei',
    check: 'Prüfen',
    apply: 'Importieren',
    otherFile: 'Andere Datei auswählen',
    name: 'Name',
    place: 'Ort',
    capacity: 'Anzahl',
    download: 'CSV herunterladen',
    zwei: 'Anzahl: „zwei“ ist keine Zahl.',
    problems:
      '1 Zeile hat ein Problem, daher wird nichts importiert. Korrigieren Sie die Datei und wählen Sie sie erneut.',
    fresh: '300 neu, 0 geändert, 0 unverändert.',
    done: '300 hinzugefügt, 0 geändert.',
    unchanged: '0 neu, 0 geändert, 4 unverändert.',
    noId: 'Ohne ID-Spalte ist jede Zeile ein neuer Gegenstand und bekommt eine eigene ID.',
    changed: 'Geändert',
    changedTop: 'Geändert: auf die oberste Ebene gesetzt',
  },
} as const;

async function choose(text: BlobPart, label = 'CSV file') {
  const field = (await screen.findByLabelText(label)) as HTMLInputElement;
  fireEvent.change(field, { target: { files: [new File([text], 'items.csv', { type: 'text/csv' })] } });
}

const column = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;

/** The page's rows: each row's cells, its number and its outcome first. */
const shownRows = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );

/** 300 cameras in "Lab B / Shelf 2", the 17th's How many `seventeenth`, as a `;` file headed in `language`. */
function cameras(language: Language, seventeenth: string): string {
  const words = WORDS[language];
  const rows = Array.from(
    { length: 300 },
    (_, index) => `Camera ${index + 1};Lab B / Shelf 2;${index === 16 ? seventeenth : '1'}`,
  );
  return [`${words.name};${words.place};${words.capacity}`, ...rows, ''].join('\n');
}

describe('importing a category’s items', () => {
  it.each(LANGUAGES)(
    'imports nothing while row 17 says “zwei”, then the fixed file as 300 new items (%s)',
    async (language) => {
      const words = WORDS[language];
      const api = world(language);
      const view = renderApp(IMPORT_PAGE, api);
      await choose(cameras(language, 'zwei'), words.file);
      expect((await screen.findByRole('combobox', { name: words.name })).getAttribute('id')).toBeTruthy();
      expect(column(words.name).value).toBe('name');
      expect(column(words.place).value).toBe('path');
      expect(column(words.capacity).value).toBe('capacity');
      expect(screen.getByText(words.noId)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: words.check }));

      expect(await screen.findByText(words.zwei)).toBeTruthy();
      const row = screen.getByText(words.zwei).closest('tr') as HTMLElement;
      // Row 17 of the cameras is line 18 of the file, its header line 1.
      expect(within(row).getAllByRole('cell')[0]?.textContent).toBe('18');
      expect(screen.getByText(new RegExp(`^${words.problems}`))).toBeTruthy();
      expect((screen.getByRole('button', { name: words.apply }) as HTMLButtonElement).disabled).toBe(true);
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);

      const first = sent(api)[0];
      expect(first?.dry_run).toBe(true);
      expect(first?.category_id).toBe('rt-loan');
      const file = readCsv(first?.csv ?? '');
      expect(file?.header).toEqual(['external_id', 'name', 'path', 'capacity']);
      const ids = file?.rows.map((cells) => cells[0] ?? '') ?? [];
      expect(ids).toHaveLength(300);
      expect(ids.every((id) => /^eq-[0-9a-f]{10}$/.test(id))).toBe(true);
      expect(new Set(ids).size).toBe(300);
      expect(new Set(file?.rows.map((cells) => cells[2]))).toEqual(new Set(['Lab B / Shelf 2']));
      expect(file?.rows[16]?.[3]).toBe('zwei');

      fireEvent.click(screen.getByRole('button', { name: words.otherFile }));
      await choose(cameras(language, '1'), words.file);
      await screen.findByRole('combobox', { name: words.name });
      fireEvent.click(screen.getByRole('button', { name: words.check }));
      expect(await screen.findByText(words.fresh)).toBeTruthy();
      const apply = screen.getByRole('button', { name: words.apply }) as HTMLButtonElement;
      expect(apply.disabled).toBe(false);
      fireEvent.click(apply);
      expect(await screen.findByText(words.done)).toBeTruthy();
      const [, check, real] = sent(api);
      expect(sent(api)).toHaveLength(3);
      expect(check?.dry_run).toBe(true);
      expect(real?.dry_run).not.toBe(true);
      expect(real?.csv).toBe(check?.csv);
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
      const back = screen.getByRole('link', {
        name: language === 'en' ? 'Back to Catalogue' : 'Zurück zum Katalog',
      });
      expect(back.getAttribute('href')).toBe(PAGE);
      expect(view.current()?.search).toContain('step=done');
    },
  );

  it('reads a semicolon file with a decimal comma and quoted cells', async () => {
    const api = world();
    renderApp(IMPORT_PAGE, api);
    await choose('sep=;\nName;How many;Weight;Description\n"Cable; long";2;2,5;"Say ""hi"""\n');
    await screen.findByRole('combobox', { name: 'Name' });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    const file = readCsv(sent(api)[0]?.csv ?? '');
    expect(file?.header).toEqual(['external_id', 'name', 'capacity', 'field.weight', 'description']);
    expect(file?.rows[0]?.slice(1)).toEqual(['Cable; long', '2', '2,5', 'Say "hi"']);
    expect(await screen.findByText('New, at the top level')).toBeTruthy();
    expect(screen.getByText(/^1 row has no ID and gets a new one\. Importing the same file again/)).toBeTruthy();
  });

  it.each([
    ['little', [0xff, 0xfe]],
    ['big', [0xfe, 0xff]],
  ] as const)('reads a file saved as UTF-16 with its mark, %s end first', async (end, mark) => {
    const api = world();
    renderApp(IMPORT_PAGE, api);
    const units = Array.from('Name;Description\nKühler;für 5 °C – kalt\n', (character) => character.charCodeAt(0));
    const bytes = units.flatMap((unit) => (end === 'little' ? [unit & 255, unit >> 8] : [unit >> 8, unit & 255]));
    await choose(new Uint8Array([...mark, ...bytes]));
    await screen.findByRole('combobox', { name: 'Name' });
    expect(screen.queryByText(/isn’t UTF-8/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(readCsv(sent(api)[0]?.csv ?? '')?.rows[0]?.slice(1)).toEqual(['Kühler', 'für 5 °C – kalt']);
  });

  it('never sends a column it can’t match, nor one left out', async () => {
    const api = world();
    renderApp(IMPORT_PAGE, api);
    await choose('ID,Name,Notes,Description,Serial number\n,Laptop 2,secret note,private words,SN 2\n');
    expect((await screen.findByRole('combobox', { name: 'Notes' })).getAttribute('id')).toBeTruthy();
    expect(column('Notes').value).toBe('');
    expect(column('ID').value).toBe('external_id');
    expect(column('Serial number').value).toBe('field.serial_number');
    fireEvent.change(column('Description'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    const csv = sent(api)[0]?.csv ?? '';
    expect(readCsv(csv)?.header).toEqual(['external_id', 'name', 'field.serial_number']);
    expect(readCsv(csv)?.rows[0]?.[0]).toMatch(/^eq-[0-9a-f]{10}$/);
    expect(csv).not.toContain('secret note');
    expect(csv).not.toContain('private words');
  });

  it('with a mouse, takes what a column is from its list', async () => {
    mouse();
    const api = world();
    renderApp(IMPORT_PAGE, api);
    await choose('Name,Notes,Description\nLaptop 2,SN 2,private words\n');
    const notes = await screen.findByRole('combobox', { name: 'Notes' });
    expect(chosen(notes)).toBe('Leave out');
    await chooseIn(notes, 'Serial number');
    await chooseIn(screen.getByRole('combobox', { name: 'Description' }), 'Leave out');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    const file = readCsv(sent(api)[0]?.csv ?? '');
    expect(file?.header).toEqual(['external_id', 'name', 'field.serial_number']);
    expect(file?.rows[0]?.slice(1)).toEqual(['Laptop 2', 'SN 2']);
  });

  it('refuses a file it can’t take before sending anything', async () => {
    const api = world();
    renderApp(IMPORT_PAGE, api);
    await choose(['Name', ...Array.from({ length: 5001 }, (_, index) => `Item ${index}`)].join('\n'));
    expect(await screen.findByText(/more than 5,000 rows/)).toBeTruthy();
    await choose(`Name\n${'x'.repeat(5_000_001)}\n`);
    expect(await screen.findByText(/larger than 5 MB/)).toBeTruthy();
    await choose('Name,How many\nA\nB,1,2\n');
    expect(await screen.findByText('Rows 2, 3 have a different number of cells than the first row.')).toBeTruthy();
    await choose('Name\n"Laptop\n');
    expect(await screen.findByText(/^This file can’t be read as CSV/)).toBeTruthy();
    await choose('Name\n\n');
    expect(await screen.findByText('This file has no rows below the first one, which names the columns.')).toBeTruthy();
    expect(sent(api)).toHaveLength(0);
  });

  it('lets the same file be chosen again after a refusal', async () => {
    renderApp(IMPORT_PAGE, world());
    const field = (await screen.findByLabelText('CSV file')) as HTMLInputElement;
    // A browser fires no change for the file already chosen: the page empties the field once it has read the file.
    let chosen = 'C:\\fakepath\\items.csv';
    Object.defineProperty(field, 'value', {
      configurable: true,
      get: () => chosen,
      set: (next: string) => {
        chosen = next;
      },
    });
    fireEvent.change(field, { target: { files: [new File(['Name\n\n'], 'items.csv', { type: 'text/csv' })] } });
    expect(await screen.findByText('This file has no rows below the first one, which names the columns.')).toBeTruthy();
    expect(chosen).toBe('');
  });

  it('needs the name, and each column once', async () => {
    const api = world();
    renderApp(IMPORT_PAGE, api);
    await choose('Serial number,Label\nSN 1,Laptop\n');
    await screen.findByRole('combobox', { name: 'Label' });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Choose the column with the items’ names.')).toBeTruthy();
    fireEvent.change(column('Label'), { target: { value: 'field.serial_number' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Serial number is chosen for two columns.')).toBeTruthy();
    expect(sent(api)).toHaveLength(0);
  });

  it.each([
    ['en', 'How many must be a whole number. Row 4 says “2,5”.'],
    ['de', 'Die Anzahl muss eine ganze Zahl sein. Zeile 4 enthält „2,5“.'],
  ] as const)(
    'refuses a How many that isn’t whole before sending anything, by its line (%s)',
    async (language, said) => {
      const words = WORDS[language];
      const api = world(language);
      renderApp(IMPORT_PAGE, api);
      await choose(`${words.name};${words.capacity}\nA;1\n\nB;2,5\nC;3,0\n`, words.file);
      await screen.findByRole('combobox', { name: words.name });
      fireEvent.click(screen.getByRole('button', { name: words.check }));
      expect(await screen.findByText(said)).toBeTruthy();
      expect(sent(api)).toHaveLength(0);
    },
  );

  it('numbers a row as a spreadsheet does, blank ones and the header counted, its outcome beside that', async () => {
    renderApp(IMPORT_PAGE, world());
    await choose('Name,How many\nA,1\n\nB,zwei\n');
    await screen.findByRole('combobox', { name: 'Name' });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('How many: “zwei” isn’t a number.')).toBeTruthy();
    // Its number, its outcome, the fresh ID the file sent has, then the file's own cells.
    expect(shownRows()).toEqual([
      ['4', 'How many: “zwei” isn’t a number.', expect.stringMatching(/^eq-/), 'B', 'zwei'],
    ]);
    expect(screen.getByRole('columnheader', { name: 'Row' })).toBeTruthy();
  });

  it.each(LANGUAGES)(
    'says an item in no place goes to the top level, and others just change (%s)',
    async (language) => {
      const words = WORDS[language];
      const byId: Record<string, string> = {
        'eq-a2': 'r-cable',
        'eq-00000000a1': 'r-laptop',
        'eq-00000000a3': 'r-adapter',
      };
      const api = world(
        language,
        cannedImport((cells) => ({
          outcome: 'update',
          resource_id: byId[cells.get('external_id') ?? ''] ?? null,
          errors: [],
        })),
        { nodes: NODES.filter((node) => node.id !== 'n-cable') },
      );
      renderApp(IMPORT_PAGE, api);
      await choose(
        `ID,${words.name},${words.place}\neq-a2,Spare cable,\neq-00000000a1,Laptop,\neq-00000000a3,Adapter,Main / Lab\n`,
        words.file,
      );
      await screen.findByRole('combobox', { name: 'ID' });
      fireEvent.click(screen.getByRole('button', { name: words.check }));
      await screen.findByText(words.changedTop);
      expect(shownRows().map((cells) => cells[1])).toEqual([words.changedTop, words.changed, words.changed]);
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    },
  );

  it.each([
    [
      'en',
      [
        ['A', 'How many: Give a whole number of 1 or more, not “0”.'],
        ['B', 'How many: Give a whole number of 1 or more, not “-1”.'],
        ['C', '“Serial number” is required.'],
        ['C', 'Description: This value isn’t accepted.'],
        ['D', 'Place: Each name in it can have at most 200 characters.'],
        ['E', 'Place: A name in it is empty.'],
        ['F', 'Name: This is too long.'],
        ['G', 'The ID “eq-anna” is already used by something that isn’t an item of this category.'],
        ['H', '“Picture” is required.'],
        ['I', 'Serial number: “Serial number” must be unique: another item of this category already has this value.'],
      ],
    ],
    [
      'de',
      [
        ['A', 'Anzahl: Geben Sie eine ganze Zahl ab 1 an, nicht „0“.'],
        ['B', 'Anzahl: Geben Sie eine ganze Zahl ab 1 an, nicht „-1“.'],
        ['C', '„Serial number“ ist ein Pflichtfeld.'],
        ['C', 'Beschreibung: Dieser Wert wird nicht angenommen.'],
        ['D', 'Ort: Jeder Name darin darf höchstens 200 Zeichen haben.'],
        ['E', 'Ort: Ein Name darin ist leer.'],
        ['F', 'Name: Das ist zu lang.'],
        ['G', 'Die ID „eq-anna“ ist schon für etwas vergeben, das kein Gegenstand dieser Kategorie ist.'],
        ['H', '„Picture“ ist ein Pflichtfeld.'],
        [
          'I',
          'Serial number: „Serial number“ muss eindeutig sein: Ein anderer Gegenstand dieser Kategorie hat schon diesen Wert.',
        ],
      ],
    ],
  ] as const)('says each problem of a row as a sentence naming its column (%s)', async (language, said) => {
    const words = WORDS[language];
    const issue = (code: string, at: string | null, params: Record<string, unknown> = {}): Issue => ({
      code,
      column: at,
      params,
    });
    const problems: Record<string, Issue[]> = {
      A: [issue('value.invalid', 'capacity', { reason: 'greater_than' })],
      B: [issue('value.invalid', 'capacity', { reason: 'greater_than' })],
      C: [issue('field.required', 'field.serial_number'), issue('value.invalid', 'description', { reason: 'new' })],
      D: [issue('value.invalid', null, { reason: 'string_too_long' })],
      E: [issue('value.invalid', null, { reason: 'string_too_short' })],
      F: [issue('value.invalid', 'name', { reason: 'string_too_long' })],
      G: [issue('csv.other_type', 'external_id', { key: 'eq-anna' })],
      H: [issue('field.required', 'field.image')],
      I: [issue('field.not_unique', 'field.serial_number', { key: 'serial_number' })],
    };
    const api = world(
      language,
      cannedImport((cells) => ({
        outcome: 'error',
        resource_id: null,
        errors: problems[cells.get('name') ?? ''] ?? [],
      })),
    );
    renderApp(IMPORT_PAGE, api);
    const lines = ['A,0,', 'B,-1,', 'C,1,', 'D,1,Lab / Shelf', 'E,1,Lab /  / Shelf', 'F,1,', 'G,1,', 'H,1,', 'I,1,'];
    await choose(
      [`${words.name},${words.capacity},${words.place},Description,Serial number`, ...lines.map((line) => `${line},,`)]
        .join('\n')
        .concat('\n'),
      words.file,
    );
    await screen.findByRole('combobox', { name: words.name });
    fireEvent.click(screen.getByRole('button', { name: words.check }));
    await screen.findByText(said[0][1]);
    const shown = screen
      .getAllByRole('row')
      .slice(1)
      .flatMap((row) => {
        const name = within(row).getAllByRole('cell')[3]?.textContent ?? ''; // after the number, the outcome and the fresh ID
        return within(row)
          .queryAllByRole('listitem')
          .map((item) => [name, item.textContent]);
      });
    expect(shown).toEqual(said);
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it('says a refusal of the check as a sentence', async () => {
    renderApp(
      IMPORT_PAGE,
      world('de', () => refused(403, 'forbidden')),
    );
    await choose('Name\nLaptop\n', 'CSV-Datei');
    await screen.findByRole('combobox', { name: 'Name' });
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(forbiddenIn(pageText(document.body), 'de')).toEqual([]);
  });

  it.each([
    [
      'en',
      'CSV file',
      'Check',
      'Back to the columns',
      'The server is busy with a large import or change, so this wasn’t saved. Try again in',
    ],
    [
      'de',
      'CSV-Datei',
      'Prüfen',
      'Zurück zu den Spalten',
      'Der Server ist gerade mit einem großen Import oder einer großen Änderung beschäftigt',
    ],
  ] as const)(
    'says that somebody else’s import holds the server, and checks again (%s)',
    async (language, ...words) => {
      const [field, check, back, busy] = words;
      let held = true;
      const canned = cannedImport();
      const api = world(language, (request) => (held ? refused(503, 'database.busy') : canned(request)));
      renderApp(IMPORT_PAGE, api);
      await choose('Name\nLaptop\n', field);
      await screen.findByRole('combobox', { name: 'Name' });
      fireEvent.click(screen.getByRole('button', { name: check }));
      expect((await screen.findByRole('alert')).textContent).toContain(busy);
      held = false;
      // The file and what was chosen for its columns are still there.
      fireEvent.click(screen.getByRole('button', { name: back }));
      await screen.findByRole('combobox', { name: 'Name' });
      fireEvent.click(screen.getByRole('button', { name: check }));
      await waitFor(() => expect(sent(api)).toHaveLength(2));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    },
  );

  it('gives the focus to each step’s heading, and to what the import did', async () => {
    const page = renderApp(IMPORT_PAGE, world());
    const focused = (name: string) =>
      waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name })));
    expect(await screen.findByRole('heading', { level: 2, name: 'The file' })).toBeTruthy();
    const steps = () =>
      within(screen.getByRole('list', { name: 'Import a CSV file' }))
        .getAllByRole('listitem')
        .map((step) => [step.textContent?.replace(/^\d/, ''), step.getAttribute('aria-current')]);
    expect(steps()).toEqual([
      ['The file', 'step'],
      ['The columns', null],
      ['Check and import', null],
      ['Done', null],
    ]);
    // The page's own heading keeps it when the page opens.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    await choose('Name\nLaptop\n');
    await focused('The columns');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await focused('Check and import');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the columns' }));
    await focused('The columns');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('1 added, 0 changed.'));
    expect(steps().at(-1)).toEqual(['Done', 'step']);
    page.go(`${IMPORT_PAGE}&step=check`); // as the browser’s Back does
    await focused('Check and import');
  });

  it('doesn’t call back who has gone back to the catalogue before the import was done', async () => {
    const importer = cannedImport();
    let done = () => {};
    const waits = new Promise<void>((resolve) => {
      done = resolve;
    });
    const api = world('en', async (request) => {
      if ((request.body as ImportBody).dry_run !== true) await waits;
      return importer(request);
    });
    const page = renderApp(IMPORT_PAGE, api);
    await choose('Name\nLaptop\n');
    fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await waitFor(() => expect(sent(api)).toHaveLength(2));
    const catalogue = IMPORT_PAGE.split('?')[0] ?? '';
    page.go(catalogue);
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Import a CSV file' })).toBeNull());
    await act(async () => done());
    expect(page.location()).toBe(catalogue);
  });

  it('starts again at the file after a reload', async () => {
    renderApp(`${IMPORT_PAGE}&step=check`, world());
    expect(await screen.findByLabelText('CSV file')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
  });

  it('says a category that isn’t there', async () => {
    renderApp(`${PAGE}?import=rt-gone`, world());
    expect(await screen.findByText('This category isn’t there any more.')).toBeTruthy();
    expect(screen.queryByLabelText('CSV file')).toBeNull();
  });

  it.each(LANGUAGES)('never says the engine’s words on the file step (%s)', async (language) => {
    renderApp(IMPORT_PAGE, world(language));
    await screen.findByLabelText(WORDS[language].file);
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});

describe('the round trip, held to the files the server’s test imports', () => {
  it.each(LANGUAGES)('writes the fixed tree as the file the server’s test imports back (%s)', (language) => {
    const { t } = createAppTranslator(language);
    expect(itemsCsv({ id: 'rt-loan', fields: LOAN_TYPE.field_defs }, TREE, t, language)).toBe(
      fixture(`equipment-items-${language}.csv`),
    );
  });

  it.each(LANGUAGES)(
    '“Download CSV” saves that file, with a byte-order mark, named after the category (%s)',
    async (language) => {
      const api = world(language);
      renderTree(PAGE, api, <CategoryMenu tree={TREE} />);
      fireEvent.click(await screen.findByRole('menuitem', { name: WORDS[language].download }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
      expect(downloads[0]?.name).toBe('Loan items.csv');
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await downloads[0]?.blob.arrayBuffer());
      expect(text).toBe(`﻿${fixture(`equipment-items-${language}.csv`)}`);
      expect(forbiddenIn(text.split('\r\n')[0] ?? '', language)).toEqual([]);
      expect(api.requests.filter((request) => request.method === 'POST')).toEqual([]);
    },
  );

  it.each(LANGUAGES)('sends the downloaded file as the file the server’s test checks (%s)', async (language) => {
    const api = world(
      language,
      cannedImport(() => ({ outcome: 'unchanged', resource_id: null, errors: [] })),
    );
    renderApp(IMPORT_PAGE, api);
    await choose(new TextEncoder().encode(`﻿${fixture(`equipment-items-${language}.csv`)}`), WORDS[language].file);
    await screen.findByRole('combobox', { name: 'ID' });
    expect(
      within(screen.getByRole('main'))
        .getAllByRole('combobox')
        .map((select) => (select as HTMLSelectElement).value),
    ).toEqual([
      'external_id',
      'name',
      'path',
      'capacity',
      'description',
      'field.serial_number',
      'field.weight',
      'field.condition',
      'field.calibrated',
      'field.spare',
    ]);
    fireEvent.click(screen.getByRole('button', { name: WORDS[language].check }));
    expect(await screen.findByText(WORDS[language].unchanged)).toBeTruthy();
    expect(sent(api)[0]?.csv).toBe(fixture(`equipment-items-sent-${language}.csv`));
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});

/** The Catalogue's tree as `DownloadItemsEntry` gets it: shown or not (a phone's menu), read again on "Read again". */
function Catalogue(props: { trees: EquipmentTree[] }) {
  const [read, setRead] = useState(0);
  const [shown, setShown] = useState(true);
  const tree = props.trees[Math.min(read, props.trees.length - 1)] as EquipmentTree;
  return (
    <>
      {shown && <CategoryMenu tree={tree} />}
      <button type="button" onClick={() => setShown((was) => !was)}>
        Menu
      </button>
      <button type="button" onClick={() => setRead((was) => was + 1)}>
        Read again
      </button>
    </>
  );
}

describe('“Download CSV” gives every item an ID first', () => {
  const BARE = { ...PANEL, external_id: null };
  const GIVEN = { ...PANEL, external_id: 'eq-00000fffff' };

  it('asks the server to give the items without an ID one, reads the category’s items again, then writes', async () => {
    const api = world('en', cannedImport(), { resources: [LAPTOP, ADAPTER, GIVEN, CABLE] });
    api.route(IDS, () => json({ given: 1 }));
    const tree = buildTree(NODES, [LAPTOP, ADAPTER, BARE, CABLE], EQUIPMENT_DATA);
    renderTree(PAGE, api, <CategoryMenu tree={tree} />);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download CSV' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await downloads[0]?.blob.arrayBuffer());
    expect(text).toBe(`﻿${fixture('equipment-items-en.csv').replace('eq-00000000a4', 'eq-00000fffff')}`);
    const asked = api.requests.map((request) => `${request.method} ${request.path}`);
    const given = asked.indexOf('POST /api/v1/plugins/products/equipment/categories/rt-loan/ids');
    const read = api.requests.findIndex(
      (request) => request.path === '/api/v1/resources' && request.query.get('resource_type_id') === 'rt-loan',
    );
    expect(given).toBeGreaterThanOrEqual(0);
    expect(read).toBeGreaterThan(given);
  });

  const asked = (api: ReturnType<typeof world>) => ({
    ids: api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/ids')).length,
    items: api.requests.filter(
      (request) => request.path === '/api/v1/resources' && request.query.get('resource_type_id') === 'rt-loan',
    ).length,
  });

  async function downloadOnce(count: number) {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download CSV' }));
    await waitFor(() => expect(downloads).toHaveLength(count));
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Download CSV' }).getAttribute('aria-disabled')).toBeNull(),
    );
  }

  it('reuses the IDs it gave, also once its menu closed and opened, and asks again after the tree is read', async () => {
    const api = world('en', cannedImport(), { resources: [LAPTOP, ADAPTER, GIVEN, CABLE] });
    api.route(IDS, () => json({ given: 1 }));
    const bare = () => buildTree(NODES, [LAPTOP, ADAPTER, BARE, CABLE], EQUIPMENT_DATA);
    renderTree(PAGE, api, <Catalogue trees={[bare(), bare()]} />);
    await downloadOnce(1);
    expect(asked(api)).toEqual({ ids: 1, items: 1 });
    await downloadOnce(2);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    await downloadOnce(3);
    expect(asked(api)).toEqual({ ids: 1, items: 1 });
    const texts = await Promise.all(
      downloads.map(async (download) =>
        new TextDecoder('utf-8', { ignoreBOM: true }).decode(await download.blob.arrayBuffer()),
      ),
    );
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toContain('eq-00000fffff');
    // After a change the Catalogue reads its tree again: that one is asked about anew.
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
    await downloadOnce(4);
    expect(asked(api)).toEqual({ ids: 2, items: 2 });
  });

  it.each(LANGUAGES)('says a refusal beside the button, and saves nothing (%s)', async (language) => {
    const api = world(language);
    api.route(IDS, () => refused(403, 'forbidden'));
    const tree = buildTree(NODES, [LAPTOP, ADAPTER, BARE, CABLE], EQUIPMENT_DATA);
    renderTree(PAGE, api, <CategoryMenu tree={tree} />);
    fireEvent.click(await screen.findByRole('menuitem', { name: WORDS[language].download }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      language === 'en' ? 'You don’t have permission to do that.' : 'Dafür fehlt Ihnen die Berechtigung.',
    );
    expect(downloads).toEqual([]);
    expect(closed).not.toHaveBeenCalled(); // the menu stays, for the sentence in it
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});
