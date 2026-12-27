/**
 * Seeding and reading through the APIs: as a signed-in person (their page's cookies and
 * CSRF token), as a new person (a request context of their own, whose writes come from the app's origin), and the
 * support servers' control (received mail, the identity provider's person).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type APIRequestContext, type APIResponse, expect, type Page, request as playwright } from '@playwright/test';

export const SETUP_CODE = 'E2E0-E2E0-E2E0-E2E0';

/** What the setup project made, for the other projects: the organization and the people's user ids. */
export interface Seed {
  readonly organization: string;
  readonly alice: string;
  readonly bob: string;
}

const SEED = () => join(process.env.OS_APP_E2E_DATA ?? '.', 'seed.json');

export function writeSeed(seed: Seed): void {
  writeFileSync(SEED(), JSON.stringify(seed));
}

export function readSeed(): Seed {
  return JSON.parse(readFileSync(SEED(), 'utf8')) as Seed;
}
const APP = `http://127.0.0.1:${process.env.OS_APP_E2E_PORT}`;
const CONTROL = process.env.OS_APP_E2E_CONTROL ?? '';

export interface Person {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

/** A person of the tests: their address at `x.example` and a long password, from their name. */
export const person = (name: string): Person => ({
  name,
  email: `${name.toLowerCase()}@x.example`,
  password: `${name} has a long password 2026`,
});

/** The people: Alice set the installation up; Bob is invited by the setup project; the others are each one spec's. */
export const PEOPLE = {
  alice: person('Alice'),
  bob: person('Bob'),
  carol: person('Carol'),
  dave: person('Dave'),
  erin: person('Erin'),
  frank: person('Frank'),
  grace: person('Grace'),
  hank: person('Hank'),
  ivy: person('Ivy'),
  judy: person('Judy'),
  ken: person('Ken'),
  lena: person('Lena'),
  mia: person('Mia'),
  noah: person('Noah'),
  olga: person('Olga'),
  paul: person('Paul'),
  quinn: person('Quinn'),
  rosa: person('Rosa'),
  sam: person('Sam'),
  tara: person('Tara'),
  uma: person('Uma'),
  vera: person('Vera'),
  wendy: person('Wendy'),
  xavier: person('Xavier'),
} as const;

/** `name`'s person on the test's `retry`: a new account on each retry (`Hank`, then `Hank2`, …). */
export function personFor(name: keyof typeof PEOPLE, retry: number): Person {
  const found = PEOPLE[name];
  return retry === 0 ? found : person(`${found.name}${retry + 1}`);
}

/** The API as one signed-in person: `app` is `/api/app/v1`, `library` is `/api/v1`; `organization` names one. */
export interface Api {
  readonly request: APIRequestContext;
  readonly userId: string;
  app<T>(method: string, path: string, body?: unknown, organization?: string): Promise<T>;
  library<T>(method: string, path: string, body?: unknown, organization?: string): Promise<T>;
  /** A library call whose answer the test reads itself, refusals included. */
  libraryResponse(method: string, path: string, body?: unknown, organization?: string): Promise<APIResponse>;
}

async function answer<T>(response: APIResponse, what: string): Promise<T> {
  expect(response.ok(), `${what}: ${response.status()} ${await response.text()}`).toBe(true);
  if (response.status() === 204) return undefined as T;
  return (await response.json()) as T;
}

async function apiOf(request: APIRequestContext): Promise<Api> {
  const session = await answer<{ csrf_token: string; user: { id: string } }>(
    await request.get(`${APP}/api/app/v1/session`),
    'GET /session',
  );
  const send = (base: string, method: string, path: string, body?: unknown, organization?: string) => {
    const headers: Record<string, string> = { 'X-CSRF-Token': session.csrf_token };
    if (organization) headers['X-Open-Scheduler-Organization'] = organization;
    return request.fetch(`${APP}${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { data: body }),
    });
  };
  const call = async <T>(base: string, method: string, path: string, body?: unknown, organization?: string) =>
    answer<T>(await send(base, method, path, body, organization), `${method} ${base}${path}`);
  return {
    request,
    userId: session.user.id,
    app: (method, path, body, organization) => call('/api/app/v1', method, path, body, organization),
    library: (method, path, body, organization) => call('/api/v1', method, path, body, organization),
    libraryResponse: (method, path, body, organization) => send('/api/v1', method, path, body, organization),
  };
}

/** The API as the person signed in on `page` (its context's cookies). */
export function asPerson(page: Page): Promise<Api> {
  return apiOf(page.request);
}

/** A request context of a person without a session, whose writes come from the app's own origin. */
export function newPerson(): Promise<APIRequestContext> {
  return playwright.newContext({ baseURL: APP, extraHTTPHeaders: { Origin: APP } });
}

/** The API as a person signed in with their password in a context of their own. */
export async function signedIn(who: Person): Promise<Api> {
  const request = await newPerson();
  await answer(
    await request.post('/api/app/v1/auth/login', { data: { email: who.email, password: who.password } }),
    `sign-in as ${who.name}`,
  );
  return apiOf(request);
}

/** `who` joins `organization` through an invitation Alice (`inviter`) makes; answers their user id. */
export async function invite(inviter: Api, organization: string, who: Person): Promise<string> {
  const made = await inviter.app<{ id: string }>(
    'POST',
    '/organization/invitations',
    { email: who.email },
    organization,
  );
  const { link } = await inviter.app<{ link: string }>(
    'POST',
    `/organization/invitations/${made.id}/link`,
    undefined,
    organization,
  );
  const code = new URL(link).hash.replace(/^#code=/, '');
  const request = await newPerson();
  const signedUp = await request.post('/api/app/v1/auth/sign-up', {
    data: { email: who.email, password: who.password, name: who.name, invitation: code },
  });
  if (signedUp.status() === 409) {
    // A retry: the account is there from the first attempt; it signs in and accepts the new invitation.
    const api = await signedIn(who);
    await api.app('POST', '/invitations/accept', { code });
    await api.request.dispose();
    await request.dispose();
    return api.userId;
  }
  const id =
    (await answer<{ user?: { id: string } }>(signedUp, `${who.name} signs up`)).user?.id ??
    (await apiOf(request)).userId;
  await request.dispose();
  return id;
}

interface Page_<T> {
  items: T[];
  next_cursor?: string | null;
}

/** Every item of a list read (`path` with its query), following the cursor. */
export async function every<T>(api: Api, path: string, organization?: string): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null | undefined;
  do {
    const separator = path.includes('?') ? '&' : '?';
    const page = await api.library<Page_<T>>(
      'GET',
      cursor ? `${path}${separator}cursor=${encodeURIComponent(cursor)}` : path,
      undefined,
      organization,
    );
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export interface Seeded {
  readonly organization: string;
  readonly workspace: { id: string; name: string };
  readonly resources: { alice: string; bob: string | null };
  readonly vacation: string;
}

/** The tests' own resource type for people: found by this, never by its name "Person". */
export const E2E_PERSON = 'e2e.person';

/** The tests' own Person type in `organization`, made the first time. */
export async function e2ePersonType(alice: Api, organization: string): Promise<{ id: string }> {
  const types = await every<{ id: string; external_id: string | null }>(
    alice,
    '/resource-types?limit=100',
    organization,
  );
  return (
    types.find((type) => type.external_id === E2E_PERSON) ??
    (await alice.library<{ id: string }>(
      'POST',
      '/resource-types',
      { name: 'Person', external_id: E2E_PERSON },
      organization,
    ))
  );
}

/**
 * A workspace `Team <project>` in one of Alice's organizations: the people Alice and Bob (one resource each per
 * organization, so made once, of the tests' own Person type), their rows, a booking type "Vacation" that needs approval (`options.approval`), and Bob
 * as its approver. Without `bobId` (an organization Bob isn't in), only Alice's row, and no approver but Alice.
 */
export async function seedWorkspace(
  alice: Api,
  organization: string,
  project: string,
  bobId: string | null,
  options: { approval?: 'required' | 'none' } = {},
): Promise<Seeded> {
  const person = await e2ePersonType(alice, organization);
  const resources = await every<{ id: string; user_id: string | null }>(alice, '/resources?limit=1000', organization);
  const resourceOf = async (name: string, userId: string) =>
    resources.find((resource) => resource.user_id === userId)?.id ??
    (
      await alice.library<{ id: string }>(
        'POST',
        '/resources',
        { resource_type_id: person.id, name, user_id: userId },
        organization,
      )
    ).id;
  const aliceResource = await resourceOf('Alice', alice.userId);
  const bobResource = bobId ? await resourceOf('Bob', bobId) : null;
  const workspace = await alice.library<{ id: string; name: string }>(
    'POST',
    '/workspaces',
    { name: `Team ${project}`, time_zone: 'UTC' },
    organization,
  );
  const rows = bobResource ? [aliceResource, bobResource] : [aliceResource];
  for (const [position, resource] of rows.entries()) {
    await alice.library('POST', `/workspaces/${workspace.id}/nodes`, { resource_id: resource, position }, organization);
  }
  const vacation = await alice.library<{ id: string }>(
    'POST',
    '/booking-types',
    {
      workspace_id: workspace.id,
      name: 'Vacation',
      approval: options.approval ?? 'required',
      granularity: 'day',
      color: '#2563eb',
    },
    organization,
  );
  if (bobId) {
    const roles = await alice.library<{ id: string; preset: string | null }[]>(
      'POST',
      '/roles/presets',
      undefined,
      organization,
    );
    const approver = roles.find((role) => role.preset === 'approver');
    if (!approver) throw new Error('no approver preset');
    await alice.library(
      'POST',
      '/role-assignments',
      { role_id: approver.id, principal: { kind: 'user', id: bobId }, workspace_id: workspace.id },
      organization,
    );
  }
  return { organization, workspace, resources: { alice: aliceResource, bob: bobResource }, vacation: vacation.id };
}

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

/** The mail the SMTP server received, to `to` if given. */
export async function mails(request: APIRequestContext, to?: string): Promise<Mail[]> {
  const found = await answer<Mail[]>(await request.get(`${CONTROL}/mail`), 'GET /control/mail');
  return to ? found.filter((mail) => mail.to.includes(to)) : found;
}

/** The person the identity provider signs in next. */
export async function providerPerson(
  request: APIRequestContext,
  who: { subject: string; email: string; name?: string; email_verified?: boolean; deny?: boolean },
): Promise<void> {
  await answer(await request.post(`${CONTROL}/identity`, { data: who }), 'POST /control/identity');
}

/** What the AI stub answers next, in turn, the last one repeating (M9 part B). */
export async function llmAnswers(request: APIRequestContext, answers: readonly unknown[]): Promise<void> {
  await answer(await request.post(`${CONTROL}/llm`, { data: { answers } }), 'POST /control/llm');
}

/** The link in an email's text to the app's `page` (such as `/invitation`), with its fragment. */
export function linkIn(text: string, page: string): string {
  const found = text.match(new RegExp(`https?://\\S+${page.replace(/[/.]/g, '\\$&')}\\S*`));
  if (!found) throw new Error(`no link to ${page} in: ${text}`);
  return found[0];
}

/** The day `days` after `date` (`YYYY-MM-DD`). */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** How many bookings and series wait for `api`'s person's decision in `organization` (up to 100 each). */
export async function approvable(api: Api, organization: string): Promise<number> {
  const [bookings, series] = await Promise.all([
    api.library<Page_<{ series_id: string | null }>>(
      'GET',
      '/bookings?approvable=true&limit=100',
      undefined,
      organization,
    ),
    api.library<Page_<{ id: string }>>('GET', '/series?approvable=true&limit=100', undefined, organization),
  ]);
  const listed = new Set(series.items.map((item) => item.id));
  return bookings.items.filter((item) => !(item.series_id && listed.has(item.series_id))).length + series.items.length;
}

/** `api`'s person's unread notices in `organization`. */
export async function unread(api: Api, organization: string): Promise<number> {
  return (await api.library<{ unread: number }>('GET', '/notices/count', undefined, organization)).unread;
}

/**
 * A Monday `weeks` weeks after this week's, as `YYYY-MM-DD`. The week is the one in Berlin, the tests' organizations'
 * zone: there Monday begins while it's Sunday in UTC, and that week's next Monday would be today.
 */
export function mondayIn(weeks: number, now = new Date()): string {
  const day = new Date(now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })); // 2026-12-28
  const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000 + weeks * 7 * 86_400_000);
  return monday.toISOString().slice(0, 10);
}
