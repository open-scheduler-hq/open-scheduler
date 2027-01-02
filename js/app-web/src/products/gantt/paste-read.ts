/**
 * Text pasted from a spreadsheet, read into tasks (M12 spec §5.1): lines of cells with tabs between, as Excel, Google
 * Sheets and LibreOffice put them into the clipboard. Nothing is guessed in silence: what can't be read, or what the
 * server would refuse, is listed with its row and cell, and what could be read in two ways is said and can be chosen.
 *
 * - **Header:** a first row that names two columns or more, by their own labels or in English or German, or the name
 *   alone, says which cell is what, and may say the unit of the lengths. Without one the cells are `columns` in their
 *   order, but for those the plan calculates.
 * - **Levels:** leading spaces or tabs of a name; or names that stand in a column for each level.
 * - **Marks of numbers and the order of dates:** as the text itself tells where one of them can be read in one way
 *   only, else as the reader's language has them.
 *
 * Nothing here needs a browser.
 */
import { folded, isDay, type Key } from './rows';

/** A column that cells can be read into. */
export interface PasteColumn {
  key: Key;
  label: string;
  type: 'text' | 'number' | 'percent' | 'date' | 'duration' | 'select' | 'boolean';
  options?: readonly { value: string; label: string }[];
  /** A `select` that takes several, `; ` between them. */
  multiple?: boolean;
  /** In a plan of times: a `date` may have a time of day, and a `duration` is in minutes. */
  times?: boolean;
}

/**
 * A number for `number`, `percent` (0 to 100) and `duration` (days, or minutes with `times`), an option's value or
 * several, and for a `date` the day as it was typed, an end's the last one: `2027-03-01`, with `times` and a time of
 * day `2027-03-01T08:00`, by the plan's clock.
 */
export type PastedValue = string | number | boolean | string[];

export interface PastedTask {
  /** 0 at the top; at most one more than the task's before it. */
  level: number;
  /** Without those that were empty or couldn't be read. There is always a `name`. */
  cells: Partial<Record<Key, PastedValue>>;
}

/**
 * Why something couldn't be read: as the kind of its column asks; `option`, none of the choices; `long`, a text that
 * was cut; `hours`, a length that isn't in whole days, in a plan of days; `unit`, a length that is a number alone,
 * under a header with a unit that isn't known; `range`, a date, length or number beyond what the server takes; `name`,
 * a row without one, or without `text` a whole list, by its header: no task is made of it; `column`, no column of the
 * plan; `rows`, more than `MOST_ROWS`, with how many there were as its `text`.
 */
export type Why =
  | 'number'
  | 'percent'
  | 'date'
  | 'duration'
  | 'boolean'
  | 'option'
  | 'long'
  | 'hours'
  | 'unit'
  | 'range'
  | 'name'
  | 'column'
  | 'rows';

export interface PasteProblem {
  /** As a spreadsheet counts them: from 1, with the header and empty rows. */
  row: number;
  /** Null where it isn't about one of the plan's columns. */
  column: Key | null;
  text: string;
  why: Why;
}

export interface Pasted {
  tasks: PastedTask[];
  problems: PasteProblem[];
  /** Dates could have the day or the month first, and nothing in the text tells which. */
  ambiguous: boolean;
  /** How they were read. */
  dayFirst: boolean;
  /** The same of numbers such as `1.200`; `comma`: one stands before decimals. */
  numbers: { ambiguous: boolean; comma: boolean };
  /** Lengths were counted in working days. They were read as days, and a plan counts every day: theirs end sooner. */
  workingDays: boolean;
  /** The first line was read as the header. */
  header: boolean;
}

/** What the reader chose of what `Pasted` says; for what isn't there, the text tells, else the reader's language. */
export interface Asked {
  dayFirst?: boolean | undefined;
  comma?: boolean | undefined;
  header?: boolean | undefined;
}

/** More rows are left out: the server takes 2,000 operations at once (`MAX_OPERATIONS`). */
export const MOST_ROWS = 2000;
/** What the server takes of a name, and of a text field (`MAX_TEXT_LENGTH`). */
export const [LONGEST_NAME, LONGEST_TEXT] = [200, 10_000];
/** The largest number it takes in a field, and the longest length: the days from 1970 to 2199 (`units.py`). */
export const [MOST_NUMBER, MOST_DAYS] = [1e15, Date.UTC(2200, 0, 1) / 86_400_000];
/** No date, number or length is longer as text. Reading a longer one could take long. */
const LONGEST_VALUE = 100;

/** The plan's own work: nothing can be pasted there. */
const CALCULATED: readonly Key[] = ['number', 'slack', 'critical', 'late'];

/** What a header may say besides a column's label, as `plain` has it. */
const NAMES: Partial<Record<Key, readonly string[]>> = {
  number: ['no', 'nr', 'number', 'nummer', 'id', 'wbs', 'psp', 'pspcode'],
  name: [
    'name',
    'task',
    'taskname',
    'activity',
    'title',
    'aufgabe',
    'aufgabenname',
    'vorgang',
    'vorgangsname',
    'titel',
  ],
  start: ['start', 'startdate', 'begin', 'beginn', 'anfang', 'startdatum'],
  end: ['end', 'enddate', 'finish', 'lastday', 'ende', 'enddatum', 'fertigstellen', 'letztertag'],
  duration: [
    'duration',
    'weeks',
    'days',
    'workdays',
    'workingdays',
    'businessdays',
    'hours',
    'minutes',
    'dauer',
    'wochen',
    'tage',
    'arbeitstage',
    'werktage',
    'stunden',
    'minuten',
  ],
  progress: ['progress', 'percentcomplete', 'percentdone', 'fortschritt'],
  status: ['status', 'state'],
  deadline: ['deadline', 'duedate', 'due', 'frist', 'termin', 'stichtag', 'fallig'],
  slack: ['slack', 'float', 'puffer', 'pufferzeit'],
  critical: ['critical', 'kritisch'],
  late: ['late', 'verspatet'],
  parked: ['parked', 'zuruckgestellt', 'geparkt'],
  milestone: ['milestone', 'meilenstein'],
};

const NAMED = new Map(
  Object.entries(NAMES).flatMap(([key, words = []]) => words.map((word) => [word, key as Key] as const)),
);
/** Those of them that may have a unit beside them, without brackets. */
const UNITED = new Map([...NAMED].filter(([, key]) => key === 'duration' || key === 'progress' || key === 'slack'));
/** What says the progress with a `%` beside it. */
const SHARES: readonly string[] = ['done', 'complete', 'completed', 'erledigt', 'abgeschlossen', 'fertig'];
/** Statuses are called so: beside a first task these say how it stands, not what the column is. */
const DONE: readonly string[] = ['done', 'erledigt', 'abgeschlossen'];

/** What a cell says for yes and no, in either language. */
const YES: readonly string[] = ['yes', 'y', 'true', 'ja', 'j', 'wahr', 'x', '✓', '✔', '1'];
const NO: readonly string[] = ['no', 'n', 'false', 'nein', 'falsch', '0'];

/** The cell whose first quote is at `from`; null if it isn't one in quotes, but a text that begins with one. */
function quoted(text: string, from: number): { cell: string; next: number } | null {
  let cell = '';
  for (let at = from + 1; ; ) {
    const end = text.indexOf('"', at);
    if (end === -1) return null;
    cell += text.slice(at, end);
    const after = text[end + 1];
    if (after !== '"') return after === undefined || '\t\r\n'.includes(after) ? { cell, next: end + 1 } : null;
    cell += '"';
    at = end + 2;
  }
}

/** As many cells as Excel has in a row: reading millions of them in one line would hold the page up. */
const MOST_CELLS = 16_384;

/** The text's rows and their cells; of a row, those a spreadsheet can have. */
export function cellsOf(text: string): string[][] {
  const rows: string[][] = [[]];
  const border = /[\t\r\n]|$/g;
  for (let at = 0; ; ) {
    const inQuotes = text[at] === '"' ? quoted(text, at) : null;
    border.lastIndex = at;
    const next = inQuotes?.next ?? border.exec(text)?.index ?? text.length;
    const row = rows.at(-1);
    if (row && row.length < MOST_CELLS) {
      row.push((inQuotes?.cell ?? text.slice(at, next)).replace(/\r\n?/g, '\n'));
    }
    if (next >= text.length) return rows;
    if (text[next] !== '\t') rows.push([]);
    at = next + (text.startsWith('\r\n', next) ? 2 : 1);
  }
}

const filled = (cell: string | undefined): cell is string => cell !== undefined && cell.trim() !== '';

/** Without the `'` that keeps a text from being a formula (`guarded` in copy-write.ts, and the CSV exports). */
const unguarded = (cell: string): string => (/^'+[=+\-@\t]/.test(cell) ? cell.slice(1) : cell);

const DAY_MINUTES = 1440;
/** The minutes of what a length may be said in, English and German. A plan counts every day, so a week has seven. */
const UNITS: readonly [RegExp, number][] = [
  [/^(?:w|wks?|weeks?|wo|wochen?)$/, 7 * DAY_MINUTES],
  [/^(?:d|(?:work|working|business|calendar)?days?|t|tg|at|(?:arbeits|werk|kalender)?tage?n?)$/, DAY_MINUTES],
  [/^(?:h|hrs?|hours?|std|stunden?)$/, 60],
  [/^(?:m|mins?|minutes?|minuten?)$/, 1],
];
const minutesOf = (word: string): number | undefined => UNITS.find(([words]) => words.test(word))?.[1];

/** Folded, and "working days" one word as in German. */
const inWords = (text: string): string =>
  folded(text).replace(/\b(working|work|business|calendar)[\s-]+(?=days?\b)/g, '$1');

/** The words for a day among them that leave out weekends. */
const WORKING = /^(?:at|(?:arbeits|werk)tage?n?|(?:work|working|business)days?)$/;

const BRACKETS = /\([^()]*\)|\[[^[\]]*\]/g;
const withoutBrackets = (header: string): string => header.replace(BRACKETS, ' ');
const wordsOf = (header: string): string[] => inWords(header).split(/[^\p{L}\p{N}]+/u);
const saysWorkingDays = (text: string): boolean =>
  wordsOf(text.replace(/\d+/g, ' ')).some((word) => WORKING.test(word));

/** A header's letters and digits, without what is in brackets: "Dauer (Tage)" is "dauer". */
const plain = (header: string): string => wordsOf(withoutBrackets(header)).join('');

/** The same without a unit outside of brackets: "Dauer in Tagen" is "dauer" too, and "Tage" nothing. */
const unitless = (header: string): string =>
  wordsOf(withoutBrackets(header))
    .filter((word) => word !== 'in' && minutesOf(word) === undefined)
    .join('');

/** As a cell has a column's label. */
const titleOf = (label: string): string => label.replace(/\r\n?/g, '\n').trim();
/** What a header's cell says, or a value's. */
const contentOf = (cell: string): string => unguarded(cell.trim());

/**
 * The minutes of the unit that the header of `column` says, "Dauer (Tage)" or "Tage"; undefined: it says none. Null:
 * nobody knows, as another word stands in brackets ("Dauer (Monate)"), or several units. Under the column's own title,
 * whatever a translation has in brackets there, numbers are the plan's.
 */
function unitOf(header: string, column: PasteColumn): number | null | undefined {
  const inside = (header.match(BRACKETS) ?? []).flatMap(wordsOf).filter((word) => word !== '' && word !== 'in');
  const outside = wordsOf(withoutBrackets(header)).filter((word) => minutesOf(word) !== undefined);
  const said = new Set([...inside, ...outside].map(minutesOf));
  if (said.size === 0) return undefined;
  const [unit] = said;
  if (said.size === 1 && unit !== undefined) return unit;
  return contentOf(header) === titleOf(column.label) ? undefined : null;
}

type Places = (PasteColumn | null)[];

/** The column that each cell of a header names, null for none; also one that a plan can have and `columns` hasn't. */
function keysOf(cells: readonly string[], columns: readonly PasteColumn[]): (Key | null)[] {
  const headers = cells.map(contentOf);
  const keys = headers.map((): Key | null => null);
  const taken = new Set<Key>();
  const labelled = (as: (text: string) => string, these = columns) => {
    const labels = new Map<string, Key[]>();
    for (const { key, label } of these) labels.set(as(label), [...(labels.get(as(label)) ?? []), key]);
    return (header: string) => (as(header) === '' ? [] : (labels.get(as(header)) ?? []));
  };
  // Only what is counted has a unit: "Task D" isn't called "Task" in days, but is a task.
  const counted = columns.filter((column) => COUNTED.includes(column.type));
  const called = (header: string): Key[] => {
    const key = NAMED.get(plain(header)) ?? UNITED.get(unitless(header));
    if (key) return [key];
    return header.includes('%') && SHARES.includes(plain(header)) ? ['progress'] : [];
  };
  for (const named of [labelled(titleOf), labelled(folded), labelled(plain), labelled(unitless, counted), called]) {
    for (const [n, header] of headers.entries()) {
      if (header === '' || keys[n]) continue;
      const key = named(header).find((one) => !taken.has(one));
      if (!key) continue;
      keys[n] = key;
      taken.add(key);
    }
  }
  return keys;
}

/** Whether each filled cell is a column's own title, and each another's. */
function areTitles(cells: readonly string[], columns: readonly PasteColumn[]): boolean {
  const titles = columns.map((column) => titleOf(column.label));
  return cells.filter(filled).every((cell) => {
    const at = titles.indexOf(contentOf(cell));
    if (at !== -1) titles.splice(at, 1);
    return at !== -1;
  });
}

/** Whether the first of `lines` names the columns; `inOrder`: where the cells belong if it doesn't. */
function namesColumns(lines: readonly Line[], columns: readonly PasteColumn[], inOrder: Places): boolean {
  const [first, below] = lines;
  if (!first) return false;
  const keys = keysOf(first.cells, columns);
  const [cell = '', ...others] = first.cells.filter(filled);
  const titles = areTitles(first.cells, columns);
  if (others.length === 0) {
    // Over a list of names, whatever those are. "Aufgabe (1)" is one of them itself, and so is "Aufgabe" over nothing.
    return keys.includes('name') && below !== undefined && (titles || !/[([]/.test(cell));
  }
  // As `writeCopied` has it, whatever else the words may mean: "Done" can be a status, and a field of the plan.
  if (titles) return true;
  const isStatus = statusIn(columns);
  const telling = keys.filter((key, n) => key && !isStatus(first.cells[n] ?? ''));
  const isValue = (cell: string, n: number) => {
    const column = inOrder[n];
    return !keys[n] && filled(cell) && column && MEASURED.includes(column.type) && fits(cell, column);
  };
  return telling.length > 1 && !first.cells.some(isValue);
}

const COUNTED: readonly PasteColumn['type'][] = ['number', 'percent', 'duration'];
const MEASURED: readonly PasteColumn['type'][] = ['date', ...COUNTED];

/** Whether a cell says what a status is called. */
function statusIn(columns: readonly PasteColumn[]): (cell: string) => boolean {
  const options = columns.find((column) => column.key === 'status')?.options ?? [];
  const called = new Set([...DONE, ...options.flatMap(({ value, label }) => [folded(value), folded(label)])]);
  return (cell) => called.has(folded(contentOf(cell)));
}

/** Where the cells belong that stand under a header. */
function placesUnder(header: readonly string[], columns: readonly PasteColumn[]): Places {
  const byKey = new Map(columns.map((column) => [column.key, column]));
  const keys = keysOf(header, columns);
  const places: Places = keys.map((key) => (key && byKey.get(key)) || null);
  // Every list of tasks has their names: under the first header that says nothing else.
  const name = byKey.get('name');
  if (name && !keys.includes('name')) {
    const isStatus = statusIn(columns);
    const unknown = header.findIndex(
      (cell, n) => filled(cell) && !keys[n] && !NAMED.has(plain(contentOf(cell))) && !isStatus(cell),
    );
    if (unknown !== -1) places[unknown] = name;
  }
  return places;
}

type Mark = '.' | ',';

/** What stands before a number's decimals in `locale`. */
export function markIn(locale: string): Mark {
  const parts = new Intl.NumberFormat(locale).formatToParts(1.5);
  return parts.find((part) => part.type === 'decimal')?.value === ',' ? ',' : '.';
}

const GROUPED = /^[+-]?[1-9]\d{0,2}([., ])\d{3}(?:\1\d{3})*(?:([.,])\d+)?$/;
const DECIMAL = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;

/** A number's digits and marks alone, its thousands apart by a space where they were by one or by an apostrophe. */
const bare = (text: string): string =>
  text
    .replace(/\p{Sc}/gu, '')
    .trim()
    .replace(/[\s'’]/g, ' ')
    .replace('−', '-');

/** How a number's thousands and decimals are marked; `open`: the one mark it has could be either (`1.200`). */
function marksOf(number: string): { group: string; decimal: string | undefined; open: boolean } | null {
  const [, group, decimal] = GROUPED.exec(number) ?? [];
  if (group === undefined || group === decimal) return null;
  return { group, decimal, open: decimal === undefined && group !== ' ' && number.split(group).length === 2 };
}

/** `mark`: what stands before decimals where the number alone doesn't tell. */
function numberOf(text: string, mark: Mark): number | null {
  const number = bare(text);
  const marks = marksOf(number);
  if (marks && !(marks.open && marks.group === mark)) {
    return Number(number.replaceAll(marks.group, '').replace(',', '.'));
  }
  return DECIMAL.test(number) ? Number(number.replace(',', '.')) : null;
}

/** The mark before decimals, if `text` is a number that tells. */
function toldMark(text: string): Mark | null {
  const number = bare(text);
  const marks = marksOf(number);
  if (marks?.open || (marks && !marks.decimal && marks.group === ' ')) return null;
  if (marks) return (marks.decimal ?? (marks.group === '.' ? ',' : '.')) as Mark;
  return DECIMAL.test(number) ? ((/[.,]/.exec(number)?.[0] as Mark | undefined) ?? null) : null;
}

const withoutPercent = (text: string): string => text.replace(/^%|%$/, '');

/** The numbers of a length: itself, or its amounts ("1,5 Std., 30 Min."). */
const amountsIn = (text: string): readonly string[] =>
  numberOf(text, '.') === null ? [...folded(text).matchAll(AMOUNT)].flatMap(([, amount]) => amount ?? []) : [text];

const hasPoints = (date: string): boolean =>
  POINTED.test(TIMED.exec(date)?.[1] ?? '') && dateOf(date, true, false) !== null;

/** How `numbers` are to be read: as `asked`, as they and the dates of the text tell, or as the language has it. */
function marksIn(numbers: readonly string[], dates: readonly string[], locale: string, asked: boolean | undefined) {
  const told = new Set(numbers.flatMap((number) => toldMark(number) ?? []));
  // Who writes `1.3.2027` has a comma before decimals. In Switzerland it's a point, so numbers are asked first.
  if (told.size === 0 && dates.some(hasPoints)) told.add(',');
  const [only] = told;
  const mark: Mark = told.size === 1 && only ? only : markIn(locale);
  return {
    ambiguous: told.size !== 1 && numbers.some((number) => marksOf(bare(number))?.open),
    comma: asked ?? mark === ',',
  };
}

const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const POINTED = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d\d)$/;
const SLASHED = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d\d)$/;
/** A date, and the time of day after it. */
const TIMED = /^(.*?)(?:(?:T|,?\s+)(\d{1,2}):([0-5]\d)(?::[0-5]\d)?(?:\s*([ap])\.?m\.?)?)?$/is;

/** The day, if there is one. */
function dayOf(year: string, month: string, date: string): string | null {
  // Of two digits 27 is 2027 and 70 is 1970. Spreadsheets take 30 for 1930 already, but a plan looks ahead.
  const full = year.length === 2 ? `${Number(year) < 70 ? '20' : '19'}${year}` : year;
  const day = [full, month.padStart(2, '0'), date.padStart(2, '0')].join('-');
  return isDay(day) && Number(full) > 0 ? day : null;
}

/** Both days a date with slashes can be; null for any other text. */
function eitherDay(text: string): { dayFirst: string | null; monthFirst: string | null } | null {
  const [, one, , two, year] = SLASHED.exec(TIMED.exec(text)?.[1] ?? '') ?? [];
  if (one === undefined || two === undefined || year === undefined) return null;
  return { dayFirst: dayOf(year, two, one), monthFirst: dayOf(year, one, two) };
}

/** Whether `locale` writes the day before the month. */
function dayBeforeMonth(locale: string): boolean {
  const parts = new Intl.DateTimeFormat(locale).formatToParts(0);
  return parts.find((part) => part.type === 'day' || part.type === 'month' || part.type === 'year')?.type !== 'month';
}

/** How the dates among `texts` are to be read: as `asked`, as they tell themselves, or as the language has it. */
function orderOf(texts: readonly string[], locale: string, asked: boolean | undefined) {
  const both = texts.flatMap((text) => eitherDay(text) ?? []);
  const byDay = both.some((each) => each.dayFirst && !each.monthFirst);
  const byMonth = both.some((each) => each.monthFirst && !each.dayFirst);
  const open = both.some((each) => each.dayFirst && each.monthFirst && each.dayFirst !== each.monthFirst);
  const told = byDay !== byMonth;
  return {
    ambiguous: !told && (open || byDay),
    dayFirst: asked ?? (told ? byDay : dayBeforeMonth(locale)),
  };
}

/** A plan of times goes in steps of 5 minutes (M12 spec §3.1). */
const STEP = 5;

function dateOf(text: string, dayFirst: boolean, times: boolean): string | null {
  const [, date = '', hours, minutes, half] = TIMED.exec(text) ?? [];
  const either = eitherDay(date);
  const [, y, m, d] = YEAR_FIRST.exec(date) ?? [];
  const [, date2, month2, year2] = POINTED.exec(date) ?? [];
  const day = either
    ? either[dayFirst ? 'dayFirst' : 'monthFirst']
    : y && m && d
      ? dayOf(y, m, d)
      : date2 && month2 && year2
        ? dayOf(year2, month2, date2)
        : null;
  if (day === null || !times || hours === undefined || minutes === undefined) return day;
  const hour = half ? (Number(hours) % 12) + (half.toLowerCase() === 'p' ? 12 : 0) : Number(hours);
  if (hour > 23 || (half && Number(hours) > 12) || Number(minutes) % STEP !== 0) return null;
  return `${day}T${String(hour).padStart(2, '0')}:${minutes}`;
}

type Found = { value: PastedValue; why?: 'long' } | { why: Why; text?: string };

/** A length's amount and its unit. */
const AMOUNT = /(\d+(?:[.,]\d+)*)\s*([a-z]+)\.?/g;

/** Days, or minutes with `times`; `unit`: the minutes of what a number alone counts, null if nobody knows. */
function lengthOf(text: string, mark: Mark, times: boolean, unit: number | null): Found {
  const clock = /^(\d+):([0-5]\d)(?::00)?$/.exec(text);
  const alone = numberOf(text, mark);
  let minutes = 0;
  let smallest = 1;
  if (clock) minutes = Number(clock[1]) * 60 + Number(clock[2]);
  else if (alone !== null) {
    if (unit === null) return { why: 'unit' };
    minutes = alone * unit;
    smallest = unit;
  } else {
    const said = inWords(text).replace(/\?$/, ''); // Project's mark of an estimate
    const parts = [...said.matchAll(AMOUNT)];
    if (parts.length === 0 || /[^\s,]/.test(said.replace(AMOUNT, ''))) return { why: 'duration' };
    smallest = DAY_MINUTES;
    for (const [, amount = '', word = ''] of parts) {
      const [number, each] = [numberOf(amount, mark), minutesOf(word)];
      if (number === null || each === undefined) return { why: 'duration' };
      minutes += number * each;
      smallest = Math.min(smallest, each);
    }
  }
  const length = Math.round(minutes * 1e6) / 1e6; // 1.1 hours are 66 minutes, not 66.00…01
  if (length < 0) return { why: 'duration' };
  if (length > MOST_DAYS * DAY_MINUTES) return { why: 'range' };
  if (times) return length % STEP === 0 ? { value: length } : { why: 'duration' };
  // Eight hours may be a day's work, or a third of a day: that isn't for us to say.
  if (length % DAY_MINUTES !== 0) return { why: smallest < DAY_MINUTES ? 'hours' : 'duration' };
  return { value: length / DAY_MINUTES };
}

/** What is said of a percentage: a number with `%` is one, a number alone may be a share of one. */
function percentOf(text: string, mark: Mark): { number: number; signed: boolean } | null {
  const number = numberOf(withoutPercent(text), mark);
  return number === null ? null : { number, signed: withoutPercent(text) !== text };
}

function cut(text: string, most: number): Found {
  if (text.length <= most) return { value: text };
  const signs = [...text]; // the server counts an emoji as one
  return signs.length <= most ? { value: text } : { value: signs.slice(0, most).join(''), why: 'long' };
}

/** What stands between `;` or line breaks; not those in a part in quotes, as `several` in copy-write.ts writes them. */
function partsOf(text: string): string[] {
  const part = /\s*("[^"]*(?:""[^"]*)*"(?=\s*(?:[;\n]|$))|[^;\n]*)(?:\s*[;\n]|$)/gy;
  return [...text.matchAll(part)].flatMap(([, one]) => one?.trim() || []);
}
const unquoted = (part: string): string => (/^".*"$/s.test(part) ? part.slice(1, -1).replaceAll('""', '"') : part);

function choiceOf(text: string, { options = [], multiple }: PasteColumn): Found {
  const find = (one: string) =>
    options.find(({ label }) => label.trim() === one.trim()) ??
    options.find(({ value }) => value === one) ??
    options.find(({ label, value }) => folded(label) === folded(one) || folded(value) === folded(one));
  const whole = find(text);
  if (!multiple) return whole ? { value: whole.value } : { why: 'option' };
  const parts = partsOf(text).map((part) => ({ part, option: find(unquoted(part)) ?? find(part) }));
  const missing = parts.find(({ option }) => !option);
  if (!missing) return { value: [...new Set(parts.flatMap(({ option }) => option?.value ?? []))] };
  return whole ? { value: [whole.value] } : { why: 'option', text: missing.part };
}

/** How a text writes what its cells alone don't tell. */
interface Manner {
  mark: Mark;
  dayFirst: boolean;
  /** The columns of percentages whose numbers without a `%` are shares of one. */
  shares?: ReadonlySet<PasteColumn>;
  /** The minutes of the units that the header says for lengths, as `unitOf` has them. */
  units?: ReadonlyMap<PasteColumn, number | null | undefined>;
}

/** What a filled cell holds. */
function read(cell: string, column: PasteColumn, { mark, dayFirst, shares, units }: Manner): Found {
  if (column.type === 'text') return cut(unguarded(cell), LONGEST_TEXT);
  const text = contentOf(cell);
  if (column.type === 'select') return choiceOf(text, column);
  if (text.length > LONGEST_VALUE) return { why: column.type };
  const times = column.times === true;
  switch (column.type) {
    case 'number': {
      const number = numberOf(text, mark);
      if (number === null) return { why: 'number' };
      return Math.abs(number) <= MOST_NUMBER ? { value: number } : { why: 'range' };
    }
    case 'percent': {
      const said = percentOf(text, mark);
      if (!said) return { why: 'percent' };
      const share = !said.signed && shares?.has(column);
      // A plan has whole ones: 40.5 % is 41. And 0.285 is 28.5 %, not 28.499999999999996.
      const percent = share ? Number((said.number * 100).toPrecision(12)) : said.number;
      return percent >= 0 && percent <= 100 ? { value: Math.round(percent) } : { why: 'percent' };
    }
    case 'date': {
      const date = dateOf(text, dayFirst, times);
      if (date === null) return { why: 'date' };
      // The plan's own dates are 1970 to 2199; a field takes any.
      const inPlan = date >= '1970' && date < '2200';
      return inPlan || column.key.startsWith('field:') ? { value: date } : { why: 'range' };
    }
    case 'duration': {
      const unit = units?.get(column);
      // A task that comes too late for the next one has less than no slack.
      const less = column.key === 'slack' && /^[-−]/.test(text);
      const given = unit === undefined ? (times ? 60 : DAY_MINUTES) : unit;
      const found = lengthOf(less ? text.slice(1) : text, mark, times, given);
      return less && 'value' in found ? { value: 0 - Number(found.value) } : found;
    }
    case 'boolean': {
      const word = folded(text);
      if (YES.includes(word)) return { value: true };
      return NO.includes(word) ? { value: false } : { why: 'boolean' };
    }
  }
}

/** Whether a cell says something that `column` is for, in whichever manner, be it too much. */
const fits = (cell: string, column: PasteColumn): boolean =>
  [read(cell, column, { mark: ',', dayFirst: true }), read(cell, column, { mark: '.', dayFirst: false })].some(
    (found) => 'value' in found || found.why === 'hours' || found.why === 'range',
  );

interface Line {
  row: number;
  cells: string[];
  /** How far in its name stands. */
  indent: number;
}

/** How many spaces a tab is worth where a text has both. */
const TAB = 4;

/**
 * `lines` with the tabs before their names taken for levels, if that is what they are, and the spaces counted. Else a
 * row without a name would get one from its next cell.
 */
function indented(lines: readonly Line[], places: Places, header: boolean): Line[] {
  const nameAt = places.findIndex((column) => column?.key === 'name');
  // A spreadsheet's rows all have as many cells: an empty one there is a cell without anything in it, unless each row
  // has nothing but its name, in the column of its level.
  const even = lines.every((line) => line.cells.length === lines[0]?.cells.length);
  const names = !header && lines.every((line) => line.cells.filter(filled).length === 1);
  const tabs = nameAt === 0 && (!even || names);
  /** How many cells can't belong where they stand. */
  const misfits = (cells: readonly string[]) =>
    cells.filter((cell, n) => {
      const column = places[n];
      return n > 0 && filled(cell) && !(column && fits(cell, column));
    }).length;
  const isLevel = (cells: readonly string[], before: number) =>
    misfits(cells.slice(before)) < misfits(cells) || (names && places[before]?.type === 'text');
  return lines.map(({ row, cells }) => {
    const first = tabs ? cells.findIndex(filled) : 0;
    const before = first > 0 && isLevel(cells, first) ? first : 0;
    const spaces =
      /^\s*/
        .exec(cells[nameAt + before] ?? '')?.[0]
        .split('\n')
        .at(-1) ?? '';
    return { row, cells: cells.slice(before), indent: before * TAB + spaces.replaceAll('\t', ' '.repeat(TAB)).length };
  });
}

/** `asked`: what the reader chose, after the text was read once without. */
export function readPasted(text: string, columns: readonly PasteColumn[], locale: string, asked: Asked = {}): Pasted {
  // The server refuses a NUL and half an emoji.
  const lines = cellsOf(text.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\ufffd'))
    .map((cells, n): Line => ({ row: n + 1, cells, indent: 0 }))
    .filter((line) => line.cells.some(filled));
  const inOrder: Places = columns.filter((column) => !CALCULATED.includes(column.key));
  const header = (asked.header ?? namesColumns(lines, columns, inOrder)) ? lines[0] : undefined;
  const places = header ? placesUnder(header.cells, columns) : inOrder;
  const nameAt = places.findIndex((column) => column?.key === 'name');
  const all = indented(lines, places, header !== undefined).slice(header ? 1 : 0);
  const problems: PasteProblem[] = [];
  const beyond = all[MOST_ROWS];
  if (beyond) problems.push({ row: beyond.row, column: null, text: String(all.length), why: 'rows' });
  const body = nameAt === -1 ? [] : all.slice(0, MOST_ROWS);
  if (nameAt === -1 && header) problems.push({ row: header.row, column: 'name', text: '', why: 'name' });

  /** The first cell with something in it that has no column. */
  const lost = new Map<number, { row: number; text: string }>();
  for (const { row, cells } of body) {
    for (const [n, cell] of cells.entries())
      if (!places[n] && !lost.has(n) && filled(cell)) lost.set(n, { row, text: cell });
  }
  for (const [n, cell] of [...lost].sort(([a], [b]) => a - b)) {
    const title = header?.cells[n]?.trim();
    const at = header && title ? { row: header.row, text: title } : cell;
    problems.push({ ...at, column: null, why: 'column' });
  }

  const placed = places.flatMap((column, n) => (column ? [{ column, n }] : []));
  /** The filled cells of a column, or of all of some types, but for what is too long to be read. */
  const textsOf = (...of: (PasteColumn | PasteColumn['type'])[]): string[] =>
    placed.flatMap(({ column, n }) =>
      of.includes(column) || of.includes(column.type)
        ? body.flatMap(({ cells }) => {
            const cell = contentOf(cells[n] ?? '');
            return cell === '' || cell.length > LONGEST_VALUE ? [] : cell;
          })
        : [],
    );
  const dates = textsOf('date');
  const order = orderOf(dates, locale, asked.dayFirst);
  const written = [...textsOf('number', 'percent').map(withoutPercent), ...textsOf('duration').flatMap(amountsIn)];
  const numbers = marksIn(written, dates, locale, asked.comma);
  const mark = numbers.comma ? ',' : '.';
  // A spreadsheet keeps 40 % as 0.4. Where one number is above 1, they all are percentages as they stand.
  const shares = new Set(
    placed.flatMap(({ column }) => {
      if (column.type !== 'percent') return [];
      const alone = textsOf(column).flatMap((each) => percentOf(each, mark) ?? []);
      return alone.every(({ signed, number }) => signed || number <= 1) ? column : [];
    }),
  );
  const lengths = header ? placed.filter(({ column }) => column.type === 'duration') : [];
  const units = new Map(lengths.map(({ column, n }) => [column, unitOf(header?.cells[n] ?? '', column)]));
  const manner: Manner = { mark, dayFirst: order.dayFirst, shares, units };
  const workingDays = [...lengths.map(({ n }) => header?.cells[n] ?? ''), ...textsOf('duration')].some(saysWorkingDays);

  const tasks: PastedTask[] = [];
  /** How far in the groups around the task stand, and the task itself. */
  const around: number[] = [];
  for (const { row, cells, indent } of body) {
    const name = contentOf(cells[nameAt] ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .join(' ');
    if (name === '') {
      problems.push({ row, column: 'name', text: cells.find(filled)?.trim() ?? '', why: 'name' });
      continue;
    }
    while (around.length > 0 && (around.at(-1) ?? 0) >= indent) around.pop();
    around.push(indent);
    const task: PastedTask = { level: around.length - 1, cells: {} };
    for (const { column, n } of placed) {
      const cell = cells[n];
      if (!filled(cell)) continue;
      const found = n === nameAt ? cut(name, LONGEST_NAME) : read(cell, column, manner);
      if ('value' in found) task.cells[column.key] = found.value;
      if (found.why) {
        const said = 'text' in found ? found.text : undefined;
        problems.push({ row, column: column.key, text: said ?? cell.trim(), why: found.why });
      }
    }
    tasks.push(task);
  }
  return { tasks, problems, ...order, numbers, workingDays, header: header !== undefined };
}
