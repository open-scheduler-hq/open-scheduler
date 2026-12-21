/**
 * Reading a CSV file in the browser as the server's `parse_csv` reads it (M10 spec §3.13), guessing its columns, and
 * writing the file the import is sent.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guessColumns, type ImportTarget, readCsv, writeCsv } from '../src/people/csv';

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

  it('writes an empty single cell so it isn’t read as a blank row', () => {
    expect(readCsv(writeCsv(['name'], [[''], ['Bo']]))).toEqual({ header: ['name'], rows: [[''], ['Bo']] });
  });
});
