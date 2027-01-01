import type { Problem } from '@open-scheduler/core';
import { describe, expect, it, vi } from 'vitest';
import { createClients, isHandled } from '../src/api/clients';
import { Connection } from '../src/api/connection';

const ORG = 'x-open-scheduler-organization';
const CSRF = 'x-csrf-token';

function json(body: unknown, status = 200): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json';
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

function problem(status: number, code: string): Problem {
  return { status, title: '', code, detail: code, params: {} };
}

function setup(handler: (request: Request, index: number) => Response) {
  const requests: Request[] = [];
  const bodies: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push(request);
    bodies.push(await request.clone().text());
    return handler(request, requests.length - 1);
  };
  const events = {
    signedOut: vi.fn(),
    notMember: vi.fn(),
    noOrganization: vi.fn(),
    setupSecondFactor: vi.fn(),
    sessionStale: vi.fn(async () => {
      connection.csrfToken = 'token-2';
      return true;
    }),
  };
  const connection: Connection = new Connection(events, () => ({ pathname: '/o/org-1/w/w-1', search: '' }));
  connection.csrfToken = 'token-1';
  return { clients: createClients(connection, fetchImpl as typeof fetch), requests, bodies, events, connection };
}

describe('the clients', () => {
  it("send the connection's headers: the app's client by its route, the library's always", async () => {
    const { clients, requests } = setup(() => json({}));
    await clients.app.GET('/v1/session');
    await clients.app.GET('/v1/organization/members');
    await clients.library.GET('/v1/workspaces');
    const [session, members, workspaces] = requests;
    expect(new URL(session?.url ?? '').pathname).toBe('/api/app/v1/session');
    expect(session?.headers.get(CSRF)).toBe('token-1');
    expect(session?.headers.get(ORG)).toBeNull();
    expect(members?.headers.get(ORG)).toBe('org-1');
    expect(new URL(workspaces?.url ?? '').pathname).toBe('/api/v1/workspaces');
    expect(workspaces?.headers.get(CSRF)).toBe('token-1');
    expect(workspaces?.headers.get(ORG)).toBe('org-1');
  });

  it('say nothing of who is signed in where a visitor asks, and no answer there ends a session', async () => {
    const { clients, requests, events } = setup(() => json(problem(401, 'unauthenticated'), 401));
    const { response } = await clients.visitors.POST('/v1/plugins/products/visitors/link', { body: { link: 'x' } });
    expect(response.status).toBe(401);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.credentials).toBe('omit');
    expect([requests[0]?.headers.get(CSRF), requests[0]?.headers.get(ORG)]).toEqual([null, null]);
    expect(events.signedOut).not.toHaveBeenCalled();
  });

  it('send a request refused for its CSRF token again, once, with the new token and the same body', async () => {
    const { clients, requests, bodies, events } = setup((_, index) =>
      index === 0 ? json(problem(403, 'csrf.failed'), 403) : json({ id: 'w-2' }, 201),
    );
    const { data, response } = await clients.library.POST('/v1/workspaces', { body: { name: 'Lab' } });
    expect(response.status).toBe(201);
    expect(data).toEqual({ id: 'w-2' });
    expect(events.sessionStale).toHaveBeenCalledTimes(1);
    expect(requests.map((request) => request.headers.get(CSRF))).toEqual(['token-1', 'token-2']);
    expect(bodies).toEqual(['{"name":"Lab"}', '{"name":"Lab"}']);
  });

  it('leave a request in the organization it names, also when it is sent again', async () => {
    const { clients, requests } = setup((_, index) =>
      index === 0 ? json(problem(403, 'csrf.failed'), 403) : json({ items: [] }),
    );
    await clients.products.GET('/v1/plugins/products/gantt/plans', { headers: { [ORG]: 'org-2' } });
    expect(requests.map((request) => request.headers.get(ORG))).toEqual(['org-2', 'org-2']);
    expect(requests.map((request) => request.headers.get(CSRF))).toEqual(['token-1', 'token-2']);
  });

  it("show a second refusal to the caller, and the app's client retries the same way", async () => {
    const { clients, requests } = setup(() => json(problem(403, 'csrf.failed'), 403));
    const { error, response } = await clients.app.POST('/v1/auth/logout');
    expect(response.status).toBe(403);
    expect(error).toMatchObject({ code: 'csrf.failed' });
    expect(requests).toHaveLength(2);
    expect(isHandled(response)).toBe(false);
  });

  it.each(['database.busy', 'database.conflict'])(
    'leave a write refused with %s to the caller, sent once',
    async (code) => {
      const { clients, requests } = setup(() => json(problem(503, code), 503));
      const workspace = await clients.library.POST('/v1/workspaces', { body: { name: 'Lab' } });
      const me = await clients.app.PATCH('/v1/me', { body: { display_name: 'Ada' } });
      expect([workspace.error, me.error]).toEqual([problem(503, code), problem(503, code)]);
      expect(requests.map((request) => request.method)).toEqual(['POST', 'PATCH']);
    },
  );

  it('mark an answer the connection acted on, so a page shows nothing for it', async () => {
    const { clients, events } = setup(() => json(problem(401, 'auth.required'), 401));
    const { response } = await clients.app.GET('/v1/session');
    expect(isHandled(response)).toBe(true);
    expect(events.signedOut).toHaveBeenCalledWith('/o/org-1/w/w-1');
  });

  it('let a body that is no problem through, and treat a 401 without one as the end of the session', async () => {
    const { clients, events } = setup(() => new Response('<html>proxy</html>', { status: 401 }));
    const { response } = await clients.library.GET('/v1/workspaces');
    expect(response.status).toBe(401);
    expect(events.signedOut).toHaveBeenCalledTimes(1);
  });
});
