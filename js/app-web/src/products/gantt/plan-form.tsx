/**
 * A plan's short form (M12 spec §4.3, §5.2): a plan's managers change its name, description, color, owner, who sees it
 * and where it runs from, and only what they changed is sent. Days or times are fixed once it is made. The field for
 * where a plan runs from is New plan's (new-plan.tsx) and a copy's (copy-plan.tsx) too.
 */
import { useCallback, useState } from 'react';
import { Finder } from '../../admin/finder';
import { peopleSaid } from '../../admin/person-picker';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { DayField, type DayFieldProps, DayTimeField } from '../../ui/day-field';
import { Field, SelectField, TextAreaField } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog } from '../../ui/form-dialog';
import { instantOf, localOf } from '../times';
import { type Access, type GanttOut, newId, ONE_PLAN, type Operation, type Plan } from './data';
import { type Late, TakeLate, useOpen } from './late';
import type { Result } from './plan-store';
import { forForm, Kept } from './task-dialog';
import { addDays } from './task-form';

type PlanPatch = components['schemas']['PlanPatch'];
type PlanChange = Extract<Operation, { op: 'plan.change' }>;
type Direction = Plan['direction'];

export const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/**
 * For a form that makes something: what it says once no answer came, also where a proxy on the way gave one for the
 * server. It may be there all the same, and sent again it would be there twice.
 */
export const maybeMade = (sentence: string) => ({ 'network.error': sentence, 'http.error': sentence });

/** What decides how the date a plan runs from is asked for, and sent. */
export interface RunsFrom {
  unit: Plan['unit'];
  direction: Direction;
  /** A time plan's zone. */
  zone: string;
}

/** The field that says where a plan runs from, by the name the server has for it. */
export const fieldOf = (direction: Direction) => (direction === 'forward' ? 'start' : 'end');

/** That field's value as the server takes it. An end is the moment after: for days, the day after the last one. */
export function sentAs({ unit, direction, zone }: RunsFrom, chosen: string): string {
  const [day = '', time = ''] = chosen.split('T');
  if (unit === 'time') return instantOf(day, time, zone);
  return direction === 'backward' ? addDays(day, 1) : day;
}

/** What the field starts with for a plan that is there: where it runs from now, or would the other way round. */
export function runsFromNow(plan: Plan, { unit, direction, zone }: RunsFrom): string {
  const forward = direction === 'forward';
  let value: string;
  if (direction !== plan.direction) value = (forward ? plan.start : (plan.last_day ?? plan.end)) ?? plan.anchor;
  else value = !forward && unit === 'day' ? addDays(plan.anchor, -1) : plan.anchor;
  if (unit === 'day') return value;
  const { day, time } = localOf(value, zone);
  return `${day}T${time}`;
}

/** The first day of a plan, or the last one of a plan planned back; with its time in a plan of times. */
export function RunsFromField({
  from,
  ...given
}: { from: RunsFrom } & Pick<DayFieldProps, 'value' | 'defaultValue' | 'onChange' | 'required' | 'disabled'>) {
  const { t } = useI18n();
  const { unit, direction, zone } = from;
  const end = unit === 'day' ? 'app.gantt.plan.form.lastDay' : 'app.gantt.plan.form.end';
  const field = {
    name: fieldOf(direction),
    label: t(direction === 'backward' ? end : 'app.gantt.plan.form.start'),
    ...given,
  };
  return unit === 'day' ? (
    <DayField {...field} />
  ) : (
    <DayTimeField {...field} step={5} hint={t('app.gantt.plan.form.zone', { zone })} />
  );
}

/** Who may see a plan. */
export function AccessField(props: { defaultValue: Access; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <SelectField
      name="access"
      label={t('app.gantt.plan.form.access')}
      options={[
        { value: 'open', label: t('app.gantt.plan.form.open') },
        { value: 'restricted', label: t('app.gantt.plan.form.restricted') },
      ]}
      defaultValue={props.defaultValue}
      disabled={props.disabled ?? false}
    />
  );
}

/** Whether it is planned from its start on, or back from its end. */
export function DirectionField(props: {
  value: Direction;
  disabled?: boolean;
  hint?: string | undefined;
  onChange(direction: Direction): void;
}) {
  const { t } = useI18n();
  return (
    <SelectField
      name="direction"
      label={t('app.gantt.plan.form.direction')}
      options={[
        { value: 'forward', label: t('app.gantt.plan.form.forward') },
        { value: 'backward', label: t('app.gantt.plan.form.backward') },
      ]}
      value={props.value}
      {...(props.hint !== undefined && { hint: props.hint })}
      disabled={props.disabled ?? false}
      onChange={(value) => props.onChange(value as Direction)}
    />
  );
}

/** Who the plan belongs to, and another one found by name: one of its people, or anybody who may be listed in it. */
function OwnerField(props: {
  plan: Plan;
  chosen: { id: string; name: string } | null;
  disabled: boolean;
  onChosen(owner: { id: string; name: string }): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { edited } = useFormState();
  const { plan } = props;
  const find = useCallback(
    async (q: string, signal: AbortSignal) => {
      const path = { plan_id: plan.id };
      const [listed, others] = await Promise.all([
        unwrap(products.GET(`${ONE_PLAN}/members`, { params: { path }, signal })),
        unwrap(products.GET(`${ONE_PLAN}/people`, { params: { path, query: { q } }, signal })),
      ]);
      const wanted = q.toLocaleLowerCase();
      const members = listed.items.filter((each) => each.name?.toLocaleLowerCase().includes(wanted));
      const items = [...members, ...others.items].map((each) => ({ id: each.user_id, name: each.name ?? '' }));
      return { items, more: others.more };
    },
    [products, plan.id],
  );
  return (
    <div>
      <p>
        {t('app.gantt.plan.form.owner', {
          name: props.chosen?.name ?? plan.owner_name ?? t('app.gantt.plans.noOwner'),
        })}
      </p>
      <Finder
        label={t('app.gantt.plan.form.newOwner')}
        disabled={props.disabled}
        find={find}
        nameOf={(item) => item.name}
        exclude={new Set([props.chosen?.id ?? plan.owner_id ?? ''])}
        said={(answer, offered, open) => peopleSaid(t, answer, offered, open)}
        onPick={(item) => {
          props.onChosen(item);
          edited();
        }}
      />
    </div>
  );
}

/** A plan that is there, in a dialog, for its managers. */
export function PlanDialog(props: {
  gantt: GanttOut;
  plan: Plan;
  /** What to say of what the dialog did, and the plan as it is now; null when that didn't change. */
  onSaved(note: string, plan: Plan | null): void;
  onClose(): void;
  /** The server didn't take a change: the plan may be another by now. */
  onRefused(): void;
  /**
   * Sends where the plan runs from; without it, the dialog does so itself. Kept without a connection, its answer goes to
   * `late`, which says whether the dialog was still there to take it.
   */
  onPlan?(operation: PlanChange, late: (result: Result) => boolean): Promise<Result | 'kept'>;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { plan } = props;
  /** The plan as the fields began: what differs from it is what this person changed. */
  const [begun] = useState(plan);
  /** Refused once because somebody else changed the plan, a save goes over what it is now. */
  const [told, setTold] = useState(false);
  const [chosenDirection, setDirection] = useState<Direction>(begun.direction);
  /** An archived plan's dates stay as they are, whatever was chosen before somebody archived it; the rest is saved. */
  const { archived } = plan;
  const direction = archived ? begun.direction : chosenDirection;
  const [color, setColor] = useState(begun.color.toLowerCase());
  const [owner, setOwner] = useState<{ id: string; name: string } | null>(null);
  /** Where the plan runs from waits for the connection, and `rest` for that: nothing else is sent before it is there. */
  const [kept, setKept] = useState<{ rest: boolean } | null>(null);
  const [late, setLate] = useState<Late | null>(null);
  const open = useOpen();
  const off = kept !== null;
  const from: RunsFrom = { unit: begun.unit, direction, zone: begun.time_zone ?? props.gantt.time_zone };

  const taken = (result: Result) => {
    const refused = result.ok ? null : forForm(result, (_, field) => field);
    if (refused) throw refused;
  };

  const submit = async (form: FormData) => {
    setLate(null);
    late?.();
    const name = text(form, 'name');
    if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
    const access = text(form, 'access') as Access;
    const description = text(form, 'description');
    const changes: PlanPatch = {};
    if (name !== begun.name) changes.name = name;
    if (description !== (begun.description ?? '')) changes.description = description;
    if (color !== begun.color.toLowerCase()) changes.color = color;
    if (access !== begun.access) changes.access = access;
    if (owner) changes.owner_id = owner.id;
    const rest = Object.keys(changes).length > 0;
    const moved = late ? null : movedIn(form);
    // First, as it doesn't raise the plan's version: sent again after the rest was refused, it changes nothing more.
    if (moved && !props.onPlan) await post(moved);
    else if (moved && props.onPlan) {
      const result = await props.onPlan(moved, (later) => {
        if (!open.current) return false;
        setKept(null);
        setLate(() => () => taken(later));
        return true;
      });
      if (result === 'kept') {
        setKept({ rest });
        // The rest isn't sent yet: who closes the dialog is asked about it.
        return rest ? false : 'stay';
      }
      taken(result);
    }
    if (!rest) {
      props.onSaved(t(moved || late ? 'app.admin.saved' : 'app.admin.unchanged'), null);
      return;
    }
    const saved = await unwrap(
      products.PATCH(ONE_PLAN, {
        params: { path: { plan_id: plan.id }, header: { 'If-Match': `"${told ? plan.version : begun.version}"` } },
        body: changes,
      }),
    ).catch((error) => {
      if (problemOf(error).problem.status === 412) setTold(true);
      throw error;
    });
    props.onSaved(t('app.admin.saved'), saved);
  };

  /** Another direction, or another day to run from, as a change of the plan; null without either. */
  const movedIn = (form: FormData): PlanChange | null => {
    if (archived) return null;
    const field = fieldOf(direction);
    const chosen = text(form, field);
    const turned = direction !== begun.direction;
    const other = chosen !== '' && chosen !== runsFromNow(begun, from);
    if (!turned && !other) return null;
    return { op: 'plan.change', ...(turned && { direction }), ...(other && { [field]: sentAs(from, chosen) }) };
  };

  const post = async (operation: PlanChange) => {
    const path = { plan_id: begun.id };
    const body = { id: newId(), operations: [operation], dry_run: false };
    try {
      await unwrap(products.POST(`${ONE_PLAN}/changes`, { params: { path }, body }));
    } catch (error) {
      // A fault of the operation's `start` stands at the field "start".
      const { problem } = problemOf(error);
      const errors = problem.errors?.map((each) => ({ ...each, path: each.path.slice(-1) }));
      throw new ApiProblem({ ...problem, ...(errors && { errors }) });
    }
  };

  return (
    <FormDialog
      title={t('app.editNamed', { name: plan.name })}
      onClose={props.onClose}
      onSubmit={submit}
      submit={kept && !kept.rest ? null : t('app.save')}
      disabled={off}
      onProblem={props.onRefused}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={begun.name}
        disabled={off}
      />
      <TextAreaField
        name="description"
        label={t('app.gantt.plan.form.description')}
        maxLength={10_000}
        defaultValue={begun.description ?? ''}
        disabled={off}
      />
      <DirectionField
        value={direction}
        hint={archived ? t('app.gantt.plan.form.archived') : undefined}
        onChange={setDirection}
        disabled={off || archived}
      />
      <RunsFromField
        key={`${direction} ${archived}`}
        from={from}
        defaultValue={runsFromNow(begun, from)}
        required={direction === 'backward'}
        disabled={off || archived}
      />
      <OwnerField plan={begun} chosen={owner} onChosen={setOwner} disabled={off} />
      <AccessField defaultValue={begun.access} disabled={off} />
      <Field
        name="color"
        type="color"
        label={t('app.gantt.plan.form.color')}
        value={color}
        disabled={off}
        onChange={(event) => setColor(event.currentTarget.value.toLowerCase())}
      />
    </FormDialog>
  );
}
