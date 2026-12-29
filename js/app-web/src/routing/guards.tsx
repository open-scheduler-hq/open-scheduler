/**
 * Who may see which pages: the setup screen until the installation is set up, the
 * sign-in pages for the signed out, everything else for the signed in; an organization's pages for its members.
 */
import Alert from '@mui/material/Alert';
import { Fragment, useEffect, useRef } from 'react';
import { Navigate, Outlet, useLocation, useParams, useSearchParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { DetailsOver } from '../pages/details-over';
import { NotFound } from '../pages/not-found';
import { usePlugins } from '../plugins/load';
import { Ahead } from '../products/ahead';
import { ShellProvider } from '../products/shell-data';
import {
  accountOrganization,
  NOTICE_SECOND_FACTOR,
  useClients,
  useSession,
  useSessionLoading,
  useSignedIn,
} from '../session/session';
import { OutsideFrame, SignedInFrame } from '../shell/frame';
import { Spoken } from '../ui/spoken';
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
 * The pages of the signed in: an organization's (`/o/:org/*`) and the account's (`/settings/*`, `/admin/*`), around
 * which the session's current organization shows. One frame for all of them, so that the navigation stays where it is
 * from one to the other, its data (the shell) read once. An organization's pages are only its members' (others see the
 * not-found page); entering one makes it the session's current one, once, and loads its plugins' UI and texts.
 */
export function SignedInLayout() {
  const { org } = useParams();
  const { session, adopt } = useSignedIn();
  const { app } = useClients();
  const member = session.organizations.some((organization) => organization.id === org);
  const switched = useRef<string | null>(null);
  usePlugins(member && org ? org : null);

  useEffect(() => {
    if (!org) switched.current = null; // on the account's pages: the next one entered is tried, also the same
    if (!org || !member || org === session.current_organization || switched.current === org) return;
    switched.current = org;
    unwrap(app.PUT('/v1/session/organization', { body: { organization_id: org } })).then(adopt, () => undefined);
  }, [app, adopt, member, org, session.current_organization]);

  if (org !== undefined && !member) {
    return (
      <OutsideFrame>
        <NotFound />
      </OutsideFrame>
    );
  }
  if (org !== undefined && session.second_factor_required) {
    return <Navigate to="/settings/second-factor" replace state={{ notice: NOTICE_SECOND_FACTOR }} />;
  }
  const organization = org ?? accountOrganization(session);
  return (
    // Until the second factor it wants is set up, an organization answers nothing: there's nowhere to go in it.
    <ShellProvider organization={session.second_factor_required ? null : organization}>
      <SignedInFrame organization={organization} />
      {org !== undefined && <DetailsOver key={org} organization={org} />}
      {org !== undefined && <Ahead />}
    </ShellProvider>
  );
}

/** An organization's pages, drawn anew for another one, so they read again. */
export function OrganizationLayout() {
  const { org } = useParams();
  return (
    <Fragment key={org}>
      <Outlet />
    </Fragment>
  );
}

/** The notices a navigation may carry (the router's state): only these are shown. */
const NOTICES = new Set([NOTICE_SECOND_FACTOR]);

/** Over the account's pages: what the navigation that led there says. */
export function AccountLayout() {
  const { t } = useI18n();
  const { state } = useLocation();
  const notice = (state as { notice?: unknown } | null)?.notice;
  return (
    <>
      {typeof notice === 'string' && NOTICES.has(notice) && (
        <Alert severity="info" role="status" sx={{ borderRadius: 0 }}>
          <Spoken>{t(notice)}</Spoken>
        </Alert>
      )}
      <Outlet />
    </>
  );
}
