/**
 * The page's connection to both APIs: the CSRF token, in memory only; which organization a
 * request acts in, read from the page's address at the moment of the request; and what the app does about an answer
 * that isn't a page's to show (the session ended, the person left the organization, …).
 */
import type { Problem } from '@open-scheduler/core';

export const CSRF_HEADER = 'X-CSRF-Token';
export const ORGANIZATION_HEADER = 'X-Open-Scheduler-Organization';

export interface ConnectionEvents {
  /** The session ended: go to the sign-in page, which comes back to `next` (a path of the app). */
  signedOut(next: string): void;
  /** The person isn't a member of the page's organization (any more): reread the session and go to `/`. */
  notMember(): void;
  /** The person belongs to no organization. */
  noOrganization(): void;
  /** The organization asks for a second factor before anything else. */
  setupSecondFactor(): void;
  /** Reread `/session` (another tab signed in or out); true when the CSRF token changed. */
  sessionStale(): Promise<boolean>;
}

/** Where the page is: the router's location, or `window.location`. */
export type Here = () => { pathname: string; search: string };

/** What the client does with an answer: send the request again, nothing (the connection acted), or show it. */
export type Answer = 'retry' | 'handled' | 'caller';

const ORGANIZATION_PAGE = /^\/o\/([^/]+)/;
/**
 * The app's routes that act in an organization, the QR codes' included (M8 part E: a person in two organizations gets
 * the page's); every other app route must never carry the header (part C, M1).
 */
const APP_ORGANIZATION_ROUTES =
  /^\/api\/app\/v1\/(organization|products|me\/notifications|qr\.svg$|qr-sheet\.svg$)(\/|$)/;
const APP_API = /^\/api\/app\//;
/** The pages that need no session: a 401 there is the page's to show. */
const PUBLIC_PAGES =
  /^\/(setup|sign-in|sign-up|forgot-password|reset-password|verify-email|invitation|book|visit)(\/|$)/;
/** The 401s that mean the session is gone; any other 401 (a mistyped password, an expired step) is the caller's. */
const SESSION_ENDED = new Set(['auth.required', 'unauthenticated']);

export class Connection {
  /** This session's CSRF token, from `/session` or a sign-in; null when unknown. Never stored anywhere else. */
  get csrfToken(): string | null {
    return this.#token;
  }

  set csrfToken(token: string | null) {
    this.#token = token;
    if (token !== null) this.#signedOut = false; // a new session: its end redirects again
  }

  /**
   * The organization an account page (`/settings/*`, `/welcome`) shows: this tab's copy of the session's current one,
   * kept by the session. Named on requests when the address names none, so another tab moving the server's current
   * organization can't change what this tab reads or writes.
   */
  accountOrganization: string | null = null;

  /** Who this tab is signed in as: nothing is written in their name for somebody else. */
  #person: string | null = null;

  #token: string | null = null;
  #signedOut = false;
  #leftOrganization: string | null = null;
  #stale: Promise<boolean> | null = null;

  constructor(
    private readonly events: ConnectionEvents,
    private readonly here: Here,
  ) {}

  get person(): string | null {
    return this.#person;
  }

  /** Takes a session, or its end: whose it is and its token together, so that neither goes with somebody else's. */
  takes(session: { user: { id: string }; csrf_token: string } | null): void {
    this.csrfToken = session?.csrf_token ?? null;
    this.#person = session?.user.id ?? null;
  }

  /** The organization in the page's address (`/o/<id>/…`), or null. */
  organization(): string | null {
    const found = ORGANIZATION_PAGE.exec(this.here().pathname)?.[1];
    if (!found) return null;
    try {
      return decodeURIComponent(found);
    } catch {
      return null;
    }
  }

  /**
   * The headers of a request to `path` (the URL's path, `/api/app/v1/…` or `/api/v1/…`); without one, a library
   * request (core's `getHeaders`, which doesn't see the URL).
   */
  headers(path?: string): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.#token !== null) headers[CSRF_HEADER] = this.#token;
    const organization = this.organization() ?? this.accountOrganization;
    const scoped = path === undefined || !APP_API.test(path) || APP_ORGANIZATION_ROUTES.test(path);
    if (organization !== null && scoped) headers[ORGANIZATION_HEADER] = organization;
    return headers;
  }

  /**
   * Act on a refused answer (`problem` null when its body is none): fed by both clients and by the elements' errors.
   * `retried`: the request was already sent again once.
   */
  async answered(status: number, problem: Problem | null, retried = false): Promise<Answer> {
    const code = problem?.code ?? null;
    if (status === 401 && (code === null || SESSION_ENDED.has(code))) {
      const { pathname, search } = this.here();
      if (PUBLIC_PAGES.test(pathname)) return 'caller';
      this.takes(null);
      if (!this.#signedOut) {
        this.#signedOut = true;
        this.events.signedOut(`${pathname}${search}`);
      }
      return 'handled';
    }
    if (status !== 403 || code === null) return 'caller';
    switch (code) {
      case 'csrf.failed': {
        if (retried) return 'caller';
        this.#stale ??= this.events.sessionStale().finally(() => {
          this.#stale = null;
        });
        return (await this.#stale) ? 'retry' : 'caller';
      }
      case 'organization.not_member': {
        const organization = this.organization() ?? this.accountOrganization ?? '';
        if (this.#leftOrganization !== organization) {
          this.#leftOrganization = organization;
          this.events.notMember();
        }
        return 'handled';
      }
      case 'organization.none':
        this.events.noOrganization();
        return 'handled';
      case 'second_factor.setup_required':
        this.events.setupSecondFactor();
        return 'handled';
      default:
        return 'caller';
    }
  }
}
