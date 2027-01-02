/**
 * What a pasted text could mean in two ways, shown by the first cell of it that does (M12 spec §5.1): a date as both of
 * its days, a number with and without decimals. Nothing here needs a browser.
 */
import { type Asked, cellsOf, type PasteColumn, type PastedValue, readPasted } from './paste-read';

export interface Either<Value> {
  text: string;
  /** What it is where the day comes first, or a comma stands before decimals. */
  yes: Value;
  no: Value;
}

/** Each with what is meant as its first part. */
const DATE = /^(\d{1,2}([/-])\d{1,2}\2(?:\d{4}|\d\d))(?=$|[\sT,])/;
const NUMBER = /(?:^|[^\d.,])([1-9]\d{0,2}[.,]\d{3})(?![\d.,])/;

/** `text` alone, as the reader of pasted texts has it. */
function read(text: string, type: PasteColumn['type'], asked: Asked): PastedValue | undefined {
  const columns: PasteColumn[] = [
    { key: 'name', label: '', type: 'text' },
    { key: 'start', label: '', type },
  ];
  return readPasted(`-\t${text}`, columns, 'en', { ...asked, header: false }).tasks[0]?.cells.start;
}

function either<Value extends PastedValue>(
  text: string,
  pattern: RegExp,
  /** Without one in the text, which then contradicts itself. */
  instead: string,
  type: PasteColumn['type'],
  asked: (yes: boolean) => Asked,
): Either<Value> {
  const both = (one: string) => {
    const [yes, no] = [read(one, type, asked(true)), read(one, type, asked(false))];
    return yes === undefined || no === undefined || yes === no
      ? null
      : { text: one, yes: yes as Value, no: no as Value };
  };
  for (const cells of cellsOf(text)) {
    for (const cell of cells) {
      const [, one] = pattern.exec(cell.trim()) ?? [];
      const found = one !== undefined && both(one);
      if (found) return found;
    }
  }
  return both(instead) as Either<Value>;
}

/** Days, `2027-04-03`. */
export const eitherDate = (text: string): Either<string> =>
  either(text, DATE, '3/4/2027', 'date', (dayFirst) => ({ dayFirst }));

export const eitherNumber = (text: string): Either<number> =>
  either(text, NUMBER, '1.200', 'number', (comma) => ({ comma }));
