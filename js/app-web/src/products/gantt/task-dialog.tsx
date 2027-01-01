/**
 * A task over its plan (`?task=<id>`, `?task=new`; M12 spec §3, §5.1): all that a task has, its links, and why it is
 * where it is. A new one is asked its name only. Saving sends one change with what was changed, against the task as
 * the dialog began. Viewers read the same.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { ApiProblem } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField, DayTimeField } from '../../ui/day-field';
import { CheckboxField, Field, SelectField, TextAreaField } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog, useDialogDone } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import { type Found, SearchField } from '../../ui/search-field';
import { deleteOperations } from './chart-data';
import { newId, type Operation, type Task, type TaskLink } from './data';
import type { NotSaved, PlanState, PlanStore, Result } from './plan-store';
import { changesOf, moveOf, type Setting, valuesOf, type Way } from './task-form';
import { changedBesides, duration, heldBy, isParked, percent, taskDates, type Words } from './words';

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

/** Where the reader starts: at a field, or at a link's row. */
export interface DialogStart {
  field?: 'start';
  link?: string;
}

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
  onSaved(id: string): void;
  /** The task was deleted from its dialog: what the page says of it. */
  onDeleted(sentence: string): void;
  onClose(): void;
  /** A change that was refused after its dialog had let go of it. */
  onLate(name: string, result: NotSaved): void;
}

/**
 * The change's answer, or `'kept'` once there is no connection, or no answer for `patience` milliseconds; `late` then
 * gets the answer when it comes.
 */
export async function sendOrKeep(
  store: PlanStore,
  operations: Operation[],
  late: (result: Result) => void,
  patience?: number,
): Promise<Result | 'kept'> {
  const sending = store.send(operations);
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

/**
 * Sends a change. Without a connection it's kept and sent later, and the dialog needn't wait for that: `kept` is then
 * true, and the dialog can be closed.
 */
function useSend(props: DialogProps) {
  const [kept, setKept] = useState(false);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const send = (name: string, operations: Operation[]): Promise<Result | 'kept'> =>
    sendOrKeep(props.store, operations, (late) => {
      if (!late.ok) props.onLate(name, late);
      if (open.current) props.onClose();
    }).then((result) => {
      if (result === 'kept') setKept(true);
      return result;
    });
  return { kept, send };
}

function Kept() {
  const { t } = useI18n();
  return (
    <Notice kind="warning" role="status">
      {t('app.gantt.dialog.later')}
    </Notice>
  );
}

function NewTask(props: DialogProps) {
  const { t } = useI18n();
  const [added] = useState(newId);
  const { kept, send } = useSend(props);
  return (
    <FormDialog
      title={t('app.gantt.task.add')}
      onClose={props.onClose}
      submit={kept ? null : t('app.gantt.task.addIt')}
      onSubmit={async (form) => {
        const name = String(form.get('name') ?? '').trim();
        if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
        const unscheduled = form.get('undated') !== null;
        const result = await send(name, [{ op: 'task.add', id: added, name, milestone: false, unscheduled }]);
        if (result === 'kept') return 'stay';
        if (result.ok) props.onSaved(added);
        else {
          const refused = forForm(result, (_, field) => field);
          if (refused) throw refused;
        }
        return undefined;
      }}
    >
      {kept && <Kept />}
      <Field name="name" label={t('app.gantt.plans.name')} required autoComplete="off" maxLength={200} />
      <CheckboxField name="undated" label={t('app.gantt.dialog.undated')} />
    </FormDialog>
  );
}

const PAIR = {
  display: 'grid',
  gridTemplateColumns: { sm: '1fr 1fr' },
  columnGap: 2,
  rowGap: 2,
  alignItems: 'start',
} as const;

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
        />
        <Button
          variant="text"
          size="small"
          aria-label={t('app.gantt.dialog.removeNamed', { name: other })}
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
          <Box key={side} component="section" sx={{ mb: 2 }}>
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
function DateField(props: Parameters<typeof DayField>[0] & { unit: Words['unit'] }) {
  const { unit, ...field } = props;
  return unit === 'day' ? <DayField {...field} /> : <DayTimeField {...field} />;
}

/** The task's own date, with a button that takes it away. */
function Bound(props: { setting: Setting; initial: string; label: string; disabled: boolean }) {
  const { t } = useI18n();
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
  const { t } = useI18n();
  const { state, words, edits, task } = props;
  const plan = state.plan;
  /** As the dialog began: what the fields start with, and the version this person saw. */
  const [begun] = useState(task);
  const [version, setVersion] = useState(task.version);
  const [changed, setChanged] = useState<Task | null>(null);
  const { translator } = useI18n();
  const [said, setSaid] = useState<{ text: string; refused: boolean } | null>(null);
  const [milestone, setMilestone] = useState(task.milestone);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState<Added[]>([]);
  /** Each of its links as the dialog first showed it. */
  const [begunLinks] = useState(() => new Map<string, TaskLink>());
  for (const link of state.links) {
    if ([link.source_id, link.target_id].includes(task.id) && !begunLinks.has(link.id)) begunLinks.set(link.id, link);
  }
  const { kept, send } = useSend(props);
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

  if (!plan) return null;
  const setting: Setting = { unit: words.unit, zone: words.zone, direction: plan.direction };
  const was = valuesOf(setting, begun);
  const day = words.unit === 'day';
  const gone = !state.byId.has(task.id);
  const parked = isParked(task, state.byId);
  const why = begun.group
    ? t('app.gantt.dialog.group')
    : parked
      ? t('app.gantt.dialog.parkedNow')
      : task.start === null
        ? t('app.gantt.dialog.noDateYet')
        : heldBy(words, plan, task, state.byId, state.links);
  const statuses = (plan.settings.statuses ?? []) as { key: string; name: string }[];
  const boundLabel = t(plan.direction === 'forward' ? 'app.gantt.dialog.notBefore' : 'app.gantt.dialog.notAfter');
  const off = !edits;
  const besides = changed && changedBesides(words, plan.direction, begun, changed);

  const submit = async (form: FormData) => {
    if (form.get('name') !== null && !String(form.get('name')).trim()) {
      throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
    }
    const boxes = begun.group ? ['parked'] : ['fixed', 'milestone', 'parked'];
    const operations = changesOf(setting, begun, version, form, boxes);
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

    const result = await send(begun.name, operations);
    if (result === 'kept') return 'stay';
    if (result.ok) {
      props.onSaved(task.id);
      return undefined;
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
    return undefined;
  };

  /** Moving is done at once, apart from what the fields hold. */
  const move = async (way: Way) => {
    const operation = moveOf(state.tasks, task, way);
    if (!operation) return;
    setSaid(null);
    const result = await send(begun.name, [operation]);
    if (result === 'kept') return;
    if (result.ok) setSaid({ text: t('app.gantt.dialog.moved'), refused: false });
    else if (result.problem) {
      const fault = result.faults[0];
      const text = fault ? translator.t(fault.code, fault.params) : translator.formatProblem(result.problem);
      setSaid({ text, refused: true });
    }
  };

  const deleting = deleteOperations([task.id], state.byId);
  // Against the task as this person saw it, as a save is.
  const deletion = deleting.operations.map((each) => ('version' in each ? { ...each, version } : each));
  const remove = async (done: () => void) => {
    const result = await send(begun.name, deletion);
    if (result === 'kept') return;
    if (result.ok) {
      props.onDeleted(t('app.gantt.chart.deleted', { count: 1 + deleting.inside, name: begun.name }));
      done();
    } else props.onLate(begun.name, result);
  };

  return (
    <FormDialog
      title={edits ? t('app.editNamed', { name: begun.name }) : begun.name}
      onClose={props.onClose}
      onSubmit={submit}
      submit={edits && !gone && !kept ? t('app.save') : null}
      {...(edits &&
        !gone &&
        !kept && {
          more: <Delete group={begun.group} inside={deleting.inside} name={begun.name} onDelete={remove} />,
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
      <div ref={top}>
        {gone && (
          <Notice kind="warning" role="status">
            {t('app.gantt.dialog.deleted')}
          </Notice>
        )}
        {kept && <Kept />}
        {why && <p>{why}</p>}
      </div>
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
        <p>
          {[
            taskDates(words, task),
            duration(words, task.duration),
            t('app.gantt.task.done', { progress: percent(words, task.progress) }),
          ].join(' · ')}
        </p>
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
            <Bound setting={setting} initial={was.bound} label={boundLabel} disabled={off} />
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
              defaultValue={was.status}
              options={statuses.map((each) => ({ value: each.key, label: each.name }))}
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
      <Links
        words={words}
        task={task}
        tasks={state.tasks}
        links={state.links}
        edits={edits && !gone}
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
              <Button key={way} size="small" disabled={!moveOf(state.tasks, task, way)} onClick={() => move(way)}>
                {t(`app.gantt.dialog.move.${way}`)}
              </Button>
            ))}
          </Box>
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

/** A task is deleted at once, as on the chart, and the page offers to take that back; a group is asked about first. */
function Delete(props: { group: boolean; inside: number; name: string; onDelete(done: () => void): void }) {
  const { t } = useI18n();
  const done = useDialogDone();
  const label = t('app.gantt.dialog.delete');
  if (!props.group) return <Button onClick={() => props.onDelete(done)}>{label}</Button>;
  return (
    <ConfirmButton
      label={label}
      question={t('app.gantt.chart.deleteGroup', { count: props.inside, name: props.name })}
      confirm={t('app.gantt.plan.delete')}
      onConfirm={() => props.onDelete(done)}
    />
  );
}

export function TaskDialog(props: DialogProps & { task?: Task | undefined; at?: DialogStart | undefined }) {
  const { task, at, ...rest } = props;
  return task ? <ExistingTask {...rest} task={task} at={at} /> : <NewTask {...rest} />;
}
