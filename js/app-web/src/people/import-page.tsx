/**
 * Importing people from a CSV file (`/o/<id>/people/import`, M10 spec §4.1, §3.13), for people managers, in four steps
 * named in the address (`?step=`): the file, read and checked here before anything is sent; its columns, matched to
 * People's fields (guessed from their headers, Name and Email required); a dry run, whose rows show their outcome or
 * their errors, with the values Team, Job role and Skills lack added to the lists on request; and the import. The
 * file sent is rebuilt from the one chosen: only the columns matched, headed by what they're imported as, so a column
 * left out never leaves the browser.
 */
import type { Problem } from '@open-scheduler/core';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleImportOut, ResourceTypeOut } from '../api/types';
import { appMessages } from '../i18n';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { type CsvTable, guessColumns, type ImportTarget, readCsv, writeCsv } from './csv';
import { canWritePeople, useDirectory } from './directory';
import { type FieldDef, fieldLabel, PERSON_TYPE, usePersonType } from './person-type';

/** The most rows the server imports at once (M10 spec §3.13). */
export const MAX_ROWS = 5000;
const LISTS = new Set(['team', 'job_role', 'skills']);
const FORMULA_STARTS = /^[=+\-@\t\r]/;
const STEPS = ['file', 'columns', 'check', 'done'] as const;
type Step = (typeof STEPS)[number];

interface Checked {
  /** What the columns are imported as, in the file's order. */
  header: string[];
  rows: string[][];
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

/**
 * A file's text: UTF-8 when it is that, else Windows-1252, what Excel's plain "CSV" is in Western Europe (`legacy`),
 * so "Müller" isn't imported as "M�ller".
 */
export function decoded(bytes: ArrayBuffer): { text: string; legacy: boolean } {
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
  const [table, setTable] = useState<CsvTable | null>(null);
  const [columns, setColumns] = useState<Record<string, string>>({});
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [columnsProblem, setColumnsProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [imported, setImported] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const base = `/o/${encodeURIComponent(org)}`;

  const targets = useMemo<(ImportTarget & { label: string })[]>(() => {
    if (!type.data) return [];
    const builtIn = (language: 'en' | 'de', key: string) => appMessages[language][`app.people.field.${key}`];
    return [
      { key: 'name', label: t('app.people.name'), labels: [t('app.people.name'), 'Name'] },
      ...type.data.field_defs.map((def) => ({
        key: `field.${def.key}`,
        label: fieldLabel(type.data, def.key, t),
        labels: [fieldLabel(type.data, def.key, t), def.label, builtIn('en', def.key), builtIn('de', def.key)].filter(
          (label): label is string => typeof label === 'string',
        ),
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
  const go = (next: Step) => setParams(next === 'file' ? {} : { step: next });

  if (directory && !canWritePeople(directory)) {
    return (
      <Page title={t('app.people.import.title')}>
        <p>{t('app.people.import.managersOnly')}</p>
      </Page>
    );
  }

  const choose = async (file: File | undefined) => {
    setFileProblem(null);
    if (!file) return;
    const { text, legacy } = decoded(await file.arrayBuffer());
    setLegacy(legacy);
    const parsed = readCsv(text);
    if (!parsed) {
      setFileProblem(t('app.people.import.unreadable'));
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
      !blank(row) && row.length !== read.header.length ? [index + 1] : [],
    );
    if (uneven.length > 0) {
      setFileProblem(t('app.people.import.uneven', { count: uneven.length, rows: uneven.slice(0, 20).join(', ') }));
      return;
    }
    const rows = read.rows.filter((row) => !blank(row));
    if (rows.length === 0) {
      setFileProblem(t('app.people.import.empty'));
      return;
    }
    if (rows.length > MAX_ROWS) {
      setFileProblem(t('app.people.import.tooMany', { max: MAX_ROWS }));
      return;
    }
    setTable({ header: read.header, rows });
    setColumns(guessColumns(read.header, targets));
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
    if (twice) return setColumnsProblem(t('app.people.import.chosenTwice', { field: labelOf(twice) }));
    if (!used.includes('name')) return setColumnsProblem(t('app.people.import.needsName'));
    if (!used.includes('field.email')) return setColumnsProblem(t('app.people.import.needsEmail'));
    setColumnsProblem(null);
    const keep = chosen.flatMap((key, index) => (key ? [index] : []));
    const next: Checked = {
      header: keep.map((index) => chosen[index] ?? ''),
      rows: table.rows.map((row) => keep.map((index) => row[index] ?? '')),
      answer: null,
    };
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
      setImported(answer.rows.length);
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

  const issueText = (issue: { code: string; column: string | null; params: Record<string, unknown> }) => {
    const said = t(issue.code, issue.params as Record<string, string>);
    const text = said === t('unknown') ? issue.code : said;
    return issue.column ? `${labelOf(issue.column)}: ${text}` : text;
  };
  const answer = checked?.answer ?? null;
  const clean = !!answer && answer.rows.length > 0 && answer.rows.every((item) => item.outcome !== 'error');

  return (
    <Page title={t('app.people.import.title')} className="people-import">
      <Loaded loading={type.loading} problem={type.problem} reload={type.reload}>
        {step === 'file' && (
          <section aria-labelledby="import-file">
            <h2 id="import-file">{t('app.people.import.fileStep')}</h2>
            <p>{t('app.people.import.fileHint', { max: MAX_ROWS })}</p>
            <div className="field">
              <label htmlFor="people-import-file">{t('app.people.import.file')}</label>
              <input
                id="people-import-file"
                type="file"
                accept=".csv,text/csv"
                onChange={(event) => void choose(event.currentTarget.files?.[0])}
              />
            </div>
            {fileProblem && <p role="alert">{fileProblem}</p>}
          </section>
        )}
        {step === 'columns' && table && (
          <section aria-labelledby="import-columns">
            <h2 id="import-columns">{t('app.people.import.columnsStep')}</h2>
            <p>{t('app.people.import.columnsHint')}</p>
            {legacy && (
              <p className="notice warning" role="status">
                {t('app.people.import.legacy')}
              </p>
            )}
            <p className="field-hint">{t('app.people.import.managersHint')}</p>
            {table.header.map((column, index) => (
              <div className="field" key={column}>
                <label htmlFor={`people-import-column-${index}`}>{column}</label>
                <select
                  id={`people-import-column-${index}`}
                  value={columns[column] ?? ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setColumns((before) => ({ ...before, [column]: value }));
                  }}
                >
                  <option value="">{t('app.people.import.leaveOut')}</option>
                  {targets.map((target) => (
                    <option key={target.key} value={target.key}>
                      {target.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
            {columnsProblem && <p role="alert">{columnsProblem}</p>}
            <div className="form-actions">
              <button type="button" className="button primary" disabled={busy} onClick={() => void check()}>
                {t('app.people.import.check')}
              </button>
              <button type="button" className="button" onClick={() => go('file')}>
                {t('app.people.import.otherFile')}
              </button>
            </div>
          </section>
        )}
        {step === 'check' && checked && (
          <section aria-labelledby="import-check">
            <h2 id="import-check">{t('app.people.import.checkStep')}</h2>
            {refusal && <p role="alert">{translator.formatProblem(refusal)}</p>}
            {missing.size > 0 && (
              <p className="notice">
                {t('app.people.import.missing', {
                  lists: [...missing]
                    .map(([key, values]) => `${labelOf(`field.${key}`)}: ${values.join(', ')}`)
                    .join('; '),
                })}{' '}
                <button type="button" className="button" disabled={busy} onClick={() => void addOptions()}>
                  {t('app.people.import.addOptions')}
                </button>
              </p>
            )}
            <div className="admin-list">
              <table>
                <caption>{t('app.people.import.rows')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('app.people.import.row')}</th>
                    {checked.header.map((key) => (
                      <th scope="col" key={key}>
                        {labelOf(key)}
                      </th>
                    ))}
                    <th scope="col">{t('app.people.import.outcome')}</th>
                  </tr>
                </thead>
                <tbody>
                  {checked.rows.map((cells, index) => {
                    const result = answer?.rows.find((item) => item.row === index + 1);
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a row's number is its key.
                      <tr key={index}>
                        <td>{index + 1}</td>
                        {cells.map((cell, column) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: a cell's column is its key.
                          <td key={column} data-label={labelOf(checked.header[column] ?? '')}>
                            {cell}
                          </td>
                        ))}
                        <td>
                          {result &&
                            (result.outcome === 'error' ? (
                              <ul className="field-error">
                                {result.errors.map((issue) => (
                                  <li key={`${issue.code}:${issue.column ?? ''}`}>{issueText(issue)}</li>
                                ))}
                              </ul>
                            ) : (
                              t(`app.people.import.outcome.${result.outcome}`)
                            ))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="form-actions">
              <button type="button" className="button primary" disabled={busy || !clean} onClick={() => void apply()}>
                {t('app.people.import.apply')}
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => void again(checked)}>
                {t('app.people.import.checkAgain')}
              </button>
              <button type="button" className="button" onClick={() => go('columns')}>
                {t('app.people.import.backToColumns')}
              </button>
            </div>
          </section>
        )}
        {step === 'done' && imported !== null && (
          <section>
            <p role="status">{t('app.people.import.done', { count: imported })}</p>
            <p>
              <Link to={`${base}/people`}>{t('app.people.backToList')}</Link>
            </p>
          </section>
        )}
      </Loaded>
    </Page>
  );
}
