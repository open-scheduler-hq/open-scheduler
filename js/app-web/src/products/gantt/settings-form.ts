/**
 * What a plan's settings dialog sends (M12 spec §4.4): only the parts that differ from those it began with, each whole;
 * and what that could take from the plan's tasks or do to their progress, so that the reader is asked first. Nothing
 * here needs a browser.
 */
import { fieldDefsOf, keyFrom, sameFieldDefs } from '../../admin/field-defs';
import type { OwnWords, Settings, SettingsPatch, Status, Task, TotalKind } from './data';
import { TERMS } from './words';

/** The parts of the dialog, as they stand in it. */
export const PARTS = ['fields', 'statuses', 'words'] as const;
export type Part = (typeof PARTS)[number];

export const TOTAL_KINDS = ['sum', 'average', 'min', 'max'] as const satisfies readonly TotalKind[];

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** What is chosen beside each number field. */
function totalsOf(form: FormData, fields: Settings['fields']): Settings['totals'] {
  const kinds = fields.flatMap(({ key }, n): [string, TotalKind][] => {
    const kind = TOTAL_KINDS.find((each) => each === form.get(`fields.${n}.total`));
    return kind ? [[key, kind]] : [];
  });
  return Object.fromEntries(kinds);
}

/** A key that none of `taken` has, made of a status's name as far as it goes. */
function keyOf(name: string, taken: ReadonlySet<string>): string {
  const base = (keyFrom(name) || 'status').slice(0, 60);
  for (let n = 1; ; n += 1) {
    const key = n === 1 ? base : `${base}_${n}`;
    if (!taken.has(key)) return key;
  }
}

export function statusesOf(form: FormData): Status[] {
  const rows: Status[] = [];
  for (let n = 0; form.has(`statuses.${n}.name`); n += 1) {
    const at = `statuses.${n}`;
    rows.push({
      key: text(form, `${at}.key`),
      name: text(form, `${at}.name`),
      color: text(form, `${at}.color`),
      category: text(form, `${at}.category`) as Status['category'],
    });
  }
  const taken = new Set(rows.map((row) => row.key));
  for (const row of rows) {
    if (row.key === '') row.key = keyOf(row.name, taken);
    taken.add(row.key);
  }
  return rows;
}

const wordsOf = (form: FormData): OwnWords =>
  Object.fromEntries(
    TERMS.flatMap((term) => {
      const word = text(form, `words.${term}`);
      return word ? [[term, word]] : [];
    }),
  );

const sameTotals = (a: Settings['totals'], b: Settings['totals']) =>
  Object.keys({ ...a, ...b }).every((key) => a[key] === b[key]);
const sameStatuses = (a: readonly Status[], b: readonly Status[]) =>
  a.length === b.length &&
  a.every((one, n) => {
    const other = b[n];
    return (
      one.key === other?.key &&
      one.name === other.name &&
      one.category === other.category &&
      one.color.toLowerCase() === other.color.toLowerCase()
    );
  });
const sameWords = (a: OwnWords, b: OwnWords) => TERMS.every((term) => (a[term] || '') === (b[term] || ''));

/** Which parts of the dialog `a` and `b` differ in. */
export const differing = (a: Settings, b: Settings): Part[] =>
  PARTS.filter((part) => {
    if (part === 'fields') return !sameFieldDefs(a.fields, b.fields) || !sameTotals(a.totals, b.totals);
    return part === 'statuses' ? !sameStatuses(a.statuses, b.statuses) : !sameWords(a.words, b.words);
  });

/** What `form` has changed of `begun`; null for nothing. */
export function patchOf(form: FormData, begun: Settings): SettingsPatch | null {
  const fields = fieldDefsOf(form, 'fields', begun.fields);
  const totals = totalsOf(form, fields);
  const [statuses, words] = [statusesOf(form), wordsOf(form)];
  const patch: SettingsPatch = {
    ...(!sameFieldDefs(fields, begun.fields) && { fields }),
    ...(!sameTotals(totals, begun.totals) && { totals }),
    ...(!sameStatuses(statuses, begun.statuses) && { statuses }),
    ...(!sameWords(words, begun.words) && { words }),
  };
  return Object.keys(patch).length > 0 ? patch : null;
}

/** What is wrong with the statuses before anything is sent: a name that is missing, a category that no status has. */
export function statusFaults(statuses: readonly Status[]): { path: string[]; code: string }[] {
  const faults = statuses.flatMap((status, n) =>
    status.name === '' ? [{ path: ['statuses', String(n), 'name'], code: 'app.gantt.plan.form.nameNeeded' }] : [],
  );
  for (const category of ['todo', 'done'] as const) {
    if (!statuses.some((status) => status.category === category)) {
      faults.push({ path: ['statuses'], code: `app.gantt.settings.status.needs.${category}` });
    }
  }
  return faults;
}

/** Whether `patch` could take a value or a status from a task: then the server is asked what it would, first. */
export function mayLose(begun: Settings, patch: SettingsPatch): boolean {
  const field = begun.fields.some((was) => {
    const now = (patch.fields ?? begun.fields).find((each) => each.key === was.key);
    const kind = (of: typeof was) => JSON.stringify([of.type, of.options ?? null, of.multiple ?? false]);
    return !now || kind(now) !== kind(was);
  });
  const statuses = patch.statuses ?? begun.statuses;
  return field || begun.statuses.some((was) => !statuses.some((each) => each.key === was.key));
}

/** How many tasks get another progress, and which. */
export interface Moved {
  progress: 0 | 100;
  count: number;
}

/**
 * What becomes of the progress of the tasks with the status `key` once that counts as `to`, where it was `from`, or
 * once they have one instead that does (M12 spec §3.8): with one that is done they are at 100 %, and with one that no
 * longer is, they start again. "To do" and "In progress" leave it. Null where no task's changes.
 */
export function moved(
  tasks: readonly Task[],
  key: string,
  from: Status['category'],
  to: Status['category'] | undefined,
): Moved | null {
  if (to === undefined || from === to) return null;
  const done = to === 'done';
  const { length: count } = tasks.filter(
    (task) => !task.group && task.status === key && (task.progress === 100) !== done,
  );
  return count > 0 ? { progress: done ? 100 : 0, count } : null;
}

/** The statuses that count as something else from now on, with what that does to the tasks that have them already. */
export function recounted(
  begun: Settings,
  patch: SettingsPatch,
  tasks: readonly Task[],
): (Moved & { status: Status })[] {
  return (patch.statuses ?? []).flatMap((status) => {
    const was = begun.statuses.find((each) => each.key === status.key);
    const found = was && moved(tasks, was.key, was.category, status.category);
    return found ? [{ ...found, status }] : [];
  });
}
