/**
 * The workspaces in the admin area (`/o/<id>/admin/workspaces`; part H1 plan, Task 7, decision 9): those the admin may
 * view (the library's rule, so an empty list says whose show), each with its time zone and description. A workspace's
 * page edits its name, time zone and description, downloads it as a template (with the tree's resources when asked),
 * and deletes it; without `admin` in its actions everything there is off, and a workspace the admin's roles don't let
 * them view says how to change that.
 */
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { readCatalog } from './catalog';
import { type DeletedState, DeleteWorkspace } from './delete-workspace';
import { AdminList, useFocusLater } from './list';
import { useRereadOnForbidden } from './refusal';
import { TimeZoneField } from './time-zone';

/** A file name for `name`: characters a file name can't hold become `-`. */
export function fileName(name: string, extension: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters can't be in a file name either.
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim();
  return `${safe || 'workspace'}.${extension}`;
}

export function AdminWorkspacesPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const location = useLocation();
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const deleted = (location.state as Partial<DeletedState> | null)?.deleted;
  const statusLine = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (deleted) statusLine.current?.focus();
  }, [deleted]);

  return (
    <Page title={t('app.admin.workspaces')}>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {deleted ? t('app.adminWorkspaces.deleted', { name: deleted }) : null}
      </p>
      <div className="admin-toolbar">
        <Link className="button primary" to={`/o/${org}/admin/workspaces/new`}>
          {t('app.adminWorkspaces.new')}
        </Link>
      </div>
      <Loaded loading={catalog.loading && !catalog.data} problem={catalog.problem} reload={catalog.reload}>
        {catalog.data?.cut && <p className="notice">{t('app.admin.catalogCut')}</p>}
        <AdminList<WorkspaceOut>
          caption={t('app.admin.workspaces')}
          empty={t('app.adminWorkspaces.none')}
          rows={catalog.data?.workspaces ?? []}
          rowKey={(workspace) => workspace.id}
          columns={[
            {
              key: 'name',
              label: t('app.adminWorkspaces.name'),
              cell: (workspace) => <Link to={`/o/${org}/admin/workspaces/${workspace.id}`}>{workspace.name}</Link>,
            },
            { key: 'zone', label: t('app.adminWorkspaces.timeZone'), cell: (workspace) => workspace.time_zone },
            {
              key: 'description',
              label: t('app.adminWorkspaces.description'),
              cell: (workspace) => workspace.description ?? '',
            },
          ]}
        />
      </Loaded>
    </Page>
  );
}

/** "Your roles don't let you view this workspace: give yourself a role in it under Assignments.", linked. */
function CantView() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const marker = '\u0000';
  const [before = '', after = ''] = t('app.adminWorkspaces.cantView', { assignments: marker }).split(marker);
  return (
    <p>
      {before}
      <Link to={`/o/${org}/admin/assignments`}>{t('app.admin.assignments')}</Link>
      {after}
    </p>
  );
}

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

export function AdminWorkspacePage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '', workspace: id = '' } = useParams();
  const read = useApi(
    (signal) =>
      unwrap(library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: id } }, signal })),
    [library, id],
  );
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const [saved, setSaved] = useState<WorkspaceOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const workspace = saved?.id === id ? saved : read.data;
  const admin = catalog.data?.actions[id]?.includes('admin') ?? false;
  const all = (
    <p>
      <Link to={`/o/${org}/admin/workspaces`}>{t('app.adminWorkspaces.all')}</Link>
    </p>
  );

  if (gone || read.problem?.status === 404) {
    return (
      <Page title={t('app.admin.workspaces')}>
        <p>{t('app.adminWorkspaces.gone')}</p>
        {all}
      </Page>
    );
  }
  if (read.problem?.code === 'forbidden') {
    return (
      <Page title={t('app.admin.workspaces')}>
        <CantView />
        {all}
      </Page>
    );
  }

  const save = async (data: FormData) => {
    if (!workspace) return;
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
      setSaved(
        await unwrap(
          library.PATCH('/v1/workspaces/{workspace_id}', {
            params: { path: { workspace_id: workspace.id } },
            body: changes,
          }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        setGone(true);
        return;
      }
      throw error;
    }
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  return (
    <Page title={workspace?.name ?? t('app.admin.workspaces')}>
      {all}
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <Loaded
        loading={(read.loading && !workspace) || (catalog.loading && !catalog.data)}
        problem={read.problem ?? catalog.problem}
        reload={() => {
          read.reload();
          catalog.reload();
        }}
      >
        {workspace && (
          <>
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
          </>
        )}
      </Loaded>
    </Page>
  );
}
