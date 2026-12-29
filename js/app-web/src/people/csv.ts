/**
 * CSV for the People import (M10 spec §3.13), read in the browser as the server's `parse_csv` reads it, so a file is
 * checked here before it's sent: a byte-order mark dropped; a NUL refused; Excel's `sep=` first line names the
 * delimiter, else `;` when the first record has more `;` than `,` outside quotes (`,` on a tie); RFC 4180 quotes; a
 * record ends at `\r\n`, `\n` or a lone `\r`; trailing rows of only whitespace dropped. The shared cases in
 * `python/open-scheduler/tests/data_out/csv_cases.json` hold both readers to the same answers.
 */

export interface CsvTable {
  header: string[];
  rows: string[][];
}

/** The longest cell Python's `csv` reads (its `field_size_limit`); a longer one is refused there. */
const LONGEST_CELL = 131_072;
const SEP_LINE = /^sep=([,;])\r?\n/;

/** How often `mark` appears in the first record, outside double quotes (each `"` turns quoting on or off). */
function outsideQuotes(text: string, mark: string): number {
  let count = 0;
  let quoted = false;
  for (const character of text) {
    if (character === '"') quoted = !quoted;
    else if (!quoted && (character === '\r' || character === '\n')) break;
    else if (!quoted && character === mark) count += 1;
  }
  return count;
}

type State = 'record' | 'field' | 'unquoted' | 'quoted' | 'quote';

/** The file's header and rows, or null where the server answers `csv.malformed`. */
export function readCsv(input: string): CsvTable | null {
  let text = input.startsWith('﻿') ? input.slice(1) : input;
  if (text.includes('\0')) return null;
  let delimiter = ',';
  const sep = SEP_LINE.exec(text);
  if (sep) {
    delimiter = sep[1] ?? ',';
    text = text.slice(sep[0].length);
  } else if (outsideQuotes(text, ';') > outsideQuotes(text, ',')) {
    delimiter = ';';
  }

  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let state: State = 'record';
  const endCell = () => {
    record.push(cell);
    cell = '';
  };
  const endRecord = () => {
    records.push(record);
    record = [];
    state = 'record';
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] as string;
    const newline = character === '\r' || character === '\n';
    if (newline && state !== 'quoted') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      if (state !== 'record') endCell();
      endRecord();
      continue;
    }
    switch (state) {
      case 'record':
      case 'field':
        if (character === '"') state = 'quoted';
        else if (character === delimiter) {
          endCell();
          state = 'field';
        } else {
          cell = character;
          state = 'unquoted';
        }
        break;
      case 'unquoted':
        if (character === delimiter) {
          endCell();
          state = 'field';
        } else cell += character;
        break;
      case 'quoted':
        if (character === '"') state = 'quote';
        else cell += character;
        break;
      case 'quote':
        if (character === '"') {
          cell += '"';
          state = 'quoted';
        } else if (character === delimiter) {
          endCell();
          state = 'field';
        } else return null; // Python's strict reader: a delimiter must follow a closing quote
        break;
    }
    if (cell.length > LONGEST_CELL) return null;
  }
  if (state === 'quoted') return null;
  if (state !== 'record') {
    endCell();
    endRecord();
  }
  while (records.length > 0 && !(records[records.length - 1] ?? []).some((value) => value.trim() !== '')) {
    records.pop();
  }
  const [header, ...rows] = records;
  return header ? { header, rows } : null;
}

/** What RFC 4180 quotes, and what a reader that takes another delimiter could split on: `,`, `;` and a tab. */
const SPECIAL = /[",;\t\r\n]/;
/** A plain number: a decimal comma in it splits into digits alone, so it may stay unquoted for a spreadsheet. */
const PLAIN_NUMBER = /^-?\d+(?:[.,]\d+)?$/;

/** A file the server reads back as `header` and `rows`: RFC 4180 with `delimiter` and CRLF, quoted where needed. */
export function writeCsv(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  delimiter: ',' | ';' = ',',
): string {
  // Text with a `,`, `;` or tab is quoted whatever the delimiter: a spreadsheet in another language splits on its
  // own, and would start a cell at `=` in `x,=cmd…` (guardCell guards only the start). A decimal comma isn't.
  const quoted = (value: string) => value.includes(delimiter) || (SPECIAL.test(value) && !PLAIN_NUMBER.test(value));
  const cell = (value: string) => (quoted(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const line = (values: readonly string[]) =>
    values.length === 1 && values[0] === '' ? '""' : values.map(cell).join(delimiter);
  return [header, ...rows].map((values) => `${line(values)}\r\n`).join('');
}

/** Text a spreadsheet would run as a formula gets a leading `'`, as the server's exports guard it. */
export function guardCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** What a column can be imported as: `name` or `field.<key>`, and the labels a file may head it with. */
export interface ImportTarget {
  key: string;
  labels: string[];
}

/** A header as two are compared: without case, spaces, `-` and `_`. */
export const plainHeader = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '');

/** Each file column a target's key or label names (ignoring case, spaces, `-` and `_`), each target once at most. */
export function guessColumns(header: readonly string[], targets: readonly ImportTarget[]): Record<string, string> {
  const guessed: Record<string, string> = {};
  const taken = new Set<string>();
  for (const column of header) {
    const plain = plainHeader(column);
    const target = targets.find(
      (item) =>
        !taken.has(item.key) &&
        (plainHeader(item.key) === plain || item.labels.some((label) => plainHeader(label) === plain)),
    );
    if (target && !(column in guessed)) {
      guessed[column] = target.key;
      taken.add(target.key);
    }
  }
  return guessed;
}
