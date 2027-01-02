/**
 * New plan (M12 spec §4.5, §5.2): its name, what it starts from, the date it runs from or back from, and who may see
 * it. An empty plan is asked whether it counts days or times, and whether it is planned forward or back; a template has
 * both already. The name of a chosen template is offered as the plan's until another one is typed, and so is the time
 * it starts at. An empty plan can be made whether the templates can be read or not.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ChoiceLine, ChoiceList } from '../../admin/choices';
import { formProblem } from '../../admin/refusal';
import { TimeZoneField } from '../../admin/time-zone';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useLeft } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Field, FieldGroup, SelectField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { Loaded } from '../../ui/loaded';
import { plansHref } from './addresses';
import { type Access, BLANK, type GanttOut, PLANS, type Plan, type PlanTemplate, useTemplates } from './data';
import {
  AccessField,
  DirectionField,
  fieldOf,
  maybeMade,
  type RunsFrom,
  RunsFromField,
  sentAs,
  text,
} from './plan-form';
import { oneLine, useTemplateFacts } from './template-facts';

type PlanIn = components['schemas']['PlanIn'];

/** When a new plan of times starts: an empty one with the working day, a template, which is an event's, with its crew. */
const MORNING = '09:00';
const EARLY = '07:00';

/** So many of the organization's own are shown before one asks for all. */
const FIRST = 6;

interface Props {
  organization: string;
  gantt: GanttOut;
  /** The template that is chosen from the start; the empty plan without one. */
  template?: string | null;
  onClose(): void;
}

/** In a dialog over the page it was asked for on; the new plan then opens in the place of the dialog's address. */
export function NewPlanDialog(props: Props) {
  const { t } = useI18n();
  if (props.gantt.can.make) return <NewPlan {...props} />;
  return (
    <FormDialog
      title={t('app.gantt.plans.new')}
      onClose={props.onClose}
      onSubmit={async () => undefined}
      submit={null}
      gone={t('app.gantt.plan.form.onlyPlanners')}
    >
      {null}
    </FormDialog>
  );
}

function NewPlan(props: Props) {
  const { t, language } = useI18n();
  const { products } = useClients();
  const { gantt } = props;
  const navigate = useNavigate();
  const left = useLeft();
  const templates = useTemplates(gantt.workspace_id);
  const [picked, setPicked] = useState(props.template || BLANK);
  /** What the person typed; null while there is nothing of theirs. */
  const [typed, setTyped] = useState<string | null>(null);
  const [unit, setUnit] = useState<Plan['unit']>('day');
  const [direction, setDirection] = useState<Plan['direction']>('forward');
  const [zone, setZone] = useState(gantt.time_zone);
  /** The day, and the time, they entered to run from, for each way it is asked for: another template leaves it alone. */
  const [entered, setEntered] = useState<Readonly<Record<string, string>>>({});
  /** The templates were there, or couldn't be read: the form is, from then on. */
  const [asked, setAsked] = useState(false);
  if (!asked && (templates.data || templates.problem)) setAsked(true);

  const offered = templates.data?.filter((each) => !each.broken) ?? [];
  // None once the chosen one was deleted: then the person chooses again, and gets no empty plan unasked.
  const template = picked === BLANK ? undefined : offered.find((each) => each.id === picked);
  const chosen = picked === BLANK || template !== undefined;
  const from: RunsFrom = { unit: template?.unit ?? unit, direction: template?.direction ?? direction, zone };
  const name = typed ?? template?.name ?? '';
  const way = `${from.unit} ${from.direction}`;
  const first = from.unit === 'day' ? gantt.today : `${gantt.today}T${template ? EARLY : MORNING}`;

  const pick = (id: string) => {
    setPicked(id);
    if (!typed?.trim()) setTyped(null);
  };

  const submit = async (form: FormData) => {
    const field = fieldOf(from.direction);
    const day = text(form, field);
    const refused = [
      ...(name.trim() ? [] : [{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]),
      ...(chosen
        ? []
        : [
            {
              path: ['template'],
              code: templates.data ? 'products.not_a_gantt_template' : 'app.gantt.template.needed',
            },
          ]),
      // A plan planned back has nowhere else to take its end from; one planned forward starts today by itself.
      ...(from.direction === 'backward' && !day ? [{ path: [field], code: 'app.gantt.plan.form.endNeeded' }] : []),
    ];
    if (refused.length > 0) throw formProblem(refused);
    const body: PlanIn = {
      name: name.trim(),
      ...(template ? { template: template.id } : { unit, direction }),
      language,
      access: text(form, 'access') as Access,
      ...(from.unit === 'time' && { time_zone: zone }),
      ...(day && { [field]: sentAs(from, day) }),
    };
    const made = await unwrap(products.POST(PLANS, { body }));
    if (!left()) navigate(plansHref(props.organization, made.id), { replace: true });
    // The plan opens in the place of the dialog, which isn't to close itself.
    return false;
  };

  return (
    <FormDialog
      title={t('app.gantt.plans.new')}
      onClose={props.onClose}
      onSubmit={submit}
      submit={t('app.gantt.plan.form.create')}
      reading={{ loading: !asked, problem: null, reload: templates.reload }}
      about={picked}
      notes={maybeMade(t('app.gantt.plan.form.maybeMade'))}
      // A template may be gone, or not be one any more.
      onProblem={(problem) => problem.errors?.some((each) => each.path.includes('template')) && templates.reload()}
    >
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        value={name}
        onChange={(event) => setTyped(event.currentTarget.value)}
      />
      <StartFrom
        templates={offered}
        reading={templates}
        picked={picked}
        {...(!chosen && templates.data && { error: t('products.not_a_gantt_template') })}
        onPick={pick}
      />
      {template ? (
        <Typography variant="body2">{t('app.gantt.template.follows', { ...template })}</Typography>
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
            onChange={(value) => setUnit(value as Plan['unit'])}
          />
          <DirectionField value={direction} onChange={setDirection} />
        </>
      )}
      {from.unit === 'time' && (
        <TimeZoneField
          name="time_zone"
          label={t('app.gantt.plan.form.timeZone')}
          defaultValue={zone}
          onChange={setZone}
        />
      )}
      <RunsFromField
        key={way}
        from={from}
        value={entered[way] ?? (from.direction === 'backward' ? '' : first)}
        onChange={(value) => setEntered({ ...entered, [way]: value })}
        required={from.direction === 'backward'}
      />
      <AccessField defaultValue="open" />
    </FormDialog>
  );
}

/**
 * What the plan starts from: nothing, one of the product's templates, or one of the organization's. Where the templates
 * can't be read, that is said in their place, and nothing is still there to start from.
 */
function StartFrom(props: {
  templates: readonly PlanTemplate[];
  reading: ApiState<PlanTemplate[]>;
  picked: string;
  error?: string;
  onPick(id: string): void;
}) {
  const { t } = useI18n();
  const { templates, reading, picked } = props;
  const factsOf = useTemplateFacts();
  const [all, setAll] = useState(false);
  const own = templates.filter((each) => !each.built_in);
  const choice = (id: string, label: string, hint: string) => (
    <ChoiceLine
      key={id}
      kind="radio"
      name="template"
      value={id}
      label={label}
      hint={hint}
      checked={id === picked}
      onChange={() => props.onPick(id)}
    />
  );
  const line = (template: PlanTemplate) =>
    choice(template.id, template.name, [factsOf(template), oneLine(template.description)].filter(Boolean).join(' · '));
  return (
    <FieldGroup
      name="template"
      legend={t('app.gantt.template.from')}
      {...(props.error !== undefined && { error: props.error })}
    >
      <ChoiceList>
        {choice(BLANK, t('app.gantt.template.empty'), t('app.gantt.template.emptyHint'))}
        {templates.filter((each) => each.built_in && each.id !== BLANK).map(line)}
        {own.length > 0 && (
          <Typography variant="body2" component="p" sx={{ mt: 2, fontWeight: 600 }}>
            {t('app.gantt.template.ours')}
          </Typography>
        )}
        {own.filter((each, n) => all || n < FIRST || each.id === picked).map(line)}
      </ChoiceList>
      {!all && own.length > FIRST && (
        <Button size="small" variant="text" onClick={() => setAll(true)} sx={{ ml: -1.25 }}>
          {t('app.gantt.template.showAll', { count: own.length })}
        </Button>
      )}
      <Box sx={{ mt: 1, '&:empty': { display: 'none' } }}>
        <Loaded
          loading={reading.loading && !reading.data}
          problem={reading.problem}
          reload={reading.reload}
          unread={t('app.gantt.templates.unread')}
        >
          {null}
        </Loaded>
      </Box>
    </FieldGroup>
  );
}
