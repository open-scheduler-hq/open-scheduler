/**
 * A task over its plan (`?task=<id>`, `?task=new`; M12 spec §3, §5.1): all that a task has, the plan's own fields among
 * it (§4.4), its links, and why it is where it is. A new one is asked its name only. Saving sends one change with what
 * was changed, against the task as the dialog began. Viewers read the same.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { CustomFields, type CustomFieldsHandle } from '../../admin/custom-fields';
import { formProblem } from '../../admin/refusal';
import { ApiProblem } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { useNarrow } from '../../shell/narrow';
import { Swatch } from '../../ui/coloured';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField, DayTimeField } from '../../ui/day-field';
import { CheckboxField, Field, SelectField, TextAreaField } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog, useDialogDone, useDialogLeave } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import { type Found, SearchField } from '../../ui/search-field';
import { deleteOperations, saidOfDeleting } from './chart-data';
import { newId, type Operation, type Task, type TaskLink } from './data';
import { type Late, TakeLate, useOpen } from './late';
import type { NotSaved, PlanState, PlanStore, Result, Saved } from './plan-store';
import { changesOf, fieldChanges, moveOf, ownFields, type Setting, valuesOf, type Way } from './task-form';
import {
  changedBesides,
  duration,
  heldBy,
  isParked,
  percent,
  settingsTotals,
  type T,
  taskDates,
  type Words,
} from './words';

/** "Now: …", what a task somebody else changed is like. */
export function taskNow(words: Words, task: Task): string {
  return words.t('app.gantt.task.now', {
    name: task.name,
    facts: [
      taskDates(words, task),
      task.milestone ? words.t('app.gantt.task.milestone') : duration(words, task.duration),
      words.t('app.gantt.task.done', { progress: percent(words, task.progress) }),
    ].join(', '),
  });
}

/** Where the reader starts: at a field, or at a link's row. And where a new task goes, when that isn't the end. */
export interface DialogStart {
  field?: 'start';
  link?: string;
  place?: { parent_id: string | null; after?: Task; in?: Task };
}

type Kind = 'group' | 'milestone' | 'task';

/** What a task is: a group, a milestone or neither, for texts that call it so in the plan's words. */
export const kindOf = ({ group, milestone }: Task): Kind => (group ? 'group' : milestone ? 'milestone' : 'task');

/** A refusal as the form takes it: a fault of `operations.1.end` stands at the field `fieldAt(1, 'end')`. */
export function forForm({ problem }: NotSaved, fieldAt: (n: number, field: string) => string): ApiProblem | null {
  if (!problem) return null;
  const errors = problem.errors?.map((error) => {
    const at = error.path.indexOf('operations');
    if (at < 0) return error;
    const [n, field, ...rest] = error.path.slice(at + 1);
    return { ...error, path: field === undefined ? [] : [fieldAt(Number(n), String(field)), ...rest] };
  });
  return new ApiProblem({ ...problem, ...(errors && { errors }) });
}

interface DialogProps {
  store: PlanStore;
  state: PlanState;
  words: Words;
  edits: boolean;
  /** Why the rows stand still for now: no task goes up, down, in or out then. */
  fixed?: string | null;
  onSaved(id: string): void;
  /** The task was deleted from its dialog: what the page says of it. */
  onDeleted(sentence: string): void;
  /** Asks for the copy of a task, or of a group with all that is in it (copy-task.tsx). */
  onCopy(id: string): void;
  onClose(): void;
  /** A change that was refused after its dialog had let go of it. */
  onLate(name: string, result: NotSaved): void;
}

/**
 * The answer to what `sending` waits for, or `'kept'` once there is no connection, or no answer for `patience`
 * milliseconds; `late` then gets the answer when it comes.
 */
export async function orKept(
  store: PlanStore,
  sending: Promise<Result>,
  late: (result: Result) => void,
  patience?: number,
): Promise<Result | 'kept'> {
  let stop = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const offline = new Promise<'kept'>((resolve) => {
    const look = () => {
      if (store.state.offline) resolve('kept');
    };
    stop = store.subscribe(look);
    look();
    if (patience !== undefined) timer = setTimeout(() => resolve('kept'), patience);
  });
  const first = await Promise.race([sending, offline]);
  stop();
  clearTimeout(timer);
  if (first === 'kept') sending.then(late);
  return first;
}

/** The change's answer, or `'kept'` (`orKept`). */
export const sendOrKeep = (
  store: PlanStore,
  operations: Operation[],
  late: (result: Result) => void,
  patience?: number,
): Promise<Result | 'kept'> => orKept(store, store.send(operations), late, patience);

/**
 * Sends a change. Without a connection it's kept and sent later, and the dialog needn't wait for that: `kept` is then
 * true, and the dialog can be closed. Its fields are only to read then, as what is typed meanwhile is in no request.
 * Still open, it gives the late answer to `take`; without one it closes, and the page says a refusal. Closed by then,
 * `arrived` has what the page says of a change that was saved after all.
 */
export function useSend(props: Pick<DialogProps, 'store' | 'onClose' | 'onLate'>) {
  const [kept, setKept] = useState(false);
  const open = useOpen();
  const send = (
    name: string,
    operations: Operation[],
    take?: (late: Result) => void,
    arrived?: (late: Saved) => void,
  ): Promise<Result | 'kept'> =>
    sendOrKeep(props.store, operations, (late) => {
      if (open.current && take) {
        setKept(false);
        take(late);
        return;
      }
      if (!late.ok) props.onLate(name, late);
      else arrived?.(late);
      if (open.current) props.onClose();
    }).then((result) => {
      if (result === 'kept') setKept(true);
      return result;
    });
  return { kept, send };
}

/** What is said in a dialog once what it sent is kept for later. */
export function Kept() {
  const { t } = useI18n();
  return (
    <Notice kind="warning" role="status">
      {`${t('app.gantt.dialog.later')} ${t('app.gantt.dialog.laterRead')}`}
    </Notice>
  );
}

/** Why a dialog that was there to change something is only to read now: the plan was archived, or the reader's role is another. */
export function ReadOnlyNow(props: { words: Words; state: PlanState; typed: boolean }) {
  const why = props.state.plan?.archived ? 'archived' : 'role';
  return (
    <Notice kind="warning" role="status">
      {props.words.t('app.gantt.dialog.readOnlyNow', { why, typed: props.typed ? 'yes' : 'no' })}
    </Notice>
  );
}

/**
 * Where a new task goes, as the plan is now: still beside or in the one it was asked for, wherever that is by now, or at
 * the end of what it was in once that is deleted.
 */
function placeNow(place: NonNullable<DialogStart['place']>, { byId }: PlanState) {
  const [after, into] = [place.after && byId.get(place.after.id), place.in && byId.get(place.in.id)];
  if (after) return { at: { parent_id: after.parent_id, after_id: after.id }, after };
  if (into) return { at: { parent_id: into.id }, into };
  const group = place.after && place.parent_id !== null ? byId.get(place.parent_id) : undefined;
  return { at: group ? { parent_id: group.id } : {}, gone: (place.after ?? place.in)?.name ?? '', group };
}

/** That place, said. `reordered`: the page has the rows in another order than the plan. */
function Place(props: { t: T; now: ReturnType<typeof placeNow>; reordered: boolean }) {
  const { t } = props;
  const { after, into, gone, group } = props.now;
  if (gone !== undefined) {
    return (
      <Notice kind="warning" role="status">
        {t('app.gantt.menu.placeGone', { name: gone, where: group ? 'group' : 'plan', group: group?.name ?? '' })}
      </Notice>
    );
  }
  return (
    <Box component="p" sx={{ ...WRAPS, m: 0 }}>
      {after
        ? t('app.gantt.menu.goesBelow', {
            name: after.name,
            group: after.group ? 'yes' : 'no',
            order: props.reordered ? 'plan' : 'page',
          })
        : t('app.gantt.menu.goesInto', { name: into?.name ?? '', becomes: into?.group ? 'no' : 'yes' })}
    </Box>
  );
}

const placeGone = (result: Result | 'kept') =>
  result !== 'kept' && !result.ok && result.faults.some(({ code }) => code === 'products.gantt_place_gone');

function NewTask(props: DialogProps & { place: DialogStart['place'] }) {
  const { store, state, edits } = props;
  const { t } = props.words;
  // Kept: the page lets go of it while the dialog closes.
  const [place] = useState(props.place);
  const now = place && placeNow(place, state);
  const [added] = useState(newId);
  const { kept, send } = useSend(props);
  const [late, setLate] = useState<Late | null>(null);
  const answered = (result: Result) => {
    setLate(null);
    if (result.ok) return props.onSaved(added);
    // The plan is read by now, and the line over the field says where it goes instead.
    if (placeGone(result)) return false;
    const refused = forForm(result, (_, field) => field);
    if (refused) throw refused;
  };
  return (
    <FormDialog
      title={t('app.gantt.task.add')}
      onClose={props.onClose}
      submit={kept || !edits ? null : t('app.gantt.task.addIt')}
      onSubmit={async (form) => {
        if (late) return late();
        const name = String(form.get('name') ?? '').trim();
        if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
        const unscheduled = form.get('undated') !== null;
        const add = () => {
          const at = place && placeNow(place, store.state);
          const task: Operation = { op: 'task.add', id: added, name, milestone: false, unscheduled, ...at?.at };
          return send(name, [task], (later) => setLate(() => () => answered(later)));
        };
        let result = await add();
        // Somebody moved the task above it: it goes along.
        if (place && placeGone(result) && placeNow(place, store.state).after) result = await add();
        return result === 'kept' ? 'stay' : answered(result);
      }}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      {!edits && <ReadOnlyNow words={props.words} state={state} typed />}
      {edits && now && <Place t={t} now={now} reordered={Boolean(props.fixed)} />}
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        disabled={kept || !edits}
      />
      <CheckboxField name="undated" label={t('app.gantt.dialog.undated')} disabled={kept || !edits} />
    </FormDialog>
  );
}

/** Two fields beside each other, under each other on a phone. */
export const PAIR = {
  display: 'grid',
  gridTemplateColumns: { sm: '1fr 1fr' },
  columnGap: 2,
  rowGap: 2,
  alignItems: 'start',
} as const;

/** What has names in it: a long one wraps, and makes the form no wider than its dialog. */
export const WRAPS = { minWidth: 0, overflowWrap: 'break-word' } as const;

/** A link's type is a sentence with two names: all of it shows, where a list's choice is otherwise cut at its line. */
const LINKS = { ...WRAPS, mb: 2, '&& .MuiSelect-select': { whiteSpace: 'normal' } } as const;

const TYPES = ['fs', 'ss', 'ff', 'sf'] as const;
const NEW_LINK = { type: 'fs', lag: 0 } as const;

/** Tasks as a search field offers them, each with the group it is in. */
export function asFound(offered: readonly Task[], tasks: readonly Task[]): Found[] {
  const names = new Map(tasks.map((each) => [each.id, each.name]));
  return offered.map(({ id, name, parent_id }) => ({
    value: id,
    label: name,
    ...(parent_id !== null && { detail: names.get(parent_id) ?? '' }),
  }));
}

interface Added {
  id: string;
  side: 'before' | 'after';
  other: string;
}

/** The tasks that `task` can be linked with: not itself, not what it is in or what is in it, not one it has already. */
function candidates(tasks: readonly Task[], task: Task, linked: ReadonlySet<string>) {
  const byId = new Map(tasks.map((each) => [each.id, each]));
  const within = (inner: Task, outer: string): boolean => {
    for (let at = inner.parent_id; at !== null; at = byId.get(at)?.parent_id ?? null) if (at === outer) return true;
    return false;
  };
  return tasks.filter(
    (each) => each.id !== task.id && !linked.has(each.id) && !within(each, task.id) && !within(task, each.id),
  );
}

function Links(props: {
  words: Words;
  task: Task;
  tasks: readonly Task[];
  links: readonly TaskLink[];
  edits: boolean;
  /** Only to read for now. */
  off: boolean;
  removed: ReadonlySet<string>;
  added: readonly Added[];
  onRemoved(id: string): void;
  onAdded(added: Added[]): void;
}) {
  const { words, task, tasks, edits, added } = props;
  const { t } = words;
  const { edited } = useFormState();
  const name = (id: string) => tasks.find((each) => each.id === id)?.name ?? '';
  const there = props.links.filter(
    (link) => !props.removed.has(link.id) && (link.source_id === task.id || link.target_id === task.id),
  );
  const linked = new Set([...there.flatMap((each) => [each.source_id, each.target_id]), ...added.map((a) => a.other)]);
  const offered = candidates(tasks, task, linked);

  const sentence = (link: TaskLink) =>
    [
      t(`app.gantt.dialog.link.${link.type}`, { from: name(link.source_id), to: name(link.target_id) }),
      link.lag !== 0 &&
        t(link.lag > 0 ? 'app.gantt.dialog.lagLater' : 'app.gantt.dialog.lagEarlier', {
          lag: duration(words, Math.abs(link.lag)),
        }),
      link.broken && t('app.gantt.dialog.broken'),
    ]
      .filter(Boolean)
      .join(' ');

  /** A link's type and lag, and the button that takes it away. */
  const fields = (
    id: string,
    other: string,
    from: string,
    to: string,
    now: Pick<TaskLink, 'type' | 'lag'>,
    remove: () => void,
  ) => (
    <>
      <SelectField
        name={`link.${id}.type`}
        label={t('app.gantt.dialog.typeOf', { name: other })}
        defaultValue={now.type}
        disabled={props.off}
        // The sentences themselves: which task waits for which is said with their names.
        options={TYPES.map((value) => ({
          value,
          label: t(`app.gantt.dialog.link.${value}`, { from: name(from), to: name(to) }),
        }))}
      />
      <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 1, mt: 1.5 }}>
        <Field
          name={`link.${id}.lag`}
          label={t(`app.gantt.dialog.lag.${words.unit}`, { name: other })}
          type="number"
          step="any"
          defaultValue={String(words.unit === 'day' ? now.lag : now.lag / 60)}
          disabled={props.off}
        />
        <Button
          variant="text"
          size="small"
          aria-label={t('app.gantt.dialog.removeNamed', { name: other })}
          disabled={props.off}
          onClick={() => {
            remove();
            edited();
          }}
        >
          {t('app.gantt.dialog.remove')}
        </Button>
      </Box>
    </>
  );

  return (
    <>
      {(['before', 'after'] as const).map((side) => {
        const [mine, theirs] =
          side === 'before' ? (['target_id', 'source_id'] as const) : (['source_id', 'target_id'] as const);
        const rows = there.filter((link) => link[mine] === task.id);
        const pending = added.filter((each) => each.side === side);
        return (
          <Box key={side} component="section" sx={LINKS}>
            <Box component="h3" sx={{ fontSize: '1rem', m: 0, mb: 0.5 }}>
              {t(`app.gantt.dialog.${side}`)}
            </Box>
            {rows.length + pending.length === 0 && !edits && <p>{t('app.gantt.dialog.noLinks')}</p>}
            {rows.map((link) =>
              edits ? (
                <Box key={link.id} data-link={link.id} sx={{ mt: 1 }}>
                  {link.broken && <p>{t('app.gantt.dialog.broken')}</p>}
                  {fields(link.id, name(link[theirs]), link.source_id, link.target_id, link, () =>
                    props.onRemoved(link.id),
                  )}
                </Box>
              ) : (
                <Box key={link.id} data-link={link.id}>
                  {sentence(link)}
                </Box>
              ),
            )}
            {pending.map((each) => {
              const [from, to] = side === 'before' ? [each.other, task.id] : [task.id, each.other];
              return (
                <Box key={each.id} sx={{ mt: 1 }}>
                  {fields(each.id, name(each.other), from, to, NEW_LINK, () =>
                    props.onAdded(added.filter((one) => one.id !== each.id)),
                  )}
                </Box>
              );
            })}
            {edits && offered.length > 0 && (
              <Box sx={{ mt: 1.5 }}>
                <SearchField
                  // Not sent: choosing a task adds its row above.
                  name={`choose.${side}`}
                  label={t(`app.gantt.dialog.add.${side}`)}
                  value=""
                  empties
                  placeholder={t('app.gantt.dialog.choose')}
                  disabled={props.off}
                  options={asFound(offered, tasks)}
                  onChange={(other) => {
                    if (other === '') return;
                    props.onAdded([...added, { id: newId(), side, other }]);
                    edited();
                  }}
                />
              </Box>
            )}
          </Box>
        );
      })}
    </>
  );
}

/** A field for a day, or in a time plan for a day and a time. */
export function DateField(props: Parameters<typeof DayField>[0] & { unit: Words['unit'] }) {
  const { unit, ...field } = props;
  return unit === 'day' ? <DayField {...field} /> : <DayTimeField {...field} />;
}

/** The task's own date, with a button that takes it away. */
function Bound(props: { t: T; setting: Setting; initial: string; label: string; disabled: boolean }) {
  const { t } = props;
  const { edited } = useFormState();
  const [value, setValue] = useState(props.initial);
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
      <DateField
        unit={props.setting.unit}
        name="bound"
        label={props.label}
        value={value}
        onChange={setValue}
        disabled={props.disabled}
      />
      {value !== '' && !props.disabled && (
        <Button
          variant="text"
          size="small"
          aria-label={t('app.gantt.dialog.clearNamed', { field: props.label })}
          onClick={() => {
            setValue('');
            edited();
          }}
        >
          {t('app.gantt.dialog.clear')}
        </Button>
      )}
    </Box>
  );
}

function ExistingTask(props: DialogProps & { task: Task; at?: DialogStart | undefined }) {
  const { state, words, edits, task } = props;
  const { t } = words;
  const plan = state.plan;
  const own = useRef<CustomFieldsHandle>(null);
  /** As the dialog began: what the fields start with, and the version this person saw. */
  const [begun] = useState(task);
  const [version, setVersion] = useState(task.version);
  const [changed, setChanged] = useState<Task | null>(null);
  const { translator } = useI18n();
  const [said, setSaid] = useState<{ text: string; refused: boolean } | null>(null);
  const [milestone, setMilestone] = useState(task.milestone);
  /** The status this person chose. */
  const [status, setStatus] = useState<string | null>(null);
  const [begunFields] = useState(() => ownFields(plan?.settings.fields ?? [], task));
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState<Added[]>([]);
  /** Each of its links as the dialog first showed it. */
  const [begunLinks] = useState(() => new Map<string, TaskLink>());
  for (const link of state.links) {
    if ([link.source_id, link.target_id].includes(task.id) && !begunLinks.has(link.id)) begunLinks.set(link.id, link);
  }
  const { kept, send } = useSend(props);
  const [late, setLate] = useState<Late | null>(null);
  /** What waits is a move or a deletion: what the fields hold isn't sent yet. */
  const [beside, setBeside] = useState(false);
  /** Whether the form can still send something, for an answer that comes late. */
  const canSend = useRef(edits);
  const [began] = useState(edits);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const { field, link } = props.at ?? {};
    const selector = field
      ? `[data-field="${field}"] [role="spinbutton"], [data-field="${field}"] input:not([type="hidden"])`
      : link && `[data-link="${link}"] button`;
    if (!selector) return;
    // After the dialog has put the focus on its first field.
    const timer = setTimeout(() => {
      top.current?.closest('[role="dialog"]')?.querySelector<HTMLElement>(selector)?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [props.at]);
  const hidden = useContext(HiddenInside);

  if (!plan) return null;
  const setting: Setting = { unit: words.unit, zone: words.zone, direction: plan.direction };
  const was = valuesOf(setting, begun);
  const day = words.unit === 'day';
  const gone = !state.byId.has(task.id);
  const parked = isParked(task, state.byId);
  const { settings } = plan;
  const totals = settingsTotals(words, settings, begun.group ? task.totals : {});
  const why = begun.group
    ? t(totals.length > 0 ? 'app.gantt.dialog.groupTotals' : 'app.gantt.dialog.group')
    : parked
      ? t('app.gantt.dialog.parkedNow')
      : task.start === null
        ? t('app.gantt.dialog.noDateYet')
        : heldBy(words, plan, task, state.byId, state.links);
  const fields = ownFields(settings.fields, begun);
  const lostFields = begunFields.filter(({ key }) => !settings.fields.some((each) => each.key === key));
  // Where the plan has no such status any more, the one the task has now.
  const offered = (key: string | null) => settings.statuses.some((each) => each.key === key);
  const shownStatus = [status, begun.status, task.status].find(offered) ?? '';
  const boundLabel = t(plan.direction === 'forward' ? 'app.gantt.dialog.notBefore' : 'app.gantt.dialog.notAfter');
  const off = !edits || kept;
  const sends = edits && !gone;
  canSend.current = sends;
  const besides = changed && changedBesides(words, plan, begun, changed);

  const submit = async (form: FormData) => {
    if (late) return late();
    if (form.get('name') !== null && !String(form.get('name')).trim()) {
      throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
    }
    // Shown in the place of one that is gone, a status is nobody's choice.
    if (!offered(status)) form.set('status', was.status);
    const boxes = begun.group ? ['parked'] : ['fixed', 'milestone', 'parked'];
    const operations = changesOf(
      setting,
      begun,
      version,
      form,
      boxes,
      fieldChanges(fields, begun.fields, own.current?.read() ?? begun.fields),
    );
    // "Not before" goes as a placing of its own, the last one: what refuses it belongs at its field.
    const boundAt = (form.get('bound') ?? was.bound) === was.bound ? -1 : operations.length - 1;
    for (const id of removed) {
      if (state.links.some((link) => link.id === id)) operations.push({ op: 'link.delete', id });
    }
    const typed = (id: string) => ({
      type: form.get(`link.${id}.type`) as TaskLink['type'] | null,
      lag: Math.round(Number(form.get(`link.${id}.lag`) || 0) * (day ? 1 : 60)),
    });
    // Against the link as the dialog first showed it: what somebody else made of it meanwhile isn't undone.
    for (const link of begunLinks.values()) {
      const { type, lag } = typed(link.id);
      if (type === null || removed.has(link.id) || !state.links.some((each) => each.id === link.id)) continue;
      const changed = { ...(type !== link.type && { type }), ...(lag !== link.lag && { lag }) };
      if (Object.keys(changed).length > 0) operations.push({ op: 'link.change', id: link.id, ...changed });
    }
    for (const each of added) {
      const { type, lag } = typed(each.id);
      operations.push({
        op: 'link.add',
        id: each.id,
        source_id: each.side === 'before' ? each.other : task.id,
        target_id: each.side === 'before' ? task.id : each.other,
        type: type ?? 'fs',
        lag,
      });
    }
    if (operations.length === 0) return undefined;

    setBeside(false);
    const result = await send(begun.name, operations, (later) => {
      // Somebody deleted the task or took the right to edit meanwhile: the form sends nothing any more.
      if (canSend.current) setLate(() => () => answered(later, operations, boundAt));
      else if (!later.ok) props.onLate(begun.name, later);
    });
    return result === 'kept' ? 'stay' : answered(result, operations, boundAt);
  };

  const answered = (result: Result, operations: readonly Operation[], boundAt: number) => {
    setLate(null);
    if (result.ok) {
      props.onSaved(task.id);
      return;
    }
    // Saved again, it goes over what they did: the person has been told what that is.
    const theirs = result.conflict?.tasks.find((each) => each.id === task.id);
    if (theirs) {
      setVersion(theirs.version);
      setChanged(theirs);
    }
    const refused = forForm(result, (n, field) => {
      const operation = operations[n];
      if (operation?.op === 'link.add' || operation?.op === 'link.change')
        return `link.${operation.id}.${field === 'lag' ? 'lag' : 'type'}`;
      return n === boundAt ? 'bound' : field;
    });
    if (refused) throw refused;
  };

  /** Moving is done at once, apart from what the fields hold. */
  const move = async (way: Way) => {
    const operation = moveOf(state.tasks, task, way);
    if (!operation) return;
    setSaid(null);
    setBeside(true);
    const moved = (result: Result) => {
      if (result.ok) setSaid({ text: t('app.gantt.dialog.moved'), refused: false });
      else if (result.problem) {
        const fault = result.faults[0];
        const text = fault ? translator.t(fault.code, fault.params) : translator.formatProblem(result.problem);
        setSaid({ text, refused: true });
      }
    };
    const result = await send(begun.name, [operation], moved);
    if (result !== 'kept') moved(result);
  };

  const deleting = deleteOperations([task.id], state.byId);
  // Against the task as this person saw it, as a save is.
  const deletion = deleting.operations.map((each) => ('version' in each ? { ...each, version } : each));
  const remove = async (done: () => void) => {
    setBeside(true);
    const deleted = (result: Result) => {
      if (result.ok) {
        props.onDeleted(saidOfDeleting(words, { ...deleting, first: begun }, hidden));
        done();
      } else props.onLate(begun.name, result);
    };
    const result = await send(begun.name, deletion, deleted);
    if (result !== 'kept') deleted(result);
  };

  return (
    <FormDialog
      title={edits ? t('app.editNamed', { name: begun.name }) : begun.name}
      onClose={props.onClose}
      onSubmit={submit}
      // What is typed beside a move that waits is still there to save, or to be asked about.
      submit={sends && (!kept || beside) ? t('app.save') : null}
      disabled={kept}
      {...(edits &&
        !gone &&
        !kept && {
          more: (
            // A phone has only the verbs; the plan's own words can be too long for one line.
            <Box sx={{ display: 'flex', flexWrap: { xs: 'nowrap', sm: 'wrap' }, gap: 1 }}>
              <Copy t={t} task={begun} onCopy={props.onCopy} />
              <Delete t={t} kind={kindOf(begun)} inside={deleting.inside} name={begun.name} onDelete={remove} />
            </Box>
          ),
        })}
      {...(changed && {
        notes: {
          'products.gantt_task_changed': [
            taskNow(words, changed),
            besides && t('app.gantt.task.nowBesides', { changes: besides }),
          ]
            .filter(Boolean)
            .join(' '),
        },
      })}
    >
      <Box ref={top} sx={WRAPS}>
        {gone && (
          <Notice kind="warning" role="status">
            {t('app.gantt.dialog.deleted')}
          </Notice>
        )}
        {began && !edits && !gone && <ReadOnlyNow words={words} state={state} typed />}
        {kept && <Kept />}
        <TakeLate late={late} />
        {why && <p>{why}</p>}
      </Box>
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={was.name}
        disabled={off}
      />
      {begun.group ? (
        <Box component="p" sx={WRAPS}>
          {[
            taskDates(words, task),
            duration(words, task.duration),
            t('app.gantt.task.done', { progress: percent(words, task.progress) }),
            ...totals,
          ].join(' · ')}
        </Box>
      ) : (
        <>
          <Box sx={PAIR}>
            <DateField
              unit={words.unit}
              name="start"
              label={t('app.gantt.plan.form.start')}
              defaultValue={was.start}
              disabled={off}
            />
            {!milestone && (
              <DateField
                unit={words.unit}
                name="end"
                label={t(day ? 'app.gantt.plan.form.lastDay' : 'app.gantt.plan.form.end')}
                defaultValue={was.end}
                disabled={off}
              />
            )}
            {!milestone && (
              <Field
                name="duration"
                label={t(`app.gantt.dialog.duration.${words.unit}`)}
                type="number"
                min={0}
                step="any"
                defaultValue={was.duration}
                disabled={off}
              />
            )}
            <Bound t={t} setting={setting} initial={was.bound} label={boundLabel} disabled={off} />
          </Box>
          <CheckboxField
            name="fixed"
            label={t('app.gantt.dialog.fixed')}
            hint={t('app.gantt.dialog.fixed.hint')}
            defaultChecked={was.fixed}
            disabled={off}
          />
        </>
      )}
      <Box sx={PAIR}>
        <DateField
          unit={words.unit}
          name="deadline"
          label={t('app.gantt.dialog.deadline')}
          defaultValue={was.deadline}
          disabled={off}
        />
        {!begun.group && (
          <>
            <Field
              name="progress"
              label={t('app.gantt.dialog.progress')}
              type="number"
              min={0}
              max={100}
              defaultValue={was.progress}
              disabled={off}
            />
            <SelectField
              name="status"
              label={t('app.gantt.dialog.status')}
              value={shownStatus}
              onChange={setStatus}
              options={settings.statuses.map((each) => ({
                value: each.key,
                label: each.name,
                icon: <Swatch color={each.color} />,
              }))}
              disabled={off}
            />
          </>
        )}
      </Box>
      {!begun.group && (
        <Box sx={PAIR}>
          <CheckboxField
            name="milestone"
            label={t('app.gantt.task.milestone')}
            checked={milestone}
            onChange={setMilestone}
            disabled={off}
          />
          {milestone && day && (
            <SelectField
              name="milestone_at"
              label={t('app.gantt.dialog.milestoneAt')}
              defaultValue={was.milestone_at}
              options={[
                { value: 'end', label: t('app.gantt.dialog.atEnd') },
                { value: 'start', label: t('app.gantt.dialog.atStart') },
              ]}
              disabled={off}
            />
          )}
        </Box>
      )}
      <CheckboxField
        name="parked"
        label={t('app.gantt.task.parked')}
        hint={t('app.gantt.dialog.parked.hint')}
        defaultChecked={was.parked}
        disabled={off}
      />
      <TextAreaField
        name="note"
        label={t('app.gantt.dialog.note')}
        maxLength={10_000}
        defaultValue={was.note}
        disabled={off}
      />
      {lostFields.map((field) => (
        <Notice key={field.key} kind="warning" role="status">
          {t('app.gantt.dialog.fieldGone', { field: field.label })}
        </Notice>
      ))}
      {fields.length > 0 && (
        <CustomFields name="fields" defs={fields} values={begun.fields} handle={own} readOnly={off} />
      )}
      <Links
        words={words}
        task={task}
        tasks={state.tasks}
        links={state.links}
        edits={edits && !gone}
        off={off}
        removed={removed}
        added={added}
        onRemoved={(id) => setRemoved(new Set([...removed, id]))}
        onAdded={setAdded}
      />
      {edits && !gone && (
        <Box component="section">
          <Box component="h3" sx={{ fontSize: '1rem', m: 0, mb: 0.5 }}>
            {t('app.gantt.dialog.place')}
          </Box>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {WAYS.map((way) => (
              <Button
                key={way}
                size="small"
                disabled={off || Boolean(props.fixed) || !moveOf(state.tasks, task, way)}
                onClick={() => move(way)}
              >
                {t(`app.gantt.dialog.move.${way}`)}
              </Button>
            ))}
          </Box>
          {props.fixed && (
            <Box component="p" sx={{ m: 0, mt: 0.5, color: 'text.secondary', fontSize: '0.875rem' }}>
              {props.fixed}
            </Box>
          )}
          {said && (
            <Notice kind={said.refused ? 'error' : 'info'} role="status">
              {said.text}
            </Notice>
          )}
        </Box>
      )}
    </FormDialog>
  );
}

const WAYS = ['up', 'down', 'in', 'out'] as const;

/** How much in the open group a filter hides: it's said before the group is deleted and after. */
export const HiddenInside = createContext(0);

/**
 * A button's text in the dialog's foot, which says what it does it to. A phone has no room for two of these beside each
 * other, with whatever the plan calls its groups: there it is the verb, and the whole is the button's name.
 */
function useVerb(whole: string, verb: string): { label: string; ariaLabel?: string } {
  return useNarrow() ? { label: verb, ariaLabel: whole } : { label: whole };
}

/** The name of the copy is asked for in a dialog in the place of this one. */
function Copy(props: { t: T; task: Task; onCopy(id: string): void }) {
  const { t, task } = props;
  const leave = useDialogLeave();
  const { label, ariaLabel } = useVerb(t('app.gantt.copy.task', { kind: kindOf(task) }), t('app.gantt.copy.submit'));
  return (
    <Button aria-haspopup="dialog" aria-label={ariaLabel} onClick={() => leave(() => props.onCopy(task.id))}>
      {label}
    </Button>
  );
}

/** A task is deleted at once, as on the chart, and the page offers to take that back; a group is asked about first. */
function Delete(props: { t: T; kind: Kind; inside: number; name: string; onDelete(done: () => void): void }) {
  const { t } = props;
  const hidden = useContext(HiddenInside);
  const done = useDialogDone();
  const text = useVerb(t('app.gantt.dialog.delete', { kind: props.kind }), t('app.gantt.plan.delete'));
  if (props.kind !== 'group') {
    return (
      <Button aria-label={text.ariaLabel} onClick={() => props.onDelete(done)}>
        {text.label}
      </Button>
    );
  }
  return (
    <ConfirmButton
      {...text}
      question={[
        t('app.gantt.chart.deleteGroup', { count: props.inside, name: props.name }),
        hidden > 0 && t('app.gantt.view.hidden', { count: hidden }),
      ]
        .filter(Boolean)
        .join(' ')}
      confirm={t('app.gantt.plan.delete')}
      onConfirm={() => props.onDelete(done)}
    />
  );
}

export function TaskDialog(props: DialogProps & { task?: Task | undefined; at?: DialogStart | undefined }) {
  const { task, at, ...rest } = props;
  return task ? <ExistingTask {...rest} task={task} at={at} /> : <NewTask {...rest} place={at?.place} />;
}
