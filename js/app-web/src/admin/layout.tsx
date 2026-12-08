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

export interface AdminSection {
  path: string;
  label: string;
  /** What the section needs in the organization (part H adds `workspace.admin` sections). */
  needs: 'tenant.admin';
}

/** The organization's sections, by their path under `/o/<id>/admin/`. */
export const ORGANIZATION_SECTIONS: readonly AdminSection[] = [
  { path: 'organization', label: 'app.admin.organization', needs: 'tenant.admin' },
  { path: 'members', label: 'app.admin.members', needs: 'tenant.admin' },
  { path: 'groups', label: 'app.admin.groups', needs: 'tenant.admin' },
  { path: 'roles', label: 'app.admin.roles', needs: 'tenant.admin' },
  { path: 'assignments', label: 'app.admin.assignments', needs: 'tenant.admin' },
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
          <ul>
            {ORGANIZATION_SECTIONS.map((section) => (
              <li key={section.path}>
                <NavLink to={`${base}/${section.path}`}>{t(section.label)}</NavLink>
              </li>
            ))}
          </ul>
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

/** A section not built yet: its heading only (replaced task by task). */
export function AdminPlaceholder(props: { label: string }) {
  const { t } = useI18n();
  return <Page title={t(props.label)} />;
}
