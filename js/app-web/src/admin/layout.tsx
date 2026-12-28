/**
 * The admin areas, each a side navigation beside the open section, as the settings
 * are: an organization's (`/o/<id>/admin/…`) for those the library allows what a section needs there, and the
 * instance's (`/admin/…`) for instance admins; anyone else gets a sentence saying who may open it, or the not-found
 * page, as the server's 403 would. Admins of only some workspaces open the organization's area too, and see only its
 * Workspaces.
 */
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { createContext, type ReactNode, useContext } from 'react';
import { Link, Navigate, Outlet, useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { useSignedIn } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Main, Page } from '../ui/page';
import { Sections } from '../ui/sections';
import { type AdminScope, useAdminScope } from './use-me';

/** The navigation's groups, in order: twelve links in one list are hard to scan. */
export type SectionGroup = 'products' | 'people' | 'advanced' | 'integrations';

const GROUPS: readonly SectionGroup[] = ['products', 'people', 'advanced', 'integrations'];

export interface AdminSection {
  path: string;
  label: string;
  /** What the section needs: `tenant.admin`, or `workspace.admin` in any workspace. */
  needs: 'tenant.admin' | 'workspace.admin';
  group: SectionGroup;
}

/** The organization's sections, by their path under `/o/<id>/admin/`, in their groups' order. */
export const ORGANIZATION_SECTIONS: readonly AdminSection[] = [
  { path: 'products', label: 'app.admin.products', needs: 'tenant.admin', group: 'products' },
  { path: 'organization', label: 'app.admin.organization', needs: 'tenant.admin', group: 'people' },
  { path: 'members', label: 'app.admin.members', needs: 'tenant.admin', group: 'people' },
  { path: 'groups', label: 'app.admin.groups', needs: 'tenant.admin', group: 'people' },
  { path: 'roles', label: 'app.admin.roles', needs: 'tenant.admin', group: 'people' },
  { path: 'assignments', label: 'app.admin.assignments', needs: 'tenant.admin', group: 'people' },
  // Advanced (M10 spec §2.5): the screens a product's own pages are built on.
  { path: 'advanced/workspaces', label: 'app.admin.workspaces', needs: 'workspace.admin', group: 'advanced' },
  { path: 'advanced/resource-types', label: 'app.admin.resourceTypes', needs: 'tenant.admin', group: 'advanced' },
  { path: 'advanced/resources', label: 'app.admin.resources', needs: 'tenant.admin', group: 'advanced' },
  { path: 'advanced/calendars', label: 'app.admin.calendars', needs: 'tenant.admin', group: 'advanced' },
  { path: 'webhooks', label: 'app.admin.webhooks', needs: 'tenant.admin', group: 'integrations' },
  { path: 'ai', label: 'app.admin.ai', needs: 'tenant.admin', group: 'integrations' },
  { path: 'plugins', label: 'app.admin.plugins', needs: 'tenant.admin', group: 'integrations' },
  { path: 'data', label: 'app.admin.data', needs: 'tenant.admin', group: 'integrations' },
];

/** The instance's sections, by their path under `/admin/`. */
export const INSTANCE_SECTIONS: readonly { path: string; label: string }[] = [
  { path: 'settings', label: 'app.instance.settings' },
  { path: 'email', label: 'app.instance.email' },
  { path: 'ai', label: 'app.instance.ai' },
  { path: 'sign-in', label: 'app.instance.signIn' },
  { path: 'organizations', label: 'app.instance.organizations' },
  { path: 'users', label: 'app.instance.users' },
];

interface AdminAccess {
  /** Read again whether the person may administer (a section was refused: they may have lost the role). */
  reread(): void;
  /** Whom they administer: the organization, or some of its workspaces. */
  scope: AdminScope;
}

const AccessContext = createContext<AdminAccess>({
  reread: () => undefined,
  scope: { tenant: true, workspaces: [] },
});

export function useAdminAccess(): AdminAccess {
  return useContext(AccessContext);
}

/** Whether `scope` opens `section`. */
function opens(scope: AdminScope, section: AdminSection): boolean {
  return scope.tenant || (section.needs === 'workspace.admin' && scope.workspaces.length > 0);
}

/** An organization section, for the organization's admins only (decision 3): others read who may open it. */
export function TenantOnly(props: { children: ReactNode }) {
  const { scope } = useAdminAccess();
  return scope.tenant ? props.children : <OnlyAdmins />;
}

/** In the place of what only the organization's admins may open. */
export function OnlyAdmins() {
  const { t } = useI18n();
  return <Refused text={t('app.admin.onlyAdmins')} />;
}

/** Who may open it, and the way on, as where there's no such page. */
function Refused(props: { text: string }) {
  const { t } = useI18n();
  return (
    <Page title={t('app.admin.title')}>
      <Typography sx={{ mb: 2 }}>{props.text}</Typography>
      <Button component={Link} to="/">
        {t('app.notFound.home')}
      </Button>
    </Page>
  );
}

/** The area's first section that the person may open. */
export function AdminIndex() {
  const { scope } = useAdminAccess();
  return <Navigate to={scope.tenant ? 'organization' : 'advanced/workspaces'} replace />;
}

export function OrganizationAdminLayout() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { session } = useSignedIn();
  const access = useAdminScope(org);
  const { scope } = access;
  if (scope === null) {
    return (
      <Main>
        <Loaded loading={access.problem === null} problem={access.problem} reload={access.reread}>
          {null}
        </Loaded>
      </Main>
    );
  }
  if (!scope.tenant && scope.workspaces.length === 0) {
    return <Refused text={t('app.admin.onlyAnyAdmins')} />;
  }
  const base = `/o/${encodeURIComponent(org)}/admin`;
  const groups = GROUPS.map((group) => ({
    title: t(`app.admin.group.${group}`),
    links: ORGANIZATION_SECTIONS.filter((section) => section.group === group && opens(scope, section)).map(
      (section) => ({ to: `${base}/${section.path}`, label: t(section.label) }),
    ),
  })).filter((group) => group.links.length > 0);
  return (
    <AccessContext.Provider value={{ reread: access.reread, scope }}>
      <Sections
        label={t('app.admin.title')}
        title={session.organizations.find((item) => item.id === org)?.name ?? ''}
        groups={groups}
      >
        <Outlet />
      </Sections>
    </AccessContext.Provider>
  );
}

export function InstanceAdminLayout() {
  const { t } = useI18n();
  const { session } = useSignedIn();
  if (!session.instance_admin) return <NotFound />;
  const links = INSTANCE_SECTIONS.map((section) => ({ to: `/admin/${section.path}`, label: t(section.label) }));
  return (
    <Sections label={t('app.instance.title')} title={t('app.instance.title')} groups={[{ links }]}>
      <Outlet />
    </Sections>
  );
}
