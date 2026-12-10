/**
 * UI-only mode (M6 spec §4.3 and §9, done-when 6): the page of examples/plain-html shows <os-timeline> against the
 * engine on another origin, with tokens the example's server signs (playwright.ui-only.config.ts starts both). The
 * page edits through CORS, follows changes live, and keeps following when the token its stream was opened with ends:
 * the engine ends the stream with `restart`, and the page goes on with a new token.
 */
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { drag, stillCenter } from '../tests/helpers';

const ENGINE = `http://127.0.0.1:${process.env.OS_UI_ENGINE_PORT}`;
/** The devices of the example's lab.json. */
const DEVICES = ['Microscope 1', 'Microscope 2', 'Centrifuge'];

interface Booking {
  id: string;
  start: string;
  end: string;
}

interface Lab {
  type: string;
  device: (name: string) => string;
}

/** A token for one of the example's users, from its server, as the page gets one. */
async function token(request: APIRequestContext, user: string): Promise<string> {
  const answer = await request.get(`/token?user=${user}`);
  expect(answer.status(), await answer.text()).toBe(200);
  expect(answer.headers()['cache-control']).toBe('no-store');
  expect(answer.headers()['access-control-allow-origin']).toBeUndefined();
  return ((await answer.json()) as { token: string }).token;
}

/** The engine's API, as `user`: `path` follows `/v1/`. */
async function api<T>(request: APIRequestContext, user: string, method: string, path: string, data?: object) {
  const answer = await request.fetch(`${ENGINE}/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(request, user)}` },
    ...(data ? { data } : {}),
  });
  expect(answer.ok(), `${method} ${path}: ${answer.status()} ${await answer.text()}`).toBe(true);
  return (await answer.json()) as T;
}

async function lab(request: APIRequestContext): Promise<Lab> {
  type Named = { items: { id: string; name: string }[] };
  const workspace = (await api<Named>(request, 'alice', 'GET', 'workspaces')).items.find((w) => w.name === 'Lab');
  if (!workspace) throw new Error('no workspace "Lab": the example applies lab.json at its first start');
  const types = await api<Named>(request, 'alice', 'GET', `booking-types?workspace_id=${workspace.id}`);
  const resources = await api<Named>(request, 'alice', 'GET', 'resources?limit=100');
  const [type] = types.items;
  if (!type) throw new Error('no booking type in the lab');
  return {
    type: type.id,
    device: (name) => {
      const found = resources.items.find((resource) => resource.name === name);
      if (!found) throw new Error(`no device "${name}"`);
      return found.id;
    },
  };
}

async function book(request: APIRequestContext, user: string, at: Lab, device: string, start: string, end: string) {
  return api<Booking>(request, user, 'POST', 'bookings', {
    booking_type_id: at.type,
    start,
    end,
    resources: [{ resource_id: at.device(device) }],
  });
}

function bar(page: Page, booking: Booking): Locator {
  return page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${booking.id}"]:not(.b-released)`);
}

test('the page shows the lab, edits it, follows it live, and keeps following past its tokens', async ({
  page,
  request,
  context,
}) => {
  // Every error the element reports, from the first moment.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(globalThis, { osErrors: seen });
    addEventListener(
      'os-error',
      (event) => seen.push((event as CustomEvent<{ problem?: { code?: string } }>).detail?.problem?.code ?? 'error'),
      true,
    );
  });
  // The Authorization of each stream the page opens.
  const streams: string[] = [];
  context.on('request', async (sent) => {
    if (sent.method() === 'GET' && new URL(sent.url()).pathname.endsWith('/stream')) {
      streams.push((await sent.allHeaders()).authorization ?? '');
    }
  });

  // Four weeks ahead: a week of its own.
  const day = new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10);
  const at = await lab(request);
  const first = await book(request, 'alice', at, 'Microscope 1', `${day}T06:00:00Z`, `${day}T18:00:00Z`);

  await page.goto(`/?user=alice&date=${day}`);
  const rows = page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
  for (const name of DEVICES) await expect(rows.filter({ hasText: name })).toHaveCount(1);
  await expect(bar(page, first)).toBeVisible();

  // An edit crosses origins: a PATCH with Authorization and If-Match, after its preflight.
  const patched = page.waitForResponse(
    (answer) => answer.request().method() === 'PATCH' && answer.url().startsWith(`${ENGINE}/v1/bookings/${first.id}`),
  );
  const from = await stillCenter(page, bar(page, first));
  await drag(page, from, { x: from.x + 160, y: from.y });
  expect((await patched).status()).toBe(200);
  const moved = await api<Booking>(request, 'alice', 'GET', `bookings/${first.id}`);
  expect(moved.start).not.toBe(first.start);

  // Bob's booking, made through the API, shows up live.
  const bobs = await book(request, 'bob', at, 'Centrifuge', `${day}T08:00:00Z`, `${day}T16:00:00Z`);
  await expect(bar(page, bobs)).toBeVisible();

  // The stream's token ends (8 seconds): the engine ends the stream, and the page opens another with a new token.
  await expect.poll(() => new Set(streams).size, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const later = await book(request, 'bob', at, 'Microscope 2', `${day}T08:00:00Z`, `${day}T16:00:00Z`);
  await expect(bar(page, later)).toBeVisible();

  expect(await page.evaluate(() => (globalThis as unknown as { osErrors: string[] }).osErrors)).toEqual([]);
});

/** A 1 × 1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('a device’s picture shows in its tooltip, fetched with the page’s bearer token (part E, Review Focus 4)', async ({
  page,
  request,
}) => {
  type Type = { id: string; field_defs: object[] };
  const types = await api<{ items: (Type & { name: string })[] }>(request, 'alice', 'GET', 'resource-types');
  const device = types.items.find((type) => type.name === 'Device');
  if (!device) throw new Error('no resource type "Device"');
  if (!device.field_defs.some((def) => (def as { key: string }).key === 'photo')) {
    await api(request, 'alice', 'PATCH', `resource-types/${device.id}`, {
      field_defs: [...device.field_defs, { key: 'photo', label: 'Photo', type: 'image' }],
    });
  }
  const uploaded = await request.post(`${ENGINE}/v1/files`, {
    headers: { Authorization: `Bearer ${await token(request, 'alice')}`, 'Content-Type': 'image/png' },
    data: PNG,
  });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const file = (await uploaded.json()) as { id: string };
  const at = await lab(request);
  await api(request, 'alice', 'PATCH', `resources/${at.device('Microscope 1')}`, { fields: { photo: file.id } });

  await page.goto('/?user=bob');
  const rows = page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
  await expect(rows.filter({ hasText: 'Microscope 1' })).toHaveCount(1);
  const fetched = page.waitForRequest((sent) => sent.url() === `${ENGINE}/v1/files/${file.id}`);
  await rows.filter({ hasText: 'Microscope 1' }).locator('.b-tree-cell').hover();
  const picture = page.locator('.os-resource-tooltip img.os-resource-tip-picture');
  await expect(picture).toHaveAttribute('src', /^blob:/);
  expect((await (await fetched).allHeaders()).authorization).toMatch(/^Bearer /);
  expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
});
