/**
 * A workspace's admin area (`/o/<id>/admin/advanced/workspaces/<workspace>/…`): a way back to
 * the workspaces, then the workspace's own navigation headed by its name (its settings, tree, booking types, quotas,
 * blocked periods, assignments, data, QR codes, and its plugins' workspace panels), then the open section. The workspace and
 * whether the person administers it are read once here, for every section (`useWorkspaceAdmin`). A workspace that's
 * gone, or that the person may not view, says so instead.
 */
import { createContext, type ReactNode, useContext, useState } from 'react';
import { Link, NavLink, Outlet, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { readCatalog } from './catalog';
import { useAdminAccess } from './layout';
import { useRereadOnForbidden } from './refusal';

/** The workspace's sections, by their path under its own (`''`: its settings). */
export const WORKSPACE_SECTIONS: readonly { path: string; label: string }[] = [
  { path: '', label: 'app.workspaceAdmin.settings' },
  { path: 'tree', label: 'app.workspaceAdmin.tree' },
  { path: 'booking-types', label: 'app.workspaceAdmin.bookingTypes' },
  { path: 'quotas', label: 'app.workspaceAdmin.quotas' },
  { path: 'blocked-periods', label: 'app.workspaceAdmin.blockedPeriods' },
  { path: 'assignments', label: 'app.workspaceAdmin.assignments' },
  { path: 'data', label: 'app.workspaceAdmin.data' },
  { path: 'qr', label: 'app.workspaceAdmin.qr' },
];

export interface WorkspaceAdmin {
  workspace: WorkspaceOut;
  /** Whether the person has `workspace.admin` in it (its actions say `admin`). */
  admin: boolean;
  /** The workspace's own path: `/o/<org>/admin/advanced/workspaces/<id>`. */
  base: string;
  /** Read the workspace (and what the person may do in it) again. */
  reload(): void;
  /** Take `workspace` as it now stands (a save's answer), so the navigation shows its new name. */
  replace(workspace: WorkspaceOut): void;
}

const WorkspaceContext = createContext<WorkspaceAdmin | null>(null);

export function useWorkspaceAdmin(): WorkspaceAdmin {
  const found = useContext(WorkspaceContext);
  if (!found) throw new Error('useWorkspaceAdmin needs WorkspaceAdminLayout');
  return found;
}

/** A section's page: its name as the heading, and the tab saying whose section it is. */
export function WorkspaceSection(props: { label: string; children?: ReactNode }) {
  const { t } = useI18n();
  const { workspace } = useWorkspaceAdmin();
  const title = t(props.label);
  return (
    <Page title={title} documentTitle={t('app.workspaceAdmin.tab', { section: title, workspace: workspace.name })}>
      {props.children}
    </Page>
  );
}

/** "Your roles don't let you view this workspace: give yourself a role in it under Assignments.", linked for those
 * who may open Assignments. */
function CantView() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { scope } = useAdminAccess();
  const marker = '\u0000';
  const [before = '', after = ''] = t('app.adminWorkspaces.cantView', { assignments: marker }).split(marker);
  return (
    <p>
      {before}
      {scope.tenant ? (
        <Link to={`/o/${org}/admin/assignments`}>{t('app.admin.assignments')}</Link>
      ) : (
        t('app.admin.assignments')
      )}
      {after}
    </p>
  );
}

export function WorkspaceAdminLayout() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '', workspace: id = '' } = useParams();
  const { panelsFor } = usePlugins(org);
  const read = useApi(
    (signal) =>
      unwrap(library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: id } }, signal })),
    [library, id],
  );
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const [saved, setSaved] = useState<WorkspaceOut | null>(null);
  const workspace = saved?.id === id ? saved : read.data;
  const base = `/o/${org}/admin/advanced/workspaces/${id}`;
  const all = (
    <p className="back-link">
      <Link to={`/o/${org}/admin/advanced/workspaces`}>{t('app.adminWorkspaces.all')}</Link>
    </p>
  );

  if (read.problem?.status === 404) {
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
  if (!workspace || !catalog.data) {
    return (
      <main className="page">
        <Loaded
          loading={read.problem === null && catalog.problem === null}
          problem={read.problem ?? catalog.problem}
          reload={() => {
            read.reload();
            catalog.reload();
          }}
        >
          {null}
        </Loaded>
      </main>
    );
  }

  const value: WorkspaceAdmin = {
    workspace,
    admin: catalog.data.actions[id]?.includes('admin') ?? false,
    base,
    reload: () => {
      setSaved(null);
      read.reload();
      catalog.reload();
    },
    replace: setSaved,
  };
  return (
    <WorkspaceContext.Provider value={value}>
      <div className="workspace-admin">
        {all}
        <nav className="workspace-nav" aria-label={workspace.name}>
          <h2>{workspace.name}</h2>
          <ul>
            {WORKSPACE_SECTIONS.map((section) => (
              <li key={section.path}>
                <NavLink to={section.path ? `${base}/${section.path}` : base} end={section.path === ''}>
                  {t(section.label)}
                </NavLink>
              </li>
            ))}
            {panelsFor('workspace').map((panel) => (
              <li key={panel.id}>
                <NavLink to={`${base}/panels/${encodeURIComponent(panel.id)}`}>{keyOrText(t, panel.title)}</NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <Outlet />
      </div>
    </WorkspaceContext.Provider>
  );
}
