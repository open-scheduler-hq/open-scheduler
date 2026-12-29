/**
 * What the end-to-end tests share: the demo page, its rows and bars, the booking form, the API behind it, and the
 * mouse.
 *
 * The sample data lies around Wednesday 2026-12-16 (examples/fastapi/README.md). Its workspaces keep Berlin time, and
 * the timeline shows it. The week view draws a day as 100 px. Bookings are found through the API by their description,
 * and their bars by booking and resource.
 */
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  type Request,
  test,
} from '@playwright/test';

export const DAY = 100;
export const HOUR = DAY / 24;
export const THIS_WEEK = 'locale=en&view=week&date=2026-12-14';
export const NEXT_WEEK = 'locale=en&view=week&date=2026-12-21';
export const VACATION_ROWS = ['Engineering', 'Alice', 'Bob', 'Design', 'Chris'];

export interface Booking {
  id: string;
  workspace_id: string;
  description: string | null;
  start: string;
  end: string;
  resources: { resource_id: string; amount: number | null }[];
  status: 'requested' | 'confirmed' | 'declined' | 'cancelled';
  version: number;
  /** An occurrence's series, and its start in the series' pattern; null for a single booking. */
  series_id: string | null;
  recurrence_id: string | null;
  /** A loan's handover (M8 spec §5.1); absent on reads from before part D. */
  checked_out_by?: string | null;
  returned_by?: string | null;
  overdue?: boolean;
  /** Only pencilled in (M8 spec §7.1); absent on reads from before part F. */
  tentative?: boolean;
}

export interface Series {
  id: string;
  description: string | null;
  version: number;
  excluded: string[];
}

export interface Point {
  x: number;
  y: number;
}

/** Opens the page and signs in, as Alice unless told otherwise; the page keeps its state in the address. */
export async function open(page: Page, query: string, user = 'Alice'): Promise<void> {
  await page.goto(`/?${query}`);
  await page.getByRole('button', { name: user }).click();
  await expect(treeRows(page).first()).toBeVisible();
}

/**
 * Opens one of the demo's other pages and signs in on it: `/demo/calendar`, `/demo/list` or `/demo/approvals`, which
 * show `element` once signed in. Each keeps its state in the address too.
 */
export async function openPage(page: Page, path: string, query: string, user: string, element: string): Promise<void> {
  await page.goto(`${path}?${query}`);
  await page.getByRole('button', { name: user, exact: true }).click();
  await expect(page.locator(element)).toBeVisible();
}

/** Projects' rows: people by department, with an open role (M5 part C's sample). */
export const PROJECTS_ROWS = ['Engineering', 'Alice', 'Bob', 'Design', 'Chris', 'Designer (open)'];

export async function showWorkspace(page: Page, name: string, rows: string[]): Promise<void> {
  await page.locator('#workspace').selectOption({ label: name });
  await expect(treeRows(page)).toHaveText(rows);
}

export function treeRows(page: Page): Locator {
  return page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
}

/** A row's id: a resource's row has the resource's id. */
export async function rowId(page: Page, name: string): Promise<string> {
  const id = await treeRows(page)
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .getAttribute('data-id');
  if (!id) throw new Error(`no row "${name}"`);
  return id;
}

export async function row(page: Page, name: string): Promise<Locator> {
  return page.locator(`os-timeline .b-grid-sub-grid-normal .b-grid-row[data-id="${await rowId(page, name)}"]`);
}

/** Where a day starts on screen in the week view, found by its header's text, such as `Mo 01`, for a week with no bar. */
export async function dayStart(page: Page, label: string): Promise<number> {
  const cells = page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: new RegExp(`^${label}$`) });
  for (const cell of await cells.all()) {
    const found = await cell.boundingBox();
    if (found && found.width > 0 && found.x > 0) return found.x;
  }
  throw new Error(`no day "${label}" on screen`);
}

/**
 * The utilization strip's cell on a row (M5 spec §14) that starts on `day` (`YYYY-MM-DD` in the zone shown): a day, or
 * a week's first day in the year view. A day that's off has none.
 */
export async function stripCell(page: Page, name: string, day: string): Promise<Locator> {
  return (await row(page, name)).locator(`.os-utilization .os-u[data-start="${day}"]`);
}

/** A booking's bar on one resource's row. */
export async function bar(page: Page, booking: Booking, resource: string): Promise<Locator> {
  const resourceId = await rowId(page, resource);
  return page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${booking.id}"][data-resource-id="${resourceId}"]`);
}

/** The first page of a list read, as the user signed in on `page`; `path` follows `/scheduler/v1/`. */
export async function items<T>(page: Page, path: string): Promise<T[]> {
  const response = await page.request.get(`/scheduler/v1/${path}`);
  expect(response.status(), path).toBe(200);
  return ((await response.json()) as { items: T[] }).items;
}

/** A resource's id, by its name. */
export async function resourceId(page: Page, name: string): Promise<string> {
  const found = (await items<{ id: string; name: string }>(page, 'resources?limit=100')).find(
    (item) => item.name === name,
  );
  if (!found) throw new Error(`no resource "${name}"`);
  return found.id;
}

export async function workspaceId(page: Page, name: string): Promise<string> {
  const found = (await items<{ id: string; name: string }>(page, 'workspaces?limit=100')).find(
    (item) => item.name === name,
  );
  if (!found) throw new Error(`no workspace "${name}"`);
  return found.id;
}

/**
 * A booking, by its description, from October 2026 to January 2027; when several share it, the one of the resource
 * whose id is `resourceId`.
 */
export async function booking(
  page: Page,
  workspace: string,
  description: string,
  resourceId?: string,
): Promise<Booking> {
  const window = 'from=2026-10-01T00:00:00Z&to=2027-01-31T00:00:00Z';
  const bookings = await items<Booking>(page, `bookings?workspace_id=${await workspaceId(page, workspace)}&${window}`);
  const found = bookings.find(
    (item) =>
      item.description === description &&
      (resourceId === undefined || item.resources.some((share) => share.resource_id === resourceId)),
  );
  if (!found) throw new Error(`no booking "${description}" in ${workspace}`);
  return found;
}

/** A booking, by when it starts: for one without a description. */
export async function bookingFrom(page: Page, workspace: string, start: string): Promise<Booking> {
  const window = 'from=2026-10-01T00:00:00Z&to=2027-01-31T00:00:00Z';
  const bookings = await items<Booking>(page, `bookings?workspace_id=${await workspaceId(page, workspace)}&${window}`);
  const found = bookings.find((item) => Date.parse(item.start) === Date.parse(start));
  if (!found) throw new Error(`no booking from ${start} in ${workspace}`);
  return found;
}

/** A series, by its description. */
export async function series(page: Page, workspace: string, description: string): Promise<Series> {
  const all = await items<Series>(page, `series?workspace_id=${await workspaceId(page, workspace)}`);
  const found = all.find((item) => item.description === description);
  if (!found) throw new Error(`no series "${description}" in ${workspace}`);
  return found;
}

/** A series' occurrences, in date order. */
export async function occurrences(page: Page, workspace: string, seriesId: string): Promise<Booking[]> {
  const query = `bookings?workspace_id=${await workspaceId(page, workspace)}&series_id=${seriesId}&limit=500`;
  return (await items<Booking>(page, query)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

export interface NewBooking {
  workspace: string;
  type: string;
  resource: string;
  start: string;
  end: string;
  description: string;
  /** `confirmed` books a type that needs approval as approved, which takes `booking.approve`. */
  status?: 'requested' | 'confirmed';
}

/** Makes a booking through the API, as the user signed in, for a test that needs one the sample data doesn't have. */
export async function create(page: Page, input: NewBooking): Promise<Booking> {
  const workspace = await workspaceId(page, input.workspace);
  const type = (await items<{ id: string; name: string }>(page, `booking-types?workspace_id=${workspace}`)).find(
    (item) => item.name === input.type,
  );
  const resource = (await items<{ id: string; name: string }>(page, 'resources?limit=100')).find(
    (item) => item.name === input.resource,
  );
  if (!type || !resource) throw new Error(`no type "${input.type}" or resource "${input.resource}"`);
  const response = await page.request.post('/scheduler/v1/bookings', {
    data: {
      booking_type_id: type.id,
      start: input.start,
      end: input.end,
      resources: [{ resource_id: resource.id }],
      description: input.description,
      ...(input.status ? { status: input.status } : {}),
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Booking;
}

export async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let found = await locator.boundingBox();
  if (!found) {
    // A repaint may have replaced the element between finding and measuring it: find it again.
    await locator.waitFor({ state: 'visible', timeout: 5_000 });
    found = await locator.boundingBox();
  }
  if (!found) throw new Error('not on screen');
  return found;
}

export async function center(locator: Locator): Promise<Point> {
  const { x, y, width, height } = await box(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

/** The bars a resource's row shows: Bryntum keeps a removed bar's element for reuse, marked `b-released`. */
export async function rowBars(page: Page, resource: string): Promise<Locator> {
  const resourceId = await rowId(page, resource);
  return page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${resourceId}"]:not(.b-released)`);
}

/**
 * A bar's center once the timeline has stopped moving bars. A bar added or removed lays its row out again a frame or
 * more later, animated for 200 ms (`b-animating`): a bar measured before then is where it was, and a drag from there
 * starts beside it.
 */
export async function stillCenter(page: Page, locator: Locator): Promise<Point> {
  let last: Point | undefined;
  await expect
    .poll(async () => {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const moving = await page.locator('os-timeline .b-animating').count();
      const now = await center(locator);
      const still = moving === 0 && last !== undefined && now.x === last.x && now.y === last.y;
      last = now;
      return still;
    })
    .toBe(true);
  if (!last) throw new Error('not on screen');
  return last;
}

export async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** The answer to the next write to a booking that isn't a dry run (the form checks as the user types). */
export function nextWrite(page: Page, method: 'POST' | 'PATCH') {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === method &&
      url.pathname.startsWith('/scheduler/v1/bookings') &&
      !url.searchParams.has('dry_run')
    );
  });
}

/** The sheet a booking opens in over a view (M5 spec §6): the timeline's unless told otherwise; and the form in it. */
export function sheet(page: Page, view = 'os-timeline'): Locator {
  return page.locator(`${view} dialog.os-sheet`);
}

export function sheetForm(page: Page, view = 'os-timeline'): Locator {
  return sheet(page, view).locator('os-booking-form');
}

/** Opens a bar's booking in the form: a double click, then the form shows its title. */
export async function openForm(page: Page, target: Locator): Promise<Locator> {
  await target.dblclick();
  const form = sheetForm(page);
  await expect(form.locator('h2')).toBeVisible();
  return form;
}

/** Says that what was entered in the form over the view may go, which it asks before it closes. */
export async function discardChanges(page: Page): Promise<void> {
  await page
    .getByRole('dialog', { name: 'Discard your changes?' })
    .getByRole('button', { name: 'Discard', exact: true })
    .click();
}

/** One of the form's controls by its name: `type`, `booked-for`, `confirm`, `description`, `amount`, `save`, … */
export function formField(form: Locator, name: string): Locator {
  return form.locator(`[name="${name}"]`);
}

/** The form's lines about its last check: refusals, conflicts, warnings and what each quota is used for. */
export function formLines(form: Locator): Locator {
  return form.locator('.osf-lines p');
}

/** A resource in the form's picker, by its name. */
export function pick(form: Locator, name: string): Locator {
  return form
    .locator('.osf-option')
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .locator('input');
}

/**
 * A time row of the form: its date (Bryntum's DateField: Shift+ArrowUp is a day later), its half-day choice, and
 * its time (Bryntum's TimeField: ArrowUp in the hour is an hour later; the model puts it on the type's grid).
 */
export function when(form: Locator, edge: 'start' | 'end') {
  const row = form.locator(`.osf-time[data-edge="${edge}"]`);
  return {
    date: row.locator('.osf-date input'),
    half: row.locator(`select[name="${edge}-half"]`),
    time: row.locator('.osf-clock'),
    hour: row.locator('.osf-clock bry-time input').first(),
  };
}

/** Saves the form, and answers the booking as the server saved it: `POST` makes one, `PATCH` changes one. */
export async function saveForm(form: Locator, method: 'POST' | 'PATCH'): Promise<Booking> {
  const written = nextWrite(form.page(), method);
  await formField(form, 'save').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(method === 'POST' ? 201 : 200);
  return (await response.json()) as Booking;
}

/** A view's toasts: the timeline's unless told otherwise. */
export function toast(page: Page, view = 'os-timeline'): Locator {
  return page.locator(`${view} .os-toast-text`);
}

export function warning(page: Page): Locator {
  return page.locator('os-timeline .os-toast-warning .os-toast-text');
}

/** The browsers that tests open for other users: `test.afterEach(closeWindows)` closes them. */
const windows: BrowserContext[] = [];

export async function closeWindows(): Promise<void> {
  for (const context of windows.splice(0)) await context.close();
}

/**
 * `user` in a browser of their own, with the test project's options, signed in on `query`; `prepare` runs before the
 * page opens.
 */
export async function newWindow(
  browser: Browser,
  user: string,
  query: string,
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<Page> {
  const page = await windowPage(browser, prepare);
  await open(page, query, user);
  return page;
}

/** `user` in a browser of their own, signed in on one of the demo's other pages (`openPage`). */
export async function newPageWindow(
  browser: Browser,
  user: string,
  path: string,
  query: string,
  element: string,
): Promise<Page> {
  const page = await windowPage(browser);
  await openPage(page, path, query, user, element);
  return page;
}

async function windowPage(browser: Browser, prepare?: (context: BrowserContext) => Promise<unknown>): Promise<Page> {
  const { baseURL, locale, timezoneId, viewport } = test.info().project.use;
  const context = await browser.newContext({ baseURL, locale, timezoneId, viewport });
  windows.push(context);
  await prepare?.(context);
  return context.newPage();
}

export interface Requests {
  /** How many were sent, and how many of them are still open. */
  sent: number;
  open: number;
  /** Their addresses, in the order they were sent. */
  urls: URL[];
}

/** Counts the requests whose path ends with `suffix` from now on. */
export function requestsTo(context: BrowserContext, suffix: string): Requests {
  const seen: Requests = { sent: 0, open: 0, urls: [] };
  const ours = (request: Request) => new URL(request.url()).pathname.endsWith(suffix);
  context.on('request', (request) => {
    if (!ours(request)) return;
    seen.sent++;
    seen.open++;
    seen.urls.push(new URL(request.url()));
  });
  const done = (request: Request) => {
    if (ours(request)) seen.open--;
  };
  context.on('requestfinished', done);
  context.on('requestfailed', done);
  return seen;
}

/** What's on screen of the time axis: from and to, as the display zone's `YYYY-MM-DD HH:mm`. */
export async function onScreen(page: Page): Promise<[string, string]> {
  return page.evaluate(() => {
    const { bryntum } = globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } };
    const { startDate, endDate } = (
      bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true) as {
        visibleDateRange: { startDate: Date; endDate: Date };
      }
    ).visibleDateRange;
    // Bryntum's dates are the display zone's wall clock; a pixel of a month is 36 minutes, so whole hours will do.
    const text = (date: Date) => {
      const hour = new Date(Math.round(date.getTime() / 3_600_000) * 3_600_000);
      return new Date(hour.getTime() - hour.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ');
    };
    return [text(startDate), text(endDate)];
  });
}

/** The workspace's bookings may start at any minute, as in Equipment & rooms ("Out of service" does). */
export async function bookedByTheMinute(page: Page): Promise<void> {
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read: { booking_types: Record<string, unknown>[] } = await response.json();
    for (const type of read.booking_types) Object.assign(type, { granularity: 'minute', minute_step: 1 });
    await route.fulfill({ response, json: read });
  });
}

/** Whether all of `day` is on screen, once the view stands still. */
export async function showsAllOf(page: Page, day: string): Promise<void> {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  await page.waitForTimeout(600);
  const [from, to] = await onScreen(page);
  expect(from <= `${day} 00:00` && to >= `${next} 00:00`, `${day} within ${from} to ${to}`).toBe(true);
}

/** The bookings the timeline reads are replaced by one for each of `times`, all on the row of the first of them. */
export async function booked(page: Page, times: readonly (readonly [start: string, end: string])[]): Promise<void> {
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read = (await response.json()) as { bookings: Record<string, unknown>[]; blocked_periods: unknown[] };
    const sample = read.bookings[0];
    if (sample)
      read.bookings = times.map(([start, end], at) => {
        const id = `00000000-0000-4000-8000-${String(at).padStart(12, '0')}`;
        return { ...sample, id, start, end, name: `Booking number ${at}`, series_id: null, recurrence_id: null };
      });
    read.blocked_periods = [];
    await route.fulfill({ response, json: read });
  });
}

/** The page's rule from its first paint on, as a stylesheet of its own would have it. */
export async function dressedFrom(page: Page, look: Record<string, string>): Promise<void> {
  const css = `os-timeline { ${Object.entries(look)
    .map(([name, value]) => `${name}: ${value};`)
    .join(' ')} }`;
  await page.addInitScript((text) => {
    const style = document.createElement('style');
    style.textContent = text;
    document.addEventListener('DOMContentLoaded', () => document.head.append(style));
  }, css);
}
