/**
 * Data out in the demo host (M4 spec §11, §12; done-when 9 and 10). "Export CSV" and "Subscribe" ship with the
 * elements and show when the server has the csv and ics plugins, as the demo host does. A feed reads the server's
 * clock, not the sample's day, so the feed's test books Bob an on-call shift half a year from now.
 */
import { readFile } from 'node:fs/promises';
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { closeWindows, create, items, newWindow, open, showWorkspace, THIS_WEEK, VACATION_ROWS } from './helpers';

test.afterEach(closeWindows);

/** December: the sample's vacations (next week) and Bob's sick leave (this Thursday). */
const DECEMBER = 'locale=en&view=month&date=2026-12-14';
const DECEMBER_IN_BERLIN = ['2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'];
const CSV_ROUTE = '/scheduler/v1/plugins/csv/bookings';
const FEEDS = '/scheduler/v1/plugins/ics/feeds';

/** The plugins' part of the toolbar, after the element's own controls. */
function toolbar(page: Page): Locator {
  return page.locator('os-timeline .os-toolbar-actions');
}

function dialog(page: Page): Locator {
  return page.locator('os-timeline dialog.os-dialog');
}

/** The records of a CSV file (RFC 4180: a quoted cell may hold commas, quotes and line breaks). */
function records(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"' && text.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text.charAt(i + 1) === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}

interface Exported {
  name: string;
  header: string[];
  /** Each row, by column title. */
  rows: Record<string, string>[];
  /** What the page asked the server for. */
  query: URLSearchParams;
}

/** Clicks "Export CSV" and reads the file the browser saves. */
async function exportCsv(page: Page): Promise<Exported> {
  const asked = page.waitForRequest((request) => new URL(request.url()).pathname === CSV_ROUTE);
  const saving = page.waitForEvent('download');
  await toolbar(page).getByRole('button', { name: 'Export CSV' }).click();
  const [request, download] = [await asked, await saving];
  const text = (await readFile(await download.path(), 'utf-8')).replace(/^﻿/, '');
  const [header = [], ...body] = records(text);
  return {
    name: download.suggestedFilename(),
    header,
    rows: body.map((cells) => Object.fromEntries(header.map((title, index) => [title, cells[index] ?? '']))),
    query: new URL(request.url()).searchParams,
  };
}

/** What a list read of the file's workspace and range gives the user: a booking's id per booking and resource. */
async function listed(page: Page, query: URLSearchParams): Promise<string[]> {
  const params = new URLSearchParams({ limit: '100' });
  for (const key of ['workspace_id', 'from', 'to']) params.set(key, query.get(key) ?? '');
  const found = await items<{ id: string; resources: unknown[] }>(page, `bookings?${params}`);
  return found.flatMap((booking) => booking.resources.map(() => booking.id)).sort();
}

/** A feed's events by UID, read with no sign-in; each has its properties by name, lines unfolded. */
async function calendar(request: APIRequestContext, address: string): Promise<Map<string, Map<string, string>>> {
  const response = await request.get(address);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('text/calendar; charset=utf-8');
  const text = (await response.text()).replace(/\r\n[ \t]/g, '');
  expect(text).toMatch(/^BEGIN:VCALENDAR\r\n/);
  const events = new Map<string, Map<string, string>>();
  for (const block of text.split('BEGIN:VEVENT\r\n').slice(1)) {
    const lines = (block.split('END:VEVENT')[0] ?? '').split('\r\n').filter(Boolean);
    const properties = new Map(
      lines.map((line) => {
        const at = line.indexOf(':');
        return [(line.slice(0, at).split(';')[0] ?? '').toUpperCase(), line.slice(at + 1)] as const;
      }),
    );
    events.set(properties.get('UID') ?? '', properties);
  }
  return events;
}

/** Saturday half a year from now, 08:00 to 20:00 Berlin time: inside a feed's window, whatever the day. */
function saturdayShift(): { start: string; end: string } {
  const day = new Date(Date.now() + 182 * 86_400_000);
  day.setUTCDate(day.getUTCDate() + ((6 - day.getUTCDay() + 7) % 7));
  const date = day.toISOString().slice(0, 10);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`))
    .find((part) => part.type === 'timeZoneName')?.value;
  const offset = zone?.slice(3) || '+00:00'; // "GMT+02:00"
  return { start: `${date}T08:00:00${offset}`, end: `${date}T20:00:00${offset}` };
}

test('the toolbar has “Export CSV” and “Subscribe”, in the page’s language', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 800 }); // room for the longer German words, too
  await open(page, THIS_WEEK);
  await expect(toolbar(page).getByRole('button')).toHaveText(['Export CSV', 'Subscribe']);
  await page.locator('#locale').selectOption('de');
  await expect(toolbar(page).getByRole('button')).toHaveText(['CSV exportieren', 'Abonnieren']);
});

test('“Export CSV” saves the whole month shown: a row per booking and resource, the workspace’s fields as columns', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-14T10:00:00Z')); // late in December the month opens on to today
  await open(page, DECEMBER);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const file = await exportCsv(page);
  // December in Berlin, though the tests' browser is in UTC, and though not all of its days fit on the screen.
  expect([file.query.get('from'), file.query.get('to')]).toEqual(DECEMBER_IN_BERLIN);
  expect(file.name).toBe('Vacation bookings 2026-12-01 2026-12-31.csv');
  expect(file.header).toEqual(
    expect.arrayContaining(['Booking ID', 'Booking type', 'Status', 'Start', 'End', 'Resource', 'Note']),
  );
  expect(file.rows.map((row) => row['Booking ID']).sort()).toEqual(await listed(page, file.query));
  // Alice may see private data: Bob's sick leave, with its note.
  expect(file.rows).toContainEqual(
    expect.objectContaining({ 'Booking type': 'Sick leave', Resource: 'Bob', Note: "Doctor's note on file" }),
  );
  expect(file.rows).toContainEqual(expect.objectContaining({ 'Booking type': 'Vacation', Resource: 'Chris' }));
});

test('“Export CSV” saves the year opened, and of one scrolled on the days on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await open(page, 'locale=en&view=year&date=2026-12-01&zone=Europe/Berlin');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const year = await exportCsv(page);
  expect([year.query.get('from'), year.query.get('to')]).toEqual([
    '2025-12-31T23:00:00.000Z',
    '2026-12-31T23:00:00.000Z',
  ]);
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += node.clientWidth / 2;
  });
  await page.waitForTimeout(600);
  const on = await exportCsv(page);
  const [from, to] = [Date.parse(on.query.get('from') ?? ''), Date.parse(on.query.get('to') ?? '')];
  expect(new Date(from).toISOString()).toMatch(/^2026-0[67]-\d\dT22:00:00.000Z$/); // a midnight in Berlin
  expect((to - from) / 86_400_000).toBeGreaterThan(360);
  expect((to - from) / 86_400_000).toBeLessThan(375);
});

test('Chris’s export of Vacation leaves out Bob’s sick leave, as his list read does', async ({ browser }) => {
  const chris = await newWindow(browser, 'Chris', DECEMBER);
  await showWorkspace(chris, 'Vacation', VACATION_ROWS);
  const file = await exportCsv(chris);
  expect(file.rows.map((row) => row['Booking ID']).sort()).toEqual(await listed(chris, file.query));
  expect(file.rows.map((row) => row.Resource)).toEqual(expect.arrayContaining(['Alice', 'Chris']));
  expect(file.rows.filter((row) => row['Booking type'] === 'Sick leave')).toEqual([]);
  expect(file.header).toContain('Note'); // the workspace's column; its values aren't his to see
});

test('Bob subscribes and sees the address once; the feed shows his bookings as “Busy”, with details their types', async ({
  browser,
  request,
}) => {
  const bob = await newWindow(browser, 'Bob', THIS_WEEK, (context) =>
    context.grantPermissions(['clipboard-read', 'clipboard-write']),
  );
  await showWorkspace(bob, 'On-call', ['Alice', 'Bob']);
  const shift = await create(bob, {
    workspace: 'On-call',
    type: 'On-call',
    resource: 'Bob',
    ...saturdayShift(),
    description: 'Feed test',
  });
  const uid = `${shift.id}@open-scheduler`;

  await toolbar(bob).getByRole('button', { name: 'Subscribe' }).click();
  await expect(dialog(bob).getByRole('heading')).toHaveText('Subscribe in a calendar app');
  await expect(dialog(bob).getByLabel('Name')).toHaveValue('On-call');
  await expect(dialog(bob).getByLabel('Only my bookings')).toBeChecked();
  await expect(dialog(bob).getByLabel('Show details')).not.toBeChecked();
  const name = `Bob’s on-call ${Date.now()}`;
  await dialog(bob).getByLabel('Name').fill(name);
  await dialog(bob).getByRole('button', { name: 'Create' }).click();
  await expect(dialog(bob).getByRole('heading')).toHaveText('Your calendar address');
  const address = await dialog(bob).getByLabel('Calendar address').inputValue();
  const { baseURL } = test.info().project.use;
  expect(address.startsWith(`${baseURL}/scheduler/v1/plugins/ics/f/`)).toBe(true);
  expect(address).toMatch(/\/f\/[A-Za-z0-9_-]{43}\.ics$/);
  await expect(dialog(bob).getByRole('link', { name: 'Open in a calendar app' })).toHaveAttribute(
    'href',
    address.replace(/^http:/, 'webcal:'),
  );
  await dialog(bob).getByRole('button', { name: 'Copy' }).click();
  await expect(dialog(bob).getByRole('status')).toHaveText('Copied.');
  expect(await bob.evaluate(() => navigator.clipboard.readText())).toBe(address);
  await dialog(bob).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(bob)).toHaveCount(0);

  // Shown once: the feed's reads don't give its address again.
  const feed = (await items<Record<string, unknown>>(bob, 'plugins/ics/feeds?limit=100')).find((f) => f.name === name);
  expect(feed).toMatchObject({ mine: true, details: false, locale: 'en' });
  expect(feed).not.toHaveProperty('url');
  expect(feed).not.toHaveProperty('path');

  // No sign-in: the address alone reads it. Busy only, and his bookings only.
  const busy = await calendar(request, address);
  expect(busy.get(uid)?.get('SUMMARY')).toBe('Busy');
  expect(busy.get(uid)?.get('STATUS')).toBe('CONFIRMED');
  expect(new Set([...busy.values()].map((event) => event.get('SUMMARY')))).toEqual(new Set(['Busy']));

  // With details, the type names.
  const changed = await bob.request.patch(`${FEEDS}/${feed?.id}`, { data: { details: true } });
  expect(changed.status()).toBe(200);
  const detailed = await calendar(request, address);
  expect(detailed.get(uid)?.get('SUMMARY')).toBe('On-call: Bob');
  expect(detailed.get(uid)?.get('CATEGORIES')).toBe('On-call');
  expect(detailed.get(uid)?.get('DESCRIPTION')).toBe('Feed test');

  // Rotated, the old address is 404 and the new one reads.
  const rotated = await bob.request.post(`${FEEDS}/${feed?.id}/rotate`);
  expect(rotated.status()).toBe(200);
  const next = ((await rotated.json()) as { url: string }).url;
  expect((await request.get(address)).status()).toBe(404);
  expect((await calendar(request, next)).has(uid)).toBe(true);

  // Alice, a tenant admin, sees Bob's feed among everyone's and deletes it: its address is 404.
  const alice = await newWindow(browser, 'Alice', THIS_WEEK);
  const everyone = await items<{ id: string }>(alice, 'plugins/ics/feeds?all=true&limit=100');
  expect(everyone.map((f) => f.id)).toContain(feed?.id);
  expect((await alice.request.delete(`${FEEDS}/${feed?.id}`)).status()).toBe(204);
  expect((await request.get(next)).status()).toBe(404);
});
