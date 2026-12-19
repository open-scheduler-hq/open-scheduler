/**
 * Who may see which pages: the setup screen until the installation is set up, the
 * sign-in pages for the signed out, everything else for the signed in; an organization's pages for its members.
 */
import { Fragment, useEffect, useRef } from 'react';
import { Navigate, Outlet, useLocation, useParams, useSearchParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { usePlugins } from '../plugins/load';
import { ShellProvider } from '../products/shell-data';
import {
  accountOrganization,
  NOTICE_SECOND_FACTOR,
  useClients,
  useSession,
  useSessionLoading,
  useSignedIn,
} from '../session/session';
import { Header } from '../shell/header';
import { useNarrow } from '../shell/narrow';
import { PhoneBar, Sidebar } from '../shell/sidebar';
import { safeNext, signInPath } from './next';

/** Until the installation is set up, every page is the setup screen. */
export function RequireStatus() {
  const { status } = useSession();
  const { pathname } = useLocation();
  if (status.setup_required && pathname !== '/setup') return <Navigate to="/setup" replace />;
  return <Outlet />;
}

/** Pages for the signed in: the signed out go to sign in, coming back here. */
export function RequireSession() {
  const { session, exit } = useSessionLoading();
  const { pathname, search } = useLocation();
  if (!session) return <Navigate to={exit ?? signInPath(`${pathname}${search}`)} replace />;
  return <Outlet />;
}

/** Pages for the signed out (sign in, sign up, forgot password): the signed in go where `next` says, or home. */
export function SignedOutOnly() {
  const { session } = useSession();
  const [search] = useSearchParams();
  if (session) return <Navigate to={safeNext(search.get('next'))} replace />;
  return <Outlet />;
}

/** `/`: the session's current organization, else the first, else the welcome page. */
export function Home() {
  const { session } = useSignedIn();
  const target = accountOrganization(session);
  return <Navigate to={target ? `/o/${encodeURIComponent(target)}` : '/welcome'} replace />;
}

/**
 * An organization's pages: only its members' (others see the not-found page), keyed by it so they read again when
 * it changes; entering it makes it the session's current one, once, and loads its plugins' UI and texts. Its shell
 * (the products, the navigation) is read once for all its pages.
 */
export function OrganizationLayout() {
  const { org = '' } = useParams();
  const { session, adopt } = useSignedIn();
  const { app } = useClients();
  const member = session.organizations.some((organization) => organization.id === org);
  const switched = useRef<string | null>(null);
  usePlugins(member ? org : null);

  useEffect(() => {
    if (!member || org === session.current_organization || switched.current === org) return;
    switched.current = org;
    unwrap(app.PUT('/v1/session/organization', { body: { organization_id: org } })).then(adopt, () => undefined);
  }, [app, adopt, member, org, session.current_organization]);

  if (!member) return <NotFound />;
  if (session.second_factor_required) {
    return <Navigate to="/settings/second-factor" replace state={{ notice: NOTICE_SECOND_FACTOR }} />;
  }
  return (
    <Fragment key={org}>
      <ShellProvider organization={org}>
        <OrganizationShell organization={org} />
      </ShellProvider>
    </Fragment>
  );
}

/** The header, the navigation (a sidebar, or on a phone a bar at the bottom) and the page (M10 spec §2.4). */
function OrganizationShell(props: { organization: string }) {
  const narrow = useNarrow();
  return (
    <>
      <Header organization={props.organization} products />
      <div className="shell">
        {!narrow && <Sidebar />}
        <div className="shell-main">
          <Outlet />
        </div>
      </div>
      {narrow && <PhoneBar />}
    </>
  );
}

/** The notices a navigation may carry (the router's state): only these are shown. */
const NOTICES = new Set([NOTICE_SECOND_FACTOR]);

/** The pages of the account (`/settings/*`, `/welcome`), which belong to no organization. */
export function AccountLayout() {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const { state } = useLocation();
  const notice = (state as { notice?: unknown } | null)?.notice;
  const organization = accountOrganization(session);
  return (
    <>
      <Header organization={organization} />
      {typeof notice === 'string' && NOTICES.has(notice) && (
        <div className="notice" role="status">
          {t(notice)}
        </div>
      )}
      <Outlet />
    </>
  );
}
