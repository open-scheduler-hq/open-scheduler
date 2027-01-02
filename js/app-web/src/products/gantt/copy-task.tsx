/**
 * A copy of a group with everything in it, or of a single task (M12 spec §4.6), under a name of its own. It stands right
 * after the first one. It is one change of the plan, which one undo takes away.
 */
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { Field } from '../../ui/field';
import { firstControl } from '../../ui/focus';
import { FormDialog } from '../../ui/form-dialog';
import { deleteOperations } from './chart-data';
import { copyName } from './copy-plan';
import { newId, type Task } from './data';
import { type Late, TakeLate } from './late';
import { text } from './plan-form';
import type { NotSaved, PlanStore, Result } from './plan-store';
import { forForm, Kept, kindOf, useSend } from './task-dialog';
import type { Words } from './words';

export function CopyTaskDialog(props: {
  store: PlanStore;
  words: Words;
  task: Task;
  /** The copy is in the plan: what to say of it, beside an "Undo"; and its id, unless the reader has gone on since. */
  onCopied(sentence: string, id: string | null): void;
  onClose(): void;
  /** The copy was refused after the dialog had let go of it. */
  onLate(name: string, result: NotSaved): void;
}) {
  const { t } = props.words;
  /** As it was when the dialog opened: somebody may rename or delete it meanwhile. */
  const [task] = useState(props.task);
  /** How many are in it: as many as would be deleted with it. */
  const [inside] = useState(() => deleteOperations([task.id], props.store.state.byId).inside);
  /** The copy's, for good: sent again after a refusal or without an answer, it is still the one copy. */
  const [copy] = useState(newId);
  const { kept, send } = useSend(props);
  const [late, setLate] = useState<Late | null>(null);
  const title = t('app.gantt.copy.task', { kind: kindOf(task) });

  const said = (name: string) => t('app.gantt.copy.copied', { name, from: task.name, count: inside });
  const answered = (result: Result, name: string) => {
    setLate(null);
    if (result.ok) return props.onCopied(said(name), copy);
    const refused = forForm(result, (_, field) => field);
    if (refused) throw refused;
  };

  const submit = async (form: FormData) => {
    if (late) return late();
    const name = text(form, 'name');
    if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
    const result = await send(
      name,
      [{ op: 'group.copy', id: task.id, new_id: copy, name }],
      (later) => setLate(() => () => answered(later, name)),
      () => props.onCopied(said(name), null),
    );
    return result === 'kept' ? 'stay' : answered(result, name);
  };

  return (
    <FormDialog
      title={title}
      onClose={props.onClose}
      onSubmit={submit}
      submit={kept ? null : t('app.gantt.copy.submit')}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      <p>{t(inside > 0 ? 'app.gantt.copy.groupHint' : 'app.gantt.copy.taskHint')}</p>
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={copyName(t, task.name)}
        disabled={kept}
      />
    </FormDialog>
  );
}

/** The chart, as far as this needs it; its script may not have run yet. */
type Focusing = HTMLElement & { focusTask?(id: string): void };

/**
 * Puts the focus on a task that a dialog has made, which is in the plan already, once the dialog is gone: on the chart
 * its bar, and in the list its name. Where neither is drawn (the list shows a long plan's first tasks, and a filter may
 * have no row for it: `has`), `line` has it.
 */
export function useFocusTask(
  line: RefObject<HTMLElement | null>,
  has: (id: string) => boolean = () => true,
): (id: string) => void {
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    const id = wanted.current;
    if (id === null || document.querySelector('.dialog')) return;
    wanted.current = null;
    const chart = has(id) ? document.querySelector<Focusing>('os-gantt') : null;
    if (chart?.focusTask) return chart.focusTask(id);
    const row = document.querySelector(`main [data-row="${CSS.escape(id)}"]`);
    const target = (row && firstControl(row)) ?? line.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  });
  return useCallback((id) => {
    wanted.current = id;
  }, []);
}
