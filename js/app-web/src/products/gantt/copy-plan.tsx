/**
 * What a plan's menu makes of the plan (M12 spec §4.5): a template that new plans start from, and a copy. Both are made
 * on the server, from the plan as it is there: what was changed last is waited for.
 */
import Box from '@mui/material/Box';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, unwrap } from '../../api/problems';
import { useLeft } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { CheckboxField, Field, TextAreaField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { ONE_PLAN, type Plan } from './data';
import { fieldOf, maybeMade, type RunsFrom, RunsFromField, runsFromNow, sentAs, text } from './plan-form';
import type { PlanStore } from './plan-store';
import type { Words } from './words';

/** As many characters as a plan's and a task's name can have. */
const LONGEST = 200;

/** What a copy of `name` is called until the person calls it otherwise. */
export function copyName(t: Words['t'], name: string): string {
  const whole = t('app.gantt.copy.name', { name });
  // What is too long loses the end of the name, not the word that says it's a copy.
  return whole.length <= LONGEST
    ? whole
    : t('app.gantt.copy.name', { name: name.slice(0, LONGEST - whole.length).trimEnd() });
}

/** Resolves once the server has every change of the plan; without a connection for the last one, refused with `code`. */
async function allSaved(store: PlanStore, code: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const settled = () => !store.state.saving || store.state.offline;
    if (settled()) return resolve();
    const stop = store.subscribe(() => {
      if (!settled()) return;
      stop();
      resolve();
    });
  });
  if (!store.state.saving) return;
  throw new ApiProblem({ status: 0, title: '', code, detail: '', params: {} });
}

const nameIn = (form: FormData): string => {
  const name = text(form, 'name');
  if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
  return name;
};

/** "Save as a template", for the plan's managers who may make plans. */
export function SaveTemplateDialog(props: {
  store: PlanStore;
  plan: Plan;
  words: Words;
  /** What to say of the template that is there now. */
  onSaved(sentence: string): void;
  onClose(): void;
}) {
  const { t } = props.words;
  const { products } = useClients();
  const { plan } = props;

  const submit = async (form: FormData) => {
    const name = nameIn(form);
    await allSaved(props.store, 'app.gantt.template.unsent');
    const made = await unwrap(
      products.POST(`${ONE_PLAN}/template`, {
        params: { path: { plan_id: plan.id } },
        body: { name, description: text(form, 'description') || null, with_notes: form.get('with_notes') !== null },
      }),
    );
    props.onSaved(t('app.gantt.template.saved', { name: made.name }));
  };

  return (
    <FormDialog
      title={t('app.gantt.template.save')}
      onClose={props.onClose}
      onSubmit={submit}
      submit={t('app.save')}
      codeFields={{ 'products.gantt_template_name_taken': 'name' }}
      notes={maybeMade(t('app.gantt.template.maybeMade'))}
    >
      <Box sx={{ display: 'grid', gap: 0.75, '& > p': { m: 0 } }}>
        <p>
          <strong>{t('app.gantt.template.goes')}</strong> {t('app.gantt.template.goesWhat')}
        </p>
        <p>
          <strong>{t('app.gantt.template.stays')}</strong> {t('app.gantt.template.staysWhat')}
        </p>
        {plan.access === 'restricted' && <p>{t('app.gantt.template.seen')}</p>}
      </Box>
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={LONGEST}
        defaultValue={plan.name}
      />
      <TextAreaField name="description" label={t('app.gantt.plan.form.description')} maxLength={2_000} />
      <CheckboxField name="with_notes" label={t('app.gantt.template.notes')} hint={t('app.gantt.template.notesHint')} />
    </FormDialog>
  );
}

/** "Copy plan", for whoever sees the plan and may make plans; the copy then opens. */
export function CopyPlanDialog(props: {
  store: PlanStore;
  plan: Plan;
  words: Words;
  /** The address of the plan `id`. */
  hrefOf(id: string): string;
  onClose(): void;
}) {
  const { t, zone } = props.words;
  const { products } = useClients();
  const navigate = useNavigate();
  const left = useLeft();
  /** The plan as the fields began: somebody else may change it while this is open. */
  const [plan] = useState(props.plan);
  const from: RunsFrom = { unit: plan.unit, direction: plan.direction, zone };

  const submit = async (form: FormData) => {
    const name = nameIn(form);
    const field = fieldOf(plan.direction);
    const day = text(form, field);
    if (!day) {
      const code = plan.direction === 'forward' ? 'app.gantt.copy.startNeeded' : 'app.gantt.plan.form.endNeeded';
      throw formProblem([{ path: [field], code }]);
    }
    await allSaved(props.store, 'app.gantt.copy.unsent');
    const made = await unwrap(
      products.POST(`${ONE_PLAN}/copy`, {
        params: { path: { plan_id: plan.id } },
        // Unchanged, it is the plan's own: the hour that comes twice in autumn is written the same both times.
        body: { name, ...(day !== runsFromNow(plan, from) && { [field]: sentAs(from, day) }) },
      }),
    );
    if (!left()) navigate(props.hrefOf(made.id), { state: { said: t('app.gantt.copy.made', { name: plan.name }) } });
    // The copy's page takes the place of this one, dialog and all.
    return false;
  };

  return (
    <FormDialog
      title={t('app.gantt.copy.plan')}
      onClose={props.onClose}
      onSubmit={submit}
      submit={t('app.gantt.copy.plan')}
      notes={maybeMade(t('app.gantt.copy.maybeMade'))}
    >
      <p>
        {t('app.gantt.copy.planHint')}{' '}
        {t(plan.access === 'restricted' ? 'app.gantt.copy.onlyYou' : 'app.gantt.copy.onlyYouChange')}
      </p>
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={LONGEST}
        defaultValue={copyName(t, plan.name)}
      />
      <RunsFromField from={from} defaultValue={runsFromNow(plan, from)} required />
    </FormDialog>
  );
}
