/**
 * A plan's short form (M12 spec §4.3, §5.2): New plan asks for its name, whether it counts days or times, the date it
 * runs from or back from, and who may see it; a plan's managers change its name, description, color, owner, who sees it
 * and where it runs from, and only what they changed is sent. Days or times are fixed once it is made.
 */
import { useCallback, useState } from 'react';
import { Finder } from '../../admin/finder';
import { peopleSaid } from '../../admin/person-picker';
import { formProblem } from '../../admin/refusal';
import { TimeZoneField } from '../../admin/time-zone';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { DayField, DayTimeField } from '../../ui/day-field';
import { Field, SelectField, TextAreaField } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog } from '../../ui/form-dialog';
import { instantOf, localOf } from '../times';
import { type Access, type GanttOut, newId, ONE_PLAN, type Operation, PLANS, type Plan } from './data';
import { addDays } from './task-form';

type PlanIn = components['schemas']['PlanIn'];
type PlanPatch = components['schemas']['PlanPatch'];
type PlanChange = Extract<Operation, { op: 'plan.change' }>;
type Unit = Plan['unit'];
type Direction = Plan['direction'];

/** Where a day starts for a new plan of times. */
const MORNING = '09:00';

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/**
 * What the dialog did: what to say of it, and of which plan; null when nothing changed. `false`: the page went on by
 * itself, and the dialog isn't to close.
 */
export type Saved = (note: string, plan: Plan | null) => unknown;

const fieldOf = (direction: Direction) => (direction === 'forward' ? 'start' : 'end');

/** Who the plan belongs to, and another one found by name: one of its people, or anybody who may be listed in it. */
function OwnerField(props: {
  plan: Plan;
  chosen: { id: string; name: string } | null;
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

/** A plan in a dialog: a new one without `plan`, for those who may make one. */
export function PlanDialog(props: {
  gantt: GanttOut;
  plan?: Plan;
  onSaved: Saved;
  onClose(): void;
  /** The server didn't take a change: the plan may be another by now. */
  onRefused?(): void;
  /** Sends where the plan runs from; without it, the dialog does so itself. */
  onPlan?(operation: PlanChange): Promise<void>;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { gantt, plan } = props;
  /** The plan as the fields began: what differs from it is what this person changed. */
  const [begun] = useState(plan);
  /** Refused once because somebody else changed the plan, a save goes over what it is now. */
  const [told, setTold] = useState(false);
  const [unit, setUnit] = useState<Unit>(begun?.unit ?? 'day');
  const [direction, setDirection] = useState<Direction>(begun?.direction ?? 'forward');
  const [color, setColor] = useState(begun?.color.toLowerCase());
  const [zone, setZone] = useState(begun?.time_zone ?? gantt.time_zone);
  const [owner, setOwner] = useState<{ id: string; name: string } | null>(null);

  const submit = async (form: FormData) => {
    const name = text(form, 'name');
    const access = text(form, 'access') as Access;
    const nameRefused = name ? [] : [{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }];

    if (plan && begun) {
      if (nameRefused.length > 0) throw formProblem(nameRefused);
      const description = text(form, 'description');
      const changes: PlanPatch = {};
      if (name !== begun.name) changes.name = name;
      if (description !== (begun.description ?? '')) changes.description = description;
      if (color !== undefined && color !== begun.color.toLowerCase()) changes.color = color;
      if (access !== begun.access) changes.access = access;
      if (owner) changes.owner_id = owner.id;
      const moved = runsFrom(form, begun);
      // First, as it doesn't raise the plan's version: sent again after the rest was refused, it changes nothing more.
      if (moved) await (props.onPlan ?? post)(moved);
      if (Object.keys(changes).length === 0) {
        if (moved) {
          props.onSaved(t('app.admin.saved'), null);
          return;
        }
        props.onSaved(t('app.admin.unchanged'), null);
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
      return;
    }

    const field = fieldOf(direction);
    const chosen = text(form, field);
    // A plan planned back has nowhere else to take its end from; one planned forward starts today by itself.
    const dateRefused =
      direction === 'backward' && !chosen ? [{ path: [field], code: 'app.gantt.plan.form.endNeeded' }] : [];
    const refused = [...nameRefused, ...dateRefused];
    if (refused.length > 0) throw formProblem(refused);
    const when = chosen ? sentAs(chosen) : null;
    const body: PlanIn = {
      name,
      unit,
      direction,
      access,
      ...(unit === 'time' && { time_zone: zone }),
      ...(when === null ? {} : { [field]: when }),
    };
    const made = await unwrap(products.POST(PLANS, { body }));
    return props.onSaved('', made);
  };

  /** A date as the server takes it. Its end is the moment after: for days, the day after the last one. */
  const sentAs = (chosen: string): string => {
    const [day = '', time = ''] = chosen.split('T');
    if (unit === 'time') return instantOf(day, time, zone);
    return direction === 'backward' ? addDays(day, 1) : day;
  };

  /** What the date field of an existing plan starts with: where it runs from now, or would the other way round. */
  const dateOf = (plan: Plan): string => {
    const forward = direction === 'forward';
    let value: string;
    if (direction !== plan.direction) value = (forward ? plan.start : (plan.last_day ?? plan.end)) ?? plan.anchor;
    else value = !forward && unit === 'day' ? addDays(plan.anchor, -1) : plan.anchor;
    if (unit === 'day') return value;
    const { day, time } = localOf(value, zone);
    return `${day}T${time}`;
  };

  const runsFrom = (form: FormData, plan: Plan): PlanChange | null => {
    const field = fieldOf(direction);
    const chosen = text(form, field);
    const turned = direction !== plan.direction;
    const other = chosen !== '' && chosen !== dateOf(plan);
    if (!turned && !other) return null;
    return { op: 'plan.change', ...(turned && { direction }), ...(other && { [field]: sentAs(chosen) }) };
  };

  const post = async (operation: PlanChange) => {
    const path = { plan_id: begun?.id ?? '' };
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

  const dateProps = {
    name: fieldOf(direction),
    label: t(
      direction === 'backward'
        ? unit === 'day'
          ? 'app.gantt.plan.form.lastDay'
          : 'app.gantt.plan.form.end'
        : 'app.gantt.plan.form.start',
    ),
    required: direction === 'backward',
  };

  return (
    <FormDialog
      title={plan ? t('app.editNamed', { name: plan.name }) : t('app.gantt.plans.new')}
      onClose={props.onClose}
      onSubmit={submit}
      submit={t(plan ? 'app.save' : 'app.gantt.plan.form.create')}
      gone={!plan && !gantt.can.make && t('app.gantt.plan.form.onlyPlanners')}
      {...(props.onRefused && { onProblem: props.onRefused })}
    >
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={begun?.name}
      />
      {begun ? (
        <TextAreaField
          name="description"
          label={t('app.gantt.plan.form.description')}
          maxLength={10_000}
          defaultValue={begun.description ?? ''}
        />
      ) : (
        <>
          <SelectField
            name="unit"
            label={t('app.gantt.plan.form.unit')}
            options={[
              { value: 'day', label: t('app.gantt.plan.form.days') },
              { value: 'time', label: t('app.gantt.plan.form.times') },
            ]}
            value={unit}
            onChange={(value) => setUnit(value as Unit)}
          />
          {unit === 'time' && (
            <TimeZoneField
              name="time_zone"
              label={t('app.gantt.plan.form.timeZone')}
              defaultValue={gantt.time_zone}
              onChange={setZone}
            />
          )}
        </>
      )}
      <SelectField
        name="direction"
        label={t('app.gantt.plan.form.direction')}
        options={[
          { value: 'forward', label: t('app.gantt.plan.form.forward') },
          { value: 'backward', label: t('app.gantt.plan.form.backward') },
        ]}
        value={direction}
        onChange={(value) => setDirection(value as Direction)}
      />
      {unit === 'day' ? (
        <DayField
          key={`day-${direction}`}
          {...dateProps}
          defaultValue={begun ? dateOf(begun) : direction === 'forward' ? gantt.today : ''}
        />
      ) : (
        <DayTimeField
          key={`time-${direction}`}
          {...dateProps}
          step={5}
          defaultValue={begun ? dateOf(begun) : direction === 'forward' ? `${gantt.today}T${MORNING}` : ''}
          hint={t('app.gantt.plan.form.zone', { zone })}
        />
      )}
      {begun && <OwnerField plan={begun} chosen={owner} onChosen={setOwner} />}
      <SelectField
        name="access"
        label={t('app.gantt.plan.form.access')}
        options={[
          { value: 'open', label: t('app.gantt.plan.form.open') },
          { value: 'restricted', label: t('app.gantt.plan.form.restricted') },
        ]}
        defaultValue={begun?.access ?? 'open'}
      />
      {begun && (
        <Field
          name="color"
          type="color"
          label={t('app.gantt.plan.form.color')}
          value={color}
          onChange={(event) => setColor(event.currentTarget.value.toLowerCase())}
        />
      )}
    </FormDialog>
  );
}
