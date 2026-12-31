/**
 * A workspace's settings, the first of its sections (moved into the workspace's own area by
 * part H2): its name, time zone and description; its export as a template (with the tree's resources when
 * asked); where its pages start (its `views`); and deleting it. Without `admin` in its actions
 * everything here is off.
 */

import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { groupingFields, type Problem } from '@open-scheduler/core';
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients } from '../session/session';
import { FormsBeside } from '../ui/beside';
import { Field, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Hint } from '../ui/hint';
import { Notice } from '../ui/notice';
import { ChoiceLine } from './choices';
import { DeleteWorkspace } from './delete-workspace';
import { Lead, useFocusLater } from './list';
import type { CreatedState } from './new-workspace';
import { Part } from './part';
import { StatusLine } from './status-line';
import { TimeZoneField } from './time-zone';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';
import { fileName } from './workspaces';

const Export = styled('div')({ display: 'grid', justifyItems: 'start', gap: 10, marginTop: 8 });

function TemplateExport(props: { workspace: WorkspaceOut; disabled: boolean }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const [resources, setResources] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);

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
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Part title={t('app.adminWorkspaces.export')}>
      <Hint>{t('app.adminWorkspaces.exportHint')}</Hint>
      <Export>
        <ChoiceLine
          kind="checkbox"
          label={t('app.adminWorkspaces.withResources')}
          checked={resources}
          disabled={props.disabled}
          onChange={setResources}
        />
        <Button disabled={props.disabled} loading={busy} onClick={() => void download()}>
          {t('app.adminWorkspaces.download')}
        </Button>
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
      </Export>
    </Part>
  );
}

type Views = NonNullable<WorkspaceOut['views']>;

/** The fields the workspace's timeline can be grouped by, as its own "Group by" has them. */
function useGroupingFields(workspace: string) {
  const { library } = useClients();
  return useApi(
    async (signal) => {
      const now = Date.now(); // the fields don't hang on the days: an hour is enough
      const [from, to] = [new Date(now).toISOString(), new Date(now + 3_600_000).toISOString()];
      return groupingFields(
        await unwrap(
          library.GET('/v1/workspaces/{workspace_id}/timeline', {
            params: { path: { workspace_id: workspace }, query: { from, to } },
            signal,
          }),
        ),
      );
    },
    [library, workspace],
  );
}

/**
 * What the timeline is grouped by: the workspace's tree, a field with choices, nothing. The saved one is always among
 * them, so that saving something else can't lose it: by its key until the fields are read, and with a word on it when
 * it's none of them (gone, private, of several values), as the timeline shows the tree then. A field whose key is
 * `tree` or `none` can't be meant by it.
 */
function GroupByField(props: { fields: ReturnType<typeof useGroupingFields>; saved: string; disabled: boolean }) {
  const { t } = useI18n();
  const { fields, saved } = props;
  const named = [
    { value: '', label: t('app.adminWorkspaces.viewsDefault') },
    { value: 'tree', label: t('ui.group.tree') },
    ...(fields.data ?? [])
      .filter((field) => field.key !== 'tree' && field.key !== 'none')
      .map((field) => ({ value: field.key, label: field.label })),
  ];
  const known = saved === 'none' || named.some((choice) => choice.value === saved);
  const unknown = fields.data ? t('app.adminWorkspaces.groupByUnusable', { field: saved }) : saved;
  return (
    <SelectField
      name="group_by"
      label={t('app.adminWorkspaces.groupBy')}
      hint={t(fields.problem ? 'app.adminWorkspaces.groupByUnread' : 'app.adminWorkspaces.groupByHint')}
      options={[
        ...named,
        ...(known ? [] : [{ value: saved, label: unknown }]),
        { value: 'none', label: t('ui.group.none') },
      ]}
      defaultValue={saved}
      disabled={props.disabled}
    />
  );
}

/**
 * Where the workspace's pages start: the view, its range, the timeline's grouping and its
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
  const [note, setNote] = useState<string | null>(null);
  const views: Views = props.workspace.views ?? {};
  const fields = useGroupingFields(props.workspace.id);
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
    <Part title={t('app.adminWorkspaces.views')}>
      <Lead>
        <Hint>{t('app.adminWorkspaces.viewsHint')}</Hint>
      </Lead>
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
        <GroupByField fields={fields} saved={views.group_by?.trim() ?? ''} disabled={props.disabled} />
        <SelectField
          name="utilization"
          label={t('app.adminWorkspaces.utilization')}
          options={choices('app.adminWorkspaces.utilizationOf', ['off', 'percent', 'left'])}
          defaultValue={views.utilization ?? ''}
          disabled={props.disabled}
        />
      </Form>
      <StatusLine>{note}</StatusLine>
    </Part>
  );
}

export function WorkspaceSettingsPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, reload, replace } = useWorkspaceAdmin();
  const location = useLocation();
  const created = (location.state as Partial<CreatedState> | null)?.created;
  const [note, setNote] = useState(created ? t('app.adminWorkspaces.created', { name: created }) : null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const navigate = useNavigate();
  const { pathname, search } = location;
  useEffect(() => {
    if (!created) return;
    statusLine.current?.focus();
    // Said once: whoever comes back here, or reads the page again, may find it under another name.
    navigate({ pathname, search }, { replace: true, state: null });
  }, [created, navigate, pathname, search]);
  const later = useFocusLater();
  const shell = useShell();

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
    if (changes.name !== undefined) shell?.reload(); // the navigation calls it by its name
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  return (
    <WorkspaceSection label="app.workspaceAdmin.settings">
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <FormsBeside>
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
      </FormsBeside>
    </WorkspaceSection>
  );
}
