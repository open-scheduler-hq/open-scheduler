/**
 * "Paste tasks" (M12 spec §5.1): what a pasted text is read as, before anything is saved. It shows the tasks it would
 * add, or the cells it would write, says what can't be taken over, and asks what the text leaves open and where the new
 * tasks go. It is one change of the plan, which one undo takes back. What the server refuses stands at its row, and the
 * dialog stays with everything in it.
 */
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import { useDeferredValue, useMemo, useState } from 'react';
import { ApiProblem } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { CheckboxField, FieldGroup, SelectField, TextAreaField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Notice } from '../../ui/notice';
import { type Copied, readOwn } from './copy-write';
import { newId, type OpenPlan, type Operation } from './data';
import { type Late, TakeLate } from './late';
import { eitherDate, eitherNumber } from './paste-asks';
import { type At, intoCells } from './paste-cells';
import { pasteColumns } from './paste-columns';
import { FoundCells, FoundTasks, LeftOut, NotTaken } from './paste-found';
import { addOperations, fromText, type Left, type NewLink, type NewTask, type Unread, valueText } from './paste-make';
import { fromOwn } from './paste-own';
import { type Asked, MOST_ROWS, type Pasted, readPasted } from './paste-read';
import { heldNotes } from './paste-said';
import { boundBy, isParked, movedIn } from './paste-stands';
import type { NotSaved, PlanState, PlanStore, Result } from './plan-store';
import type { Key } from './rows';
import { Kept, useSend } from './task-dialog';
import { columnLabel } from './view-words';
import type { Words } from './words';

/** What our own tasks are called in a clipboard. */
export const OWN_TYPE = 'application/vnd.open-scheduler.gantt+json';

/** What a clipboard has for us. Its HTML is never looked at. */
export interface FromClipboard {
  text: string;
  /** Our own format, in which the text stands too. */
  own: Copied | null;
}

export function fromClipboard(data: DataTransfer): FromClipboard {
  return { text: data.getData('text/plain'), own: readOwn(data.getData(OWN_TYPE)) };
}

/** What a paste makes of a clipboard: new tasks with what of it has no place in this plan. */
interface Found {
  tasks: readonly NewTask[];
  links: readonly NewLink[];
  columns: readonly Key[];
  workedOut: readonly Key[];
  unread: readonly Unread[];
  left: readonly Left[];
  /** How the text was read; null for our own format, which leaves nothing open. */
  read: Pasted | null;
}

const NOBODY: ReadonlyMap<number, string> = new Map();

export function PasteDialog(props: {
  store: PlanStore;
  state: PlanState;
  plan: OpenPlan;
  words: Words;
  /** What was pasted with the key; null: the dialog has a field for it. */
  given: FromClipboard | null;
  /** The chosen row, for the new tasks to stand after; null: none. */
  after: string | null;
  /** The cell that had the focus, and the rows from the top down. */
  at: At | null;
  /** The columns the page shows. */
  shown: readonly Key[];
  /** The tasks are in the plan: what to say of it, beside an "Undo"; and the first one's id, unless it came late. */
  onAdded(sentence: string, id: string | null): void;
  onClose(): void;
  /** It was refused after the dialog had let go of it. */
  onLate(name: string, result: NotSaved): void;
}) {
  const { state, words, given, plan } = props;
  const { settings, direction, anchor: runs } = plan;
  const { t, tag } = words;
  const { translator } = useI18n();
  const [typed, setTyped] = useState<FromClipboard>({ text: '', own: null });
  const source = useDeferredValue(given ?? typed);
  const [asked, setAsked] = useState<Asked>({});
  const [adds, setAdds] = useState(false);
  const [wanted, setWanted] = useState('after');
  const { kept, send } = useSend(props);
  const [late, setLate] = useState<Late | null>(null);
  /** What the server said of one of the lines, by its place. */
  const [refused, setRefused] = useState(NOBODY);
  /** The new tasks', for good: sent again after a refusal or without an answer, they are still the same ones. */
  const [ids] = useState<string[]>([]);

  const { text, own } = source;
  const found = useMemo<Found>(() => {
    const columns = pasteColumns(words, settings, props.shown, true);
    if (own) {
      const made = fromOwn(own, columns, words, settings, direction);
      const has = (key: Key) => made.tasks.some((task) => holds(task, key));
      const seen = columns.map(({ key }) => key).filter((key) => key === 'name' || has(key));
      return { ...made, columns: seen, workedOut: [], unread: [], read: null };
    }
    const read = readPasted(text, columns, tag, asked);
    const { tasks, problems, found, workedOut } = fromText(read, text, words, settings);
    return { tasks, links: [], columns: found, workedOut, unread: problems, left: [], read };
  }, [text, own, asked, words, settings, direction, props.shown, tag]);

  const { at } = props;
  const { byId, links: tied } = state;
  const into = useMemo(
    () =>
      at && !own && text.trim() !== ''
        ? intoCells(text, at, props.shown, { byId, links: tied, settings, anchor: runs, direction }, words, asked)
        : null,
    [at, own, text, props.shown, byId, tied, words, settings, runs, direction, asked],
  );
  const cells = into && !adds ? into : null;

  // What it was opened at may be deleted meanwhile: then it's still called what it was.
  const [names] = useState({ after: byId.get(props.after ?? '')?.name, at: byId.get(at?.id ?? '')?.name });
  const anchor = byId.get(props.after ?? '');
  const beginsAt = byId.get(at?.id ?? '')?.name ?? names.at;
  const where = !anchor ? 'end' : wanted === 'in' && !anchor.group ? 'after' : wanted;
  const adding = useMemo(() => {
    while (ids.length < found.tasks.length) ids.push(newId());
    const end = { parent: null };
    const place =
      !anchor || where === 'end'
        ? end
        : where === 'in'
          ? { parent: anchor.id }
          : { parent: anchor.parent_id, after: anchor.id };
    return addOperations(found.tasks, ids, place, found.links);
  }, [found, ids, anchor, where]);

  const group = where === 'in' ? anchor?.id : where === 'after' ? anchor?.parent_id : null;
  const home = byId.get(group ?? '');
  const parked = isParked(home, byId);
  const moved = useMemo(
    () => movedIn(found.tasks, found.links, { anchor: runs, direction }, words.unit, settings, parked),
    [found, runs, direction, words.unit, settings, parked],
  );
  /** Whether a link holds the group that they go into, or one it is in: they may stand further on. */
  const tiedIn = useMemo(
    () => home !== undefined && boundBy(tied, { anchor: runs, direction }, byId)(home),
    [home, tied, runs, direction, byId],
  );
  const bound = (cells ? cells.linked : tiedIn) ? 'yes' : 'no';
  const held = cells ? cells.held : moved.held.map((n) => found.tasks[n]?.name ?? '');

  const count = cells ? cells.count : found.tasks.length;
  const nothing = text.trim() === '' && !own;
  const first = found.tasks[0]?.name ?? '';
  const sentence = cells ? t('app.gantt.paste.written', { count }) : t('app.gantt.paste.added', { count, name: first });

  const answered = (result: Result, about: readonly number[], name: (n: number) => string) => {
    setLate(null);
    if (result.ok) {
      const said = [sentence, ...heldNotes(result.notes, words, translator)].join(' ');
      return props.onAdded(said, cells ? null : (ids[0] ?? null));
    }
    const lines = new Map<number, string>();
    for (const { operation, code, params } of result.faults) {
      const n = operation === null ? undefined : about[operation];
      if (n !== undefined && !lines.has(n)) lines.set(n, translator.t(code, params));
    }
    setRefused(lines);
    if (!result.problem) return;
    // One sentence for what is said of many rows, such as that the plan is full.
    const said = new Map([...lines].reverse().map(([n, text]) => [text, n]));
    const errors = [...said].reverse().map(([text, n]) => ({
      code: 'app.gantt.paste.refusedAt',
      path: [],
      params: { name: name(n), text },
    }));
    throw new ApiProblem({ ...result.problem, ...(errors.length > 0 && { errors }) });
  };

  const submit = async () => {
    if (late) return late();
    setRefused(NOBODY);
    const operations: Operation[] = cells ? cells.operations : adding.operations;
    const about = cells ? cells.about : adding.about;
    const name = (n: number) => (cells ? cells.rows[n]?.task.name : found.tasks[n]?.name) ?? '';
    const result = await send(
      count > 1 ? `${name(0)}, …` : name(0),
      operations,
      (later) => setLate(() => () => answered(later, about, name)),
      (later) => props.onAdded([sentence, ...heldNotes(later.notes, words, translator)].join(' '), null),
    );
    return result === 'kept' ? 'stay' : answered(result, about, name);
  };

  const ask = (more: Asked) => {
    setRefused(NOBODY);
    setAsked((before) => ({ ...before, ...more }));
  };
  const read = cells ? cells.read : found.read;
  const rows = cells ? undefined : found.unread.find(({ why }) => why === 'rows');
  const unread = cells ? cells.problems : found.unread.filter((each) => each !== rows);
  const label = (key: Key) => columnLabel(t, key, settings.fields);
  const listed = new Intl.ListFormat(tag, { type: 'unit', style: 'short' });
  const list = (keys: readonly Key[]) => listed.format(keys.map(label));
  const along = cells || found.read ? [] : alongWith(words, adding.operations);

  return (
    <FormDialog
      title={t('app.gantt.paste.title')}
      maxWidth="md"
      onClose={props.onClose}
      onSubmit={submit}
      disabled={count === 0}
      submit={kept ? null : t(cells ? 'app.gantt.paste.write' : 'app.gantt.paste.add', { count })}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      {!given && (
        <TextAreaField
          name="text"
          label={t('app.gantt.paste.field')}
          hint={t('app.gantt.paste.hint', { columns: list(READ) })}
          rows={5}
          wrap="off"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          disabled={kept}
          onPaste={(event) => {
            const pasted = fromClipboard(event.clipboardData);
            // The field takes the text itself; what else there is belongs to it as long as it stays as it is.
            if (pasted.own) setTyped({ text: lines(pasted.text), own: pasted.own });
          }}
          onChange={({ target: { value } }) => {
            setRefused(NOBODY);
            setTyped((before) => ({ text: value, own: lines(value) === before.text ? before.own : null }));
          }}
        />
      )}
      {into && beginsAt !== undefined && (
        <FieldGroup name="what" legend={t('app.gantt.paste.what')}>
          <RadioGroup
            name="what"
            aria-label={t('app.gantt.paste.what')}
            value={adds ? 'tasks' : 'cells'}
            onChange={(_, value) => {
              setRefused(NOBODY);
              setAdds(value === 'tasks');
            }}
          >
            {(['cells', 'tasks'] as const).map((value) => (
              <FormControlLabel
                key={value}
                value={value}
                disabled={kept}
                control={<Radio />}
                label={
                  value === 'tasks'
                    ? t('app.gantt.paste.asTasks')
                    : t('app.gantt.paste.intoCells', { name: beginsAt, column: label(into.columns[0] as Key) })
                }
              />
            ))}
          </RadioGroup>
        </FieldGroup>
      )}
      {read && !nothing && <Asks words={words} text={text} read={read} header={!cells} disabled={kept} onAsk={ask} />}
      {!nothing && !cells && found.tasks.length === 0 && (
        <Notice kind="info" role="status">
          {t('app.gantt.paste.unreadable')}
        </Notice>
      )}
      {rows && (
        <Notice kind="warning">{t('app.gantt.paste.rows', { count: Number(rows.text), most: MOST_ROWS })}</Notice>
      )}
      {held.length > 0 && (
        <Notice kind="warning">
          <p>
            {t('app.gantt.paste.early', {
              count: held.length,
              name: held[0],
              direction,
              date: valueText(words, settings, direction === 'forward' ? 'start' : 'end', runs),
              bound,
              linked: cells ? 0 : moved.stands.size - held.length,
            })}
          </p>
          {plan.own_role === 'manager' && (
            <p>
              {t('app.gantt.paste.keepDates', {
                count: held.length,
                direction,
                bound,
                edit: t('app.gantt.plans.edit'),
              })}
            </p>
          )}
        </Notice>
      )}
      {(cells || found.tasks.length > 0) && (
        <Box component="section" sx={{ display: 'grid', gap: 1, minWidth: 0, '& > *': { minWidth: 0, m: 0 } }}>
          <p>
            {cells
              ? t('app.gantt.paste.cells', { count })
              : t('app.gantt.paste.found', { count, inside: found.tasks.filter(({ group }) => group).length })}
          </p>
          {cells ? (
            count > 0 && <FoundCells words={words} settings={settings} into={cells} refused={refused} />
          ) : (
            <FoundTasks
              words={words}
              settings={settings}
              tasks={found.tasks}
              columns={found.columns}
              stands={moved.stands}
              refused={refused}
            />
          )}
          {cells?.blank && <Hint>{t('app.gantt.paste.blank')}</Hint>}
          {!cells && found.read && found.tasks.length > 1 && !found.tasks.some(({ group }) => group) && (
            <Hint>{t('app.gantt.paste.oneLevel')}</Hint>
          )}
          {along.length > 0 && <Hint>{t('app.gantt.paste.along', { what: listed.format(along) })}</Hint>}
          {!cells && found.workedOut.length > 0 && (
            <Hint>{t('app.gantt.paste.workedOut', { columns: list(found.workedOut) })}</Hint>
          )}
          {!cells && found.read?.workingDays && found.columns.includes('duration') && (
            <Hint>{t('app.gantt.paste.workingDays')}</Hint>
          )}
        </Box>
      )}
      {!nothing && (
        <NotTaken
          words={words}
          settings={settings}
          unread={unread}
          hint={t(cells ? 'app.gantt.paste.unreadCells' : 'app.gantt.paste.unreadHint')}
        />
      )}
      {!cells && <LeftOut words={words} left={[...found.left, ...adding.left]} />}
      {!anchor && !cells && names.after !== undefined && (
        <Notice kind="info" role="status">
          {t('app.gantt.paste.whereGone', { name: names.after })}
        </Notice>
      )}
      {anchor && !cells && (
        <SelectField
          name="where"
          label={t('app.gantt.paste.where')}
          disabled={kept}
          value={where}
          onChange={setWanted}
          options={[
            { value: 'after', label: t('app.gantt.paste.after', { name: anchor.name }) },
            ...(anchor.group ? [{ value: 'in', label: t('app.gantt.paste.in', { name: anchor.name }) }] : []),
            { value: 'end', label: t('app.gantt.paste.end') },
          ]}
        />
      )}
    </FormDialog>
  );
}

/** What a hint names: what people have in their lists. */
const READ: readonly Key[] = ['name', 'start', 'end', 'duration', 'progress', 'status'];

/** What comes along from another plan that no column shows. */
function alongWith({ t }: Words, operations: readonly Operation[]): string[] {
  const counts = { links: 0, notes: 0, colors: 0, fixed: 0 };
  for (const each of operations) {
    if (each.op === 'link.add') counts.links += 1;
    else if (each.op === 'task.add' && each.color) counts.colors += 1;
    else if (each.op === 'task.change') {
      if (each.note) counts.notes += 1;
      if (each.fixed) counts.fixed += 1;
    }
  }
  return (['links', 'notes', 'colors', 'fixed'] as const).flatMap((what) =>
    counts[what] > 0 ? [t(`app.gantt.paste.along.${what}`, { count: counts[what] })] : [],
  );
}

/** A text as a field has it. */
const lines = (text: string): string => text.replace(/\r\n?/g, '\n');

/** Whether the table has something to show of a task in this column. */
function holds(task: NewTask, key: Key): boolean {
  if (key.startsWith('field:')) return Object.hasOwn(task.fields, key.slice('field:'.length));
  const value = task[key as keyof NewTask];
  return value !== null && value !== undefined && value !== false && value !== '';
}

/** What the text leaves open, each by the first of its cells that does: how a date or a number is meant. */
function Asks(props: {
  words: Words;
  text: string;
  read: Pick<Pasted, 'ambiguous' | 'dayFirst' | 'numbers'> & { header?: boolean };
  /** Whether the first line may be a header. */
  header: boolean;
  disabled: boolean;
  onAsk(asked: Asked): void;
}) {
  const { words, text, read, disabled, onAsk } = props;
  const { t, tag } = words;
  const date = useMemo(() => read.ambiguous && eitherDate(text), [text, read.ambiguous]);
  const number = useMemo(() => read.numbers.ambiguous && eitherNumber(text), [text, read.numbers.ambiguous]);
  const inFull = (day: string) =>
    new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(day));
  const plain = new Intl.NumberFormat(tag, { useGrouping: false, maximumFractionDigits: 3 });
  const choice = (yes: string, no: string) => [
    { value: 'yes', label: yes },
    { value: 'no', label: no },
  ];
  return (
    <>
      {(date || number) && (
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))' }}>
          {date && (
            <SelectField
              name="dates"
              label={t('app.gantt.paste.reads', { text: date.text })}
              disabled={disabled}
              value={read.dayFirst ? 'yes' : 'no'}
              onChange={(value) => onAsk({ dayFirst: value === 'yes' })}
              options={choice(inFull(date.yes), inFull(date.no))}
            />
          )}
          {number && (
            <SelectField
              name="numbers"
              label={t('app.gantt.paste.reads', { text: number.text })}
              disabled={disabled}
              value={read.numbers.comma ? 'yes' : 'no'}
              onChange={(value) => onAsk({ comma: value === 'yes' })}
              options={choice(plain.format(number.yes), plain.format(number.no))}
            />
          )}
        </Box>
      )}
      {props.header && (
        <CheckboxField
          name="header"
          label={t('app.gantt.paste.header')}
          checked={read.header ?? false}
          disabled={disabled}
          onChange={(header) => onAsk({ header })}
        />
      )}
    </>
  );
}
