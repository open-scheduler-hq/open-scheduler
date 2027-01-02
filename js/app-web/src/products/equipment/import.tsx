/**
 * Importing items from a CSV file (`?import=<category id>&step=…`, or `?import=all` for a file with several categories;
 * M10 spec §3.13, §6.3), as People's import does it, in steps named in the address: the file, read and checked here
 * before anything is sent (at most 5,000 rows and 5 MB); its columns, guessed from their headers (`items-csv.ts`), Name
 * required, How many whole; for a file with categories, or one from Snipe-IT (`snipe-it.ts`), what goes where
 * (`import-sort.tsx`); a dry run whose rows show new, changed, unchanged or their errors as sentences, each row named
 * by its line in the file chosen (the header line 1, as a spreadsheet numbers it); and the import, all rows or none.
 * Rows are matched by their ID: a row without one gets a fresh ID in the file sent, so the dry run shows it as a new
 * item and the import adds it under the same ID. An item in no place of the tree whose row names none goes to the top
 * level, and the row says so.
 * Going from step to step, the focus goes to the new step's heading, at the end to what the import did.
 * The file sent holds only the matched columns, headed by the core import's keys: a column left out never leaves the
 * browser. The file lives in the page alone, so a reload starts again at the file.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { inEveryLanguage } from '../../i18n';
import { useI18n } from '../../i18n/provider';
import { readCsv, writeCsv } from '../../people/csv';
import {
  type ChosenFile,
  decoded,
  MAX_CHARS,
  MAX_ROWS,
  MEGABYTES,
  StepPart,
  withoutEmptyEnd,
} from '../../people/import-page';
import type { FieldDef } from '../../people/person-type';
import { useLeft } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { SelectField } from '../../ui/field';
import { FileField } from '../../ui/file-field';
import { Folded } from '../../ui/folded';
import { Hint } from '../../ui/hint';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Steps } from '../../ui/steps';
import { ListCell, ListRow, ListTable } from '../../ui/table';
import type { CatalogueViewProps } from './catalogue';
import type { EquipmentCategory } from './data';
import { FieldGrid, NO_PICKS, namesSaid, SortStep } from './import-sort';
import { cellText, fileToSend, guessTargets, itemTargets } from './items-csv';
import { MAX_VALUES, type Sorted, type SortedPart, type SortFile, sortTargets } from './items-sort';
import { isNotes, type SnipeItColumn, snipeItColumns, snipeItKeys, unguarded, withQuotesDoubled } from './snipe-it';
import type { EquipmentTree } from './tree';
import { BackTo, equipmentHref } from './view';

type ImportOut = components['schemas']['ResourceImportOut'];
type ImportRow = ImportOut['rows'][number];
type Issue = ImportRow['errors'][number];

type Step = 'file' | 'columns' | 'sort' | 'check' | 'done';
/** `?import=`: the import of a file with items of several categories. */
export const ALL_CATEGORIES = 'all';
/** The reasons a cell doesn't read as its field's value, each with a sentence of Equipment's naming the cell. */
const UNREAD = new Set(['number', 'option', 'boolean', 'date']);
/** A cell the core's import reads as a number (`.` or `,` as its decimal mark). */
const NUMBER = /^-?\d+(?:[.,]\d+)?$/;
/** At most this many lines are named in one sentence. */
const LINES_SAID = 20;
/** The longest name of a group the library keeps (its `Name`), each of a Place's names too. */
const NAME_MAX = 200;
/** The dry run's rows drawn at a time: a file of 5,000 would hold up the page. */
const ROWS_SHOWN = 500;
/** From this many rows on, the server needs long enough for the page to say so. */
const ROWS_SLOW = 500;

/** The file chosen, and what is known of its columns. */
interface ItemsFile extends ChosenFile {
  /** What each column holds in a file from Snipe-IT; null for any other file. */
  snipeIt: (SnipeItColumn | null)[] | null;
  /** The columns whose cells say themselves what they are about: a description, notes. */
  prose: boolean[];
  /** The columns the import made nothing of, of a file from Snipe-IT: it has dozens, so they're folded away. */
  aside: boolean[];
}

/** The import's body: one category's file, or several categories' parts with each row's place among the rows shown. */
type Sent = { csv: string } | { parts: { part: SortedPart; csv: string }[] };

interface Checked {
  /** The columns shown, by the core import's keys (and `category`), in the file's order. */
  header: string[];
  rows: string[][];
  lines: number[];
  /** What is sent, the same for the dry run and the import: its fresh IDs stay. */
  sent: Sent;
  /** How many rows have no ID and got a fresh one. */
  newIds: number;
  /** How the rows were sorted into categories and places, when they were. */
  sorted: Sorted | null;
  answer: ImportOut | null;
  /** The items in a place of the tree when the file was checked; null when they couldn't be read. */
  placed: ReadonlySet<string> | null;
}

/** The lines whose How many reads as a number with a fraction, and the first such value. */
function fractions(rows: readonly (readonly string[])[], lines: readonly number[], at: number) {
  const found: { line: number; value: string }[] = [];
  if (at < 0) return found;
  rows.forEach((row, index) => {
    const value = cellText(row[at]);
    if (NUMBER.test(value) && /[.,]\d*[1-9]/.test(value)) found.push({ line: lines[index] ?? index + 2, value });
  });
  return found;
}

/** The items in a place of Equipment's tree; null when the tree can't be read. */
async function placedItems(library: ApiClient, workspace: string): Promise<ReadonlySet<string> | null> {
  try {
    const nodes = await unwrap(
      library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspace } } }),
    );
    return new Set(nodes.flatMap((node) => (node.resource_id ? [node.resource_id] : [])));
  } catch {
    return null;
  }
}

/** The file's table; one written by PHP, as Snipe-IT's report is, may only read with its quotes doubled. */
function tableOf(text: string) {
  const read = readCsv(text);
  if (read) return read;
  const repaired = readCsv(withQuotesDoubled(text));
  return repaired && snipeItColumns(repaired.header) ? repaired : null;
}

/** A category's own fields, then those only other categories have, each once. */
function fieldsOf(own: readonly FieldDef[], categories: readonly EquipmentCategory[]): FieldDef[] {
  const all = new Map<string, FieldDef>();
  for (const def of [...own, ...categories.flatMap((category) => category.fieldDefs)]) {
    if (!all.has(def.key)) all.set(def.key, def);
  }
  return [...all.values()];
}

export function ImportView(props: CatalogueViewProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const categoryId = params.get('import') ?? '';
  const category = props.data.allCategories.find((item) => item.id === categoryId);
  const type = useApi(
    async (signal) =>
      categoryId === ALL_CATEGORIES
        ? null
        : unwrap(
            library.GET('/v1/resource-types/{resource_type_id}', {
              params: { path: { resource_type_id: categoryId } },
              signal,
            }),
          ),
    [library, categoryId],
  );
  return (
    <>
      <BackTo to={pathname}>{t('app.equipment.import.back')}</BackTo>
      {categoryId === ALL_CATEGORIES ? (
        <>
          <Typography sx={{ mb: 3 }}>{t('app.equipment.import.intoAll')}</Typography>
          <ImportSteps {...props} category={undefined} fields={[]} />
        </>
      ) : category ? (
        <>
          <Typography sx={{ mb: 3 }}>{t('app.equipment.import.into', { category: category.name })}</Typography>
          <Loaded loading={type.loading && !type.data} problem={type.problem} reload={type.reload}>
            {type.data && <ImportSteps {...props} category={category} fields={type.data.field_defs} />}
          </Loaded>
        </>
      ) : (
        <Notice kind="info">{t('app.equipment.import.unknownCategory')}</Notice>
      )}
    </>
  );
}

function ImportSteps(
  props: CatalogueViewProps & {
    /** The category the import was opened for; without one, the file's rows say theirs. */
    category: EquipmentCategory | undefined;
    /** That category's fields, as they are now. */
    fields: readonly FieldDef[];
  },
) {
  const { t, translator, language } = useI18n();
  const { products, library } = useClients();
  const [params, setParams] = useSearchParams();
  const [table, setTable] = useState<ItemsFile | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [picks, setPicks] = useState(NO_PICKS);
  const [legacy, setLegacy] = useState(false);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [columnsProblem, setColumnsProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [done, setDone] = useState<{ added: number; changed: number; categories: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const drawn = useRef<string | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const { category, fields, data } = props;
  /** Rows that say their category may go to any: then a column can be any category's field. */
  const sorting = !category || chosen.includes('category');
  const targets = useMemo(
    () => [
      ...itemTargets(sorting ? fieldsOf(fields, data.allCategories) : fields, t),
      ...sortTargets(t, () => [], Boolean(table?.snipeIt)),
    ],
    [sorting, fields, data, t, table],
  );
  /** A column's name in the UI: a field's label, even of one no file holds (a picture). */
  const labelOf = (key: string) =>
    targets.find((target) => target.key === key)?.label ??
    fieldsOf(fields, data.allCategories).find((def) => `field.${def.key}` === key)?.label ??
    key;
  /** Whether what goes where is asked before the check; a file of one category's items goes there as it is. */
  const asks =
    sorting ||
    chosen.includes('status') ||
    chosen.includes('deleted') ||
    (Boolean(table?.snipeIt) && chosen.includes('path'));

  const asked = params.get('step');
  const step: Step =
    asked === 'columns' && table
      ? 'columns'
      : asked === 'sort' && table && asks
        ? 'sort'
        : asked === 'check' && checked
          ? 'check'
          : asked === 'done' && done
            ? 'done'
            : 'file';
  const left = useLeft();
  const go = (next: Step) => {
    if (left()) return;
    const to = category?.id ?? ALL_CATEGORIES;
    setParams(next === 'file' ? { import: to } : { import: to, step: next });
  };

  const choose = async (file: File | undefined) => {
    setFileProblem(null);
    if (!file) return;
    // In bytes: before a file far too large is read at all.
    if (file.size > MAX_CHARS) {
      setFileProblem(t('app.import.tooLarge', { megabytes: MEGABYTES }));
      return;
    }
    const read = decoded(await file.arrayBuffer());
    setLegacy(read.legacy);
    const parsed = tableOf(read.text);
    if (!parsed) {
      setFileProblem(t('app.import.unreadable'));
      return;
    }
    const found = withoutEmptyEnd(parsed);
    const blank = (row: string[]) => row.every((cell) => cell.trim() === '');
    // A row's line: the header is line 1, and the rows follow it, blank ones too.
    const uneven = found.rows.flatMap((row, index) =>
      !blank(row) && row.length !== found.header.length ? [index + 2] : [],
    );
    if (uneven.length > 0) {
      const rows = uneven.slice(0, LINES_SAID).join(', ');
      setFileProblem(t('app.import.uneven', { count: uneven.length, rows }));
      return;
    }
    const lines: number[] = [];
    const rows = found.rows.filter((row, index) => {
      if (blank(row)) return false;
      lines.push(index + 2);
      return true;
    });
    if (rows.length === 0) {
      setFileProblem(t('app.import.empty'));
      return;
    }
    if (rows.length > MAX_ROWS) {
      setFileProblem(t('app.import.tooMany', { max: MAX_ROWS }));
      return;
    }
    const inEvery = await inEveryLanguage();
    const snipeIt = snipeItColumns(found.header);
    const header = snipeIt ? found.header.map(unguarded) : found.header;
    const guess = (own: readonly FieldDef[]) => {
      const known = [...itemTargets(own, t, inEvery), ...sortTargets(t, inEvery, Boolean(snipeIt))];
      return snipeIt ? snipeItKeys(header, snipeIt, known) : guessTargets(header, known);
    };
    const first = guess(category ? fields : fieldsOf(fields, data.allCategories));
    // A file with a category column can fill any category's fields.
    const guessed = first.includes('category') ? guess(fieldsOf(fields, data.allCategories)) : first;
    const describes = itemTargets([], t, inEvery).filter((target) => target.key === 'description');
    const described = guessTargets(header, describes);
    setTable({
      header,
      rows: snipeIt ? rows.map((row) => row.map(unguarded)) : rows,
      lines,
      snipeIt,
      prose: header.map((name, index) => described[index] !== '' || isNotes(name)),
      aside: header.map((name, index) => Boolean(snipeIt) && guessed[index] === '' && !isNotes(name)),
    });
    setChosen(guessed);
    setPicks(NO_PICKS);
    setColumnsProblem(null);
    go('columns');
  };

  const send = async (what: Sent, dryRun: boolean): Promise<ImportOut | null> => {
    setRefusal(null);
    const dry = dryRun ? { dry_run: true } : {};
    try {
      if ('csv' in what) {
        return await unwrap(
          products.POST('/v1/plugins/products/equipment/items/import', {
            body: { category_id: category?.id ?? '', csv: what.csv, ...dry },
          }),
        );
      }
      const answer = await unwrap(
        products.POST('/v1/plugins/products/equipment/import', {
          body: {
            parts: what.parts.map(({ part, csv }) =>
              'id' in part.category
                ? { category_id: part.category.id, csv }
                : { new_category: { name: part.category.name, preset: part.category.preset, language }, csv },
            ),
            ...dry,
          },
        }),
      );
      const rows = answer.parts.flatMap((part, index) =>
        part.rows.map((row) => ({ ...row, row: (what.parts[index]?.part.shown[row.row - 1] ?? 0) + 1 })),
      );
      return { applied: answer.applied, rows: rows.sort((a, b) => a.row - b.row) };
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      // Another admin may have made one of the categories meanwhile: the step before knows it then.
      if ('parts' in what) props.reload?.();
      return null;
    }
  };

  /** The file with what its columns are chosen as. */
  const sortFile = useMemo<SortFile | null>(
    () =>
      table && {
        rows: table.rows,
        lines: table.lines,
        columns: table.header.map((header, index) => ({
          index,
          header,
          key: chosen[index] ?? '',
          prose: table.prose[index] ?? false,
        })),
        namedByIds: table.snipeIt !== null,
      },
    [table, chosen],
  );

  /** What is wrong with the columns chosen, before anything is sent. */
  const wrongColumns = (file: ItemsFile): string | null => {
    const used = chosen.filter((key) => key !== '');
    // Several columns may describe an item: each gets a line of its description.
    const twice = used.find((key, index) => key !== 'description' && used.indexOf(key) !== index);
    if (twice) return t('app.import.chosenTwice', { field: labelOf(twice) });
    const named = used.includes('name') || (file.snipeIt !== null && used.includes('external_id'));
    if (!named) return t('app.equipment.import.needsName');
    // The import takes 2,5 pieces, which every later save of the item would refuse: the page refuses it first.
    const broken = fractions(file.rows, file.lines, chosen.indexOf('capacity'));
    if (broken.length === 0) return null;
    return t('app.equipment.import.notWhole', {
      count: broken.length,
      lines: broken
        .slice(0, LINES_SAID)
        .map((found) => found.line)
        .join(', '),
      value: broken[0]?.value ?? '',
    });
  };

  const checkSent = async (
    what: Pick<Checked, 'header' | 'rows' | 'lines' | 'sent' | 'newIds' | 'sorted'>,
    readPlaced: () => Promise<ReadonlySet<string> | null>,
  ) => {
    const { sent } = what;
    const size = 'csv' in sent ? sent.csv.length : sent.parts.reduce((sum, part) => sum + part.csv.length, 0);
    if (size > MAX_CHARS) return setColumnsProblem(t('app.import.tooLarge', { megabytes: MEGABYTES }));
    setColumnsProblem(null);
    setBusy(true);
    const [answer, placed] = await Promise.all([send(sent, true), readPlaced()]);
    setBusy(false);
    setChecked({ ...what, answer, placed });
    go('check');
  };

  const leaveColumns = async () => {
    if (!table || !sortFile) return;
    const wrong = wrongColumns(table);
    setColumnsProblem(wrong);
    if (wrong) return;
    if (asks) return go('sort');
    const file = fileToSend(table.rows, sortFile.columns);
    const sent = { csv: writeCsv(file.header, file.rows) };
    await checkSent({ ...file, lines: table.lines, sent, sorted: null }, () => placedItems(library, props.workspace));
  };

  const checkSorted = async (sorted: Sorted, tree: EquipmentTree) => {
    if (sorted.parts.length === 0) return setColumnsProblem(t('app.equipment.import.nothingLeft'));
    if (sorted.parts.length > MAX_VALUES) {
      return setColumnsProblem(t('app.equipment.import.tooManyValues', { max: MAX_VALUES }));
    }
    const { header, rows, lines, parts, newIds } = sorted;
    const sent = { parts: parts.map((part) => ({ part, csv: writeCsv(part.header, part.rows) })) };
    const placed = new Set([...tree.items.values()].flatMap((item) => (item.node === null ? [] : [item.id])));
    await checkSent({ header, rows, lines, sent, newIds, sorted }, async () => placed);
  };

  const apply = async () => {
    if (!checked) return;
    setBusy(true);
    const answer = await send(checked.sent, false);
    setBusy(false);
    if (!answer) return;
    if (answer.applied) {
      const count = (outcome: ImportRow['outcome']) => answer.rows.filter((row) => row.outcome === outcome).length;
      setDone({
        added: count('create'),
        changed: count('update'),
        categories: checked.sorted?.newCategories ?? [],
      });
      // The browser's Back mustn't offer to make its categories once more.
      if (checked.sorted) setChecked(null);
      // Its categories and places are the Catalogue's now, which this page reads again.
      props.reload?.();
      go('done');
    } else {
      setChecked({ ...checked, answer });
    }
  };

  useEffect(() => {
    if (step !== 'done') return;
    drawn.current = step; // so that the check has the focus again on the way back
    result.current?.focus();
  }, [step]);

  /** A value the import doesn't take, as a sentence of Equipment's; `column` the column it names. */
  const invalidText = (issue: Issue, column: string | null, value: string | undefined) => {
    const reason = typeof issue.params.reason === 'string' ? issue.params.reason : '';
    if (UNREAD.has(reason) && value !== undefined) return t(`app.import.issue.${reason}`, { value });
    // Any other refusal of How many is one below 1 or too large: the item's own form asks for a whole number from 1.
    if (column === 'capacity' && value !== undefined) return t('app.equipment.import.issue.capacity', { value });
    // Only a Place's names are refused without a column: a group's name too long, or empty (`A /  / B`).
    if (issue.column === null && column === 'path') {
      if (reason === 'string_too_long') return t('app.equipment.import.issue.placeTooLong', { max: NAME_MAX });
      if (reason === 'string_too_short') return t('app.equipment.import.issue.placeEmpty');
    }
    if (reason === 'string_too_long' || typeof issue.params.max_length === 'number') {
      return t('app.equipment.import.issue.tooLong');
    }
    const said = t(issue.code, issue.params);
    return said === t(issue.code) || said === t('unknown') ? t('app.import.issue.other') : said;
  };

  const issueText = (issue: Issue, cells: readonly string[], header: readonly string[]) => {
    const column = issue.column ?? (issue.code === 'value.invalid' && header.includes('path') ? 'path' : null);
    const at = column === null ? -1 : header.indexOf(column);
    const value = at < 0 ? undefined : cellText(cells[at]);
    const key = String(issue.params.key ?? '');
    // These name what they're about themselves.
    if (issue.code === 'csv.duplicate_key') return t('app.equipment.import.issue.duplicateId', { key });
    if (issue.code === 'csv.other_type') return t('app.equipment.import.issue.otherCategory', { key });
    if (issue.code === 'field.required' && column) return t('field.required', { field: labelOf(column) });
    let text: string;
    if (issue.code === 'value.invalid') {
      text = invalidText(issue, column, value);
    } else {
      // The sentences about a field name it by `field` or `key`: here by its label, as the table's heading does.
      const names = column && issue.code.startsWith('field.') ? { field: labelOf(column), key: labelOf(column) } : {};
      const said = t(issue.code, { ...issue.params, ...names });
      text = said === t('unknown') ? t('app.import.issue.other') : said;
    }
    return column ? `${labelOf(column)}: ${text}` : text;
  };

  const answer = checked?.answer ?? null;
  const problems = answer?.rows.filter((row) => row.outcome === 'error').length ?? 0;
  const clean = !!answer && answer.rows.length > 0 && problems === 0;
  const count = (outcome: ImportRow['outcome']) => answer?.rows.filter((row) => row.outcome === outcome).length ?? 0;

  const aboutPeople = (index: number) => table?.snipeIt?.[index] === 'person';
  const isAside = (index: number) => (table?.aside[index] ?? false) && !aboutPeople(index);
  const asideCount = table?.header.filter((_, index) => isAside(index)).length ?? 0;
  const people = [...new Set(table?.header.filter((_, index) => aboutPeople(index)) ?? [])];
  /** Notes that may be about the person who has the asset: left out, and said so. */
  const unsure = table?.snipeIt && table.header.find((name, index) => isNotes(name) && table.snipeIt?.[index] === null);
  const column = (index: number) => (
    <SelectField
      key={index}
      name={`column-${index}`}
      label={table?.header[index]?.trim() || t('app.equipment.import.unnamed', { number: index + 1 })}
      value={chosen[index] ?? ''}
      options={[
        { value: '', label: t('app.import.leaveOut') },
        ...targets.map((target) => ({ value: target.key, label: target.label })),
      ]}
      onChange={(value) => setChosen((before) => before.map((key, at) => (at === index ? value : key)))}
    />
  );
  /** Said while the server works on many rows; in the page from the start, so that it's read out. */
  const slow = (rows: number) => (
    <Hint role="status">{busy && rows > ROWS_SLOW && t('app.equipment.import.slow')}</Hint>
  );
  const { sorted } = checked ?? {};
  const steps: Step[] = ['file', 'columns', ...(asks ? (['sort'] as const) : []), 'check', 'done'];

  return (
    <>
      <Steps
        label={t('app.equipment.admin.import')}
        steps={steps.map((name) => t(name === 'sort' ? 'app.equipment.import.sortStep' : `app.import.${name}Step`))}
        current={steps.indexOf(step)}
      />
      {step === 'file' && (
        <StepPart key="file" step="file" title={t('app.import.fileStep')} drawn={drawn}>
          <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.fileHint', { rows: MAX_ROWS, megabytes: MEGABYTES })}</Hint>
          {!category && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.fromSnipeIt')}</Hint>}
          <FileField
            name="file"
            label={t('app.import.file')}
            button={t('app.import.choose')}
            accept=".csv,text/csv"
            onChoose={(file) => void choose(file)}
          />
          {fileProblem && <Notice kind="error">{fileProblem}</Notice>}
        </StepPart>
      )}
      {step === 'columns' && table && (
        <StepPart key="columns" step="columns" title={t('app.import.columnsStep')} drawn={drawn}>
          {table.snipeIt && (
            <Notice kind="info" role="status">
              {t('app.equipment.import.snipeIt')}
            </Notice>
          )}
          <Hint sx={{ mb: 1.5 }}>{t('app.import.columnsHint')}</Hint>
          {legacy && (
            <Notice kind="warning" role="status">
              {t('app.import.legacy')}
            </Notice>
          )}
          <FieldGrid>
            {table.header.map((_, index) => !isAside(index) && !aboutPeople(index) && column(index))}
          </FieldGrid>
          {asideCount > 0 && (
            // As wide as the step: a fold alone would be as wide as its fields side by side, past a phone's screen.
            <Box sx={{ width: '100%', minWidth: 0 }}>
              <Folded summary={t('app.equipment.import.otherColumns', { count: asideCount })}>
                <FieldGrid>{table.header.map((_, index) => isAside(index) && column(index))}</FieldGrid>
              </Folded>
            </Box>
          )}
          {people.length > 0 && (
            <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.people', { columns: people.join(', ') })}</Hint>
          )}
          {unsure && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.unsureNotes', { column: unsure })}</Hint>}
          {table.snipeIt && table.header.some((name, index) => isNotes(name) && chosen[index] === 'description') && (
            <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.readNotes')}</Hint>
          )}
          {!chosen.includes('external_id') && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.noId')}</Hint>}
          {!chosen.includes('path') && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.noPlace')}</Hint>}
          {columnsProblem && <Notice kind="error">{columnsProblem}</Notice>}
          <Actions>
            <Button variant="contained" color="primary" disabled={busy} onClick={() => void leaveColumns()}>
              {t(asks ? 'app.equipment.import.next' : 'app.import.check')}
            </Button>
            <Button variant="text" onClick={() => go('file')}>
              {t('app.import.otherFile')}
            </Button>
          </Actions>
          {slow(table.rows.length)}
        </StepPart>
      )}
      {step === 'sort' && sortFile && (
        <>
          <SortStep
            key="sort"
            workspace={props.workspace}
            data={data}
            file={sortFile}
            category={category}
            picks={picks}
            onPicks={setPicks}
            busy={busy}
            problem={columnsProblem}
            onCheck={(sorted, tree) => void checkSorted(sorted, tree)}
            onBack={() => {
              setColumnsProblem(null);
              go('columns');
            }}
            drawn={drawn}
          />
          {slow(sortFile.rows.length)}
        </>
      )}
      {step === 'check' && checked && (
        <StepPart key="check" step="check" title={t('app.import.checkStep')} drawn={drawn}>
          {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
          {answer && (
            <Notice kind={problems > 0 ? 'error' : 'info'} role="status">
              {problems > 0
                ? t('app.equipment.import.problems', { count: problems })
                : t('app.equipment.import.summary', {
                    create: count('create'),
                    update: count('update'),
                    unchanged: count('unchanged'),
                  })}
            </Notice>
          )}
          {answer && <CheckSaid sorted={sorted ?? null} newIds={checked.newIds} />}
          {/* Over the rows, however many they are. */}
          <Actions>
            <Button variant="contained" color="primary" disabled={busy || !clean} onClick={() => void apply()}>
              {t('app.import.apply')}
            </Button>
            <Button variant="text" onClick={() => go(sorted ? 'sort' : 'columns')}>
              {t(sorted ? 'app.equipment.import.backToSort' : 'app.import.backToColumns')}
            </Button>
            <Button variant="text" onClick={() => go('file')}>
              {t('app.import.otherFile')}
            </Button>
          </Actions>
          {slow(checked.rows.length)}
          {answer && <CheckedRows checked={checked} answer={answer} labelOf={labelOf} issueText={issueText} />}
        </StepPart>
      )}
      {step === 'done' && done && (
        <Notice kind="success" role="status" ref={result} tabIndex={-1}>
          <p>{t('app.import.done', { added: done.added, changed: done.changed })}</p>
          {done.categories.length > 0 && (
            <p>
              {t('app.equipment.import.madeCategories', {
                count: done.categories.length,
                names: namesSaid(t, done.categories),
              })}{' '}
              <MuiLink component={Link} to={equipmentHref(props.organization, 'settings')}>
                {t('app.equipment.import.toSettings')}
              </MuiLink>
            </p>
          )}
        </Notice>
      )}
    </>
  );
}

/** What the import makes beside the items, what it leaves, and what gets an ID, before the rows themselves. */
function CheckSaid(props: { sorted: Sorted | null; newIds: number }) {
  const { t } = useI18n();
  const { sorted, newIds } = props;
  const lines = [
    ...(sorted ? sortedSaid(sorted, t) : []),
    newIds > 0 && t('app.equipment.import.newIds', { count: newIds }),
  ].filter((line) => line !== false);
  if (lines.length === 0) return null;
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5, maxWidth: '44rem', overflowWrap: 'anywhere', typography: 'body2' }}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </Box>
  );
}

/** What sorting the rows into categories and places makes and leaves. */
function sortedSaid(sorted: Sorted, t: ReturnType<typeof useI18n>['t']): (string | false)[] {
  const { newCategories, newPlaces, stayed, leftOut, lost } = sorted;
  return [
    newCategories.length > 0 &&
      t('app.equipment.import.newCategories', { count: newCategories.length, names: namesSaid(t, newCategories) }),
    newPlaces.length > 0 && t('app.equipment.import.newPlaces', { names: namesSaid(t, newPlaces) }),
    stayed > 0 && t('app.equipment.import.stayed', { count: stayed }),
    leftOut > 0 && t('app.equipment.import.leftOut', { count: leftOut }),
    ...lost.map((each) => t('app.equipment.import.lost', each)),
  ];
}

/**
 * The dry run's rows, each with its outcome right after its number, as in People's import: only those with a problem
 * when there is any.
 */
function CheckedRows(props: {
  checked: Checked;
  answer: ImportOut;
  labelOf(key: string): string;
  issueText(issue: Issue, cells: readonly string[], header: readonly string[]): string;
}) {
  const { t } = useI18n();
  const { checked, answer, labelOf, issueText } = props;
  const [most, setMost] = useState(ROWS_SHOWN);
  const pathAt = checked.header.indexOf('path');
  const outcomeOf = (result: ImportRow, cells: readonly string[]) => {
    const place = pathAt < 0 ? '' : cellText(cells[pathAt]);
    if (result.outcome === 'create') {
      return t(place ? 'app.import.outcome.create' : 'app.equipment.import.outcome.createTop');
    }
    // An item in no place that the row places nowhere goes to the top level: a change of its own.
    const unplaced = result.resource_id !== null && checked.placed?.has(result.resource_id) === false;
    if (result.outcome === 'update' && !place && unplaced) return t('app.equipment.import.outcome.updateTop');
    return t(`app.import.outcome.${result.outcome}`);
  };
  const anyProblem = answer.rows.some((row) => row.outcome === 'error');
  const shown = answer.rows.filter((row) => !anyProblem || row.outcome === 'error');
  const row = t('app.import.row');
  const outcome = t('app.import.outcome');
  return (
    <Box sx={{ width: '100%', minWidth: 0 }}>
      <ListTable label={t('app.import.rows')} columns={[row, outcome, ...checked.header.map(labelOf)]}>
        {shown.slice(0, most).map((result) => {
          const cells = checked.rows[result.row - 1] ?? [];
          return (
            <ListRow key={result.row}>
              <ListCell label={row}>{checked.lines[result.row - 1] ?? result.row}</ListCell>
              <ListCell label={outcome}>
                {result.outcome === 'error' ? (
                  <Box component="ul" sx={{ m: 0, pl: 2, color: 'error.main' }}>
                    {result.errors.map((issue) => (
                      <li key={`${issue.code}:${issue.column ?? ''}`}>{issueText(issue, cells, checked.header)}</li>
                    ))}
                  </Box>
                ) : (
                  outcomeOf(result, cells)
                )}
              </ListCell>
              {checked.header.map((key, column) => (
                <ListCell key={key} label={labelOf(key)}>
                  {cells[column] && (
                    <Box component="span" sx={{ whiteSpace: 'pre-line' }}>
                      {cells[column]}
                    </Box>
                  )}
                </ListCell>
              ))}
            </ListRow>
          );
        })}
      </ListTable>
      <ShowMore more={shown.length > most} loading={false} onMore={() => setMost(most + ROWS_SHOWN)} />
    </Box>
  );
}
