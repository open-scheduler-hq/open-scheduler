/**
 * Tasks as text (M12 spec §5.1): what Excel, Google Sheets and LibreOffice put into the clipboard, read into tasks or
 * listed as not readable, never guessed in silence; and the text that copied tasks are written as, which reads back.
 */
import { describe, expect, it } from 'vitest';
import { type Copied, readOwn, writeCopied } from '../src/products/gantt/copy-write';
import type { TaskLink } from '../src/products/gantt/data';
import {
  cellsOf as cellsIn,
  type PasteColumn,
  type PastedTask,
  type PastedValue,
  readPasted,
} from '../src/products/gantt/paste-read';
import { type Key, type PlanTask, type Value, valueReader } from '../src/products/gantt/rows';
import { taskId, taskOut } from './gantt';

const STATUS: PasteColumn = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: [
    { value: 'todo', label: 'Offen' },
    { value: 'doing', label: 'In Arbeit' },
    { value: 'done', label: 'Erledigt' },
  ],
};
const NAME: PasteColumn = { key: 'name', label: 'Aufgabe', type: 'text' };
const START: PasteColumn = { key: 'start', label: 'Beginn', type: 'date' };
const END: PasteColumn = { key: 'end', label: 'Ende', type: 'date' };
const DURATION: PasteColumn = { key: 'duration', label: 'Dauer', type: 'duration' };
const PROGRESS: PasteColumn = { key: 'progress', label: 'Fertig', type: 'percent' };
const BUDGET: PasteColumn = { key: 'field:budget', label: 'Budget', type: 'number' };
const CLIENT: PasteColumn = { key: 'field:client', label: 'Kunde', type: 'text' };
const SIGNED: PasteColumn = { key: 'field:signed', label: 'Unterschrieben', type: 'boolean' };

const COLUMNS = [NAME, START, END, DURATION, PROGRESS, STATUS, BUDGET, CLIENT, SIGNED];

/** The cells of the tasks read with these columns alone, in a list without a header. */
const cells = (text: string, columns: readonly PasteColumn[], locale = 'de') =>
  readPasted(text, columns, locale).tasks.map((task) => task.cells);
/** What one cell of `column` is read as; the reason where it can't be. */
function one(cell: string, column: PasteColumn, locale = 'de'): PastedValue | undefined {
  const { tasks, problems } = readPasted(`A\t${cell}`, [NAME, column], locale);
  return problems[0] ? `! ${problems[0].why}` : tasks[0]?.cells[column.key];
}
/** The tasks by name, `>` for each level. */
const outline = (text: string, columns: readonly PasteColumn[] = COLUMNS) =>
  readPasted(text, columns, 'de').tasks.map((task) => '>'.repeat(task.level) + task.cells.name);

describe('the cells of a text', () => {
  it('are at most 16,384 in a line, as in Excel, and the lines after it are all there', () => {
    const wide = `${'x\t'.repeat(20_000)}"two\nlines"`;
    expect(cellsIn(`${wide}\nnext\tone`).map((row) => row.length)).toEqual([16_384, 2]);
  });
});

describe('the text of a spreadsheet', () => {
  const DESIGN = { level: 0, cells: { name: 'Design', start: '2027-03-01', progress: 40 } };
  const BUILD = { level: 0, cells: { name: 'Bau, Teil 1', start: '2027-03-15' } };

  it('reads Excel’s: lines end with CR LF, the last one too', () => {
    const text = 'Aufgabe\tBeginn\tFertig\r\nDesign\t01.03.2027\t40 %\r\nBau, Teil 1\t15.03.2027\t\r\n';
    expect(readPasted(text, COLUMNS, 'de')).toEqual({
      tasks: [DESIGN, BUILD],
      problems: [],
      ambiguous: false,
      dayFirst: true,
      numbers: { ambiguous: false, comma: true },
      workingDays: false,
      header: true,
    });
  });

  it('reads Google Sheets’: lines end with LF, the last one with nothing', () => {
    const text = 'Aufgabe\tBeginn\tFertig\nDesign\t1.3.2027\t40%\nBau, Teil 1\t15.3.2027\t';
    expect(readPasted(text, COLUMNS, 'de').tasks).toEqual([DESIGN, BUILD]);
  });

  it('reads LibreOffice’s: lines end with LF, the last one too', () => {
    const text = 'Aufgabe\tBeginn\tFertig\nDesign\t01.03.27\t40 %\nBau, Teil 1\t15.03.27\t\n';
    expect(readPasted(text, COLUMNS, 'de').tasks).toEqual([DESIGN, BUILD]);
  });

  it('reads the lone CR of old programs on a Mac', () => {
    expect(outline('Design\rBau\r')).toEqual(['Design', 'Bau']);
  });

  it('keeps a line break and a tab in a quoted cell, where quotes are doubled', () => {
    const text = 'Design\t"Zeile 1\nmit ""Zitat""\tund Tab"\r\nBau\tx\r\n';
    expect(cells(text, [NAME, CLIENT])).toEqual([
      { name: 'Design', 'field:client': 'Zeile 1\nmit "Zitat"\tund Tab' },
      { name: 'Bau', 'field:client': 'x' },
    ]);
  });

  it('has one kind of line break in a cell, whichever the clipboard makes of it', () => {
    expect(cells('Design\t"a\r\nb\rc"', [NAME, CLIENT])).toEqual([{ name: 'Design', 'field:client': 'a\nb\nc' }]);
  });

  it('makes a name of several lines one line', () => {
    expect(outline('"Design\nund  Konzept"\r\n')).toEqual(['Design und Konzept']);
  });

  it('takes quotes that only belong to the text as they are', () => {
    const text = 'Rohr 5" legen\tx\n"Alpha" planen\ty\n"Beta\tz';
    expect(cells(text, [NAME, CLIENT])).toEqual([
      { name: 'Rohr 5" legen', 'field:client': 'x' },
      { name: '"Alpha" planen', 'field:client': 'y' },
      { name: '"Beta', 'field:client': 'z' },
    ]);
  });

  it('takes a quote that nothing closes, or that more text follows, as an ordinary character', () => {
    const names = (text: string) => cells(text, [NAME, CLIENT]).map((each) => [each.name, each['field:client']]);
    expect(names('"Beta\tx\nGamma\ty\nDelta\tz')).toEqual([
      ['"Beta', 'x'],
      ['Gamma', 'y'],
      ['Delta', 'z'],
    ]);
    expect(names('"Beta\tx\nGamma\t5" breit\nDelta\tz')).toEqual([
      ['"Beta', 'x'],
      ['Gamma', '5" breit'],
      ['Delta', 'z'],
    ]);
    expect(names('"Alpha" planen\tx\n"Beta"\ty')).toEqual([
      ['"Alpha" planen', 'x'],
      ['Beta', 'y'],
    ]);
  });

  it('leaves empty lines out, and counts them in what it says of a row', () => {
    const { tasks, problems } = readPasted('Design\t\n\t\n \t\nBau\tbald\n\n', [NAME, START], 'de');
    expect(tasks.map((task) => task.cells.name)).toEqual(['Design', 'Bau']);
    expect(problems).toEqual([{ row: 4, column: 'start', text: 'bald', why: 'date' }]);
  });

  it('is nothing where there is nothing', () => {
    for (const header of [undefined, true]) {
      expect(readPasted('\r\n', COLUMNS, 'de', { header })).toEqual({
        tasks: [],
        problems: [],
        ambiguous: false,
        dayFirst: true,
        numbers: { ambiguous: false, comma: true },
        workingDays: false,
        header: false,
      });
    }
  });
});

describe('the header row', () => {
  const read = (text: string, columns: readonly PasteColumn[] = COLUMNS) => readPasted(text, columns, 'de');

  it('is read in German and in English, whatever the reader’s language, case and units', () => {
    const wanted = [{ level: 0, cells: { name: 'Design', start: '2027-03-01', duration: 5, progress: 40 } }];
    expect(read('Vorgangsname\tAnfang\tDauer (Tage)\t% abgeschlossen\nDesign\t1.3.2027\t5\t40 %').tasks).toEqual(
      wanted,
    );
    expect(read('Task Name\tSTART\tDuration (days)\t% Complete\nDesign\t1.3.2027\t5\t40 %').tasks).toEqual(wanted);
  });

  it('gives each column its place, in any order', () => {
    expect(read('Ende\tKunde\tAufgabe\n5.3.2027\tAcme\tDesign').tasks).toEqual([
      { level: 0, cells: { end: '2027-03-05', 'field:client': 'Acme', name: 'Design' } },
    ]);
  });

  it('isn’t a first task: without one, the cells are the columns in their order', () => {
    expect(read('Design\t1.3.2027\t5.3.2027').tasks).toEqual([
      { level: 0, cells: { name: 'Design', start: '2027-03-01', end: '2027-03-05' } },
    ]);
    expect(outline('Start\nBau\nEnde')).toEqual(['Start', 'Bau', 'Ende']);
    expect(outline('Start\t1.3.2027\nBau\t2.3.2027')).toEqual(['Start', 'Bau']);
    expect(
      outline('Kick-off\tMeilenstein\nBau\t', [NAME, CLIENT, { key: 'milestone', label: 'M', type: 'boolean' }]),
    ).toEqual(['Kick-off', 'Bau']);
  });

  it('isn’t a first task whose status is called “Erledigt” or “Done”, nor one whose client is “Kunde”', () => {
    const done = (label: string) => ({ ...STATUS, options: [{ value: 'x', label }, ...(STATUS.options ?? [])] });
    const names = (text: string, columns: readonly PasteColumn[], locale = 'de') =>
      readPasted(text, columns, locale).tasks.map((task) => [task.cells.name, task.cells.status]);
    expect(names('Konzept\t\t\t\t\tErledigt\nEntwurf\nBau', [NAME, START, END, DURATION, PROGRESS, STATUS])).toEqual([
      ['Konzept', 'done'],
      ['Entwurf', undefined],
      ['Bau', undefined],
    ]);
    const list = 'Konzept\tErledigt\nEntwurf\tIn Arbeit\nBau\tOffen';
    expect(readPasted(list, [NAME, STATUS, PROGRESS], 'de')).toMatchObject({ problems: [], header: false });
    expect(names(list, [NAME, STATUS, PROGRESS]).map(([name]) => name)).toEqual(['Konzept', 'Entwurf', 'Bau']);
    expect(names('Concept\tDone\nDraft\tx', [NAME, done('Done')], 'en')[0]).toEqual(['Concept', 'x']);
    expect(outline('Vertrag\tKunde\nBau\tAcme', [NAME, CLIENT])).toEqual(['Vertrag', 'Bau']);
    // Any name that the plan's statuses have, though a column could be meant; and the words for "done" in any plan.
    expect(names('Ende\tTermin\nBau\t', [NAME, done('Termin')])[0]).toEqual(['Ende', 'x']);
    for (const word of ['Done', 'erledigt', 'Abgeschlossen']) {
      const own: PasteColumn = { key: 'field:own', label: word, type: 'text' };
      expect(outline(`Start\t${word}\nBau\t`, [NAME, own]), word).toEqual(['Start', 'Bau']);
    }
  });

  it('names two columns, or is the name alone over something else', () => {
    const header = (text: string) => read(text).header;
    expect(header('Aufgabe\tBeginn\nBau\t')).toBe(true);
    expect(header('Nr.\tVorgang\n1\tBau')).toBe(true); // a column that the list could have, too
    expect(header('Arbeitspaket\tBeginn\nBau\t')).toBe(false);
    expect(header('Start\tBeginn\nBau\t')).toBe(false); // the same column twice
    expect(header('Aufgabe\nBau')).toBe(true);
    expect(header('Aufgabe')).toBe(false); // over nothing it's a task
    for (const word of ['% done', '% erledigt', 'Progress', 'Fortschritt', 'Fortschritt in %', '% Complete']) {
      expect(header(`Aufgabe\t${word}\nBau\t40`), word).toBe(true);
    }
    // Without the `%` these say how a task stands.
    for (const word of ['Complete', 'Completed', 'Fertig']) {
      expect(readPasted(`Start\t${word}\nBau\t`, [NAME, CLIENT], 'de').header, word).toBe(false);
    }
  });

  it('has no value in it where a column of dates, numbers, percentages or lengths would be', () => {
    const header = (cell: string, column: PasteColumn) =>
      readPasted(`Start\tEnde\t${cell}\nBau\t\t`, [NAME, CLIENT, column], 'de').header;
    expect(header('x', START)).toBe(true);
    expect(header('1.3.2027', START)).toBe(false);
    expect(header('1.200,50', BUDGET)).toBe(false);
    expect(header('40 %', PROGRESS)).toBe(false);
    expect(header('5 Tage', DURATION)).toBe(false);
    expect(header('8 h', DURATION)).toBe(false);
    // But a column may itself be called so.
    const year: PasteColumn = { key: 'field:year', label: '2027', type: 'number' };
    expect(readPasted('Aufgabe\t2027\nBau\t5', [NAME, year], 'de')).toMatchObject({
      header: true,
      tasks: [{ cells: { name: 'Bau', 'field:year': 5 } }],
    });
  });

  it('is what the reader says it is', () => {
    const asked = (text: string, header: boolean) => {
      const pasted = readPasted(text, [NAME, START, CLIENT], 'de', { header });
      return [pasted.header, pasted.tasks.map((task) => task.cells.name), pasted.problems.map(({ why }) => why)];
    };
    expect(asked('Arbeitspaket\tBeginn\nBau\t1.3.2027', true)).toEqual([true, ['Bau'], []]);
    expect(asked('Aufgabe\tBeginn\nBau\t1.3.2027', false)).toEqual([false, ['Aufgabe', 'Bau'], ['date']]);
  });

  it('is found without comparing each of its cells with each column', () => {
    let read = 0;
    const columns = COLUMNS.map((column) => ({
      ...column,
      get label() {
        read += 1;
        return column.label;
      },
    }));
    readPasted(`${'x\t'.repeat(5000)}\nBau`, columns, 'de');
    expect(read).toBeLessThan(20 * columns.length);
  });

  it('puts no cell of a list without one into a column that is calculated', () => {
    const number: PasteColumn = { key: 'number', label: 'Nr.', type: 'text' };
    expect(cells('Design\t1.3.2027', [number, NAME, START])).toEqual([{ name: 'Design', start: '2027-03-01' }]);
  });

  it('takes a name alone for a header, whatever is below it: “Aufgabe” over a list', () => {
    expect(outline('Aufgabe\nDesign\nBau')).toEqual(['Design', 'Bau']);
    expect(outline('Aufgabe\nStart\nBau\nEnde')).toEqual(['Start', 'Bau', 'Ende']);
    expect(outline('Vorgang\nAufgabe')).toEqual(['Aufgabe']);
    expect(outline('Task\t\nDone\t1.3.2027')).toEqual(['Done']);
    const status = { ...STATUS, options: [{ value: 'x', label: 'Aufgabe' }] };
    expect(outline('Aufgabe\nBau', [NAME, status])).toEqual(['Bau']);
  });

  it('isn’t a first task that only begins like one: “Aufgabe (1)” or “Task D”', () => {
    for (const list of ['Aufgabe (1)\nAufgabe (2)', 'Task D\nTask E', 'Aufgabe T\nAufgabe U', 'Task [a]\nTask [b]']) {
      expect(outline(list), list).toEqual(list.split('\n'));
    }
    const name = { ...NAME, label: 'Name (kurz)' };
    expect(outline('Name (kurz)\nBau', [name, START])).toEqual(['Bau']); // its own title, whatever that is
  });

  it('is there where each of two cells or more is a column’s own title, whatever else the words mean', () => {
    const own = (label: string, type: PasteColumn['type'] = 'text'): PasteColumn => ({
      key: `field:f${label.length}`,
      label,
      type,
    });
    const task = { ...NAME, label: 'Task' };
    const done = readPasted('Task\tDone\nA\tx', [task, own('Done')], 'en');
    expect(done).toMatchObject({ header: true, problems: [], tasks: [{ cells: { name: 'A', 'field:f4': 'x' } }] });
    const header = (line: string, ...columns: PasteColumn[]) =>
      readPasted(`${line}\nBau`, [NAME, ...columns], 'de').header;
    expect(header('Aufgabe\tErledigt', own('Erledigt', 'boolean'))).toBe(true);
    expect(header('Aufgabe\tOffen', own('Offen'), STATUS)).toBe(true);
    expect(header('Aufgabe\t\t2027\t5 Tage', own('2027', 'number'), own('5 Tage', 'duration'))).toBe(true);
    expect(header("Aufgabe\t'=Summe", own('=Summe'))).toBe(true); // as we write it
    // The line breaks and spaces of a title are no difference; here the words alone would be a status.
    const status = { ...STATUS, options: [{ value: 'x', label: 'Erster\nTermin' }] };
    expect(header('Aufgabe\t"Erster\nTermin"', own('Erster\r\nTermin'), status)).toBe(true);
    expect(header('Aufgabe\tErledigt', own(' Erledigt '))).toBe(true);
    // Nearly isn't enough, nor is one title for two cells, nor some of them.
    expect(header('aufgabe\terledigt', own('Erledigt'))).toBe(false);
    expect(header('Erledigt\tErledigt', own('Erledigt'))).toBe(false);
    expect(header('Erledigt\tErledigt', own('Erledigt'), { ...CLIENT, label: 'Erledigt' })).toBe(true);
    expect(header('Erledigt\tAufgabe\tx', own('Erledigt'))).toBe(false);
  });

  it('gives a column to its exact title first, before one that only differs in case or accents', () => {
    const columns = [NAME, { ...CLIENT, key: 'field:a' as Key, label: 'Öl' }, { ...CLIENT, label: 'Ol' }];
    expect(cells('Aufgabe\tOl\tÖl\nBau\t1\t2', columns)).toEqual([
      { name: 'Bau', 'field:client': '1', 'field:a': '2' },
    ]);
  });

  it('takes the first column with an unknown header for the name, if none says it is', () => {
    expect(read('Nr.\tArbeitspaket\tBeginn\n1\tDesign\t1.3.2027').tasks).toEqual([
      { level: 0, cells: { name: 'Design', start: '2027-03-01' } },
    ]);
  });

  it('prefers a column’s own label to our other words for it, and the whole label to its beginning', () => {
    const columns: PasteColumn[] = [
      NAME,
      { key: 'deadline', label: 'Frist', type: 'date' },
      { key: 'field:termin', label: 'Termin', type: 'text' },
      { key: 'field:eur', label: 'Kosten (EUR)', type: 'number' },
      { key: 'field:usd', label: 'Kosten (USD)', type: 'number' },
    ];
    expect(read('Aufgabe\tTermin\tFrist\tKosten (USD)\nDesign\tnachts\t1.3.2027\t5', columns).tasks[0]?.cells).toEqual({
      name: 'Design',
      'field:termin': 'nachts',
      deadline: '2027-03-01',
      'field:usd': 5,
    });
  });

  it('says once that a column isn’t known, and nothing of one without cells', () => {
    const { tasks, problems } = read('Aufgabe\tVorgänger\tLeer\tBeginn\nDesign\t\t\t1.3.2027\nBau\t1\t\t\nTest\t2\t\t');
    expect(tasks).toHaveLength(3);
    expect(problems).toEqual([{ row: 1, column: null, text: 'Vorgänger', why: 'column' }]);
  });

  it('says once that a list has more columns than the table', () => {
    expect(readPasted('A\t1.3.2027\tx\nB\t\ty', [NAME, START], 'de').problems).toEqual([
      { row: 1, column: null, text: 'x', why: 'column' },
    ]);
  });

  it('says once that no column is the name, and makes nothing', () => {
    expect(read('Beginn\tEnde\n1.3.2027\t2.3.2027\n3.3.2027\t4.3.2027')).toMatchObject({
      tasks: [],
      problems: [{ row: 1, column: 'name', text: '', why: 'name' }],
    });
  });
});

describe('levels', () => {
  it('come from leading spaces, however many a level has', () => {
    expect(outline('Design\n  Konzept\n  Entwurf\n      Handy\n  Freigabe\nBau')).toEqual([
      'Design',
      '>Konzept',
      '>Entwurf',
      '>>Handy',
      '>Freigabe',
      'Bau',
    ]);
  });

  it('come from a spreadsheet’s cells with leading spaces beside other columns', () => {
    expect(
      outline('Aufgabe\tBeginn\r\nDesign\t1.3.2027\r\n   Konzept\t1.3.2027\r\n\u00a0\u00a0\u00a0Entwurf\t\r\n'),
    ).toEqual(['Design', '>Konzept', '>Entwurf']);
  });

  it('come from leading tabs, with other columns or without', () => {
    expect(outline('Design\n\tKonzept\n\t\tHandy\nBau')).toEqual(['Design', '>Konzept', '>>Handy', 'Bau']);
    expect(readPasted('Aufgabe\tBeginn\nDesign\t1.3.2027\n\tKonzept\t2.3.2027', COLUMNS, 'de').tasks).toEqual([
      { level: 0, cells: { name: 'Design', start: '2027-03-01' } },
      { level: 1, cells: { name: 'Konzept', start: '2027-03-02' } },
    ]);
  });

  it('come from names that stand in a column for each level', () => {
    expect(outline('Design\t\t\r\n\tKonzept\t\r\n\t\tHandy\r\nBau\t\t\r\n')).toEqual([
      'Design',
      '>Konzept',
      '>>Handy',
      'Bau',
    ]);
  });

  it('begin at the top, and go down one at a time', () => {
    expect(outline('    Konzept\n  Entwurf\n          Handy\n    Tablet')).toEqual([
      'Konzept',
      'Entwurf',
      '>Handy',
      '>Tablet',
    ]);
  });

  it('don’t come from a cell without a name: that row is listed, not moved', () => {
    const { tasks, problems } = readPasted('Aufgabe\tBeginn\nDesign\t1.3.2027\n\t2.3.2027', COLUMNS, 'de');
    expect(tasks).toHaveLength(1);
    expect(problems).toEqual([{ row: 3, column: 'name', text: '2.3.2027', why: 'name' }]);
  });

  it('don’t come from one where rows have different lengths either: no value slides into another column', () => {
    const { tasks, problems } = readPasted('Aufgabe\tBeginn\nDesign\t1.3.2027\n\t8.3.2027\nBau', COLUMNS, 'de');
    expect(tasks.map((task) => [task.level, task.cells.name])).toEqual([
      [0, 'Design'],
      [0, 'Bau'],
    ]);
    expect(problems).toEqual([{ row: 3, column: 'name', text: '8.3.2027', why: 'name' }]);
    const listed = (text: string, columns: readonly PasteColumn[]) =>
      readPasted(text, columns, 'de').problems.map(({ row, why, text: cell }) => [row, why, cell]);
    expect(listed('Aufgabe\tKunde\nDesign\tAcme\n\tMüller\nBau', COLUMNS)).toEqual([[3, 'name', 'Müller']]);
    expect(listed('Design\t\n\t8.3.2027\nBau\t', [NAME, START])).toEqual([[2, 'name', '8.3.2027']]);
    expect(listed('Design\t\n\tOffen\nBau\t', [NAME, STATUS])).toEqual([[2, 'name', 'Offen']]);
  });

  it('come from a tab before a name that wouldn’t fit where it stands', () => {
    expect(outline('Aufgabe\tBeginn\nDesign\t1.3.2027\n\tKonzept\n\tEntwurf\nBau')).toEqual([
      'Design',
      '>Konzept',
      '>Entwurf',
      'Bau',
    ]);
    expect(outline('Aufgabe\tKunde\nDesign\tAcme\n\tKonzept\tAcme\nBau')).toEqual(['Design', '>Konzept', 'Bau']);
    expect(outline('Design\n\tKonzept\nBau', [NAME, CLIENT])).toEqual(['Design', '>Konzept', 'Bau']);
  });
});

describe('dates', () => {
  it('have the day first with points between, in any language', () => {
    for (const locale of ['de', 'en', 'en-US']) {
      expect(one('1.3.2027', START, locale)).toBe('2027-03-01');
      expect(one('01.03.27', START, locale)).toBe('2027-03-01');
      expect(one('1. 3. 2027', START, locale)).toBe('2027-03-01');
    }
  });

  it('have the year first as ISO writes them', () => {
    expect(one('2027-03-01', START)).toBe('2027-03-01');
    expect(one('2027/3/1', START, 'en-US')).toBe('2027-03-01');
  });

  it('with slashes are read as the reader’s language does, and it says that they could be others', () => {
    const read = (locale: string, dayFirst?: boolean) => {
      const { tasks, ambiguous, dayFirst: used } = readPasted('A\t3/1/2027', [NAME, START], locale, { dayFirst });
      return [tasks[0]?.cells.start, ambiguous, used];
    };
    expect(read('en-US')).toEqual(['2027-03-01', true, false]);
    expect(read('en')).toEqual(['2027-03-01', true, false]);
    expect(read('en-GB')).toEqual(['2027-01-03', true, true]);
    expect(read('de')).toEqual(['2027-01-03', true, true]);
    // The switch turns them round, and stays there to turn them back.
    expect(read('en-US', true)).toEqual(['2027-01-03', true, true]);
    expect(read('de', false)).toEqual(['2027-03-01', true, false]);
  });

  it('with slashes follow one among them that can be read one way only', () => {
    const read = (second: string, locale: string) => {
      const { tasks, ambiguous, dayFirst } = readPasted(`A\t3/1/2027\nB\t${second}`, [NAME, START], locale);
      return [...tasks.map((task) => task.cells.start), ambiguous, dayFirst];
    };
    expect(read('13/1/2027', 'en-US')).toEqual(['2027-01-03', '2027-01-13', false, true]);
    expect(read('1/13/2027', 'de')).toEqual(['2027-03-01', '2027-01-13', false, false]);
  });

  it('of both kinds in one text: those that don’t fit are listed, not turned round', () => {
    const { tasks, problems, ambiguous } = readPasted('A\t13/1/2027\nB\t1/14/2027', [NAME, START], 'de');
    expect(tasks.map((task) => task.cells.start)).toEqual(['2027-01-13', undefined]);
    expect(problems).toEqual([{ row: 2, column: 'start', text: '1/14/2027', why: 'date' }]);
    expect(ambiguous).toBe(true);
  });

  it('that are the same either way aren’t ambiguous', () => {
    expect(readPasted('A\t3/3/2027', [NAME, START], 'de').ambiguous).toBe(false);
  });

  it('that don’t exist or have no year are listed', () => {
    for (const cell of ['30.2.2027', '1.3.', 'März', '2027-13-01', '40', `1.3.${' '.repeat(100_000)}2027`]) {
      expect(one(cell, START), cell.slice(0, 20)).toBe('! date');
    }
  });

  it('are listed as out of range where the server takes none: a plan’s before 1970 and after 2199', () => {
    for (const cell of ['31.12.1969', '1.1.2200', '1969-12-31', '12/31/1969'])
      expect(one(cell, START), cell).toBe('! range');
    for (const cell of ['1.1.1970', '31.12.2199']) expect(one(cell, START), cell).toMatch(/^\d{4}-/);
    // A field of the plan's own takes any day there is: a date of birth, say.
    expect(one('31.12.1969', { key: 'field:born', label: 'Geboren', type: 'date' })).toBe('1969-12-31');
    expect(one('0000-01-01', { key: 'field:born', label: 'Geboren', type: 'date' })).toBe('! date');
  });

  it('lose a time of day in a plan of days, and have it in one of times', () => {
    const time = { ...START, times: true };
    expect(one('01.03.2027 08:00', START)).toBe('2027-03-01');
    expect(one('01.03.2027 08:05', time)).toBe('2027-03-01T08:05');
    expect(one('2027-03-01T17:30:00', time)).toBe('2027-03-01T17:30');
    expect(one('3/1/2027 5:30 PM', time, 'en-US')).toBe('2027-03-01T17:30');
    expect(one('3/1/2027 12:05 AM', time, 'en-US')).toBe('2027-03-01T00:05');
    expect(one('1.3.2027', time)).toBe('2027-03-01');
  });

  it('in a plan of times go in steps of five minutes, as the plan does', () => {
    expect(one('01.03.2027 08:03', { ...START, times: true })).toBe('! date');
    expect(one('01.03.2027 24:00', { ...START, times: true })).toBe('! date');
  });
});

describe('numbers', () => {
  it('with both marks are read by them, in any language', () => {
    for (const locale of ['de', 'en']) {
      expect(one('1.200,50', BUDGET, locale)).toBe(1200.5);
      expect(one('1,200.50', BUDGET, locale)).toBe(1200.5);
      expect(one('1.234.567', BUDGET, locale)).toBe(1_234_567);
      expect(one('1\u202f200,50', BUDGET, locale)).toBe(1200.5);
      expect(one('1’200.50', BUDGET, locale)).toBe(1200.5);
      expect(one('0,4', BUDGET, locale)).toBe(0.4);
      expect(one('0.400', BUDGET, locale)).toBe(0.4);
      expect(one('-1200', BUDGET, locale)).toBe(-1200);
      expect(one('1.200,50 €', BUDGET, locale)).toBe(1200.5);
      expect(one('$1,200.50', BUDGET, locale)).toBe(1200.5);
    }
  });

  it('with one mark and three digits after it are read as the reader’s language does', () => {
    expect(one('1.200', BUDGET, 'de')).toBe(1200);
    expect(one('1.200', BUDGET, 'en')).toBe(1.2);
    expect(one('1,200', BUDGET, 'de')).toBe(1.2);
    expect(one('1,200', BUDGET, 'en')).toBe(1200);
  });

  it('follow another number of the text that can be read one way only', () => {
    const read = (locale: string, other: string) =>
      cells(`A\t1.200\t\nB\t\t${other}`, [NAME, BUDGET, PROGRESS], locale)[0]?.['field:budget'];
    expect(read('en', '12,5 %')).toBe(1200);
    expect(read('de', '12.5 %')).toBe(1.2);
  });

  it('with one mark and three digits say that they could be others, unless the text tells', () => {
    const read = (text: string, locale: string, comma?: boolean) => {
      const { tasks, numbers } = readPasted(text, [NAME, BUDGET, START, DURATION], locale, { comma });
      return [tasks[0]?.cells['field:budget'], numbers.ambiguous, numbers.comma];
    };
    expect(read('A\t1.200', 'en')).toEqual([1.2, true, false]);
    expect(read('A\t1.200', 'de')).toEqual([1200, true, true]);
    expect(read('A\t1,200', 'de')).toEqual([1.2, true, true]);
    // The switch turns them round, and stays there to turn them back.
    expect(read('A\t1.200', 'en', true)).toEqual([1200, true, true]);
    expect(read('A\t1,200', 'de', false)).toEqual([1200, true, false]);
    // Another number tells, or a date with points, which is written where a comma stands before decimals.
    for (const other of ['1.200,50', '0,4', '1.200.000']) {
      expect(read(`A\t1.200\nB\t${other}`, 'en'), other).toEqual([1200, false, true]);
    }
    expect(read('A\t1,200\nB\t1,200.5', 'de')).toEqual([1200, false, false]);
    expect(read('A\t1.200\t1.3.2027', 'en')).toEqual([1200, false, true]);
    expect(read('A\t1.200\t\t1,5 h', 'en')).toEqual([1200, false, true]);
    // A number knows better than a date, as in Switzerland; both kinds of numbers tell nothing of the third.
    expect(read('A\t1,200\t1.3.2027\nB\t1,200.5', 'de')).toEqual([1200, false, false]);
    expect(read('A\t1.200\nB\t0,4\nC\t0.4', 'de')).toEqual([1200, true, true]);
    // Without such a one there is nothing to ask, and no switch turns a number round that tells itself.
    expect(read('A\t1.200,50\nB\t1,200.50', 'de', false)).toEqual([1200.5, false, false]);
    expect(read('A\t3/1/2027', 'en')).toEqual([undefined, false, false]);
  });

  it('with a unit after them are read the same way', () => {
    const read = (comma: boolean) =>
      readPasted('A\t1.200 Tage', [NAME, DURATION], 'de', { comma }).tasks[0]?.cells.duration;
    expect(read(true)).toBe(1200);
    expect(read(false)).toBeUndefined(); // 1.2 days
    expect(readPasted('A\t1.200 Tage', [NAME, DURATION], 'de').numbers.ambiguous).toBe(true);
  });

  it('beyond what a field takes are listed', () => {
    expect(one('1000000000000000', BUDGET)).toBe(1e15);
    expect(one('-1000000000000001', BUDGET)).toBe('! range');
    expect(one('9'.repeat(99), BUDGET)).toBe('! range');
    expect(one('9'.repeat(400), BUDGET)).toBe('! number'); // no number is as long
  });

  it('that are none are listed', () => {
    for (const cell of ['viel', '1.20.300', '12 34', '1,2,3', '--5', '1.200,50,1', '1.200.50']) {
      expect(one(cell, BUDGET), cell).toBe('! number');
    }
  });
});

describe('percent', () => {
  it('has its sign, with a space or without', () => {
    expect(one('40 %', PROGRESS)).toBe(40);
    expect(one('40%', PROGRESS)).toBe(40);
    expect(one('40\u00a0%', PROGRESS)).toBe(40);
    expect(one('33,3 %', PROGRESS)).toBe(33);
    expect(one('1 %', PROGRESS)).toBe(1);
  });

  it('without its sign is a share of one, as a spreadsheet keeps it, or a number up to 100', () => {
    expect(one('0,4', PROGRESS)).toBe(40);
    expect(one('0.4', PROGRESS)).toBe(40);
    expect(one('1', PROGRESS)).toBe(100);
    expect(one('40', PROGRESS)).toBe(40);
    // Where a column has both, its larger numbers tell that 1 is 1 %.
    expect(cells('A\t1\nB\t40', [NAME, PROGRESS]).map((each) => each.progress)).toEqual([1, 40]);
    expect(cells('A\t1\nB\t0,4', [NAME, PROGRESS]).map((each) => each.progress)).toEqual([100, 40]);
    expect(cells('A\t0,4\nB\t40 %', [NAME, PROGRESS]).map((each) => each.progress)).toEqual([40, 40]);
  });

  it('is rounded to a whole one, whichever way it is written', () => {
    expect(one('40,5 %', PROGRESS)).toBe(41);
    expect(one('0,405', PROGRESS)).toBe(41);
    expect(one('0,285', PROGRESS)).toBe(29); // 28.499999999999996 to a computer
    expect(one('0,145', PROGRESS)).toBe(15);
  });

  it('is listed above 100 and below 0', () => {
    for (const cell of ['120 %', '-5 %', '1.200,50', 'halb']) expect(one(cell, PROGRESS), cell).toBe('! percent');
  });
});

describe('durations', () => {
  const HOURS = { ...DURATION, times: true };
  /** What `cell` is read as where that is the header of the lengths. */
  const underUnit = (header: string, cell: string, column: PasteColumn = DURATION) => {
    const { tasks, problems } = readPasted(`Aufgabe\t${header}\nA\t${cell}`, [NAME, START, column], 'de');
    return problems[0] ? `! ${problems[0].why}` : tasks[0]?.cells.duration;
  };

  it('are whole days in a plan of days', () => {
    for (const cell of ['5', '5 Tage', '5 days', '5d', '5 t', '5 Tage?', '5,0', '120 h']) {
      expect(one(cell, DURATION), cell).toBe(5);
    }
    expect(one('0', DURATION)).toBe(0);
    for (const cell of ['1,5', '1,5 Tage', '-2', 'lang']) expect(one(cell, DURATION), cell).toBe('! duration');
  });

  it('have weeks of seven days, as a plan counts every day', () => {
    for (const cell of ['2 Wochen', '2 weeks', '2 wks', '2w', '14']) expect(one(cell, DURATION), cell).toBe(14);
    expect(one('1 Woche', HOURS)).toBe(10_080);
  });

  it('in hours don’t fit a plan of days, unless they are whole days of 24: listed with a reason of their own', () => {
    for (const cell of ['8 h', '36 Std.', '1 Tag 8 h', '90 min', '1:30'])
      expect(one(cell, DURATION), cell).toBe('! hours');
    for (const cell of ['48 h', '1 Tag 24 h', '48:00', '2880 min']) expect(one(cell, DURATION), cell).toBe(2);
  });

  it('have the unit that the header says, in both languages and kinds of plan', () => {
    for (const header of ['Stunden', 'Hours', 'Dauer (Stunden)', 'Duration (h)', 'Dauer in Std.', 'Duration [hrs]']) {
      expect(underUnit(header, '8'), header).toBe('! hours');
      expect(underUnit(header, '48'), header).toBe(2);
      expect(underUnit(header, '8', HOURS), header).toBe(480);
    }
    for (const header of ['Tage', 'Days', 'Dauer (Tage)', 'Duration in days', 'Dauer (T)', 'Dauer (in Tagen)']) {
      expect(underUnit(header, '5'), header).toBe(5);
      expect(underUnit(header, '5', HOURS), header).toBe(7200);
    }
    for (const header of ['Wochen', 'Weeks', 'Dauer (Wo.)', 'Duration (wks)']) {
      expect(underUnit(header, '2'), header).toBe(14);
      expect(underUnit(header, '2', HOURS), header).toBe(20_160);
    }
    for (const header of ['Minuten', 'Minutes', 'Dauer (Min.)', 'Duration (mins)']) {
      expect(underUnit(header, '90'), header).toBe('! hours');
      expect(underUnit(header, '90', HOURS), header).toBe(90);
    }
    // A cell that has its own unit keeps it, and without one in the header it's the plan's.
    expect(underUnit('Dauer (Stunden)', '5 Tage')).toBe(5);
    expect(underUnit('Dauer', '5')).toBe(5);
    expect(underUnit('Dauer', '5', HOURS)).toBe(300);
  });

  it('have days for a unit where the header says working days', () => {
    for (const header of [
      'Dauer (Arbeitstage)',
      'Dauer in Arbeitstagen',
      'Arbeitstage',
      'Dauer (AT)',
      'Dauer (Werktage)',
      'Dauer (Kalendertage)',
      'Duration (working days)',
      'Working days',
      'Duration (workdays)',
      'Duration [business days]',
      'Duration (calendar days)',
    ]) {
      expect(underUnit(header, '3'), header).toBe(3);
      expect(underUnit(header, '3', HOURS), header).toBe(4320);
    }
    for (const cell of [
      '3 Arbeitstage',
      '3 AT',
      '3 working days',
      '3 Business-Days',
      '3 workdays',
      '1 Tag 2 Werktage',
    ]) {
      expect(one(cell, DURATION), cell).toBe(3);
    }
  });

  it('say when they were counted in working days, as a plan counts every day', () => {
    const said = (text: string) => readPasted(text, [NAME, DURATION], 'de').workingDays;
    for (const header of ['Dauer (AT)', 'Arbeitstage', 'Dauer in Werktagen', 'Duration (working days)']) {
      expect(said(`Aufgabe\t${header}\nBau\t3`), header).toBe(true);
    }
    for (const cell of ['3 AT', '3AT', '2 Wochen 1 Arbeitstag', '3 business days']) {
      expect(said(`Bau\t2 Tage\nEnde\t${cell}`), cell).toBe(true);
    }
    for (const text of [
      'Aufgabe\tDauer (Tage)\nBau\t3',
      'Bau\t3',
      'Bau\t3 Kalendertage',
      'Arbeitstage planen\t3 Tage',
    ]) {
      expect(said(text), text).toBe(false);
    }
  });

  it('are listed where the header says a unit that isn’t known, or two: only a cell’s own unit tells', () => {
    for (const header of [
      'Dauer (Monate)',
      'Duration (years)',
      'Dauer (PT)',
      'Dauer (geplant)',
      'Dauer (8 Std. je Tag)',
      'Dauer (Tage/Wochen)',
      'Dauer Tage Stunden',
      'Stunden (Tage)',
      'Dauer (in Monaten)',
    ]) {
      for (const column of [DURATION, HOURS]) {
        expect(underUnit(header, '3', column), header).toBe('! unit');
        expect(underUnit(header, '1.5', column), header).toBe('! unit');
      }
      expect(underUnit(header, '2 Tage'), header).toBe(2);
      expect(underUnit(header, '1:30', HOURS), header).toBe(90);
      expect(underUnit(header, 'bald'), header).toBe('! duration');
    }
    expect(readPasted('Aufgabe\tDauer (Monate)\nA\t3\nB\t', COLUMNS, 'de')).toMatchObject({
      tasks: [{ cells: { name: 'A' } }, { cells: { name: 'B' } }],
      problems: [{ row: 2, column: 'duration', text: '3', why: 'unit' }],
    });
    for (const header of ['Dauer ()', 'Dauer (?)']) expect(underUnit(header, '3'), header).toBe(3);
  });

  it('are the plan’s under the column’s own title, whatever words that has in brackets', () => {
    const column = { ...DURATION, label: 'Durée (jours)' };
    expect(underUnit('Durée (jours)', '3', column)).toBe(3);
    expect(underUnit('durée (mois)', '3', column)).toBe('! unit');
  });

  it('have each the unit of its own header', () => {
    const slack: PasteColumn = { key: 'slack', label: 'Puffer', type: 'duration' };
    const read = (header: string) => cells(`Aufgabe\t${header}\nA\t2\t2`, [NAME, slack, DURATION])[0];
    expect(read('Puffer (Wochen)\tDauer')).toEqual({ name: 'A', slack: 14, duration: 2 });
    expect(read('Puffer (Monate)\tDauer (Wochen)')).toEqual({ name: 'A', duration: 14 });
  });

  it('longer than all the years a plan may have are listed', () => {
    expect(one('84006', DURATION)).toBe(84_006);
    expect(one('84007', DURATION)).toBe('! range');
    expect(one('99999999', DURATION)).toBe('! range');
    expect(one('84006 Tage', HOURS)).toBe(84_006 * 1440);
    expect(one('84007 Tage', HOURS)).toBe('! range');
  });

  it('are minutes in a plan of times, where a number alone is hours', () => {
    for (const cell of [
      '1:30',
      '01:30:00',
      '1,5',
      '90 min',
      '1,5 Std.',
      '1 hr, 30 mins',
      '1 Std., 30 Min.',
      '1 h 30 m',
    ]) {
      expect(one(cell, HOURS), cell).toBe(90);
    }
    expect(one('36:00', HOURS)).toBe(2160);
    expect(one('2 Tage', HOURS)).toBe(2880);
    expect(one('0:07', HOURS)).toBe('! duration');
  });
});

describe('choices, yes and no', () => {
  it('are found by what is read or by what is kept, whatever the case', () => {
    expect(one('In Arbeit', STATUS)).toBe('doing');
    expect(one(' in arbeit ', STATUS)).toBe('doing');
    expect(one('done', STATUS)).toBe('done');
    expect(one('irgendwas', STATUS)).toBe('! option');
  });

  it('are several where the field takes several', () => {
    const places: PasteColumn = {
      key: 'field:places',
      label: 'Orte',
      type: 'select',
      multiple: true,
      options: ['Nord', 'Süd'].map((label, n) => ({ value: `p${n}`, label })),
    };
    expect(one('Nord; süd', places)).toEqual(['p0', 'p1']);
    expect(one('Nord', places)).toEqual(['p0']);
    expect(readPasted('A\tNord; West', [NAME, places], 'de').problems).toEqual([
      { row: 1, column: 'field:places', text: 'West', why: 'option' },
    ]);
  });

  it('are several with a `;` in one of them too: that one stands in quotes', () => {
    const options = ['A', 'B', 'A; B', '"C"', 'D\nE'].map((label, n) => ({ value: `p${n}`, label }));
    const places: PasteColumn = { key: 'field:places', label: 'Orte', type: 'select', multiple: true, options };
    const column = (...labels: string[]) => ({
      ...places,
      options: options.filter(({ label }) => labels.includes(label)),
    });
    expect(one('A; B', places)).toEqual(['p0', 'p1']);
    expect(one('"""A; B"""', places)).toEqual(['p2']);
    expect(one('"""A; B""; B"', places)).toEqual(['p2', 'p1']);
    expect(one('A; B', column('A; B'))).toEqual(['p2']);
    expect(one('"C"; A', column('"C"', 'A'))).toEqual(['p3', 'p0']);
    const fields = { places: ['p2', 'p0', 'p3', 'p4'] };
    const task: PlanTask = { ...taskOut(1), fields };
    const from = {
      unit: 'day' as const,
      zone: 'UTC',
      today: '2027-03-10',
      links: [],
      byId: new Map([[task.id, task]]),
    };
    const { text } = writeCopied([task], [NAME, places], 'de', { ...from, says: { yes: 'ja', no: 'nein' } });
    expect(cells(text, [NAME, places])).toEqual([{ name: 'Task 1', 'field:places': fields.places }]);
  });

  it('are yes and no in both languages, as spreadsheets and people write them', () => {
    for (const cell of ['Ja', 'yes', 'TRUE', 'WAHR', 'x', '1']) expect(one(cell, SIGNED), cell).toBe(true);
    for (const cell of ['Nein', 'no', 'FALSE', 'FALSCH', '0']) expect(one(cell, SIGNED), cell).toBe(false);
    expect(one('vielleicht', SIGNED)).toBe('! boolean');
  });
});

describe('what the plan couldn’t take', () => {
  it('is more than 2,000 rows: said once, and the first 2,000 are read', () => {
    const rows = Array.from({ length: 2001 }, (_, n) => `Aufgabe ${n + 1}\tbald`);
    const { tasks, problems } = readPasted(`Aufgabe\tKunde\n${rows.join('\n')}\n`, COLUMNS, 'de');
    expect(tasks).toHaveLength(2000);
    expect(problems).toEqual([{ row: 2002, column: null, text: '2001', why: 'rows' }]);
    expect(readPasted(rows.slice(1).join('\n'), [NAME, CLIENT], 'de').problems).toEqual([]);
  });

  it('is a name or a text that is too long: it is cut, and said', () => {
    const { tasks, problems } = readPasted(`${'😀'.repeat(201)}\t${'x'.repeat(10_001)}`, [NAME, CLIENT], 'de');
    expect(tasks[0]?.cells).toEqual({ name: '😀'.repeat(200), 'field:client': 'x'.repeat(10_000) });
    expect(problems.map(({ column, why }) => [column, why])).toEqual([
      ['name', 'long'],
      ['field:client', 'long'],
    ]);
  });

  it('is a NUL or half an emoji, which no clipboard should have: they are left out or marked', () => {
    expect(cells('A\0\ud83d\t😀', [NAME, CLIENT])).toEqual([{ name: 'A\ufffd', 'field:client': '😀' }]);
  });

  it('doesn’t stop the rest of its row', () => {
    const { tasks, problems } = readPasted('Design\tbald\t5.3.2027', [NAME, START, END], 'de');
    expect(tasks).toEqual([{ level: 0, cells: { name: 'Design', end: '2027-03-05' } }]);
    expect(problems).toEqual([{ row: 1, column: 'start', text: 'bald', why: 'date' }]);
  });
});

/** The page's words for yes and no (its messages). */
const SAYS = { de: { yes: 'ja', no: 'nein' }, en: { yes: 'yes', no: 'no' } };

describe('copied tasks', () => {
  const DAYS = { unit: 'day' as const, zone: 'UTC', today: '2027-03-10', links: [] };
  const from = (tasks: readonly PlanTask[], links: readonly TaskLink[] = [], locale: 'de' | 'en' = 'de') => ({
    ...DAYS,
    says: SAYS[locale],
    links,
    byId: new Map(tasks.map((task) => [task.id, task])),
  });
  const write = (tasks: readonly PlanTask[], columns: readonly PasteColumn[], locale: 'de' | 'en' = 'de') =>
    writeCopied(tasks, columns, locale, from(tasks, [], locale)).text;
  const named = (n: number, name: string, overrides: Partial<PlanTask> = {}): PlanTask => ({
    ...taskOut(n, { name }),
    ...overrides,
  });

  it('are lines of cells under a header, as the language writes dates and numbers', () => {
    const tasks = [
      named(1, 'Design', { group: true, status: null, progress: 40 }),
      named(2, 'Konzept', { parent_id: taskId(1), fields: { budget: 1200.5, client: 'Acme', signed: true } }),
    ];
    expect(write(tasks, COLUMNS)).toBe(
      'Aufgabe\tBeginn\tEnde\tDauer\tFertig\tStatus\tBudget\tKunde\tUnterschrieben\n' +
        'Design\t01.03.2027\t03.03.2027\t3\t40%\t\t\t\t\n' +
        '  Konzept\t01.03.2027\t03.03.2027\t3\t0%\tOffen\t1200,5\tAcme\tja',
    );
    expect(write(tasks.slice(1), [NAME, START, BUDGET, SIGNED], 'en')).toBe(
      'Aufgabe\tBeginn\tBudget\tUnterschrieben\nKonzept\t2027-03-01\t1200.5\tyes',
    );
  });

  it('have the time of day in the plan’s zone, and lengths as hours and minutes, in a plan of times', () => {
    const task = named(1, 'Aufbau', { start: '2027-03-01T07:00:00Z', end: '2027-03-01T08:30:00Z', duration: 90 });
    const columns = [NAME, { ...START, times: true }, { ...END, times: true }, { ...DURATION, times: true }];
    const { text } = writeCopied([task], columns, 'de', { ...from([task]), unit: 'time', zone: 'Europe/Berlin' });
    expect(text.split('\n')[1]).toBe('Aufbau\t01.03.2027 08:00\t01.03.2027 09:30\t1:30');
  });

  it('never start a formula in a spreadsheet, and read back without the mark against it', () => {
    const names = ['=SUM(A1)', '+49', '-5 Grad', '@home', "'=x", 'a,=1+1', '"=1"'];
    const tasks = names.map((name, n) => named(n, name, { fields: { client: name, budget: -5 } }));
    const columns = [NAME, { ...CLIENT, label: '=Kunde' }, BUDGET];
    const text = write(tasks, columns);
    expect(text.split('\n').map((line) => line.split('\t')[1])).toEqual([
      "'=Kunde",
      "'=SUM(A1)",
      "'+49",
      "'-5 Grad",
      "'@home",
      "''=x",
      '"a,=1+1"', // a spreadsheet that splits at commas too would begin a cell at the `=`
      '"""=1"""',
    ]);
    expect(text).toContain('\t-5');
    expect(readPasted(text, columns, 'de').tasks.map((task) => task.cells)).toEqual(
      names.map((name) => ({ name, 'field:client': name, 'field:budget': -5 })),
    );
  });

  it('never start a formula with a value of another kind than its column’s, and never fail on one', () => {
    const own = (type: PasteColumn['type']): PasteColumn => ({ key: 'field:own', label: 'Eigenes', type });
    const line = (type: PasteColumn['type'], value: unknown) =>
      write([named(1, 'A', { fields: { own: value } })], [NAME, own(type)])
        .split('\n')[1]
        ?.split('\t')[1];
    for (const type of ['number', 'percent', 'duration', 'date', 'boolean', 'text', 'select'] as const) {
      expect(line(type, '=1+1'), type).toBe("'=1+1");
      expect(line(type, 'Tuesday'), type).toBe('Tuesday');
      expect(line(type, ['=1', 'x']), type).toMatch(/^"?'=1/);
    }
    expect(line('date', '2027-02-30')).toBe('2027-02-30');
    expect(line('number', -5)).toBe('-5');
  });

  it('have one kind of line break in a cell, and a mark against a formula only where one is needed', () => {
    const notes = ["'\r=x", 'a\r\nb', '\t=x'];
    const text = write(
      notes.map((client, n) => named(n, 'A', { fields: { client } })),
      [NAME, CLIENT],
    );
    expect(text).toBe('Aufgabe\tKunde\nA\t"\'\n=x"\nA\t"a\nb"\nA\t"\'\t=x"');
    expect(cells(text, [NAME, CLIENT]).map((each) => each['field:client'])).toEqual(["'\n=x", 'a\nb', '\t=x']);
  });

  it('guard a name inside a group too, after its spaces', () => {
    const tasks = [named(1, 'Design', { group: true }), named(2, '=x', { parent_id: taskId(1) })];
    expect(write(tasks, [NAME])).toBe("Aufgabe\nDesign\n  '=x");
  });

  it('stand under the copied group next above them, or at the top', () => {
    const plan = [
      named(1, 'Design', { group: true }),
      named(2, 'Entwurf', { group: true, parent_id: taskId(1) }),
      named(3, 'Handy', { parent_id: taskId(2) }),
      named(4, 'Bau'),
    ];
    const some = (...ids: number[]) =>
      writeCopied(
        plan.filter((task) => ids.some((n) => task.id === taskId(n))),
        [NAME],
        'de',
        from(plan),
      );
    expect(some(1, 3, 4).text).toBe('Aufgabe\nDesign\n  Handy\nBau');
    expect(some(3).text).toBe('Aufgabe\nHandy');
    const { tasks } = JSON.parse(some(1, 3, 4).own) as { tasks: { id: string; parent_id: string | null }[] };
    expect(tasks.map((task) => task.parent_id)).toEqual([null, taskId(1), null]);
  });

  it('say of a task copied alone that it is parked, however far up its group is that says so', () => {
    const plan = [
      named(1, 'Projekt', { group: true, parked: true }),
      named(2, 'Gruppe', { group: true, parent_id: taskId(1) }),
      named(3, 'Bau', { group: true, parent_id: taskId(2) }),
      named(4, 'Wand', { parent_id: taskId(3) }),
    ] as const;
    const parked: PasteColumn = { key: 'parked', label: 'Zurückgestellt', type: 'boolean' };
    expect(writeCopied([plan[3]], [NAME, parked], 'de', from(plan)).text).toBe('Aufgabe\tZurückgestellt\nWand\tja');
  });

  it('are the same whichever order the store’s map has: a new group stands after what was moved into it', () => {
    const plan = [
      named(1, 'Projekt', { group: true }),
      named(2, 'Gruppe', { group: true, parent_id: taskId(1), parked: true }),
      named(3, 'Bau', { parent_id: taskId(2) }),
    ] as const;
    const parked: PasteColumn = { key: 'parked', label: 'Zurückgestellt', type: 'boolean' };
    const [project, group, build] = plan;
    for (const map of [plan, [project, build, group], [build, group, project]]) {
      const all = writeCopied(plan, [NAME, parked], 'de', from(map));
      expect(all.text.split('\n').slice(1)).toEqual(['Projekt\tnein', '  Gruppe\tja', '    Bau\tja']);
      const two = writeCopied([project, build], [NAME, parked], 'de', from(map));
      expect(two.text.split('\n').slice(1)).toEqual(['Projekt\tnein', '  Bau\tja']);
      expect(readOwn(two.own)?.tasks.map((task) => task.parent_id)).toEqual([null, taskId(1)]);
    }
  });

  it('have less than no slack too, where a task comes too late for the next: it reads back', () => {
    const columns = (times: boolean): PasteColumn[] => [
      NAME,
      { key: 'slack', label: 'Puffer', type: 'duration', times },
      { ...DURATION, times },
    ];
    const text = (slack: number, times: boolean) => write([named(1, 'A', { slack, duration: 0 })], columns(times));
    expect(text(-2, false)).toBe('Aufgabe\tPuffer\tDauer\nA\t-2\t0');
    expect(text(-90, true)).toBe("Aufgabe\tPuffer\tDauer\nA\t'-1:30\t0:00");
    expect(cells(text(-2, false), columns(false))).toEqual([{ name: 'A', slack: -2, duration: 0 }]);
    expect(cells(text(-90, true), columns(true))).toEqual([{ name: 'A', slack: -90, duration: 0 }]);
    expect(one('-2', DURATION)).toBe('! duration'); // a task can’t be so
  });

  it('leave the outline number out: a spreadsheet makes a day of 1.2', () => {
    const number: PasteColumn = { key: 'number', label: 'Nr.', type: 'text' };
    expect(write([named(1, 'Design')], [number, NAME])).toBe('Aufgabe\nDesign');
  });

  it('have a milestone’s length as 0, which makes it one again', () => {
    const gate = named(1, 'Freigabe', { milestone: true, duration: 0, start: '2027-03-05', last_day: '2027-03-04' });
    expect(write([gate], [NAME, START, DURATION])).toBe('Aufgabe\tBeginn\tDauer\nFreigabe\t04.03.2027\t0');
  });

  it('are beside it in our own format, with the links among them and what was entered, nothing calculated', () => {
    const tasks = [
      named(1, 'Design', { note: 'Notiz', fields: { client: 'Acme' } }),
      named(2, 'Bau'),
      named(3, 'Test'),
    ];
    const link = (source: number, target: number): TaskLink => ({
      id: taskId(source * 10 + target),
      source_id: taskId(source),
      target_id: taskId(target),
      type: 'fs',
      lag: 2,
      broken: true,
    });
    const { own } = writeCopied(tasks.slice(0, 2), [NAME, CLIENT], 'de', from(tasks, [link(1, 2), link(2, 3)]));
    expect(JSON.parse(own)).toEqual({
      format: 'open-scheduler.gantt',
      version: 1,
      unit: 'day',
      columns: [NAME, CLIENT],
      tasks: [
        {
          id: taskId(1),
          parent_id: null,
          name: 'Design',
          note: 'Notiz',
          milestone: false,
          milestone_at: 'end',
          duration: 3,
          start: '2027-03-01',
          end: '2027-03-04',
          bound: null,
          fixed: false,
          unscheduled: false,
          parked: false,
          deadline: null,
          status: 'todo',
          progress: 0,
          color: null,
          fields: { client: 'Acme' },
        },
        expect.objectContaining({ id: taskId(2), name: 'Bau', fields: {} }),
      ],
      links: [{ source_id: taskId(1), target_id: taskId(2), type: 'fs', lag: 2 }],
    });
  });
});

describe('what is written is read back the same', () => {
  /** Random numbers from 0 to 1 that are the same for the same `seed` (mulberry32). */
  function randomOf(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
  }

  const PIECES = [
    '=',
    '+',
    '-',
    '@',
    "'",
    '"',
    ',',
    ';',
    '.',
    'a',
    'Bau',
    'Öl',
    '5',
    '%',
    '1.3.2027',
    'Start',
    'ja',
    '😀',
  ];
  const BREAKS = [' ', '\t', '\n', '  '];

  /** `of` in another order. */
  const mixed = <Of>(of: readonly Of[], random: () => number): Of[] =>
    of
      .map((each) => ({ each, at: random() }))
      .sort((a, b) => a.at - b.at)
      .map(({ each }) => each);

  /** A plan of up to 12 tasks with every kind of value, and what reading its text has to give. */
  function plan(seed: number, unit: 'day' | 'time') {
    const random = randomOf(seed);
    const below = (most: number) => Math.floor(random() * most);
    const pick = <Of>(from: readonly Of[]): Of => from[below(from.length)] as Of;
    const maybe = <Of>(value: Of): Of | null => (random() < 0.3 ? null : value);
    const line = (from: readonly string[]) => Array.from({ length: 1 + below(5) }, () => pick(from)).join('');
    const word = () => `${line(PIECES)}${random() < 0.5 ? ` ${line(PIECES)}` : ''}`;
    const day = () => new Date(Date.UTC(1970 + below(229), below(12), 1 + below(28))).toISOString().slice(0, 10);
    const time = () => `T${String(below(24)).padStart(2, '0')}:${String(below(12) * 5).padStart(2, '0')}`;

    const times = unit === 'time';
    const options = ['todo', 'doing', 'done'].map((value, n) => ({ value, label: `${n} ${word()}` }));
    const own = (key: string, type: PasteColumn['type'], more: Partial<PasteColumn> = {}): PasteColumn => ({
      key: `field:${key}`,
      label: word(),
      type,
      ...more,
    });
    const others = [
      { ...START, times },
      { ...END, times },
      { ...DURATION, times },
      PROGRESS,
      { ...STATUS, options },
      { key: 'deadline' as const, label: 'Termin', type: 'date' as const, times },
      { key: 'milestone' as const, label: 'Meilenstein', type: 'boolean' as const },
      { key: 'parked' as const, label: 'Zurückgestellt', type: 'boolean' as const },
      own('number', 'number'),
      own('text', 'text'),
      own('day', 'date'),
      own('yes', 'boolean'),
      own('one', 'select', { options }),
      own('many', 'select', {
        options,
        multiple: true,
      }),
    ].filter(() => random() < 0.7);
    const columns = [...others.slice(0, below(3)), NAME, ...others.slice(below(3))];
    const given = [...new Map(columns.map((column) => [column.key, column])).values()];

    const levels: number[] = [];
    const tasks: PlanTask[] = [];
    const wanted: { task: PastedTask; parked: boolean }[] = [];
    for (let n = 0; n < 1 + below(12); n += 1) {
      const level = n === 0 ? 0 : below((levels[n - 1] ?? 0) + 2);
      levels.push(level);
      const parent = level === 0 ? -1 : levels.lastIndexOf(level - 1);
      const [start, end, deadline] = [0, 1, 2].map(() => maybe(times ? `${day()}${time()}` : day()));
      const moment = (at: string | null | undefined) => (times && at ? `${at}:00Z` : (at ?? null));
      const shown: Record<string, PastedValue | null | undefined> = {
        name: word(),
        start,
        end,
        deadline,
        duration: times ? below(5000) * 5 : below(500),
        progress: below(101),
        status: maybe(pick(options).value),
        milestone: false,
        parked: random() < 0.2 || (parent !== -1 && wanted[parent]?.parked === true),
        'field:number': maybe(pick([0, 1, -5, 1200.5, 1.234, 1_234_567, 0.1, -1234, 12.34567])),
        'field:text': maybe(`${word()}${pick(BREAKS)}${word()}`),
        'field:day': maybe(day()),
        'field:yes': maybe(random() < 0.5),
        'field:one': maybe(pick(options).value),
        'field:many': maybe(options.filter((_, at) => at === 0 || random() < 0.5).map((each) => each.value)),
      };
      const fields = Object.fromEntries(
        Object.entries(shown).flatMap(([key, value]) => (key.startsWith('field:') ? [[key.slice(6), value]] : [])),
      );
      tasks.push({
        ...taskOut(n),
        parent_id: parent === -1 ? null : taskId(parent),
        name: String(shown.name),
        start: moment(start),
        end: moment(end),
        last_day: times ? null : (end ?? null),
        deadline: moment(deadline),
        duration: Number(shown.duration),
        progress: Number(shown.progress),
        status: shown.status as string | null,
        // In a parked group it says so whether or not it is itself.
        parked: shown.parked === true && !(parent !== -1 && wanted[parent]?.parked === true),
        fields,
      });
      const cellsOf = given.flatMap(({ key }) => {
        const value = shown[key];
        return value === null || value === undefined ? [] : [[key, value] as [Key, PastedValue]];
      });
      wanted.push({ task: { level, cells: Object.fromEntries(cellsOf) }, parked: shown.parked === true });
    }
    return { tasks, columns: given, wanted: wanted.map(({ task }) => task), random };
  }

  it.each([
    ['de', 'day'],
    ['en', 'day'],
    ['de', 'time'],
    ['en', 'time'],
  ] as const)('in %s, in a plan of %s, whatever the tasks say', (locale, unit) => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const { tasks, columns, wanted, random } = plan(seed, unit);
      const byId = new Map(mixed(tasks, random).map((task) => [task.id, task]));
      const plans = { unit, zone: 'UTC', today: '2027-03-10', links: [], byId, says: SAYS[locale] };
      const { text, own } = writeCopied(tasks, columns, locale, plans);
      const { tasks: read, problems } = readPasted(text, columns, locale);
      expect({ seed, problems, read }).toEqual({ seed, problems: [], read: wanted });
      expect({ seed, own: readOwn(own) }).toEqual({ seed, own: JSON.parse(own) });
      // Of some of them: the same as from a map in the table's order.
      const some = tasks.filter(() => random() < 0.5);
      const inOrder = { ...plans, byId: new Map(tasks.map((task) => [task.id, task])) };
      const written = (from: typeof plans) => writeCopied(some, columns, locale, from);
      expect({ seed, some: written(plans) }).toEqual({ seed, some: written(inOrder) });
    }
  });

  /** What the plan's columns are called, and how other programs, statuses and values are. */
  const TITLES = {
    de: {
      name: 'Aufgabe',
      start: 'Start',
      end: 'Ende',
      duration: 'Dauer',
      progress: 'Fertig',
      status: 'Status',
      deadline: 'Termin',
      slack: 'Puffer',
      critical: 'Kritisch',
      late: 'Verspätet',
      parked: 'Zurückgestellt',
      milestone: 'Meilenstein',
    },
    en: {
      name: 'Task',
      start: 'Start',
      end: 'End',
      duration: 'Duration',
      progress: 'Done',
      status: 'Status',
      deadline: 'Deadline',
      slack: 'Slack',
      critical: 'Critical',
      late: 'Late',
      parked: 'Parked',
      milestone: 'Milestone',
    },
  };
  const WORDS = ['Done', 'Erledigt', 'Offen', 'Name', 'Vorgang', 'Task D', 'Aufgabe (1)', 'Dauer (Monate)', 'Tage'];
  const VALUES = ['5', '2027', '1.200', '40 %', '8 h', '1:30', '1.3.2027', '2027-03-01', 'ja', 'no', 'Bau'];
  const EVERY_WORD = [...new Set([...Object.values(TITLES).flatMap(Object.values<string>), ...WORDS, ...VALUES])];

  /** A few tasks called as columns, statuses and values are, and the plan's columns, with fields called so too. */
  function namesakes(seed: number, locale: 'de' | 'en', unit: 'day' | 'time') {
    const random = randomOf(seed);
    const below = (most: number) => Math.floor(random() * most);
    const pick = <Of>(from: readonly Of[]): Of => from[below(from.length)] as Of;
    const times = unit === 'time';
    const called = TITLES[locale];
    const options = mixed(EVERY_WORD, random)
      .slice(0, 3)
      .map((label, n) => ({ value: `s${n}`, label }));
    const types: Record<Exclude<keyof typeof called, 'name'>, PasteColumn['type']> = {
      start: 'date',
      end: 'date',
      duration: 'duration',
      progress: 'percent',
      status: 'select',
      deadline: 'date',
      slack: 'duration',
      critical: 'boolean',
      late: 'boolean',
      parked: 'boolean',
      milestone: 'boolean',
    };
    const builtIn = Object.entries(types).map(([key, type]): PasteColumn => {
      const column = { key: key as keyof typeof types, label: called[key as keyof typeof types], type };
      if (type === 'select') return { ...column, options };
      return type === 'date' || type === 'duration' ? { ...column, times } : column;
    });
    const titles = mixed(EVERY_WORD, random).filter((word) => !Object.values(called).includes(word));
    const fields = (['text', 'number', 'boolean', 'select'] as const).map(
      (type, n): PasteColumn => ({
        key: `field:${type}`,
        label: titles[n] ?? '',
        type,
        ...(type === 'select' && { options }),
      }),
    );
    const name: PasteColumn = { key: 'name', label: called.name, type: 'text' };
    const columns = [name, ...builtIn, ...fields];
    const few = random(); // none but the name, two or three, or most of them
    const written = mixed([name, ...[...builtIn, ...fields].filter(() => random() < few * 1.2 - 0.2)], random);
    const tasks = Array.from({ length: 1 + below(4) }, (_, n): PlanTask => {
      const day = `2027-03-0${1 + below(9)}`;
      const at = times ? `${day}T08:00:00Z` : day;
      return taskOut(n, {
        name: pick(EVERY_WORD),
        start: at,
        end: at,
        last_day: times ? null : day,
        deadline: pick([null, at]),
        duration: below(10) * 5,
        slack: (below(10) - 4) * 5,
        critical: random() < 0.5,
        progress: below(101),
        status: pick(options).value,
        fields: {
          text: pick(EVERY_WORD),
          number: pick([null, 5, -1.5]),
          boolean: pick([null, true, false]),
          select: pick(options).value,
        },
      });
    });
    return { tasks, columns, written };
  }

  it.each([
    ['de', 'day'],
    ['en', 'day'],
    ['de', 'time'],
    ['en', 'time'],
  ] as const)(
    'in %s, in a plan of %s, whichever columns are written and however alike the tasks are called',
    (...of) => {
      const [locale, unit] = of;
      for (let seed = 1; seed <= 1000; seed += 1) {
        const { tasks, columns, written } = namesakes(seed, locale, unit);
        const byId = new Map(tasks.map((task) => [task.id, task]));
        const plans = { unit, zone: 'UTC', today: '2027-03-10', links: [], byId, says: SAYS[locale] };
        const { text } = writeCopied(tasks, written, locale, plans);
        const says = valueReader(tasks, plans);
        const moment = (value: Value, type: PasteColumn['type']) =>
          type === 'date' && typeof value === 'string' ? value.replace(':00Z', '') : value;
        const wanted = tasks.map((task) => ({
          level: 0,
          cells: Object.fromEntries(
            written.flatMap(({ key, type }) => {
              const value = moment(says(task, key), type);
              return value === null ? [] : [[key, value]];
            }),
          ),
        }));
        // By the page, which has all of the plan's columns, and by one that shows those alone.
        for (const these of [columns, written]) {
          const { header, problems, tasks: read } = readPasted(text, these, locale);
          expect({ seed, text, header, problems, read }).toEqual({
            seed,
            text,
            header: true,
            problems: [],
            read: wanted,
          });
        }
      }
    },
  );
});

describe('our own format, read from a clipboard', () => {
  const COPIED: Copied = {
    format: 'open-scheduler.gantt',
    version: 1,
    unit: 'day',
    columns: [NAME, { ...STATUS, multiple: false }, { ...START, times: false }],
    tasks: [1, 2, 3].map((n) => ({
      id: taskId(n),
      parent_id: n === 2 ? taskId(1) : null,
      name: `Aufgabe ${n}`,
      note: '',
      milestone: false,
      milestone_at: 'end',
      duration: 3,
      start: '2027-03-01',
      end: '2027-03-04',
      bound: null,
      fixed: false,
      unscheduled: false,
      parked: false,
      deadline: '2027-03-31',
      status: 'todo',
      progress: 40,
      color: '#1565c0',
      fields: { budget: 12.5, client: 'Acme', signed: false, places: ['n', 's'], empty: '' },
    })),
    links: [{ source_id: taskId(1), target_id: taskId(3), type: 'fs', lag: -2 }],
  };
  /** What reading gives once `change` was done to a good one. */
  const changed = (change: (copied: Record<string, never>) => void) => {
    const copied = JSON.parse(JSON.stringify(COPIED)) as Record<string, never>;
    change(copied);
    return readOwn(JSON.stringify(copied));
  };
  // Hostile values have any shape, so the parts are changed by their path.
  const set = (path: string, value: unknown) =>
    changed((copied) => {
      const keys = path.split('.');
      const last = keys.pop() ?? '';
      let at = copied as Record<string, unknown>;
      for (const key of keys) at = at[key] as Record<string, unknown>;
      if (value === undefined) delete at[last];
      else Object.defineProperty(at, last, { value, enumerable: true, configurable: true });
    });

  it('is what was written', () => {
    expect(readOwn(JSON.stringify(COPIED))).toEqual(COPIED);
    expect(set('tasks.0.start', null)).not.toBeNull();
    expect(set('tasks.0.status', null)).not.toBeNull();
    expect(set('tasks.0.name', '😀'.repeat(200))).not.toBeNull();
    expect(set('links', [])).not.toBeNull();
  });

  it('has the moments of a plan of times, in steps of five minutes', () => {
    const at = (start: string) =>
      changed((copied) => {
        const moment = '2027-03-01T08:00:00Z';
        const tasks = COPIED.tasks.map((task) => ({ ...task, start, end: moment, deadline: moment }));
        Object.assign(copied, { unit: 'time', tasks });
      });
    expect(at('2027-03-01T07:55:00Z')).not.toBeNull();
    for (const start of ['2027-03-01', '2027-03-01T07:53:00Z', '2027-03-01T25:00:00Z', '2027-02-30T08:00:00Z']) {
      expect(at(start), start).toBeNull();
    }
    expect(at('2027-03-01T08:00:00+01:00')).toBeNull();
  });

  it('is nothing where the text is something else', () => {
    for (const text of ['', 'Aufgabe\tBeginn', 'null', '[]', '{}', '"x"', '1', '{"format":"open-scheduler.gantt"']) {
      expect(readOwn(text), text).toBeNull();
    }
    expect(set('format', 'other')).toBeNull();
    expect(set('version', 2)).toBeNull();
    expect(set('unit', 'week')).toBeNull();
  });

  it('is nothing with a part missing or one too many, wherever', () => {
    for (const path of [
      'links',
      'columns',
      'tasks',
      'tasks.1.note',
      'tasks.0.fields',
      'columns.0.label',
      'links.0.lag',
    ]) {
      expect(set(path, undefined), path).toBeNull();
    }
    for (const path of ['more', 'tasks.0.critical', 'columns.0.more', 'columns.1.options.0.more', 'links.0.id']) {
      expect(set(path, 'x'), path).toBeNull();
    }
  });

  it.each([
    ['tasks', { length: 1 }],
    ['tasks', [null]],
    ['tasks', [[]]],
    ['tasks.0.id', 'x'],
    ['tasks.0.id', 7],
    ['tasks.0.name', ''],
    ['tasks.0.name', ' \n'],
    ['tasks.0.name', ['A']],
    ['tasks.0.name', 'A\0'],
    ['tasks.0.name', 'A\ud83d'], // half an emoji
    ['tasks.0.name', '😀'.repeat(201)],
    ['tasks.0.note', 'x'.repeat(10_001)],
    ['tasks.0.note', null],
    ['tasks.0.milestone', 'true'],
    ['tasks.0.milestone_at', 'middle'],
    ['tasks.0.duration', -1],
    ['tasks.0.duration', 1.5],
    ['tasks.0.duration', '3'],
    ['tasks.0.duration', 84_007], // days: longer than 1970 to 2199
    ['tasks.0.fields.budget', 1e15 + 1],
    ['tasks.0.start', '2027-02-30'],
    ['tasks.0.start', '1969-12-31'],
    ['tasks.0.end', '2200-01-02'],
    ['tasks.0.end', '2027-03-04T08:00:00Z'],
    ['tasks.0.deadline', 'soon'],
    ['tasks.0.status', 'x'.repeat(65)],
    ['tasks.0.status', ''],
    ['tasks.0.progress', 101],
    ['tasks.0.color', 'red;background:url(//example.org)'],
    ['tasks.0.fields', []],
    ['tasks.0.fields', { Budget: 1 }],
    ['tasks.0.fields.budget', null],
    ['tasks.0.fields.budget', { amount: 1 }],
    ['tasks.0.fields.places', [1]],
    ['tasks.0.fields.places', [['n']]],
    ['tasks.0.fields.client', 'x'.repeat(10_001)],
    ['tasks.0.fields', Object.fromEntries(Array.from({ length: 51 }, (_, n) => [`f${n}`, 1]))],
    ['columns.0.key', 'constructor'],
    ['columns.0.key', 'field:__proto__'],
    ['columns.0.label', 'x'.repeat(201)],
    ['columns.0.type', 'html'],
    ['columns.1.options', 'x'],
    ['columns.1.multiple', 1],
    ['columns.1.key', 'name'], // twice
    ['links.0.type', 'xx'],
    ['links.0.lag', 0.5],
    ['links.0.lag', -84_007],
  ] as [string, unknown][])('is nothing with %s as %j', (path, value) => {
    expect(set(path, value)).toBeNull();
  });

  it('is nothing with a number that JSON has and nobody can count with', () => {
    expect(readOwn(JSON.stringify(COPIED).replace('12.5', '1e999'))).toBeNull();
  });

  it('is nothing with the key `__proto__`, which no object gets from it', () => {
    const text = JSON.stringify(COPIED);
    const evil = '"__proto__":{"admin":true}';
    for (const before of ['{"format"', '{"id"', '{"budget"', '{"source_id"', '{"key"']) {
      const planted = text.replace(before, `{${evil},${before.slice(1)}`);
      expect(planted).not.toBe(text);
      expect(readOwn(planted), before).toBeNull();
    }
    expect('admin' in {}).toBe(false);
  });

  it('is nothing where two tasks have one id, or a task isn’t after its group: so there is no circle', () => {
    expect(set('tasks.1.id', taskId(1))).toBeNull();
    expect(set('tasks.0.parent_id', taskId(1))).toBeNull(); // its own
    expect(set('tasks.0.parent_id', taskId(2))).toBeNull(); // whose group it is
    expect(set('tasks.0.parent_id', taskId(9))).toBeNull(); // not copied
  });

  it('is nothing with a link to a task that wasn’t copied, to itself, or there twice', () => {
    expect(set('links.0.target_id', taskId(9))).toBeNull();
    expect(set('links.0.source_id', taskId(9))).toBeNull();
    expect(set('links.0.source_id', taskId(3))).toBeNull();
    expect(set('links', [COPIED.links[0], { ...COPIED.links[0], type: 'ss' }])).toBeNull();
  });

  it('takes 2,000 tasks, one in the other, and no more', () => {
    const many = (most: number) =>
      set(
        'tasks',
        Array.from({ length: most }, (_, n) => ({
          ...COPIED.tasks[0],
          id: taskId(n),
          parent_id: n > 0 ? taskId(n - 1) : null,
        })),
      );
    expect(many(2000)?.tasks).toHaveLength(2000);
    expect(many(2001)).toBeNull();
  });

  it('is nothing for a text that is huge or nested very deep', () => {
    const text = JSON.stringify(COPIED);
    const nested = (depth: number, open: string, close: string) => `${open.repeat(depth)}1${close.repeat(depth)}`;
    expect(readOwn(`${text.slice(0, -1)},"more":"${'x'.repeat(1_000_000)}"}`)).toBeNull();
    expect(readOwn(text.replace('"Aufgabe 1"', `"${'x'.repeat(1_000_000)}"`))).toBeNull();
    expect(readOwn(text + ' '.repeat(20_000_000))).toBeNull();
    expect(readOwn(nested(200_000, '[', ']'))).toBeNull();
    expect(readOwn('['.repeat(200_000))).toBeNull();
    expect(readOwn(text.replace('12.5', nested(200_000, '{"a":', '}')))).toBeNull();
    expect(readOwn(text.replace('12.5', nested(200_000, '[', ']')))).toBeNull();
  });

  it('leaves a plugin’s field out where its value isn’t a plain one, and keeps the rest', () => {
    const task: PlanTask = { ...taskOut(1), fields: { client: 'Acme', place: { lat: 49.6 }, gone: null } };
    const { own } = writeCopied([task], [{ ...NAME, more: 'x' } as PasteColumn], 'de', {
      unit: 'day',
      zone: 'UTC',
      today: '2027-03-10',
      links: [],
      byId: new Map([[task.id, task]]),
      says: SAYS.de,
    });
    expect(readOwn(own)).toMatchObject({ columns: [NAME], tasks: [{ name: 'Task 1', fields: { client: 'Acme' } }] });
    expect(own).not.toContain('place');
  });
});
