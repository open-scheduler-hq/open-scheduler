/**
 * The session: the instance's status, then who is signed in, read once at the start and again
 * on `reload()`; the connection and both clients, made once per page. A reload never unmounts the pages under it.
 */
import type { ApiClient, Problem } from '@open-scheduler/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { type AiClient, type AppClient, createClients, type ProductsClient } from '../api/clients';
import { Connection } from '../api/connection';
import { problemOf, unwrap } from '../api/problems';
import type { SessionOut, StatusOut } from '../api/types';
import { bringTexts, pageTag } from '../i18n';
import { signInPath } from '../routing/next';

export interface SessionState {
  status: StatusOut;
  /** Null: signed out. */
  session: SessionOut | null;
  /** Read the status and the session again. */
  reload(): Promise<void>;
  /** After a sign-in, a sign-up, … : keep its CSRF token and read the session. */
  signedIn(answer: { csrf_token?: string | null }): Promise<void>;
  /** End the session at the server, then open the sign-in page (`stay`: stay on this page, signed out). */
  /**
   * Ends the session at the server; true once it ended (or had already). False when the server or the network
   * failed: the person is still signed in, and the caller says so.
   */
  signOut(options?: { stay?: boolean }): Promise<boolean>;
  /** Take a session the server answered with (`PUT /session/organization`). */
  adopt(session: SessionOut): void;
}

export interface ClientsState {
  app: AppClient;
  library: ApiClient;
  ai: AiClient;
  products: ProductsClient;
  connection: Connection;
}

interface Loading {
  status: StatusOut | null;
  session: SessionOut | null;
  /** Why the status couldn't be read; the start page offers to try again. */
  problem: Problem | null;
  /**
   * Where a page that needs a session goes once it ended here (a sign-out: `/sign-in`; an ended session: the sign-in
   * page coming back to where it was); null: the sign-in page coming back to the page itself.
   */
  exit: string | null;
}

const SessionContext = createContext<(Omit<SessionState, 'status'> & Loading) | null>(null);
const ClientsContext = createContext<ClientsState | null>(null);

/** Where the notice of an organization asking for a second factor is carried, as the router's state. */
export const NOTICE_SECOND_FACTOR = 'second_factor.setup_required';

/**
 * The organization the account's pages (`/settings/*`, `/welcome`) show and read: the session's current one when the
 * person is in it, else their first; null without a session or an organization.
 */
export function accountOrganization(session: SessionOut | null): string | null {
  if (session === null) return null;
  const ids = session.organizations.map((organization) => organization.id);
  const current = session.current_organization;
  return current && ids.includes(current) ? current : (ids[0] ?? null);
}

export function SessionProvider(props: { children: ReactNode; fetchImpl?: typeof fetch | undefined }) {
  const location = useLocation();
  const navigate = useNavigate();
  // The connection reads the router's location at the moment of a request: updated while rendering, before any page
  // under this provider renders or runs an effect, so a page's first request already names its organization.
  const here = useRef(location);
  here.current = location;
  const go = useRef(navigate);
  go.current = navigate;

  const [state, setState] = useState<Loading>({ status: null, session: null, problem: null, exit: null });
  /** Who this tab shows as signed in: a write refused for its CSRF token is sent again only for them. */
  const signedInAs = useRef<string | null>(null);

  const [{ clients, fetchSession }] = useState(() => {
    /**
     * The session, or null when there is none; the connection takes its CSRF token. It is given once the person's texts
     * are here, so that no page is drawn in the browser's language first. When they can't come, that is said over the
     * pages (i18n/localized.tsx).
     */
    const fetch = async (): Promise<SessionOut | null> => {
      try {
        const session = await unwrap(clients.app.GET('/v1/session'));
        connection.csrfToken = session.csrf_token;
        await bringTexts(pageTag(session.user.locale)).catch(() => undefined);
        return session;
      } catch (error) {
        const found = problemOf(error);
        if (found.problem.status !== 401) throw found;
        connection.csrfToken = null;
        return null;
      }
    };
    const read = async (): Promise<SessionOut | null> => {
      const session = await fetch();
      setState((before) => ({ ...before, session, exit: session ? null : before.exit }));
      return session;
    };
    const connection: Connection = new Connection(
      {
        signedOut(next) {
          setState((before) => ({ ...before, session: null, exit: signInPath(next) }));
          go.current(signInPath(next), { replace: true });
        },
        notMember() {
          void read().finally(() => go.current('/', { replace: true }));
        },
        noOrganization() {
          go.current('/welcome', { replace: true });
        },
        setupSecondFactor() {
          go.current('/settings/second-factor', { replace: true, state: { notice: NOTICE_SECOND_FACTOR } });
        },
        // Sent again only for the same person: after someone else signed in in another tab, this tab
        // takes their session and shows the refusal, and never writes in their name what was meant for the first.
        async sessionStale(): Promise<boolean> {
          const before: string | null = connection.csrfToken;
          const person = signedInAs.current;
          const session = await read().catch(() => null);
          return session !== null && session.csrf_token !== before && session.user.id === person;
        },
      },
      () => here.current,
    );
    const clients: ClientsState = { ...createClients(connection, props.fetchImpl), connection };
    return { clients, fetchSession: fetch };
  });
  // Like `here`: updated while rendering, before an account page under this provider sends its first request.
  clients.connection.accountOrganization = accountOrganization(state.session);
  signedInAs.current = state.session?.user.id ?? null;

  // The status and the session change in one update: a page that needs a session never sees the status without it
  // (it would send a signed-in person to the sign-in page and back).
  const reload = useCallback(async () => {
    try {
      const status = await unwrap(clients.app.GET('/v1/status'));
      const session = status.setup_required ? null : await fetchSession();
      setState((before) => ({ ...before, status, session, problem: null, exit: session ? null : before.exit }));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setState((before) => ({ ...before, problem: found.problem }));
    }
  }, [clients, fetchSession]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // once, StrictMode's second run included
    started.current = true;
    void reload();
  }, [reload]);

  const signedIn = useCallback(
    async (answer: { csrf_token?: string | null }) => {
      if (answer.csrf_token) clients.connection.csrfToken = answer.csrf_token;
      await reload();
    },
    [clients, reload],
  );

  const signOut = useCallback(
    async (options: { stay?: boolean } = {}) => {
      const answer = await clients.app.POST('/v1/auth/logout').catch(() => null);
      if (answer === null || !(answer.response.ok || answer.response.status === 401)) return false;
      clients.connection.csrfToken = null;
      setState((before) => ({ ...before, session: null, exit: options.stay ? null : '/sign-in' }));
      if (!options.stay) go.current('/sign-in', { replace: true });
      return true;
    },
    [clients],
  );

  const adopt = useCallback(
    (session: SessionOut) => {
      clients.connection.csrfToken = session.csrf_token;
      setState((before) => ({ ...before, session, exit: null }));
    },
    [clients],
  );

  const value = useMemo(
    () => ({ ...state, reload, signedIn, signOut, adopt }),
    [state, reload, signedIn, signOut, adopt],
  );
  return (
    <ClientsContext.Provider value={clients}>
      <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>
    </ClientsContext.Provider>
  );
}

/** The session while it may still be loading (the start gate). */
export function useSessionLoading() {
  const found = useContext(SessionContext);
  if (!found) throw new Error('useSessionLoading needs a SessionProvider above it');
  return found;
}

/** The session, once the status is read (every page is under the start gate). */
export function useSession(): SessionState {
  const { status, ...rest } = useSessionLoading();
  if (!status) throw new Error('useSession before the status was read');
  return { status, ...rest };
}

/** The session of a page that needs one (under `RequireSession`). */
export function useSignedIn(): SessionState & { session: SessionOut } {
  const state = useSession();
  if (!state.session) throw new Error('useSignedIn without a session');
  return state as SessionState & { session: SessionOut };
}

export function useClients(): ClientsState {
  const found = useContext(ClientsContext);
  if (!found) throw new Error('useClients needs a SessionProvider above it');
  return found;
}
