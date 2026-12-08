/**
 * A workspace's settings, the first of its sections (part H1 plan, decision 9; moved into the workspace's own area by
 * part H2, decision 2): its name, time zone and description; its export as a template (with the tree's resources when
 * asked); and deleting it. Without `admin` in its actions everything here is off.
 */
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useId, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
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
      <TemplateExport workspace={workspace} disabled={!admin} />
      <DeleteWorkspace workspace={workspace} disabled={!admin} />
    </Page>
  );
}
