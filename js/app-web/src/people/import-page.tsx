/**
 * Importing people from a CSV file (`/o/<id>/people/import`, M10 spec §4.1, §3.13), for people managers, in four steps
 * named in the address (`?step=`): the file, read and checked here before anything is sent; its columns, matched to
 * People's fields (guessed from their headers, Name and Email required); a dry run, whose rows show their outcome or
 * their errors, each named by its row in the file chosen (the header row 1, as a spreadsheet numbers it), with the
 * values Team, Job role and Skills lack added to the lists on request; and the import. The file sent is rebuilt from the
 * one chosen: only the columns matched, headed by what they're imported as, so a column left out never leaves the
 * browser. Going from step to step, the focus goes to the new step's heading.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleImportOut, ResourceTypeOut } from '../api/types';
import { inEveryLanguage } from '../i18n';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useLeft } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { SelectField } from '../ui/field';
import { FileField } from '../ui/file-field';
import { Hint } from '../ui/hint';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Steps } from '../ui/steps';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { BackToPeople } from './back-to-people';
import { type CsvTable, guessColumns, type ImportTarget, readCsv, writeCsv } from './csv';
import { canWritePeople, useDirectory } from './directory';
import { Lines } from './parts';
import { type FieldDef, fieldLabel, PERSON_TYPE, usePersonType } from './person-type';

/** The most rows the server imports at once (M10 spec §3.13). */
export const MAX_ROWS = 5000;
/** The largest file the server takes, in characters, and as a page says it. */
export const MAX_CHARS = 5_000_000;
export const MEGABYTES = 5;
const LISTS = new Set(['team', 'job_role', 'skills']);
const FORMULA_STARTS = /^[=+\-@\t\r]/;
const STEPS = ['file', 'columns', 'check', 'done'] as const;
type Step = (typeof STEPS)[number];
/** Why a cell isn't its field's value, where the reason has a sentence that names the cell. */
const UNREAD = new Map([
  ['option', 'app.import.issue.option'],
  ['number', 'app.import.issue.number'],
  ['boolean', 'app.import.issue.boolean'],
  ['resource', 'app.people.import.issue.resource'],
  ['date', 'app.import.issue.date'],
]);
/** The check's rows drawn at a time: a file of 5,000 would hold up the page. */
const ROWS_SHOWN = 500;

type Issue = PeopleImportOut['rows'][number]['errors'][number];

/** A file chosen, without its empty rows. */
export interface ChosenFile extends CsvTable {
  /** Each row's line in the file, its header line 1, as a spreadsheet numbers it: empty rows are counted. */
  lines: number[];
}

interface Checked {
  /** What the columns are imported as, in the file's order. */
  header: string[];
  rows: string[][];
  lines: number[];
  answer: PeopleImportOut | null;
}

/** Whether a value names one of a select field's options, as the import matches it (value, else label or value ignoring case). */
function matches(def: FieldDef, text: string): boolean {
  const options = def.options ?? [];
  const folded = text.toLowerCase();
  return options.some(
    (option) => option.value === text || option.label.toLowerCase() === folded || option.value.toLowerCase() === folded,
  );
}

/** A cell as the import reads it: trimmed, a formula guard (`'=…`) dropped. */
function unguarded(cell: string): string {
  const text = cell.trim();
  return text.startsWith("'") && FORMULA_STARTS.test(text.slice(1)) ? text.slice(1) : text;
}

/** The values of Team, Job role and Skills the check found no option for, by field key. */
export function missingOptions(checked: Checked, type: ResourceTypeOut): Map<string, string[]> {
  const missing = new Map<string, string[]>();
  for (const result of checked.answer?.rows ?? []) {
    for (const issue of result.errors) {
      if (issue.code !== 'value.invalid' || issue.params?.reason !== 'option' || !issue.column) continue;
      const key = issue.column.replace(/^field\./, '');
      const def = type.field_defs.find((item) => item.key === key);
      const index = checked.header.indexOf(issue.column);
      const cell = checked.rows[result.row - 1]?.[index];
      if (!def || !LISTS.has(key) || cell === undefined) continue;
      const text = unguarded(cell);
      const parts = def.multiple ? text.split(';').map((part) => part.trim()) : [text];
      const list = missing.get(key) ?? [];
      for (const part of parts) {
        if (part && !matches(def, part) && !list.some((item) => item.toLowerCase() === part.toLowerCase())) {
          list.push(part);
        }
      }
      if (list.length > 0) missing.set(key, list);
    }
  }
  return missing;
}

/** The marks that begin a file saved as UTF-16, "Unicode" to some programs, by their first two bytes. */
const UTF_16: ReadonlyMap<number, string> = new Map([
  [0xfffe, 'utf-16le'],
  [0xfeff, 'utf-16be'],
]);

/**
 * A file's text: UTF-16 when it begins with its mark; UTF-8 when it is that; else Windows-1252, what Excel's plain
 * "CSV" is in Western Europe (`legacy`), so "Müller" isn't imported as "M�ller".
 */
export function decoded(bytes: ArrayBuffer): { text: string; legacy: boolean } {
  const marked = bytes.byteLength < 2 ? undefined : UTF_16.get(new DataView(bytes).getUint16(0));
  if (marked) return { text: new TextDecoder(marked).decode(bytes), legacy: false };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), legacy: false };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), legacy: true };
  }
}

/** The file without the empty columns at its end, which Excel writes as trailing `;;`: no header, no value. */
export function withoutEmptyEnd(table: CsvTable): CsvTable {
  const full = table.header.length;
  let width = full;
  const blank = (index: number) => table.rows.every((row) => (row[index] ?? '').trim() === '');
  while (width > 0 && (table.header[width - 1] ?? '').trim() === '' && blank(width - 1)) width -= 1;
  if (width === full) return table;
  return {
    header: table.header.slice(0, width),
    rows: table.rows.map((row) => (row.length === full ? row.slice(0, width) : row)),
  };
}

export function ImportPage() {
  const { t, translator } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { products, library } = useClients();
  const directory = useDirectory();
  const type = usePersonType();
  const [params, setParams] = useSearchParams();
  const [table, setTable] = useState<ChosenFile | null>(null);
  const [columns, setColumns] = useState<Record<string, string>>({});
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [columnsProblem, setColumnsProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [imported, setImported] = useState<{ added: number; changed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const drawn = useRef<string | null>(null);
  const base = `/o/${encodeURIComponent(org)}`;

  const targets = useMemo<(ImportTarget & { label: string })[]>(() => {
    if (!type.data) return [];
    return [
      { key: 'name', label: t('app.people.name'), labels: [t('app.people.name'), 'Name'] },
      ...type.data.field_defs.map((def) => ({
        key: `field.${def.key}`,
        label: fieldLabel(type.data, def.key, t),
        labels: [fieldLabel(type.data, def.key, t), def.label],
      })),
    ];
  }, [type.data, t]);
  const labelOf = (key: string) => targets.find((item) => item.key === key)?.label ?? key;

  const asked = params.get('step') as Step | null;
  const step: Step =
    asked === 'columns' && table
      ? 'columns'
      : asked === 'check' && checked
        ? 'check'
        : asked === 'done' && imported !== null
          ? 'done'
          : 'file';
  const left = useLeft();
  const go = (next: Step) => {
    if (!left()) setParams(next === 'file' ? {} : { step: next });
  };

  if (directory && !canWritePeople(directory)) {
    return (
      <Page title={t('app.people.import.title')}>
        <BackToPeople />
        <Notice kind="info">{t('app.people.import.managersOnly')}</Notice>
      </Page>
    );
  }

  const choose = async (file: File) => {
    setFileProblem(null);
    const { text, legacy } = decoded(await file.arrayBuffer());
    setLegacy(legacy);
    const parsed = readCsv(text);
    if (!parsed) {
      setFileProblem(t('app.import.unreadable'));
      return;
    }
    const read = withoutEmptyEnd(parsed);
    const twice = read.header.find((column, index) => read.header.indexOf(column) !== index);
    if (twice !== undefined) {
      setFileProblem(t('app.people.import.twice', { column: twice }));
      return;
    }
    const blank = (row: string[]) => row.every((cell) => cell.trim() === '');
    const uneven = read.rows.flatMap((row, index) =>
      !blank(row) && row.length !== read.header.length ? [index + 2] : [],
    );
    if (uneven.length > 0) {
      setFileProblem(t('app.import.uneven', { count: uneven.length, rows: uneven.slice(0, 20).join(', ') }));
      return;
    }
    const lines: number[] = [];
    const rows = read.rows.filter((row, index) => {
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
    // A file may be headed in the app's other language (`app.people.field.<key>`).
    const inEvery = await inEveryLanguage();
    const named = targets.map((target) => ({
      ...target,
      labels: [...target.labels, ...inEvery(`app.people.${target.key}`)],
    }));
    setTable({ header: read.header, rows, lines });
    setColumns(guessColumns(read.header, named));
    setColumnsProblem(null);
    go('columns');
  };

  const send = async (next: Checked, dryRun: boolean): Promise<PeopleImportOut | null> => {
    setRefusal(null);
    try {
      return await unwrap(
        products.POST('/v1/plugins/products/people/import', {
          body: { csv: writeCsv(next.header, next.rows), ...(dryRun ? { dry_run: true } : {}) },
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
    const chosen = table.header.map((column) => columns[column] ?? '');
    const used = chosen.filter((key) => key !== '');
    const twice = used.find((key, index) => used.indexOf(key) !== index);
    if (twice) return setColumnsProblem(t('app.import.chosenTwice', { field: labelOf(twice) }));
    if (!used.includes('name')) return setColumnsProblem(t('app.people.import.needsName'));
    if (!used.includes('field.email')) return setColumnsProblem(t('app.people.import.needsEmail'));
    const keep = chosen.flatMap((key, index) => (key ? [index] : []));
    const next: Checked = {
      header: keep.map((index) => chosen[index] ?? ''),
      rows: table.rows.map((row) => keep.map((index) => row[index] ?? '')),
      lines: table.lines,
      answer: null,
    };
    if (writeCsv(next.header, next.rows).length > MAX_CHARS) {
      return setColumnsProblem(t('app.import.tooLarge', { megabytes: MEGABYTES }));
    }
    setColumnsProblem(null);
    setBusy(true);
    next.answer = await send(next, true);
    setBusy(false);
    setChecked(next);
    go('check');
  };

  const again = async (current: Checked) => {
    setBusy(true);
    const answer = await send(current, true);
    setBusy(false);
    setChecked({ ...current, answer });
  };

  const apply = async () => {
    if (!checked) return;
    setBusy(true);
    const answer = await send(checked, false);
    setBusy(false);
    if (!answer) return;
    if (answer.applied) {
      const count = (outcome: 'create' | 'update') => answer.rows.filter((row) => row.outcome === outcome).length;
      setImported({ added: count('create'), changed: count('update') });
      go('done');
    } else {
      setChecked({ ...checked, answer });
    }
  };

  const missing = checked && type.data ? missingOptions(checked, type.data) : new Map<string, string[]>();
  const addOptions = async () => {
    if (!checked) return;
    setBusy(true);
    setRefusal(null);
    try {
      const fresh = (
        await unwrap(library.GET('/v1/resource-types', { params: { query: { external_id: PERSON_TYPE, limit: 1 } } }))
      ).items[0];
      if (!fresh) throw new Error('the Person type is gone');
      const field_defs = fresh.field_defs.map((def) => {
        const add = (missing.get(def.key) ?? []).filter((value) => !matches(def, value));
        return add.length === 0
          ? def
          : { ...def, options: [...(def.options ?? []), ...add.map((value) => ({ value, label: value }))] };
      });
      await unwrap(
        library.PATCH('/v1/resource-types/{resource_type_id}', {
          params: { path: { resource_type_id: fresh.id } },
          body: { field_defs },
        }),
      );
      type.reload();
      await again(checked);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };

  const issueText = (issue: Issue, cell: string | undefined) => {
    // The library's own sentence for these says only that something isn't valid. A manager's Email nobody has comes
    // as a value that isn't a resource.
    const reason = String(issue.code === 'field.invalid_type' ? issue.params.expected : issue.params.reason);
    const unread = UNREAD.get(reason);
    if (issue.column && cell !== undefined && unread) {
      return `${labelOf(issue.column)}: ${t(unread, { value: unguarded(cell) })}`;
    }
    // One this page has no words for shows its code: something to look for, or to ask about.
    const coded = (text: string) => `${text} (${issue.code})`;
    if (!issue.column) {
      const said = t(issue.code, issue.params);
      return said === t('unknown') ? coded(said) : said;
    }
    const label = labelOf(issue.column);
    // The sentences about a field name it by `field` or `key`: here by its label, as the table's heading does. A
    // duplicated Email's `key` is the Email itself.
    const names = issue.code.startsWith('field.') ? { field: label, key: label } : {};
    const said = t(issue.code, { ...issue.params, ...names });
    return `${label}: ${said === t('unknown') ? coded(t('app.import.issue.other')) : said}`;
  };
  const answer = checked?.answer ?? null;
  const clean = !!answer && answer.rows.length > 0 && answer.rows.every((item) => item.outcome !== 'error');

  return (
    <Page title={t('app.people.import.title')}>
      {/* Once it's done, its last step leads there: to the whole list, with everyone who was added. */}
      {step !== 'done' && <BackToPeople />}
      <Loaded loading={type.loading} problem={type.problem} reload={type.reload}>
        <Steps
          label={t('app.people.import.title')}
          steps={STEPS.map((step) => t(`app.import.${step}Step`))}
          current={STEPS.indexOf(step)}
        />
        {step === 'file' && (
          <StepPart key="file" step="file" title={t('app.import.fileStep')} drawn={drawn}>
            <Hint>{t('app.people.import.fileHint', { rows: MAX_ROWS, megabytes: MEGABYTES })}</Hint>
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
            <Hint>{t('app.import.columnsHint')}</Hint>
            <Hint>{t('app.people.import.managersHint')}</Hint>
            {legacy && (
              <Notice kind="warning" role="status">
                {t('app.import.legacy')}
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
                  key={column}
                  name={`column-${index}`}
                  label={column}
                  value={columns[column] ?? ''}
                  onChange={(value) => setColumns((before) => ({ ...before, [column]: value }))}
                  options={[
                    { value: '', label: t('app.import.leaveOut') },
                    ...targets.map((target) => ({ value: target.key, label: target.label })),
                  ]}
                />
              ))}
            </Box>
            {columnsProblem && <Notice kind="error">{columnsProblem}</Notice>}
            <Actions>
              <Button variant="contained" color="primary" disabled={busy} onClick={() => void check()}>
                {t('app.import.check')}
              </Button>
              <Button onClick={() => go('file')}>{t('app.import.otherFile')}</Button>
            </Actions>
          </StepPart>
        )}
        {step === 'check' && checked && (
          <StepPart key="check" step="check" title={t('app.import.checkStep')} drawn={drawn}>
            {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
            {missing.size > 0 && (
              <Notice kind="warning">
                <p>
                  {t('app.people.import.missing', {
                    lists: [...missing]
                      .map(([key, values]) => `${labelOf(`field.${key}`)}: ${values.join(', ')}`)
                      .join('; '),
                  })}
                </p>
                <Button disabled={busy} onClick={() => void addOptions()} sx={{ mt: 1 }}>
                  {t('app.people.import.addOptions')}
                </Button>
              </Notice>
            )}
            {/* Over the rows, however many they are. */}
            <Actions>
              <Button variant="contained" color="primary" disabled={busy || !clean} onClick={() => void apply()}>
                {t('app.import.apply')}
              </Button>
              <Button disabled={busy} onClick={() => void again(checked)}>
                {t('app.people.import.checkAgain')}
              </Button>
              <Button onClick={() => go('columns')}>{t('app.import.backToColumns')}</Button>
              <Button onClick={() => go('file')}>{t('app.import.otherFile')}</Button>
            </Actions>
            <CheckedRows checked={checked} labelOf={labelOf} issueText={issueText} />
          </StepPart>
        )}
        {step === 'done' && imported !== null && (
          <StepPart key="done" step="done" title={t('app.import.doneStep')} drawn={drawn}>
            <Notice kind="success" role="status">
              {t('app.import.done', imported)}
            </Notice>
            <Button component={Link} to={`${base}/people`} variant="contained" color="primary">
              {t('app.people.backToList')}
            </Button>
          </StepPart>
        )}
      </Loaded>
    </Page>
  );
}

/** One step: its title, which takes the focus when it follows another (`drawn`), and its parts under each other. */
export function StepPart(props: { step: string; title: string; drawn: RefObject<string | null>; children: ReactNode }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { step, drawn } = props;
  useEffect(() => {
    // The first one leaves the focus to the page's own heading.
    if (drawn.current !== null && drawn.current !== step) heading.current?.focus();
    drawn.current = step;
  }, [step, drawn]);
  return (
    <Box
      component="section"
      aria-labelledby={id}
      sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', justifyItems: 'start', gap: 2 }}
    >
      <Typography variant="h2" id={id} ref={heading} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
        {props.title}
      </Typography>
      {props.children}
    </Box>
  );
}

/**
 * The file's rows, each with what the check says of it right after its line, so a long row never has its reason out
 * of sight. Of a long file only so many are drawn at a time, every refused one before any other.
 */
function CheckedRows(props: {
  checked: Checked;
  labelOf(key: string): string;
  /** A refusal in words, `cell`: what stood in its column. */
  issueText(issue: Issue, cell: string | undefined): string;
}) {
  const { t } = useI18n();
  const { checked, labelOf, issueText } = props;
  const [most, setMost] = useState(ROWS_SHOWN);
  const results = useMemo(
    () => new Map((checked.answer?.rows ?? []).map((result) => [result.row, result])),
    [checked.answer],
  );
  const numbers = checked.rows.map((_, index) => index + 1);
  const refused = (number: number) => results.get(number)?.outcome === 'error';
  const shown = [...numbers.filter(refused), ...numbers.filter((number) => !refused(number))]
    .slice(0, most)
    .sort((a, b) => a - b);
  const row = t('app.import.row');
  const outcome = t('app.import.outcome');
  return (
    <Box sx={{ width: '100%', minWidth: 0 }}>
      <ListTable label={t('app.import.rows')} columns={[row, outcome, ...checked.header.map(labelOf)]}>
        {shown.map((number) => {
          const result = results.get(number);
          const cells = checked.rows[number - 1] ?? [];
          return (
            <ListRow key={number}>
              <ListCell label={row}>{checked.lines[number - 1] ?? number}</ListCell>
              <ListCell label={outcome}>
                {result &&
                  (result.outcome === 'error' ? (
                    <Lines sx={{ m: 0, minWidth: '14rem', color: 'error.main' }}>
                      {result.errors.map((issue) => (
                        <li key={`${issue.code}:${issue.column ?? ''}`}>
                          {issueText(issue, cells[checked.header.indexOf(issue.column ?? '')])}
                        </li>
                      ))}
                    </Lines>
                  ) : (
                    t(`app.import.outcome.${result.outcome}`)
                  ))}
              </ListCell>
              {checked.header.map((key, column) => (
                <ListCell key={key} label={labelOf(key)}>
                  {cells[column]}
                </ListCell>
              ))}
            </ListRow>
          );
        })}
      </ListTable>
      <ShowMore more={numbers.length > most} loading={false} onMore={() => setMost(most + ROWS_SHOWN)} />
    </Box>
  );
}
