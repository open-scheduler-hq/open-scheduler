/**
 * A workspace's settings, the first of its sections (part H1 plan, decision 9; moved into the workspace's own area by
 * part H2, decision 2): its name, time zone and description; its export as a template (with the tree's resources when
 * asked); where its pages start (its `views`: M8 part D decision 30); and deleting it. Without `admin` in its actions
 * everything here is off.
 */
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useId, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { DeleteWorkspace } from './delete-workspace';
import { useFocusLater } from './list';
import { TimeZoneField } from './time-zone';
import { useWorkspaceAdmin } from './workspace-layout';
import { fileName } from './workspaces';

function TemplateExport(props: { workspace: WorkspaceOut; disabled: boolean }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const id = useId();
  const [resources, setResources] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const template = await unwrap(
        library.GET('/v1/workspaces/{workspace_id}/template', {
          params: { path: { workspace_id: props.workspace.id }, query: { resources } },
        }),
      );
      const blob = new Blob([`${JSON.stringify(template, null, 2)}\n`], { type: 'application/json' });
      saveDownload(blob, fileName(props.workspace.name, 'json'));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(translator.formatProblem(found.problem));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{t('app.adminWorkspaces.export')}</h2>
      <p className="field-hint">{t('app.adminWorkspaces.exportHint')}</p>
      <div className="field checkbox-field">
        <label>
          <input
            type="checkbox"
            checked={resources}
            disabled={props.disabled}
            onChange={(event) => setResources(event.currentTarget.checked)}
          />{' '}
          {t('app.adminWorkspaces.withResources')}
        </label>
      </div>
      <button type="button" className="button" disabled={props.disabled || busy} onClick={() => void download()}>
        {t('app.adminWorkspaces.download')}
      </button>
      {refusal && (
        <p className="notice problem" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}

type Views = NonNullable<WorkspaceOut['views']>;

/**
 * Where the workspace's pages start (M8 part D decision 30): the view, its range, the timeline's grouping and its
 * utilization strip. Saved as one object, which replaces the stored one: the host's own part goes back as it was, and
 * a choice set to "Default" is left out.
 */
function ViewsSection(props: {
  workspace: WorkspaceOut;
  disabled: boolean;
  replace(workspace: WorkspaceOut): void;
  reload(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const id = useId();
  const [note, setNote] = useState<string | null>(null);
  const views: Views = props.workspace.views ?? {};
  const choices = (prefix: string, values: readonly string[]) => [
    { value: '', label: t('app.adminWorkspaces.viewsDefault') },
    ...values.map((value) => ({ value, label: t(`${prefix}.${value}`) })),
  ];

  const save = async (data: FormData) => {
    setNote(null);
    const choice = (name: string) => String(data.get(name) ?? '').trim();
    const next: Record<string, unknown> = {
      default: choice('default'),
      range: choice('range'),
      group_by: choice('group_by'),
      utilization: choice('utilization'),
    };
    for (const key of Object.keys(next)) if (next[key] === '') delete next[key];
    if (views.host) next.host = views.host;
    try {
      props.replace(
        await unwrap(
          library.PATCH('/v1/workspaces/{workspace_id}', {
            params: { path: { workspace_id: props.workspace.id } },
            body: { views: next as Views },
          }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        props.reload();
        return;
      }
      throw error;
    }
    setNote(t('app.admin.saved'));
  };

  return (
    <section className="admin-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{t('app.adminWorkspaces.views')}</h2>
      <p className="field-hint">{t('app.adminWorkspaces.viewsHint')}</p>
      <Form
        key={JSON.stringify(views)}
        onSubmit={save}
        submit={t('app.adminWorkspaces.saveViews')}
        disabled={props.disabled}
        label={t('app.adminWorkspaces.views')}
      >
        <SelectField
          name="default"
          label={t('app.adminWorkspaces.startView')}
          options={choices('app.adminWorkspaces.view', ['timeline', 'calendar', 'list'])}
          defaultValue={views.default ?? ''}
          disabled={props.disabled}
        />
        <SelectField
          name="range"
          label={t('app.adminWorkspaces.range')}
          options={choices('app.adminWorkspaces.rangeOf', ['day', 'week', 'month', 'year'])}
          defaultValue={views.range ?? ''}
          disabled={props.disabled}
        />
        <Field
          name="group_by"
          label={t('app.adminWorkspaces.groupBy')}
          hint={t('app.adminWorkspaces.groupByHint')}
          maxLength={200}
          autoComplete="off"
          defaultValue={views.group_by ?? ''}
          disabled={props.disabled}
        />
        <SelectField
          name="utilization"
          label={t('app.adminWorkspaces.utilization')}
          options={choices('app.adminWorkspaces.utilizationOf', ['off', 'percent', 'left'])}
          defaultValue={views.utilization ?? ''}
          disabled={props.disabled}
        />
      </Form>
      <p className="list-note" role="status">
        {note}
      </p>
    </section>
  );
}

export function WorkspaceSettingsPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, reload, replace } = useWorkspaceAdmin();
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();

  const save = async (data: FormData) => {
    setNote(null);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const changes: { name?: string; time_zone?: string; description?: string | null } = {};
    if (text('name') !== workspace.name) changes.name = text('name');
    if (text('time_zone') !== workspace.time_zone) changes.time_zone = text('time_zone');
    if ((text('description') || null) !== workspace.description) changes.description = text('description') || null;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      replace(
        await unwrap(
          library.PATCH('/v1/workspaces/{workspace_id}', {
            params: { path: { workspace_id: workspace.id } },
            body: changes,
          }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        reload();
        return;
      }
      throw error;
    }
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  return (
    <Page title={workspace.name}>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      {!admin && <p className="notice">{t('app.adminWorkspaces.onlyAdmins')}</p>}
      <Form key={JSON.stringify(workspace)} onSubmit={save} submit={t('app.save')} disabled={!admin}>
        <Field
          name="name"
          label={t('app.adminWorkspaces.name')}
          required
          autoComplete="off"
          defaultValue={workspace.name}
          disabled={!admin}
        />
        <TimeZoneField
          name="time_zone"
          label={t('app.adminWorkspaces.timeZone')}
          defaultValue={workspace.time_zone}
          disabled={!admin}
        />
        <TextAreaField
          name="description"
          label={t('app.adminWorkspaces.description')}
          rows={2}
          defaultValue={workspace.description ?? ''}
          disabled={!admin}
        />
      </Form>
      <ViewsSection workspace={workspace} disabled={!admin} replace={replace} reload={reload} />
      <TemplateExport workspace={workspace} disabled={!admin} />
      <DeleteWorkspace workspace={workspace} disabled={!admin} />
    </Page>
  );
}
