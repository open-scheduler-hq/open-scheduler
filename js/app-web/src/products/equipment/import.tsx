/**
 * Importing a category's items from a CSV file (`?import=<category id>&step=…`, M10 spec §3.13, §6.3), as People's
 * import does it, in steps named in the address: the file, read and checked here before anything is sent (at most
 * 5,000 rows and 5 MB); its columns, guessed from their headers (`items-csv.ts`), Name required, How many whole; a dry
 * run whose rows show new, changed, unchanged or their errors as sentences, each row named by its line in the file
 * chosen (the header line 1, as a spreadsheet numbers it); and the import, all rows or none. Rows are matched by their
 * ID: a row without one gets a fresh ID in the file sent, so the dry run shows it as a new item and the import adds it
 * under the same ID. An item in no place of the tree whose row names none goes to the top level, and the row says so.
 * Going from step to step, the focus goes to the new step's heading, at the end to what the import did.
 * The file sent holds only the matched columns, headed by the core import's keys: a column left out never leaves the
 * browser. The file lives in the page alone, so a reload starts again at the file.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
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
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { SelectField } from '../../ui/field';
import { FileField } from '../../ui/file-field';
import { Hint } from '../../ui/hint';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { ListCell, ListRow, ListTable } from '../../ui/table';
import type { CatalogueViewProps } from './catalogue';
import type { EquipmentCategory } from './data';
import { fileToSend, guessTargets, itemTargets } from './items-csv';
import { ViewHead } from './view';

type ImportOut = components['schemas']['ResourceImportOut'];
type ImportRow = ImportOut['rows'][number];
type Issue = ImportRow['errors'][number];

const STEPS = ['file', 'columns', 'check', 'done'] as const;
type Step = (typeof STEPS)[number];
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

interface Checked {
  /** The columns sent, by the core import's keys, in the file's order. */
  header: string[];
  rows: string[][];
  lines: number[];
  /** The file sent, the same for the dry run and the import: its fresh IDs stay. */
  csv: string;
  answer: ImportOut | null;
  /** The items in a place of the tree when the file was checked; null when they couldn't be read. */
  placed: ReadonlySet<string> | null;
}

/** A cell as the core's import reads it: trimmed, without the formula guard `'`. */
function cellText(cell: string | undefined): string {
  const text = (cell ?? '').trim();
  return /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;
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

export function ImportView(props: CatalogueViewProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const id = useId();
  const categoryId = params.get('import') ?? '';
  const category = props.data.allCategories.find((item) => item.id === categoryId);
  const type = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/resource-types/{resource_type_id}', {
          params: { path: { resource_type_id: categoryId } },
          signal,
        }),
      ),
    [library, categoryId],
  );
  return (
    <section aria-labelledby={`${id}-title`}>
      <ViewHead
        title={t('app.equipment.admin.import')}
        back={t('app.equipment.import.back')}
        to={pathname}
        id={`${id}-title`}
      />
      {category ? (
        <>
          <Typography sx={{ mb: 3 }}>{t('app.equipment.import.into', { category: category.name })}</Typography>
          <Loaded loading={type.loading && !type.data} problem={type.problem} reload={type.reload}>
            {type.data && <ImportSteps workspace={props.workspace} category={category} fields={type.data.field_defs} />}
          </Loaded>
        </>
      ) : (
        <Notice kind="info">{t('app.equipment.import.unknownCategory')}</Notice>
      )}
    </section>
  );
}

function ImportSteps(props: { workspace: string; category: EquipmentCategory; fields: readonly FieldDef[] }) {
  const { t, translator } = useI18n();
  const { products, library } = useClients();
  const [params, setParams] = useSearchParams();
  const [table, setTable] = useState<ChosenFile | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [legacy, setLegacy] = useState(false);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [columnsProblem, setColumnsProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [done, setDone] = useState<{ added: number; changed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const drawn = useRef<string | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const { category, fields } = props;
  const targets = useMemo(() => itemTargets(fields, t), [fields, t]);
  /** A column's name in the UI: a field's label, even of one no file holds (a picture). */
  const labelOf = (key: string) =>
    targets.find((target) => target.key === key)?.label ??
    fields.find((def) => `field.${def.key}` === key)?.label ??
    key;

  const asked = params.get('step');
  const step: Step =
    asked === 'columns' && table
      ? 'columns'
      : asked === 'check' && checked
        ? 'check'
        : asked === 'done' && done
          ? 'done'
          : 'file';
  const go = (next: Step) => setParams(next === 'file' ? { import: category.id } : { import: category.id, step: next });

  const choose = async (file: File | undefined) => {
    setFileProblem(null);
    if (!file) return;
    // In bytes: before a file far too large is read at all.
    if (file.size > MAX_CHARS) {
      setFileProblem(t('app.equipment.import.tooLarge', { megabytes: MEGABYTES }));
      return;
    }
    const read = decoded(await file.arrayBuffer());
    setLegacy(read.legacy);
    const parsed = readCsv(read.text);
    if (!parsed) {
      setFileProblem(t('app.equipment.import.unreadable'));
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
      setFileProblem(t('app.equipment.import.uneven', { count: uneven.length, rows }));
      return;
    }
    const lines: number[] = [];
    const rows = found.rows.filter((row, index) => {
      if (blank(row)) return false;
      lines.push(index + 2);
      return true;
    });
    if (rows.length === 0) {
      setFileProblem(t('app.equipment.import.empty'));
      return;
    }
    if (rows.length > MAX_ROWS) {
      setFileProblem(t('app.equipment.import.tooMany', { max: MAX_ROWS }));
      return;
    }
    const guessed = guessTargets(found.header, itemTargets(fields, t, await inEveryLanguage()));
    setTable({ header: found.header, rows, lines });
    setChosen(guessed);
    setColumnsProblem(null);
    go('columns');
  };

  const send = async (csv: string, dryRun: boolean): Promise<ImportOut | null> => {
    setRefusal(null);
    try {
      return await unwrap(
        products.POST('/v1/plugins/products/equipment/items/import', {
          body: { category_id: category.id, csv, ...(dryRun ? { dry_run: true } : {}) },
        }),
      );
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      return null;
    }
  };

  const check = async () => {
    if (!table) return;
    const used = chosen.filter((key) => key !== '');
    const twice = used.find((key, index) => used.indexOf(key) !== index);
    if (twice) return setColumnsProblem(t('app.equipment.import.chosenTwice', { field: labelOf(twice) }));
    if (!used.includes('name')) return setColumnsProblem(t('app.equipment.import.needsName'));
    // The import takes 2,5 pieces, which every later save of the item would refuse: the page refuses it first.
    const broken = fractions(table.rows, table.lines, chosen.indexOf('capacity'));
    if (broken.length > 0) {
      return setColumnsProblem(
        t('app.equipment.import.notWhole', {
          count: broken.length,
          lines: broken
            .slice(0, LINES_SAID)
            .map((found) => found.line)
            .join(', '),
          value: broken[0]?.value ?? '',
        }),
      );
    }
    const file = fileToSend(table.rows, chosen);
    const csv = writeCsv(file.header, file.rows);
    if (csv.length > MAX_CHARS) return setColumnsProblem(t('app.equipment.import.tooLarge', { megabytes: MEGABYTES }));
    setColumnsProblem(null);
    setBusy(true);
    const [answer, placed] = await Promise.all([send(csv, true), placedItems(library, props.workspace)]);
    setBusy(false);
    setChecked({ ...file, lines: table.lines, csv, answer, placed });
    go('check');
  };

  const apply = async () => {
    if (!checked) return;
    setBusy(true);
    const answer = await send(checked.csv, false);
    setBusy(false);
    if (!answer) return;
    if (answer.applied) {
      const count = (outcome: ImportRow['outcome']) => answer.rows.filter((row) => row.outcome === outcome).length;
      setDone({ added: count('create'), changed: count('update') });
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
    if (UNREAD.has(reason) && value !== undefined) return t(`app.equipment.import.issue.${reason}`, { value });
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
    return said === t(issue.code) || said === t('unknown') ? t('app.equipment.import.issue.other') : said;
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
      text = said === t('unknown') ? t('app.equipment.import.issue.other') : said;
    }
    return column ? `${labelOf(column)}: ${text}` : text;
  };

  const answer = checked?.answer ?? null;
  const problems = answer?.rows.filter((row) => row.outcome === 'error').length ?? 0;
  const clean = !!answer && answer.rows.length > 0 && problems === 0;
  const count = (outcome: ImportRow['outcome']) => answer?.rows.filter((row) => row.outcome === outcome).length ?? 0;

  return (
    <>
      {step === 'file' && (
        <StepPart key="file" step="file" title={t('app.equipment.import.fileStep')} level="h3" drawn={drawn}>
          <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.fileHint', { rows: MAX_ROWS, megabytes: MEGABYTES })}</Hint>
          <FileField
            name="file"
            label={t('app.equipment.import.file')}
            button={t('app.equipment.import.choose')}
            accept=".csv,text/csv"
            onChoose={(file) => void choose(file)}
          />
          {fileProblem && <Notice kind="error">{fileProblem}</Notice>}
        </StepPart>
      )}
      {step === 'columns' && table && (
        <StepPart key="columns" step="columns" title={t('app.equipment.import.columnsStep')} level="h3" drawn={drawn}>
          <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.columnsHint')}</Hint>
          {legacy && (
            <Notice kind="warning" role="status">
              {t('app.equipment.import.legacy')}
            </Notice>
          )}
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(min(16rem, 100%), 1fr))',
              gap: 2,
              width: '100%',
              maxWidth: '60rem',
            }}
          >
            {table.header.map((column, index) => (
              <SelectField
                // biome-ignore lint/suspicious/noArrayIndexKey: a column's place is its key; two may share a header.
                key={index}
                name={`column-${index}`}
                label={column}
                value={chosen[index] ?? ''}
                options={[
                  { value: '', label: t('app.equipment.import.leaveOut') },
                  ...targets.map((target) => ({ value: target.key, label: target.label })),
                ]}
                onChange={(value) => setChosen((before) => before.map((key, at) => (at === index ? value : key)))}
              />
            ))}
          </Box>
          {!chosen.includes('external_id') && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.noId')}</Hint>}
          {!chosen.includes('path') && <Hint sx={{ mb: 1.5 }}>{t('app.equipment.import.noPlace')}</Hint>}
          {columnsProblem && <Notice kind="error">{columnsProblem}</Notice>}
          <Actions>
            <Button variant="contained" color="primary" disabled={busy} onClick={() => void check()}>
              {t('app.equipment.import.check')}
            </Button>
            <Button variant="text" onClick={() => go('file')}>
              {t('app.equipment.import.otherFile')}
            </Button>
          </Actions>
        </StepPart>
      )}
      {step === 'check' && checked && (
        <StepPart key="check" step="check" title={t('app.equipment.import.checkStep')} level="h3" drawn={drawn}>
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
          {/* Over the rows, however many they are. */}
          <Actions>
            <Button variant="contained" color="primary" disabled={busy || !clean} onClick={() => void apply()}>
              {t('app.equipment.import.apply')}
            </Button>
            <Button variant="text" onClick={() => go('columns')}>
              {t('app.equipment.import.backToColumns')}
            </Button>
            <Button variant="text" onClick={() => go('file')}>
              {t('app.equipment.import.otherFile')}
            </Button>
          </Actions>
          {answer && <CheckedRows checked={checked} answer={answer} labelOf={labelOf} issueText={issueText} />}
        </StepPart>
      )}
      {step === 'done' && done && (
        <Notice kind="success" role="status" ref={result} tabIndex={-1}>
          {t('app.equipment.import.done', done)}
        </Notice>
      )}
    </>
  );
}

/** The dry run's rows with their outcomes: only those with a problem when there is any. */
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
      return t(place ? 'app.equipment.import.outcome.create' : 'app.equipment.import.outcome.createTop');
    }
    // An item in no place that the row places nowhere goes to the top level: a change of its own.
    const unplaced = result.resource_id !== null && checked.placed?.has(result.resource_id) === false;
    if (result.outcome === 'update' && !place && unplaced) return t('app.equipment.import.outcome.updateTop');
    return t(`app.equipment.import.outcome.${result.outcome}`);
  };
  const anyProblem = answer.rows.some((row) => row.outcome === 'error');
  const shown = answer.rows.filter((row) => !anyProblem || row.outcome === 'error');
  const line = t('app.equipment.import.row');
  const outcome = t('app.equipment.import.outcome');
  return (
    <Box sx={{ width: '100%', minWidth: 0 }}>
      <ListTable label={t('app.equipment.import.rows')} columns={[line, ...checked.header.map(labelOf), outcome]}>
        {shown.slice(0, most).map((result) => {
          const cells = checked.rows[result.row - 1] ?? [];
          return (
            <ListRow key={result.row}>
              <ListCell label={line}>{checked.lines[result.row - 1] ?? result.row}</ListCell>
              {checked.header.map((key, column) => (
                <ListCell key={key} label={labelOf(key)}>
                  {cells[column]}
                </ListCell>
              ))}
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
            </ListRow>
          );
        })}
      </ListTable>
      <ShowMore more={shown.length > most} loading={false} onMore={() => setMost(most + ROWS_SHOWN)} />
    </Box>
  );
}
