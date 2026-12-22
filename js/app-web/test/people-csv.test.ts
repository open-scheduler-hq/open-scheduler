/**
 * Reading a CSV file in the browser as the server's `parse_csv` reads it (M10 spec §3.13), guessing its columns, and
 * writing the file the import is sent.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guardCell, guessColumns, type ImportTarget, readCsv, writeCsv } from '../src/people/csv';

/** A line's cells as a lenient spreadsheet reads them: quotes count only at a cell's start, then text runs on. */
function lenientCells(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let index = 0;
  while (index <= line.length) {
    let cell = '';
    if (line[index] === '"') {
      index += 1;
      while (index < line.length && !(line[index] === '"' && line[index + 1] !== '"')) {
        cell += line[index];
        index += line[index] === '"' ? 2 : 1;
      }
      index += 1;
    }
    while (index < line.length && line[index] !== delimiter) cell += line[index++];
    cells.push(cell);
    index += 1;
  }
  return cells;
}

interface Case {
  text: string;
  header?: string[];
  rows?: string[][];
  malformed?: boolean;
}

const CASES = JSON.parse(
  readFileSync(join(__dirname, '../../../python/open-scheduler/tests/data_out/csv_cases.json'), 'utf8'),
) as Case[];

describe('readCsv', () => {
  it('reads a comma file', () => {
    expect(readCsv('a,b\r\n1,2\r\n')).toEqual({ header: ['a', 'b'], rows: [['1', '2']] });
  });

  it('reads a semicolon file with a byte-order mark', () => {
    expect(readCsv('﻿a;b\n1,5;2\n')).toEqual({ header: ['a', 'b'], rows: [['1,5', '2']] });
  });

  it('takes the delimiter a sep= line names', () => {
    expect(readCsv('sep=;\na,b;c\n1;2\n')).toEqual({ header: ['a,b', 'c'], rows: [['1', '2']] });
  });

  it('keeps quotes and line breaks inside cells', () => {
    expect(readCsv('a,b\n"say ""hi""\nthere",2\n')).toEqual({ header: ['a', 'b'], rows: [['say "hi"\nthere', '2']] });
  });

  it('can’t read an unclosed quote', () => {
    expect(readCsv('a,b\n"open,2\n')).toBeNull();
  });

  it.each(CASES.map((item) => [JSON.stringify(item.text).slice(0, 40), item] as const))(
    'reads the shared case %s as the server does',
    (_, item) => {
      expect(readCsv(item.text)).toEqual(item.malformed ? null : { header: item.header, rows: item.rows });
    },
  );
});

describe('guessColumns', () => {
  const targets: ImportTarget[] = [
    { key: 'name', labels: ['Name'] },
    { key: 'field.email', labels: ['Email', 'E-Mail'] },
    { key: 'field.team', labels: ['Team'] },
    { key: 'field.location', labels: ['Location', 'Standort'] },
    { key: 'field.joined', labels: ['Joined', 'Eintritt'] },
  ];

  it('guesses columns by their labels, ignoring case, spaces, - and _', () => {
    expect(guessColumns(['E-Mail', 'team', 'Standort', 'Eintritt', 'Notes'], targets)).toEqual({
      'E-Mail': 'field.email',
      team: 'field.team',
      Standort: 'field.location',
      Eintritt: 'field.joined',
    });
  });

  it('matches each target once, and a key as well as a label', () => {
    expect(guessColumns(['email', 'Email', 'field.team'], targets)).toEqual({
      email: 'field.email',
      'field.team': 'field.team',
    });
  });
});

describe('writeCsv', () => {
  it('quotes what RFC 4180 needs, with commas and CRLF', () => {
    expect(
      writeCsv(
        ['name', 'field.email'],
        [
          ['Ana, B', 'a"b'],
          ['x\ny', 'c'],
        ],
      ),
    ).toBe('name,field.email\r\n"Ana, B","a""b"\r\n"x\ny",c\r\n');
  });

  it('writes semicolons on request, with decimal commas as they are', () => {
    const text = writeCsv(['name', 'days'], [['Ana; B', '12,5']], ';');
    expect(text).toBe('name;days\r\n"Ana; B";12,5\r\n');
    expect(readCsv(text)).toEqual({ header: ['name', 'days'], rows: [['Ana; B', '12,5']] });
  });

  it('quotes text with a comma, a semicolon or a tab whatever the delimiter: another reading starts no formula', () => {
    const name = "x,=cmd|'/C calc'!A0,";
    const de = writeCsv(['Person', 'E-Mail'], [[guardCell(name), guardCell('a@x.example')]], ';');
    expect(de).toBe(`Person;E-Mail\r\n"${name}";a@x.example\r\n`);
    expect(readCsv(de)).toEqual({ header: ['Person', 'E-Mail'], rows: [[name, 'a@x.example']] });
    const en = writeCsv(['Person', 'Email'], [[guardCell("x;=cmd|'/C calc'!A0;"), 'a@x.example']], ',');
    const tab = writeCsv(['a', 'b'], [['x\t=1+1', 'y']], ';');
    expect(tab).toBe('a;b\r\n"x\t=1+1";y\r\n');
    // A reader splitting on another delimiter (a spreadsheet in another language) sees each first cell whole.
    for (const [text, other] of [
      [de, ','],
      [en, ';'],
      [tab, '\t'],
      [writeCsv(['a'], [['x\t=1+1']]), '\t'],
    ] as const) {
      const firsts = text.split('\r\n').map((line) => lenientCells(line, other)[0] ?? '');
      expect(firsts.filter((cell) => /^[=+\-@\t\r]/.test(cell))).toEqual([]);
    }
  });

  it('leaves a number’s decimal comma unquoted in a semicolon file, and quotes it in a comma file', () => {
    expect(writeCsv(['days'], [['12,5'], ['-0,5'], ['3']], ';')).toBe('days\r\n12,5\r\n-0,5\r\n3\r\n');
    expect(writeCsv(['days'], [['12,5']], ',')).toBe('days\r\n"12,5"\r\n');
  });

  it('writes an empty single cell so it isn’t read as a blank row', () => {
    expect(readCsv(writeCsv(['name'], [[''], ['Bo']]))).toEqual({ header: ['name'], rows: [[''], ['Bo']] });
  });
});
