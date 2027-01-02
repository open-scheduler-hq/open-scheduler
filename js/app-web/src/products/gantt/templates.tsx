/**
 * Templates (M12 spec §4.5, §5.2), for those who may make plans: the plans their organization saved to start others
 * from, renamed, described and deleted in a dialog, and the product's own, which nobody changes. A new plan starts from
 * either in a dialog over the page (`?from=<id>`). One is saved from a plan's menu, not here.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { RowActions, useFocusLater } from '../../admin/list';
import { formProblem } from '../../admin/refusal';
import { StatusLine } from '../../admin/status-line';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useI18n } from '../../i18n/provider';
import { EntryText, Rows } from '../../reads/rows';
import { useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { Field, TextAreaField } from '../../ui/field';
import { useFocusRow } from '../../ui/focus-row';
import { FormDialog, useDialogDone } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { plansHref } from './addresses';
import { BLANK, type GanttOut, type PlanTemplate, useGantt, useTemplates } from './data';
import { NewPlanDialog } from './new-plan';
import { text } from './plan-form';
import { TemplateRow } from './template-row';

type TemplatePatch = components['schemas']['PlanTemplatePatch'];

const ONE = '/v1/plugins/products/gantt/plan-templates/{template_id}';

export function TemplatesPage(props: BuiltinPageProps) {
  const gantt = useGantt(props.organization, props.workspace);
  if (gantt.data) return <Templates {...props} gantt={gantt.data} />;
  return (
    <Page title={props.title}>
      <Loaded loading={gantt.loading} problem={gantt.problem} reload={gantt.reload}>
        {null}
      </Loaded>
    </Page>
  );
}

function Templates(props: BuiltinPageProps & { gantt: GanttOut }) {
  const { t } = useI18n();
  const { organization, gantt } = props;
  const templates = useTemplates(gantt.workspace_id);
  const starting = useQueryDialog('from');
  const [editing, setEditing] = useState<PlanTemplate | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(templates.data, line);
  const later = useFocusLater();
  const deleted = (template: PlanTemplate) => {
    setSaid(t('app.gantt.templates.deleted', { name: template.name }));
    templates.reload();
    later(() => line.current?.focus());
  };
  const broken = useDelete(deleted);

  const own = templates.data?.filter((each) => !each.built_in) ?? [];
  const included = templates.data?.filter((each) => each.built_in && each.id !== BLANK) ?? [];
  const row = (template: PlanTemplate) =>
    template.broken ? (
      <BrokenRow
        key={template.id}
        name={template.name}
        id={template.id}
        busy={broken.busy}
        onDelete={() => void broken.remove(template)}
      />
    ) : (
      <TemplateRow key={template.id} heading="h3" template={template} start={starting.link(template.id)}>
        {!template.built_in && (
          <Button
            aria-haspopup="dialog"
            aria-label={t('app.editNamed', { name: template.name })}
            onClick={() => {
              setSaid(null);
              setEditing(template);
            }}
          >
            {t('app.gantt.plans.edit')}
          </Button>
        )}
      </TemplateRow>
    );

  return (
    <Page title={props.title}>
      <StatusLine ref={line}>{said}</StatusLine>
      <Refusal of={broken.refusal} />
      <Loaded
        loading={templates.loading && !templates.data}
        problem={templates.problem}
        reload={templates.reload}
        kept={templates.data !== undefined}
        unread={t('app.gantt.templates.unread')}
      >
        <Part title={t('app.gantt.template.ours')}>
          {own.length > 0 ? (
            <Rows>{own.map(row)}</Rows>
          ) : (
            <Empty
              title={t('app.gantt.templates.empty')}
              text={t('app.gantt.templates.emptyText')}
              action={
                <Button component={Link} to={plansHref(organization)}>
                  {t('app.gantt.templates.toPlans')}
                </Button>
              }
            />
          )}
        </Part>
        <Part title={t('app.gantt.templates.included')}>
          <Rows>{included.map(row)}</Rows>
        </Part>
      </Loaded>
      {starting.value !== null && (
        <NewPlanDialog organization={organization} gantt={gantt} template={starting.value} onClose={starting.close} />
      )}
      {editing && (
        <TemplateDialog
          template={editing}
          onClose={() => setEditing(null)}
          onSaved={(sentence) => {
            setSaid(sentence);
            templates.reload();
            focusRow(editing.id);
          }}
          onDeleted={deleted}
          onGone={templates.reload}
        />
      )}
    </Page>
  );
}

function Part(props: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 4 }}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      {props.children}
    </Box>
  );
}

/** One of the organization's own whose plan can't be read any more: no plan can start from it, and nothing be changed. */
function BrokenRow(props: { id: string; name: string; busy: boolean; onDelete(): void }) {
  const { t } = useI18n();
  return (
    <li data-row={props.id}>
      <EntryText>
        <Typography variant="subtitle1" component="h3" sx={{ overflowWrap: 'anywhere' }}>
          {props.name}
        </Typography>
        <Hint>{t('app.gantt.templates.broken')}</Hint>
      </EntryText>
      <RowActions name={props.name}>
        <DeleteButton name={props.name} busy={props.busy} onDelete={props.onDelete} />
      </RowActions>
    </li>
  );
}

/** Deletes a template; `refusal` is why it is still there. */
function useDelete(onDeleted: (template: PlanTemplate) => void) {
  const { products } = useClients();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const remove = async (template: PlanTemplate) => {
    setRefusal(null);
    setBusy(true);
    try {
      await unwrap(products.DELETE(ONE, { params: { path: { template_id: template.id } } }));
    } catch (error) {
      const { problem, handled } = problemOf(error);
      if (handled) return false;
      // Gone already: what was asked for holds.
      if (problem.status !== 404) {
        setRefusal(problem);
        return false;
      }
    } finally {
      setBusy(false);
    }
    onDeleted(template);
    return true;
  };
  return { busy, refusal, remove };
}

function Refusal(props: { of: Problem | null }) {
  const { translator } = useI18n();
  return (
    props.of && (
      <Notice kind="error" role="alert">
        {translator.formatProblem(props.of)}
      </Notice>
    )
  );
}

/**
 * One of the organization's own: its name and description, and away with it. Once somebody else has deleted it, there is
 * nothing to save any more, and what was typed stays to be copied.
 */
function TemplateDialog(props: {
  template: PlanTemplate;
  onSaved(sentence: string): void;
  onDeleted(template: PlanTemplate): void;
  /** The server has it no more: the list is to be read again. */
  onGone(): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { template } = props;
  const { busy, refusal, remove } = useDelete(props.onDeleted);
  const [gone, setGone] = useState(false);
  const note = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone as well.
  useEffect(() => {
    if (gone) note.current?.focus();
  }, [gone]);

  const save = async (form: FormData) => {
    const name = text(form, 'name');
    if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
    const description = text(form, 'description');
    const body: TemplatePatch = {};
    if (name !== template.name) body.name = name;
    if (description !== (template.description ?? '')) body.description = description;
    const changed = Object.keys(body).length > 0;
    try {
      if (changed) await unwrap(products.PATCH(ONE, { params: { path: { template_id: template.id } }, body }));
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      setGone(true);
      props.onGone();
      return 'stay';
    }
    return props.onSaved(t(changed ? 'app.admin.saved' : 'app.admin.unchanged'));
  };

  return (
    <FormDialog
      title={t('app.editNamed', { name: template.name })}
      onClose={props.onClose}
      onSubmit={save}
      submit={gone ? null : t('app.save')}
      codeFields={{ 'products.gantt_template_name_taken': 'name' }}
      {...(!gone && { more: <Delete name={template.name} busy={busy} onDelete={() => remove(template)} /> })}
    >
      {gone && (
        <Notice ref={note} kind="warning" role="status" tabIndex={-1}>
          {t('app.gantt.templates.gone')}
        </Notice>
      )}
      <Refusal of={refusal} />
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={template.name}
      />
      <TextAreaField
        name="description"
        label={t('app.gantt.plan.form.description')}
        maxLength={2_000}
        defaultValue={template.description ?? ''}
      />
    </FormDialog>
  );
}

/** In the dialog's foot: the dialog closes once the template is deleted. */
function Delete(props: { name: string; busy: boolean; onDelete(): Promise<boolean> }) {
  const done = useDialogDone();
  return <DeleteButton {...props} onDelete={async () => (await props.onDelete()) && done()} />;
}

function DeleteButton(props: { name: string; busy: boolean; onDelete(): void }) {
  const { t } = useI18n();
  return (
    <ConfirmButton
      label={t('app.gantt.templates.delete')}
      question={t('app.gantt.templates.deleteQuestion', { name: props.name })}
      confirm={t('app.gantt.plan.deleteYes')}
      disabled={props.busy}
      onConfirm={props.onDelete}
    />
  );
}
