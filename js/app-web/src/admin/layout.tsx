/**
 * The admin areas (part G plan, decisions 1 and 2), each a side navigation beside the open section, as the settings
 * are: an organization's (`/o/<id>/admin/…`) for those the library allows what a section needs there, and the
 * instance's (`/admin/…`) for instance admins; anyone else gets a sentence saying who may open it, or the not-found
 * page, as the server's 403 would.
 */
import { createContext, useContext } from 'react';
import { NavLink, Outlet, useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { useSignedIn } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { useTenantAdmin } from './use-me';

/** The navigation's groups, in order (part H1 plan, decision 3): twelve links in one list are hard to scan. */
export type SectionGroup = 'people' | 'scheduling' | 'integrations';

const GROUPS: readonly SectionGroup[] = ['people', 'scheduling', 'integrations'];

export interface AdminSection {
  path: string;
  label: string;
  /** What the section needs in the organization (part H2 adds a workspace's sections, which need `workspace.admin`). */
  needs: 'tenant.admin';
  group: SectionGroup;
}

/** The organization's sections, by their path under `/o/<id>/admin/`, in their groups' order. */
export const ORGANIZATION_SECTIONS: readonly AdminSection[] = [
  { path: 'organization', label: 'app.admin.organization', needs: 'tenant.admin', group: 'people' },
  { path: 'members', label: 'app.admin.members', needs: 'tenant.admin', group: 'people' },
  { path: 'groups', label: 'app.admin.groups', needs: 'tenant.admin', group: 'people' },
  { path: 'roles', label: 'app.admin.roles', needs: 'tenant.admin', group: 'people' },
  { path: 'assignments', label: 'app.admin.assignments', needs: 'tenant.admin', group: 'people' },
  { path: 'workspaces', label: 'app.admin.workspaces', needs: 'tenant.admin', group: 'scheduling' },
  { path: 'resource-types', label: 'app.admin.resourceTypes', needs: 'tenant.admin', group: 'scheduling' },
  { path: 'resources', label: 'app.admin.resources', needs: 'tenant.admin', group: 'scheduling' },
  { path: 'calendars', label: 'app.admin.calendars', needs: 'tenant.admin', group: 'scheduling' },
  { path: 'webhooks', label: 'app.admin.webhooks', needs: 'tenant.admin', group: 'integrations' },
  { path: 'plugins', label: 'app.admin.plugins', needs: 'tenant.admin', group: 'integrations' },
  { path: 'data', label: 'app.admin.data', needs: 'tenant.admin', group: 'integrations' },
];

/** The instance's sections, by their path under `/admin/`. */
export const INSTANCE_SECTIONS: readonly { path: string; label: string }[] = [
  { path: 'settings', label: 'app.instance.settings' },
  { path: 'email', label: 'app.instance.email' },
  { path: 'sign-in', label: 'app.instance.signIn' },
  { path: 'organizations', label: 'app.instance.organizations' },
  { path: 'users', label: 'app.instance.users' },
];

interface AdminAccess {
  /** Read again whether the person may administer (a section was refused: they may have lost the role). */
  reread(): void;
}

const AccessContext = createContext<AdminAccess>({ reread: () => undefined });

export function useAdminAccess(): AdminAccess {
  return useContext(AccessContext);
}

export function OrganizationAdminLayout() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { session } = useSignedIn();
  const access = useTenantAdmin(org);
  if (access.admin === null) {
    return (
      <main className="page">
        <Loaded loading={access.problem === null} problem={access.problem} reload={access.reread}>
          {null}
        </Loaded>
      </main>
    );
  }
  if (!access.admin) {
    return (
      <Page title={t('app.admin.title')}>
        <p>{t('app.admin.onlyAdmins')}</p>
      </Page>
    );
  }
  const base = `/o/${encodeURIComponent(org)}/admin`;
  return (
    <AccessContext.Provider value={{ reread: access.reread }}>
      <div className="settings admin">
        <nav className="settings-nav" aria-label={t('app.admin.title')}>
          <h2>{session.organizations.find((item) => item.id === org)?.name}</h2>
          {GROUPS.map((group) => (
            <div key={group} className="settings-nav-group">
              <h3 id={`admin-group-${group}`}>{t(`app.admin.group.${group}`)}</h3>
              <ul aria-labelledby={`admin-group-${group}`}>
                {ORGANIZATION_SECTIONS.filter((section) => section.group === group).map((section) => (
                  <li key={section.path}>
                    <NavLink to={`${base}/${section.path}`}>{t(section.label)}</NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="settings-body">
          <Outlet />
        </div>
      </div>
    </AccessContext.Provider>
  );
}

export function InstanceAdminLayout() {
  const { t } = useI18n();
  const { session } = useSignedIn();
  if (!session.instance_admin) return <NotFound />;
  return (
    <div className="settings admin">
      <nav className="settings-nav" aria-label={t('app.instance.title')}>
        <h2>{t('app.instance.title')}</h2>
        <ul>
          {INSTANCE_SECTIONS.map((section) => (
            <li key={section.path}>
              <NavLink to={`/admin/${section.path}`}>{t(section.label)}</NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings-body">
        <Outlet />
      </div>
    </div>
  );
}
