/** Sorting an import's rows into categories and places (M10 spec §6.3): what comes in, where it goes, what is sent. */
import { describe, expect, it } from 'vitest';
import { descriptionOf, type FileColumn, fileToSend } from '../src/products/equipment/items-csv';
import {
  placeFinder,
  rowsIn,
  type SortChoices,
  type SortFile,
  sorted,
  suggested,
  valuesOf,
} from '../src/products/equipment/items-sort';
import { buildTree, type EquipmentTree } from '../src/products/equipment/tree';
import { resourceOut } from './admin';
import { EQUIPMENT_DATA } from './equipment-admin';

const SERIAL = { key: 'serial_number', label: 'Serial number', type: 'text' } as const;
const CATEGORIES = EQUIPMENT_DATA.allCategories.map((category) => ({
  ...category,
  fieldDefs: category.id === 'rt-room' ? [] : [SERIAL],
}));
const DATA = { ...EQUIPMENT_DATA, allCategories: CATEGORIES };

/** Main (Lab (Room 1), the laptop A-1), North (Room 1), and a group whose name a Place would split. */
function tree(): EquipmentTree {
  const group = (id: string, parent: string | null, label: string, position = 0) => ({
    ...{ id, workspace_id: 'w', parent_id: parent, resource_id: null, label, position },
  });
  return buildTree(
    [
      group('main', null, 'Main'),
      group('lab', 'main', 'Lab'),
      group('one', 'lab', 'Room 1'),
      group('north', null, 'North', 1),
      group('other', 'north', 'Room 1'),
      group('split', 'north', 'A / B', 1),
      { id: 'n-1', workspace_id: 'w', parent_id: 'main', resource_id: 'r-1', label: null, position: 1 },
    ],
    [resourceOut({ id: 'r-1', name: 'Our laptop', resource_type_id: 'rt-loan', external_id: 'A-1' })],
    DATA,
  );
}

const PROSE = new Set(['Notes']);
/** A file of `header`, each column imported as its key ('' left out), and its rows. */
function file(header: Record<string, string>, rows: string[][], namedByIds = false): SortFile {
  const columns = Object.entries(header).map(
    ([name, key], index): FileColumn => ({ index, header: name, key, prose: PROSE.has(name) }),
  );
  return { rows, lines: rows.map((_, index) => index + 2), columns, namedByIds };
}

const choices = (goes: Record<string, string>, more: Partial<SortChoices> = {}): SortChoices => ({
  ...{ without: new Set<string>(), deleted: false, goes: new Map(Object.entries(goes)), inside: '' },
  ...more,
});

let count = 0;
const fresh = () => {
  count += 1;
  return `new-${count}`;
};

const ASSETS = file(
  { Tag: 'external_id', Name: 'name', Category: 'category', Place: 'path', Serial: 'field.serial_number' },
  [
    ['A-1', 'Laptop 1', 'Laptops', 'lab', 'SN 1'],
    ['A-2', 'Laptop 2', 'laptops ', 'Berlin', 'SN 2'],
    ['A-3', 'Scope', 'Instruments', 'Main / Lab', 'SN 3'],
    ['A-4', 'Loose', '', '', ''],
  ],
);

describe('the values of a column', () => {
  it('are counted without case and extra spaces, by name, the rows without one last', () => {
    expect(valuesOf(ASSETS, 'category', [0, 1, 2, 3])).toEqual([
      { key: 'instruments', name: 'Instruments', count: 1 },
      { key: 'laptops', name: 'Laptops', count: 2 },
      { key: '', name: '', count: 1 },
    ]);
    expect(valuesOf(ASSETS, 'status', [0])).toEqual([]);
  });

  it('are one when the server takes them for one name, in whatever case a letter has two of', () => {
    const one = (...names: string[]) =>
      valuesOf(
        file(
          { Kind: 'category' },
          names.map((name) => [name]),
        ),
        'category',
        [...names.keys()],
      );
    expect(one('Straße', 'STRASSE', 'strasse', 'STRAẞE')).toEqual([{ key: 'strasse', name: 'Straße', count: 4 }]);
    expect(one('ΧΏΡΟΣ', 'χώρος', 'Χώροσ')).toHaveLength(1); // two small sigmas, one capital
    expect(one('Maße', 'Masse', 'Mase')).toHaveLength(2);
    expect(one('Kır', 'Kir')).toHaveLength(2); // a dotless ı is another letter there too
  });

  it('keep out the statuses left out, and what was deleted unless asked for', () => {
    const statuses = file({ Name: 'name', Status: 'status', Deleted: 'deleted' }, [
      ['A', 'Ready (deployable)', ''],
      ['B', 'Broken (archived)', ''],
      ['C', 'Ready (deployable)', '2026-01-02 10:00:00'],
    ]);
    expect(rowsIn(statuses, { without: new Set(['broken (archived)']), deleted: false })).toEqual([0]);
    expect(rowsIn(statuses, { without: new Set(), deleted: true })).toEqual([0, 1, 2]);
  });
});

describe('where a category goes', () => {
  const suggest = (at: SortFile, fallback = false) =>
    Object.fromEntries(
      suggested(
        at,
        valuesOf(at, 'category', [...at.rows.keys()]),
        [...at.rows.keys()],
        tree(),
        CATEGORIES,
        fallback ? CATEGORIES[0] : undefined,
      ),
    );

  it('is the one of its name as the server compares names, so none is made that it would refuse', () => {
    const named = [{ ...CATEGORIES[0], id: 'rt-street', name: 'Straße' }] as typeof CATEGORIES;
    const at = file({ Name: 'name', Kind: 'category' }, [['Cone', 'STRASSE']]);
    const values = valuesOf(at, 'category', [0]);
    expect([...suggested(at, values, [0], tree(), named, undefined).values()]).toEqual(['id:rt-street']);
  });

  it('is the one of its name, else the one its items are in already, else a new one', () => {
    expect(suggest(ASSETS)).toEqual({ instruments: 'id:rt-instrument', laptops: 'id:rt-loan', '': '' });
    const without = { ...ASSETS, rows: ASSETS.rows.slice(1) }; // without A-1, which is there
    expect(suggest(without, true)).toEqual({
      instruments: 'id:rt-instrument',
      laptops: 'new:loan',
      '': 'id:rt-instrument',
    });
  });
});

describe('a place', () => {
  const { find, under, groups } = placeFinder(tree());

  it('is found by its path, or a name alone wherever the tree has it', () => {
    expect(find('main / LAB')).toEqual({ path: ['Main', 'Lab'], others: 0 });
    expect(find('lab')).toEqual({ path: ['Main', 'Lab'], others: 0 });
    expect(find('Room 1')).toEqual({ path: ['Main', 'Lab', 'Room 1'], others: 1 });
    expect(find('Berlin')).toBeNull();
    expect(find('Lab / Room 1')).toBeNull(); // a path starts at the top
    expect(groups.map((group) => group.path.join('/'))).not.toContain('North/A / B');
  });

  it('that isn’t there is made under what is there of its path, else where the person says', () => {
    expect(under('Berlin', '')).toEqual(['Berlin']);
    expect(under('Berlin', 'lab')).toEqual(['Main', 'Lab', 'Berlin']);
    expect(under('main / Cellar / Shelf 2', 'north')).toEqual(['Main', 'Cellar', 'Shelf 2']);
  });
});

describe('the rows sorted', () => {
  it('are one part a category, a category made for those that have none here', () => {
    const answer = sorted(
      ASSETS,
      choices({ laptops: 'new:loan', instruments: 'id:rt-instrument' }),
      tree(),
      CATEGORIES,
    );
    expect(answer.parts).toEqual([
      {
        category: { id: 'rt-loan', name: 'Loan items' }, // A-1 is there already, and stays
        header: ['external_id', 'name', 'path', 'field.serial_number'],
        rows: [['A-1', 'Laptop 1', 'Main / Lab', 'SN 1']],
        shown: [0],
      },
      {
        category: { preset: 'loan', name: 'Laptops' },
        header: ['external_id', 'name', 'path', 'field.serial_number'],
        rows: [['A-2', 'Laptop 2', 'Berlin', 'SN 2']],
        shown: [1],
      },
      {
        category: { id: 'rt-instrument', name: 'Instruments' },
        header: ['external_id', 'name', 'path', 'field.serial_number'],
        rows: [['A-3', 'Scope', 'Main / Lab', 'SN 3']],
        shown: [2],
      },
    ]);
    expect(answer.header).toEqual(['category', 'external_id', 'name', 'path', 'field.serial_number']);
    expect(answer.rows[1]).toEqual(['Laptops', 'A-2', 'Laptop 2', 'Berlin', 'SN 2']);
    expect(answer.lines).toEqual([2, 3, 4]);
    expect(answer).toMatchObject({
      leftOut: 1,
      stayed: 1,
      newCategories: ['Laptops'],
      newPlaces: ['Berlin'],
      lost: [],
    });
  });

  it('make a new place once, however it is written, or none when it isn’t wanted', () => {
    const rows = [
      ['1', 'Berlin'],
      ['2', 'BERLIN '],
      ['3', 'Lab'],
    ];
    const at = file({ Name: 'name', Place: 'path' }, rows);
    const places = (inside: string | null) =>
      sorted(at, choices({ '': 'id:rt-loan' }, { inside }), tree(), CATEGORIES).rows.map((row) => row[3]);
    expect(places('north')).toEqual(['North / Berlin', 'North / Berlin', 'Main / Lab']);
    expect(places(null)).toEqual(['', '', 'Main / Lab']);
  });

  it('name an item without a name by its ID, or as it is called here already', () => {
    const at = file(
      { Tag: 'external_id', Name: 'name' },
      [
        ['A-1', ''],
        ['A-9', ''],
      ],
      true,
    );
    const answer = sorted(at, choices({ '': 'id:rt-loan' }), tree(), CATEGORIES);
    expect(answer.rows).toEqual([
      ['Loan items', 'A-1', 'Our laptop'],
      ['Loan items', 'A-9', 'A-9'],
    ]);
    const unnamed = sorted({ ...at, namedByIds: false }, choices({ '': 'id:rt-loan' }), tree(), CATEGORIES);
    expect(unnamed.rows.map((row) => row[2])).toEqual(['', '']);
  });

  it('give a row without an ID a fresh one', () => {
    count = 0;
    const at = file({ Name: 'name' }, [['Tripod'], ['Lamp']]);
    const answer = sorted(at, choices({ '': 'id:rt-loan' }), tree(), CATEGORIES, fresh);
    expect(answer.parts[0]?.rows).toEqual([
      ['new-1', 'Tripod'],
      ['new-2', 'Lamp'],
    ]);
    expect(answer.newIds).toBe(2);
  });

  it('count the fresh IDs of the rows that come in alone', () => {
    const at = file({ Tag: 'external_id', Name: 'name', Category: 'category' }, [
      ['A-9', 'Lamp', 'Loan items'],
      [' ', 'Tripod', 'Loan items'],
      ['', 'Scope', 'Instruments'],
    ]);
    const answer = sorted(at, choices({ 'loan items': 'id:rt-loan', instruments: '' }), tree(), CATEGORIES, fresh);
    expect(answer.newIds).toBe(1);
    expect(sorted(ASSETS, choices({ laptops: 'id:rt-loan' }), tree(), CATEGORIES).newIds).toBe(0);
  });

  it('describe an item by several columns, and by what its category has no field for', () => {
    const at = file(
      {
        ...{ Name: 'name', Category: 'category', Model: 'description', Maker: 'description' },
        ...{ Serial: 'field.serial_number', Notes: 'description' },
      },
      [
        ['Scope', 'Instruments', 'Axio', 'Example Optics', 'SN 3', 'Handle with care'],
        ['Room A', 'Meeting rooms', '', '', 'SN 9', ''],
      ],
    );
    const goes = { instruments: 'id:rt-instrument', 'meeting rooms': 'id:rt-room' };
    const answer = sorted(at, choices(goes), tree(), CATEGORIES);
    expect(answer.parts.map((part) => part.header)).toEqual([
      ['external_id', 'name', 'description', 'field.serial_number'],
      ['external_id', 'name', 'description'],
    ]);
    expect(answer.parts.map((part) => part.rows[0]?.[2])).toEqual([
      'Model: Axio\nMaker: Example Optics\nHandle with care',
      'Serial: SN 9',
    ]);
    // With no description to put it into, the page says what is lost.
    const bare = {
      ...at,
      columns: at.columns.map((each) => (each.key === 'description' ? { ...each, key: '' } : each)),
    };
    const lost = sorted(bare, choices(goes), tree(), CATEGORIES);
    expect(lost.lost).toEqual([{ column: 'Serial', category: 'Meeting rooms' }]);
    expect(lost.parts.map((part) => part.header)).toEqual([
      ['external_id', 'name', 'field.serial_number'],
      ['external_id', 'name'],
    ]);
  });

  it('leave out what the person leaves out, also what is here already', () => {
    const answer = sorted(ASSETS, choices({ instruments: 'id:rt-instrument', laptops: '' }), tree(), CATEGORIES);
    expect(answer.rows.map((row) => row[2])).toEqual(['Scope']);
    expect(answer.leftOut).toBe(3);
  });
});

describe('a description of several columns', () => {
  it('has a line for each that says something, and one column alone is as it is', () => {
    const column = (header: string, value: string, prose = false) => ({ header, value, prose });
    expect(descriptionOf([column('Comment', 'Blue')])).toBe('Blue');
    expect(descriptionOf([column('Model', 'X1'), column('Maker', ''), column('Notes', 'Blue', true)])).toBe(
      'Model: X1\nBlue',
    );
  });

  it('is one column of the file for a single category too', () => {
    const columns = ['name', 'description', '', 'description'].map(
      (key, index): FileColumn => ({ index, header: `H${index}`, key, prose: false }),
    );
    expect(fileToSend([['Tripod', 'Blue', 'secret', 'Tall']], columns, () => 'x')).toEqual({
      header: ['external_id', 'name', 'description'],
      rows: [['x', 'Tripod', 'H1: Blue\nH3: Tall']],
      newIds: 1,
    });
  });
});
