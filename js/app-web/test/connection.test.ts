import type { Problem } from '@open-scheduler/core';
import { describe, expect, it, vi } from 'vitest';
import { Connection } from '../src/api/connection';

const ORG = 'X-Open-Scheduler-Organization';
const CSRF = 'X-CSRF-Token';

function problem(status: number, code: string): Problem {
  return { status, title: '', code, detail: code, params: {} };
}

/** A connection on the page `start`; `go` moves the page, as the router would. */
function setup(start = '/o/a/w/b?view=list') {
  let here = new URL(start, 'http://app.test');
  const events = {
    signedOut: vi.fn(),
    notMember: vi.fn(),
    noOrganization: vi.fn(),
    setupSecondFactor: vi.fn(),
    sessionStale: vi.fn(async () => true),
  };
  const connection = new Connection(events, () => ({ pathname: here.pathname, search: here.search }));
  return {
    connection,
    events,
    go(path: string) {
      here = new URL(path, 'http://app.test');
    },
  };
}

describe('the headers', () => {
  it("name the page's organization on library requests and the app's organization routes only", () => {
    const { connection } = setup();
    connection.csrfToken = 'token-1';
    const both = { [CSRF]: 'token-1', [ORG]: 'a' };
    expect(connection.headers('/api/v1/workspaces')).toEqual(both);
    expect(connection.headers()).toEqual(both); // core's getHeaders: always the library
    for (const path of [
      '/api/app/v1/organization',
      '/api/app/v1/organization/members',
      '/api/app/v1/organization/members/u-1',
      '/api/app/v1/me/notifications',
      '/api/app/v1/qr.svg',
      '/api/app/v1/qr-sheet.svg',
      '/api/app/v1/products', // an organization's products (M10)
      '/api/app/v1/products/shelf.desks/wizard',
    ]) {
      expect(connection.headers(path), path).toEqual(both);
    }
    for (const path of [
      '/api/app/v1/session',
      '/api/app/v1/session/organization',
      '/api/app/v1/auth/logout',
      '/api/app/v1/me',
      '/api/app/v1/me/tokens',
      '/api/app/v1/organizations',
      '/api/app/v1/qr.svgx',
      '/api/app/v1/productsx',
      '/api/app/v1/sample-organization', // the instance's, not an organization's
    ]) {
      expect(connection.headers(path), path).toEqual({ [CSRF]: 'token-1' });
    }
  });

  it('name no organization on a page outside one', () => {
    const { connection } = setup('/settings/profile');
    connection.csrfToken = 'token-1';
    expect(connection.organization()).toBeNull();
    expect(connection.headers('/api/v1/workspaces')).toEqual({ [CSRF]: 'token-1' });
    expect(connection.headers('/api/app/v1/organization/members')).toEqual({ [CSRF]: 'token-1' });
  });

  it("name the organization an account page shows, which the page's address doesn't", () => {
    const { connection, go } = setup('/settings/profile');
    connection.csrfToken = 'token-1';
    connection.accountOrganization = 'b';
    expect(connection.headers('/api/v1/workspaces')).toEqual({ [CSRF]: 'token-1', [ORG]: 'b' });
    expect(connection.headers('/api/app/v1/me/notifications')).toEqual({ [CSRF]: 'token-1', [ORG]: 'b' });
    expect(connection.headers('/api/app/v1/me')).toEqual({ [CSRF]: 'token-1' });
    go('/o/a/approvals');
    expect(connection.headers('/api/v1/workspaces')).toEqual({ [CSRF]: 'token-1', [ORG]: 'a' });
  });

  it("read the page at the moment of the request, so a page's first request names its organization", () => {
    const { connection, go } = setup('/o/a');
    expect(connection.headers()).toEqual({ [ORG]: 'a' }); // before any effect ran: no token yet
    go('/o/c/approvals');
    expect(connection.headers()).toEqual({ [ORG]: 'c' });
    go('/o/');
    expect(connection.headers()).toEqual({});
  });
});

describe('the answers', () => {
  it('end the session once for several 401s at once, with the page to come back to', async () => {
    const { connection, events } = setup();
    connection.csrfToken = 'token-1';
    const answers = await Promise.all([
      connection.answered(401, problem(401, 'auth.required')),
      connection.answered(401, problem(401, 'unauthenticated')),
      connection.answered(401, null),
    ]);
    expect(answers).toEqual(['handled', 'handled', 'handled']);
    expect(events.signedOut).toHaveBeenCalledTimes(1);
    expect(events.signedOut).toHaveBeenCalledWith('/o/a/w/b?view=list');
    expect(connection.csrfToken).toBeNull();
    connection.csrfToken = 'token-2'; // signed in again
    await connection.answered(401, problem(401, 'auth.required'));
    expect(events.signedOut).toHaveBeenCalledTimes(2);
  });

  it("leave other 401s to the caller: they aren't the session's end", async () => {
    const { connection, events } = setup();
    connection.csrfToken = 'token-1';
    for (const code of ['auth.invalid', 'second_factor.expired', 'oidc.expired', 'password.wrong']) {
      expect(await connection.answered(401, problem(401, code)), code).toBe('caller');
    }
    expect(events.signedOut).not.toHaveBeenCalled();
    expect(connection.csrfToken).toBe('token-1');
  });

  it('never send a page that needs no session to the sign-in page', async () => {
    const pages = ['/sign-in?next=/o/a', '/sign-in/second-factor', '/setup', '/invitation', '/reset-password'];
    for (const page of [...pages, '/book', '/visit']) {
      const { connection, events } = setup(page);
      expect(await connection.answered(401, problem(401, 'auth.required')), page).toBe('caller');
      expect(events.signedOut).not.toHaveBeenCalled();
    }
  });

  it('reread the session after a refused CSRF token, retry once, then leave it to the caller', async () => {
    const { connection, events } = setup();
    expect(await connection.answered(403, problem(403, 'csrf.failed'))).toBe('retry');
    expect(events.sessionStale).toHaveBeenCalledTimes(1);
    expect(await connection.answered(403, problem(403, 'csrf.failed'), true)).toBe('caller');
    expect(events.sessionStale).toHaveBeenCalledTimes(1);
    expect(events.signedOut).not.toHaveBeenCalled();
  });

  it('reread the session once for several refused tokens at once, and not retry when the token is the same', async () => {
    const { connection, events } = setup();
    events.sessionStale.mockImplementation(async () => false);
    const answers = await Promise.all([
      connection.answered(403, problem(403, 'csrf.failed')),
      connection.answered(403, problem(403, 'csrf.failed')),
    ]);
    expect(answers).toEqual(['caller', 'caller']);
    expect(events.sessionStale).toHaveBeenCalledTimes(1);
  });

  it('leave an organization the person was removed from once per organization', async () => {
    const { connection, events, go } = setup();
    expect(await connection.answered(403, problem(403, 'organization.not_member'))).toBe('handled');
    await connection.answered(403, problem(403, 'organization.not_member'));
    expect(events.notMember).toHaveBeenCalledTimes(1);
    go('/o/c');
    await connection.answered(403, problem(403, 'organization.not_member'));
    expect(events.notMember).toHaveBeenCalledTimes(2);
  });

  it('send a person without an organization to the welcome page', async () => {
    const { connection, events } = setup('/');
    expect(await connection.answered(403, problem(403, 'organization.none'))).toBe('handled');
    expect(events.noOrganization).toHaveBeenCalledTimes(1);
  });

  it('send a person whose organization asks for a second factor to set one up', async () => {
    const { connection, events } = setup();
    expect(await connection.answered(403, problem(403, 'second_factor.setup_required'))).toBe('handled');
    expect(events.setupSecondFactor).toHaveBeenCalledTimes(1);
  });

  it('leave every other refusal to the caller', async () => {
    const { connection, events } = setup();
    for (const [status, code] of [
      [403, 'permission.denied'],
      [403, 'reauth.required'],
      [404, 'not_found'],
      [409, 'booking.conflict'],
      [422, 'validation_failed'],
    ] as const) {
      expect(await connection.answered(status, problem(status, code)), code).toBe('caller');
    }
    expect(Object.values(events).every((event) => event.mock.calls.length === 0)).toBe(true);
  });
});
