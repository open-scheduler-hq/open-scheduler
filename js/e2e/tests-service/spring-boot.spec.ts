/**
 * Service mode (M6 spec §7 and §9, done-when 10 and 11): the Spring Boot example signs its users in, signs tokens the
 * engine trusts, and shows <os-timeline> against the engine; its webhook receiver lists the engine's signed events.
 * Alice books by drawing and moves the booking; Bob books but can't approve, in the menu or through the API, though
 * the engine never had him created; Alice approves (playwright.service.config.ts starts both with compose).
 */
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { dayStart, drag, sheetForm, stillCenter } from '../tests/helpers';

const ENGINE = `http://localhost:${process.env.OS_SVC_ENGINE_PORT}`;
const PASSWORDS: Record<string, string> = { alice: 'alice-demo-password', bob: 'bob-demo-password' };

interface Booking {
  id: string;
  start: string;
  end: string;
  status: string;
  created_by: string;
}

/** Today in UTC, the page's day (the browser's zone is UTC). */
const TODAY = new Date().toISOString().slice(0, 10);

/** Every error the page's elements report, and every page error, from the first moment. */
async function watchErrors(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on('pageerror', (error) => seen.push(String(error)));
  await page.exposeFunction('osError', (code: string) => seen.push(code));
  await page.addInitScript(() => {
    addEventListener(
      'os-error',
      (event) => {
        const detail = (event as CustomEvent<{ problem?: { code?: string } }>).detail;
        (globalThis as unknown as { osError: (code: string) => void }).osError(detail?.problem?.code ?? 'error');
      },
      true,
    );
  });
  return seen;
}

/** Signs in on the app's own login page; the timeline shows the three rooms. */
async function signIn(page: Page, user: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(PASSWORDS[user] ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  const rows = page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
  for (const name of ['Room 1', 'Room 2', 'Room 3']) await expect(rows.filter({ hasText: name })).toHaveCount(1);
}

/** The signed-in user's token, from the app, as the page gets one. */
async function token(request: APIRequestContext): Promise<string> {
  const answer = await request.get('/token');
  expect(answer.status(), await answer.text()).toBe(200);
  expect(answer.headers()['cache-control']).toBe('no-store');
  return ((await answer.json()) as { token: string }).token;
}

/** A call to the engine's API with the signed-in user's token; `path` follows `/v1/`. */
async function api(request: APIRequestContext, method: string, path: string, data?: object) {
  return request.fetch(`${ENGINE}/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(request)}` },
    ...(data ? { data } : {}),
  });
}

async function json<T>(request: APIRequestContext, path: string): Promise<T> {
  const answer = await api(request, 'GET', path);
  expect(answer.ok(), `GET ${path}: ${answer.status()} ${await answer.text()}`).toBe(true);
  return (await answer.json()) as T;
}

async function rooms(request: APIRequestContext) {
  const byExternalId = async (path: string, key: string) =>
    (await json<{ items: { id: string }[] }>(request, `${path}external_id=spring-example:${key}`)).items[0]?.id ?? '';
  const workspace = await byExternalId('workspaces?', 'rooms');
  return {
    workspace,
    meeting: await byExternalId(`booking-types?workspace_id=${workspace}&`, 'meeting'),
    room: (n: number) => byExternalId('resources?', `room-${n}`),
  };
}

function bar(page: Page, booking: { id: string }): Locator {
  return page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${booking.id}"]:not(.b-released)`);
}

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

/** The event types the page lists, newest first. */
function listed(page: Page): Locator {
  return page.locator('#events li code');
}

test('Alice draws a meeting in Room 1 and moves it: the engine takes her token, and the app lists its webhook events', async ({
  page,
}) => {
  const errors = await watchErrors(page);
  await signIn(page, 'alice');
  await expect(page.getByText('Signed in as Alice Admin')).toBeVisible();
  await expect(listed(page)).toHaveCount(0);

  // Drawn across Room 1 from 10 AM to noon: the timeline's form opens with the drawn times; Save posts to the engine.
  const y = (await stillCenter(page, page.locator('os-timeline .b-grid-sub-grid-normal .b-grid-row').first())).y;
  const ten = await dayStart(page, '10 AM'); // the hour columns' left edges
  const noon = await dayStart(page, '12 PM');
  await drag(page, { x: ten + 2, y }, { x: noon - 2, y });
  const form = sheetForm(page);
  await expect(form.locator('h2')).toHaveText('New booking');
  const posted = page.waitForResponse(
    (answer) => answer.request().method() === 'POST' && answer.url().startsWith(`${ENGINE}/v1/bookings`),
  );
  await form.locator('[name="save"]').click();
  const created = await posted;
  expect(created.status(), await created.text()).toBe(201);
  expect(created.request().headers().authorization).toMatch(/^Bearer /);
  const booking = (await created.json()) as Booking;
  expect(booking.created_by).toBe('alice');
  expect(booking.status).toBe('requested'); // a Meeting waits for approval, even an owner's own
  expect(booking.start).toBe(`${TODAY}T10:00:00Z`);

  // Moved an hour later: a PATCH across origins, with her token.
  const from = await stillCenter(page, bar(page, booking));
  const anHour = (noon - ten) / 2;
  const patched = page.waitForResponse(
    (answer) => answer.request().method() === 'PATCH' && answer.url().startsWith(`${ENGINE}/v1/bookings/${booking.id}`),
  );
  await drag(page, from, { x: from.x + anHour, y: from.y });
  expect((await patched).status()).toBe(200);
  const moved = await json<Booking>(page.request, `bookings/${booking.id}`);
  expect(moved.start).not.toBe(booking.start);

  // The engine's signed deliveries reach the app's receiver; the page lists them, newest first.
  await expect(listed(page)).toHaveText(['booking.updated', 'booking.created'], { timeout: 30_000 });
  await expect(page.locator('#events li').first()).toContainText('by alice');
  expect(errors).toEqual([]);
});

test('Bob books Room 2 but may not approve it, in the menu or through the API; Alice approves it', async ({
  browser,
}) => {
  // Bob, whom no one created in the engine: his first token is enough.
  const bobs = await browser.newPage();
  const bobErrors = await watchErrors(bobs);
  await signIn(bobs, 'bob');
  const me = await json<{
    user: { id: string; display_name: string; groups: string[] };
    tenant_admin: boolean;
    permissions: string[] | null;
  }>(bobs.request, 'me');
  expect(me).toEqual({
    user: { id: 'bob', display_name: 'Bob Member', groups: ['staff'] },
    tenant_admin: false,
    permissions: null, // no workspace asked for
  });
  const at = await rooms(bobs.request);
  const made = await api(bobs.request, 'POST', 'bookings', {
    booking_type_id: at.meeting,
    resources: [{ resource_id: await at.room(2) }],
    start: `${TODAY}T08:00:00Z`,
    end: `${TODAY}T09:00:00Z`,
    description: "Bob's meeting",
  });
  expect(made.status(), await made.text()).toBe(201);
  const booking = (await made.json()) as Booking;
  expect(booking.status).toBe('requested');

  // His bar appears live; its menu opens (it offers Cancel booking) and has no Approve.
  await expect(bar(bobs, booking)).toBeVisible();
  await bar(bobs, booking).click({ button: 'right' });
  await expect(menuItem(bobs, 'Cancel booking')).toBeVisible();
  await expect(menuItem(bobs, 'Approve')).toHaveCount(0);
  await bobs.keyboard.press('Escape');
  const refused = await api(bobs.request, 'POST', `bookings/${booking.id}/approve`, {});
  expect(refused.status(), await refused.text()).toBe(403);
  await expect(listed(bobs).first()).toHaveText('booking.created', { timeout: 30_000 });
  expect(bobErrors).toEqual([]);

  // Alice sees whose it is (the engine learned Bob's name from his token), and approves it from the menu.
  const alices = await browser.newPage();
  const aliceErrors = await watchErrors(alices);
  await signIn(alices, 'alice');
  const page = await json<{ items: Booking[]; users: { id: string; display_name: string }[] }>(
    alices.request,
    `bookings?workspace_id=${at.workspace}&from=${TODAY}T00:00:00Z&to=${TODAY}T23:59:59Z&include=users`,
  );
  expect(page.users).toContainEqual({ id: 'bob', display_name: 'Bob Member' });
  await bar(alices, booking).click({ button: 'right' });
  await menuItem(alices, 'Approve').click();
  const dialog = alices.locator('os-timeline dialog.os-comment');
  const approved = alices.waitForResponse((answer) => new URL(answer.url()).pathname.endsWith('/approve'));
  await dialog.getByRole('button', { name: 'Approve' }).click();
  expect((await approved).status()).toBe(200);
  await expect(listed(alices).first()).toHaveText('booking.approved', { timeout: 30_000 });
  expect((await json<Booking>(alices.request, `bookings/${booking.id}`)).status).toBe('confirmed');
  expect(aliceErrors).toEqual([]);
});

test("signed out, the app's token and events endpoints answer 401, and its own identity is no user", async ({
  request,
}) => {
  expect((await request.get('/token')).status()).toBe(401);
  expect((await request.get('/events')).status()).toBe(401);
  const page = await request.get('/', { maxRedirects: 0 });
  expect(page.status()).toBe(302);
  expect(page.headers().location).toMatch(/\/login$/);
  const login = await request.get('/login');
  const csrf = /name="_csrf"[^>]*value="([^"]+)"/.exec(await login.text())?.[1] ?? '';
  const signIn = await request.post('/login', {
    form: { username: 'spring-app', password: 'alice-demo-password', _csrf: csrf },
    maxRedirects: 0,
  });
  expect(signIn.headers().location).toMatch(/\/login\?error$/);
});
