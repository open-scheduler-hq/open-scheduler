/**
 * Every page of the app, once, with sample data, in light and in dark, on a desktop and 320 px wide (M11 plan, task
 * 12): its texts and its fields' edges stand out from their ground, its controls have names, its headings make sense,
 * nothing but what is meant to scrolls sideways, nothing is in the browser's language instead of the person's, and Tab
 * goes through it in the order one reads, never to a control behind the header or the phone's bar (look.ts has the
 * measures).
 *
 * The pages are the app's own list (js/app-web/src/routing/routes.tsx) and the products' as the server names them: one
 * without an entry here fails the test, so a new page gets one.
 */
import { readFileSync } from 'node:fs';
import type { Browser, Page, TestInfo } from '@playwright/test';
import ts from 'typescript';
import { type Api, addDays, every, invite, linkIn, mails, mondayIn, PEOPLE, person, readSeed, signedIn } from './api';
import { expect, problems, test, watch } from './fixtures';
import { measured, structure, tabbed } from './look';
import { germanOrganization, productWorkspace, startOfDay } from './products';
import { PACK_IDS } from './templates';

const ZONE = 'Europe/Berlin';

// A failure names the page and the part. A trace would keep the page as it was at every press of Tab, thousands of them.
test.use({ trace: 'off' });

/** The routes that show a page, by their whole path: not the frames around others, nor the ones that lead elsewhere. */
function routesOfTheApp(): string[] {
  const file = new URL('../../app-web/src/routing/routes.tsx', import.meta.url);
  const source = ts.createSourceFile(
    'routes.tsx',
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const attribute = (tag: ts.JsxOpeningLikeElement, name: string) => {
    const attributes = tag.attributes.properties.filter(ts.isJsxAttribute);
    return attributes
      .find((each) => each.name.getText() === name)
      ?.initializer?.getText()
      .replace(/^[{"`]+|[}"`]+$/g, '');
  };
  const visit = (node: ts.Node, base: string): boolean => {
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (tag?.tagName.getText() !== 'Route') {
      let any = false;
      ts.forEachChild(node, (child) => {
        any = visit(child, base) || any;
      });
      return any;
    }
    const path = attribute(tag, 'path') ?? '';
    const whole = path.startsWith('/') || !path ? path || base : `${base}/${path}`;
    let holds = false;
    if (ts.isJsxElement(node)) for (const child of node.children) holds = visit(child, whole) || holds;
    if (!holds && !attribute(tag, 'element')?.startsWith('<Navigate')) found.push(whole || '/');
    return true;
  };
  visit(source, '');
  return [...new Set(found)].sort();
}

/** What the pages with an id in their address show. */
type Sample = Record<
  | 'org'
  | 'workspace'
  | 'type'
  | 'quota'
  | 'period'
  | 'person'
  | 'booking'
  | 'series'
  | 'resource'
  | 'group'
  | 'role'
  | 'resourceType'
  | 'calendar'
  | 'webhook'
  | 'item'
  | 'category'
  | 'project'
  | 'plan'
  | 'phase'
  | 'task'
  | 'template'
  | 'invitation'
  | 'link'
  | 'visit',
  string
>;

/**
 * A visit's address, and what the server is made to say for a page a set-up installation doesn't show. `open`: what is
 * pressed there to open a dialog that has no address of its own; `name` tells such visits apart.
 */
type Address = { path: string; status?: Record<string, boolean>; name?: string; open?: (page: Page) => Promise<void> };
type Visit = string | Address;

const ADMIN = '/o/:org/admin';
const WORKSPACE = `${ADMIN}/advanced/workspaces/:workspace`;

/** The app's pages by area; `:workspace` and the like are the sample's. */
const PAGES: Record<string, Record<string, readonly Visit[]>> = {
  'signed out': {
    '/setup': [{ path: '/setup', status: { setup_required: true } }],
    '/sign-in': ['/sign-in'],
    '/sign-in/second-factor': ['/sign-in/second-factor'],
    '/sign-in/link': ['/sign-in/link'],
    '/sign-up': [{ path: '/sign-up', status: { sign_up: true } }],
    '/sign-up/check-email': ['/sign-up/check-email'],
    '/forgot-password': ['/forgot-password'],
    '/reset-password': ['/reset-password#code=nobody-made-this-code', '/reset-password'],
    '/verify-email': ['/verify-email'],
    '/invitation': ['/invitation#code=:invitation', '/invitation'],
    '/book': ['/book#link=:link', '/book'],
    '/visit': ['/visit#visit=:visit', '/visit'],
    '/*': ['/nowhere'],
  },
  'the account and the installation': {
    '/': ['/'],
    '/welcome': ['/welcome'],
    '/r/:resource': ['/r/:item'],
    ...own('/settings', ['profile', 'password', 'second-factor', 'sign-in', 'sessions', 'tokens', '*']),
    ...own('/admin', ['settings', 'email', 'ai', 'sign-in', 'organizations', 'users', '*']),
  },
  'the organization': {
    '/o/:org': ['/o/:org'],
    ...own('/o/:org', ['workspaces', 'start', 'people/import', 'people/lists']),
    // The list, a dialog over it, and a person's page.
    '/o/:org/people/:person?': ['', '/new', '/:person'].map((rest) => `/o/:org/people${rest}`),
    ...own('/o/:org', ['locations', 'approvals', 'inbox', 'bookings/:booking', '*']),
    // The list, and what is over it: the details of a booking, of a series, and of an item or a person.
    '/o/:org/my': ['', '?booking=:booking', '?series=:series', '?resource=:resource'].map(
      (rest) => `/o/:org/my${rest}`,
    ),
    '/o/:org/w/:workspace': ['timeline', 'calendar', 'list'].map((view) => `/o/:org/w/:workspace?view=${view}`),
    '/o/:org/r/:resource': ['/o/:org/r/:resource', '/o/:org/r/:item'],
    '/o/:org/series/:series': ['/o/:org/series/:series'],
    ...own('/o/:org/settings', ['notifications', 'substitutes', '*']),
    '/o/:org/settings/panels/:panel': ['/o/:org/settings/panels/ics.feeds'],
  },
  'the administration': {
    ...own(ADMIN, ['organization', 'ai', 'members', 'groups', 'groups/:group', 'assignments']),
    ...own(ADMIN, ['products', 'plugins', 'data', '*']),
    // A list and the dialog over it; a webhook has a page of its own.
    [`${ADMIN}/roles/:role?`]: ['', '/new', '/:role'].map((rest) => `${ADMIN}/roles${rest}`),
    [`${ADMIN}/webhooks/:webhook?`]: ['', '/new', '/:webhook'].map((rest) => `${ADMIN}/webhooks${rest}`),
    [ADMIN]: [ADMIN],
    [`${ADMIN}/plugins/panels/:panel`]: [`${ADMIN}/plugins/panels/none`],
    // A workspace has pages of its own; only the dialog that adds one is over the list.
    [`${ADMIN}/advanced/workspaces/new?`]: ['', '/new'].map((rest) => `${ADMIN}/advanced/workspaces${rest}`),
    ...over(`${ADMIN}/advanced/resource-types`, ':type', ':resourceType'),
    ...over(`${ADMIN}/advanced/resources`, ':resource'),
    ...over(`${ADMIN}/advanced/calendars`, ':calendar'),
  },
  'a workspace’s administration': {
    [WORKSPACE]: [WORKSPACE],
    ...own(WORKSPACE, ['tree', 'assignments', 'data', 'qr', '*']),
    ...over(`${WORKSPACE}/booking-types`, ':type'),
    ...over(`${WORKSPACE}/quotas`, ':quota'),
    ...over(`${WORKSPACE}/blocked-periods`, ':period'),
    [`${WORKSPACE}/panels/:panel`]: [`${WORKSPACE}/panels/none`],
  },
  // The products' pages are the server's: `PRODUCTS` below.
  products: {
    '/o/:org/p/:product/*': [],
    '/o/:org/${base}/*': [],
  },
};

/** The products' pages, by the product and the page, with the views a page has in its address. */
const PRODUCTS: Record<string, Record<string, readonly string[]>> = {
  'products.leave': { home: [''], calendar: [''], approvals: [''], reports: [''], settings: [''] },
  'products.equipment': {
    home: ['', '?all=1', '?resource=:item'],
    calendar: ['', '?show=timeline'],
    bookings: [''],
    desk: [''],
    all: ['', '?view=week', '?view=month', '?category=:category&q=x'],
    catalogue: [
      '',
      '?item=:item',
      '?category=:category',
      '?import=:category',
      '?import=all',
      '?qr=all',
      '?link=item%3A:item',
    ],
    qualifications: [''],
    reports: [''],
    settings: ['', '?item=:item', '?category=:category'],
  },
  'products.planning': {
    home: [''],
    mine: [''],
    projects: ['', '?project=new', '?project=:project'],
    reports: [''],
    settings: [''],
  },
  'products.gantt': {
    home: [
      '',
      '?plan=new',
      '?plan=:plan',
      '?plan=:plan&view=list',
      '?plan=:plan&view=history',
      '?plan=:plan&task=:task',
      '?plan=:plan&view=list&task=new',
    ],
    templates: ['', '?from=:template'],
  },
  'shelf.desk': { home: [''], book: [''], keep: [''] },
  'shelf.board': { home: [''] },
};
const BASES: Record<string, string> = {
  'products.leave': 'leave',
  'products.equipment': 'equipment',
  'products.planning': 'planning',
  'products.gantt': 'gantt',
};

/** Pages whose address is their route's, a `*` being one that isn't there. */
function own(base: string, paths: readonly string[]): Record<string, readonly string[]> {
  return Object.fromEntries(paths.map((path) => [`${base}/${path}`, [`${base}/${path.replace('*', 'nowhere')}`]]));
}

/** A list whose address may go on: the list, its form for a new entry over it, and `one`'s form or page. */
function over(list: string, last: string, one = last): Record<string, readonly string[]> {
  return { [`${list}/${last}?`]: [list, `${list}/new`, `${list}/${one}`] };
}

/** Makes the sample: an organization with every product, people, bookings and one of everything an admin keeps. */
async function sampleOf(alice: Api, name: string): Promise<Sample> {
  const org = await germanOrganization(alice, name, 'en', ZONE);
  const library = <R = { id: string }>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, org);
  const plugin = '/plugins/products';

  // The workspace with the engine's own pages: a template's, with its sample people and bookings.
  const { workspace } = await library<{ workspace: { id: string } }>('POST', '/templates/apply', {
    template: PACK_IDS.vacation,
    locale: 'en',
    samples: true,
    parameters: { time_zone: ZONE, country: 'DE', region: 'BY' },
  });
  for (const product of Object.keys(PRODUCTS)) await alice.app('POST', `/products/${product}`, { answers: {} }, org);

  const listed = <R = { id: string }>(path: string) => every<R>(alice, `${path}limit=100`, org);
  const [type] = await listed(`/booking-types?workspace_id=${workspace.id}&`);
  const [quota] = await listed(`/quotas?workspace_id=${workspace.id}&`);
  const monday = mondayIn(5);
  const window = `from=${mondayIn(-4)}T00:00:00Z&to=${monday}T00:00:00Z`;
  const [booking] = await listed(`/bookings?workspace_id=${workspace.id}&${window}&`);
  const at = (offset: number, time = '00:00') => `${addDays(monday, offset)}T${time}:00Z`;
  const period = await library('POST', '/blocked-periods', {
    workspace_id: workspace.id,
    name: 'Stocktaking',
    start: startOfDay(monday, ZONE),
    end: startOfDay(addDays(monday, 2), ZONE),
  });

  // People: Alice and Bob with their accounts, and Bob's request for Alice to decide.
  const bob = person(`Bob-${name.replace(/\W+/g, '-')}`);
  const bobId = await invite(alice, org, bob);
  const newPerson = async (who: string, account: string) => {
    const made = await library('POST', `${plugin}/people`, { name: who, fields: { joined: '2020-01-01' } });
    await library('POST', `${plugin}/people/${made.id}/link`, { user_id: account });
    return made.id;
  };
  await newPerson('Alice', alice.userId);
  const bobRow = await newPerson('Bob Bauer', bobId);
  const leave = await productWorkspace(alice, org, 'products.leave');
  const [vacation] = await listed(`/booking-types?workspace_id=${leave}&`);
  const asBob = await signedIn(bob);
  await asBob.library(
    'POST',
    '/bookings',
    {
      booking_type_id: vacation?.id,
      start: startOfDay(monday, ZONE),
      end: startOfDay(addDays(monday, 3), ZONE),
      resources: [{ resource_id: bobRow }],
    },
    org,
  );
  await asBob.request.dispose();

  // Equipment: a room, booked every week, a loan, and a project with an allocation.
  const equipment = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', `${plugin}/equipment`);
  const newItem = async (preset: string, itemName: string) => {
    const category = equipment.categories.find((each) => each.preset === preset);
    if (!category) throw new Error(`no ${preset}`);
    const item = await library('POST', `${plugin}/equipment/items`, {
      category_id: category.resource_type_id,
      name: itemName,
    });
    return { id: item.id, category: category.resource_type_id, type: category.booking_type_id };
  };
  const room = await newItem('room', 'Board room');
  const camera = await newItem('loan', 'Camera X1');
  const hours = (item: { id: string; type: string }) => ({
    booking_type_id: item.type,
    start: at(1, '09:00'),
    end: at(1, '10:00'),
    resources: [{ resource_id: item.id }],
  });
  const series = await library('POST', '/series', { ...hours(room), rule: 'FREQ=WEEKLY;COUNT=4', time_zone: ZONE });
  await library('POST', '/bookings', hours(camera));
  // A booking link for people without an account, and a visitor who asked and hasn't confirmed.
  const { url } = await library<{ url: string }>('POST', `${plugin}/equipment/links`, {
    kind: 'item',
    target_id: camera.id,
    max_minutes: 240,
    privacy_url: 'https://acme.example/privacy',
  });
  const linkCode = new URL(url).hash.replace(/^#link=/, '');
  const vera = `vera-${linkCode.toLowerCase()}@x.example`;
  await library('POST', `${plugin}/visitors/ask`, {
    link: linkCode,
    item_id: camera.id,
    start: at(2, '09:00'),
    end: at(2, '10:00'),
    name: 'Vera Example',
    email: vera,
    note: 'For the open day',
  });
  await expect.poll(async () => (await mails(alice.request, vera)).length, { timeout: 20_000 }).toBe(1);
  const [mail] = await mails(alice.request, vera);
  const project = await library<{ booking_type_id: string }>('POST', `${plugin}/planning/projects`, {
    name: 'Website relaunch',
    status: 'active',
    budget_hours: 200,
  });
  await library('POST', '/bookings', {
    booking_type_id: project.booking_type_id,
    start: startOfDay(monday, ZONE),
    end: startOfDay(addDays(monday, 5), ZONE),
    resources: [{ resource_id: bobRow, amount: 60 }],
  });

  // A plan with a group, a link, a milestone, a task without a date, a parked one and a marked period.
  const plan = await library('POST', `${plugin}/gantt/plans`, { name: 'Website relaunch' });
  const [phase, first, second] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const parked = crypto.randomUUID();
  await library('POST', `${plugin}/gantt/plans/${plan.id}/changes`, {
    id: crypto.randomUUID(),
    operations: [
      { op: 'task.add', id: phase, name: 'Concept' },
      { op: 'task.add', id: first, parent_id: phase, name: 'Interview the users', duration: 4 },
      { op: 'task.add', id: second, parent_id: phase, name: 'Plan the site structure', duration: 3 },
      { op: 'task.add', id: crypto.randomUUID(), name: 'Concept approved', milestone: true },
      { op: 'task.add', id: crypto.randomUUID(), name: 'Team photos', unscheduled: true },
      { op: 'task.add', id: parked, name: 'Podcast' },
      { op: 'link.add', id: crypto.randomUUID(), source_id: first, target_id: second, type: 'fs', lag: 1 },
      {
        op: 'period.add',
        id: crypto.randomUUID(),
        name: 'Trade fair',
        color: '#c0392b',
        start: monday,
        end: addDays(monday, 5),
      },
    ],
  });

  await library('POST', `${plugin}/gantt/plans/${plan.id}/changes`, {
    id: crypto.randomUUID(),
    operations: [{ op: 'task.change', id: parked, version: 1, parked: true }],
  });

  const template = await library('POST', `${plugin}/gantt/plans/${plan.id}/template`, {
    name: 'Our relaunch',
    description: 'How we renew a website, from the first talk to the approval.',
  });

  // What an administrator keeps.
  const group = await alice.app<{ id: string }>('POST', '/organization/groups', { name: 'Approvers' }, org);
  const [role] = await library<{ id: string }[]>('POST', '/roles/presets');
  const webhook = await library('POST', '/webhooks', { url: 'https://hooks.example/bookings', events: ['booking.*'] });
  await library('POST', '/plugins/ics/feeds', { name: 'My calendar' });
  const [calendar] = await listed('/calendars?');
  const invitation = await alice.app<{ id: string }>(
    'POST',
    '/organization/invitations',
    { email: 'eve@x.example' },
    org,
  );
  const { link } = await alice.app<{ link: string }>(
    'POST',
    `/organization/invitations/${invitation.id}/link`,
    undefined,
    org,
  );
  const need = (found: { id: string } | undefined) => {
    if (!found) throw new Error('the sample misses something');
    return found.id;
  };
  return {
    org,
    workspace: workspace.id,
    type: need(type),
    quota: need(quota),
    period: period.id,
    person: bobRow,
    booking: need(booking),
    series: series.id,
    resource: bobRow,
    group: group.id,
    role: need(role),
    resourceType: camera.category,
    calendar: need(calendar),
    webhook: webhook.id,
    item: camera.id,
    category: camera.category,
    project: project.booking_type_id,
    plan: plan.id,
    phase,
    task: second,
    template: template.id,
    invitation: new URL(link).hash.replace(/^#code=/, ''),
    link: linkCode,
    visit: new URL(linkIn(mail?.text ?? '', '/visit')).hash.replace(/^#visit=/, ''),
  };
}

/** Safari's Tab stops at fields alone unless Option is held. */
const tabOf = (browserName: string) => (browserName === 'webkit' ? 'Alt+Tab' : 'Tab');

test('every page of the app has an entry', async () => {
  const known = Object.values(PAGES).flatMap((area) => Object.keys(area));
  expect(known.sort()).toEqual(routesOfTheApp());
  const alice = await signedIn(PEOPLE.alice);
  const products = await alice.app<{ id: string; pages: { id: string }[] }[]>(
    'GET',
    '/products',
    undefined,
    readSeed().organization,
  );
  const listed = products.map(({ id, pages }) => [id, pages.map((page) => page.id).sort()]);
  expect(Object.fromEntries(listed)).toEqual(
    Object.fromEntries(Object.entries(PRODUCTS).map(([id, pages]) => [id, Object.keys(pages).sort()])),
  );
  await alice.request.dispose();
});

test('the measures see what they are for', async ({ page, browserName }) => {
  await measured(page);
  // High enough for all but the last link, whatever the system's fonts: a control over the window's edge is a find too.
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('about:blank');
  await page.setContent(`
    <meta name="viewport" content="width=device-width">
    <style>
      body { margin: 0; font: 16px sans-serif; background: #fff }
      header { position: sticky; top: 0; height: 60px; background: #fff }
      input { border: 1px solid #ccc }
      .quiet:focus { outline: none }
      .faint:focus { outline: 2px solid #ddd }
      .row { display: flex; flex-direction: row-reverse; justify-content: flex-end }
    </style>
    <header></header>
    <h1>Title</h1><h3>Skipped</h3>
    <table><tbody><tr><td>See <a href="#end" style="color: #00c">the guide</a>.</td><td><a href="#end" style="color: #00c">A row</a></td></tr></tbody></table>
    <div data-page-actions><button class="MuiButton-contained">Main</button><a href="#end">After it</a></div>
    <p style="color: #888">Too faint</p>
    <p style="color: #888; font-size: 24px">Large enough</p>
    <p style="background: #000"><span style="color: #333; opacity: 0.9">On black</span></p>
    <div style="width: 400px">Too wide</div>
    <p>Montag, 28 December</p><p title="7,5">Dec 24, 2026: 1,250 h</p>
    <div style="overflow-x: auto"><div style="width: 400px">In a box of its own</div></div>
    <div style="overflow-x: auto; width: 200px">
      <table aria-label="Members"><tbody><tr>
        <td style="overflow-wrap: anywhere; width: 1px">Password</td><td style="min-width: 300px">In one line</td>
      </tr></tbody></table>
    </div>
    <input id="twice" aria-label="Pale edge"><i id="twice"></i>
    <button></button>
    <button class="quiet">No ring</button>
    <button class="faint">Faint ring</button>
    <button tabindex="-1">Out of reach</button>
    <div class="row"><button>Read second</button><button>Read first</button></div>
    <div style="height: 1200px"></div>
    <a href="#end">Far down</a>`);
  const look = await page.evaluate(() => ({
    contrast: window.__osLook.contrast(),
    twins: window.__osLook.twins(),
    wide: window.__osLook.tooWide(),
    squeezed: window.__osLook.squeezed(),
    german: window.__osLook.german(),
  }));
  expect(look.contrast.map((line) => line.split(':')[0])).toEqual([
    'text "Too faint" (p)',
    'text "On black" (span)',
    'edge of "Pale edge" (input)',
  ]);
  expect(look.twins).toEqual(['id "twice" twice']);
  expect(look.german).toEqual(['"Montag" in "Montag, 28 December" (p)', '"7,5" in "Dec 24, 2026: 1,250 h" (p)']);
  expect(look.squeezed).toEqual([
    expect.stringMatching(/^the table "Members" scrolls sideways, by \d+ px$/),
    '"Password" is broken in "Members"',
  ]);
  expect(look.wide).toEqual(['the page scrolls sideways', '"Too wide" (div) is from 0 to 400 of 320']);
  expect(await structure(page)).toEqual([
    'a button without a name, after - textbox "Pale edge"',
    'heading "Skipped" is of level 3 after 1',
    'the main button "Main" is not the last beside the page\'s name',
    'underlined in its table: "A row"',
  ]);
  const tab = tabOf(browserName);
  expect(await tabbed(page, tab)).toEqual([
    `${tab} to "No ring" (button.quiet): shows no focus ring`,
    expect.stringMatching(/^[+\w]+ to "Faint ring" \(button\.faint\): its focus ring is 1\.\d+:1/),
    `${tab} never reaches "Out of reach" (button)`,
    'Tab goes back from "Read second" (button) to "Read first" (button)',
  ]);
  // Half behind the header, which stays over the window's top.
  const behind = await page.evaluate(() => {
    const [button] = document.getElementsByClassName('faint');
    if (!(button instanceof HTMLElement)) return [];
    scrollTo(0, button.offsetTop - 60 + 7);
    button.focus({ preventScroll: true });
    return window.__osLook.stop()?.problems;
  });
  expect(behind).toContain('7 px of it are under the top');
});

test('over an open dialog, the measures are the dialog’s', async ({ page, browserName }) => {
  await measured(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('about:blank');
  await page.setContent(`
    <style>
      body { margin: 0; font: 16px sans-serif; background: #fff }
      header { position: sticky; top: 0; height: 200px; background: #fff }
      .dialog { position: fixed; inset: 0; background: #fff }
      .dialog-body { height: 300px; overflow: auto }
    </style>
    <div aria-hidden="true"><header></header><h1>Page</h1><button tabindex="-1">Behind</button></div>
    <div class="dialog" role="dialog" aria-label="Link: Camera">
      <h2>Link: Camera</h2>
      <div class="dialog-body">
        <button>First</button>
        <div style="height: 400px"></div>
        <button id="low" style="height: 40px">Low</button>
        <div style="height: 200px"></div>
      </div>
      <button>Save</button>
    </div>`);
  expect(await structure(page)).toEqual([]);
  // Nothing of it is under the page's header, and what is behind it is no control of it.
  expect(await tabbed(page, tabOf(browserName))).toEqual([]);
  const cut = await page.evaluate(() => {
    const [low, body] = [document.getElementById('low'), document.querySelector('.dialog-body')];
    if (!low || !body) return [];
    // Its last 9 px are behind the dialog's buttons.
    body.scrollTop += low.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom - 9;
    low.focus({ preventScroll: true });
    return window.__osLook.stop()?.problems;
  });
  expect(cut).toContain('9 px of it are under the bottom');
  // A text for a screen reader alone, far down in the part that scrolls, but hung up on the dialog. (An iPhone lays this
  // page out 1960 px high.)
  const twoScrolls = () => page.evaluate(() => window.__osLook.twoScrolls());
  expect(await twoScrolls()).toEqual([]);
  await page.evaluate(() => {
    const [dialog, body] = [document.querySelector('.dialog'), document.querySelector('.dialog-body')];
    if (dialog instanceof HTMLElement) dialog.style.overflow = 'auto';
    body?.insertAdjacentHTML('beforeend', '<span style="position: absolute; top: 3000px">Delete</span>');
  });
  expect(await twoScrolls()).toEqual([expect.stringMatching(/^the dialog itself scrolls, by \d+ px$/)]);
  await page.evaluate(() => document.querySelector('.dialog-body')?.setAttribute('style', 'position: relative'));
  expect(await twoScrolls()).toEqual([]);
});

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 320, height: 640 };

/** Until the page is all there: its heading, nothing still loading, and no request on its way. */
async function settled(page: Page, open: ReadonlySet<unknown>): Promise<void> {
  // Behind an open dialog too, where it is there for the eye alone.
  await expect(page.locator('h1').first()).toBeVisible();
  let quiet = 0;
  await expect
    .poll(
      async () => {
        const busy = open.size > 0 || (await page.locator('[aria-busy="true"]').count()) > 0;
        quiet = busy ? 0 : quiet + 1;
        return quiet;
      },
      { intervals: [25], message: `${page.url()} is still loading` },
    )
    .toBeGreaterThan(2);
}

/** A page of `browser`'s with the measures in it, and the requests it waits for. */
async function visitor(browser: Browser, state?: Awaited<ReturnType<Api['request']['storageState']>>) {
  const context = await browser.newContext({
    viewport: DESKTOP,
    colorScheme: 'light',
    // Alice's account is in English: what this browser writes in its own language shows.
    ...(state && { storageState: state, locale: 'de-DE' }),
  });
  const page = await context.newPage();
  await watch(page);
  await measured(page);
  const open = new Set<unknown>();
  page.on('request', (request) => {
    // Another page forgets the requests of the one before; an address that only changes doesn't.
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) open.clear();
    // A stream of changes stays open for good.
    if (!/\/stream(\?|$)/.test(request.url())) open.add(request);
  });
  page.on('requestfinished', (request) => open.delete(request));
  page.on('requestfailed', (request) => open.delete(request));
  return { page, open };
}

/** The person's system turns light or dark, and the page with it. */
async function mode(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await expect(page.locator('html')).toHaveAttribute('data-scheme', scheme);
}

/** What is wrong with the page at `visit`, each line with the screen it was seen on. */
async function checked(page: Page, open: Set<unknown>, visit: Address): Promise<string[]> {
  const found: string[] = [];
  const add = (where: string, lines: string[]) => found.push(...lines.map((line) => `${where}: ${line}`));
  await page.setViewportSize(DESKTOP);
  const { path, status } = visit;
  await page.unrouteAll();
  if (status) {
    await page.route('**/api/app/v1/status', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), ...status } });
    });
  }
  await page.goto(path);
  await mode(page, 'light');
  await settled(page, open);
  if (visit.open) {
    await visit.open(page);
    await expect(page.getByRole('dialog')).toBeVisible();
    await settled(page, open);
  }
  const contrast = () => page.evaluate(() => window.__osLook.contrast());
  add('light', await contrast());
  // A sample's id that is wrong would have the "not found" page measured instead. Some addresses are meant to: one
  // that isn't there, a plugin's panel that isn't.
  const lost = await page.getByRole('heading', { name: /^(Page not found|Seite nicht gefunden)$/ }).count();
  if (lost > 0 && !/\/(nowhere|none)$/.test(path)) add('page', ['there is nothing at this address']);
  add('page', await structure(page));
  add('page', await page.evaluate(() => window.__osLook.twins()));
  add('page', await page.evaluate(() => window.__osLook.squeezed()));
  const twoScrolls = () => page.evaluate(() => window.__osLook.twoScrolls());
  add('page', await twoScrolls());
  add('language', await page.evaluate(() => window.__osLook.german()));
  add('light', await tabbed(page, 'Tab'));
  await mode(page, 'dark');
  add('dark', await contrast());
  await page.setViewportSize(PHONE);
  await settled(page, open);
  add('phone', await page.evaluate(() => window.__osLook.tooWide()));
  add('phone', await twoScrolls());
  add('phone, dark', await contrast());
  add('phone', await structure(page));
  add('phone, dark', await tabbed(page, 'Shift+Tab'));
  await mode(page, 'light');
  add('phone, light', await contrast());
  return [...new Set(found)];
}

let made: Promise<{ sample: Sample; state: Awaited<ReturnType<Api['request']['storageState']>> }> | undefined;
/** The sample and Alice's session, made once for the file. */
function sample(tag: string) {
  made ??= (async () => {
    const alice = await signedIn(PEOPLE.alice);
    await alice.app('PATCH', '/me', { locale: 'en' });
    const found = { sample: await sampleOf(alice, `Every page ${tag}`), state: await alice.request.storageState() };
    await alice.request.dispose();
    return found;
  })();
  return made;
}

test.afterAll(async () => {
  if (!made) return;
  // The other specs' Alice reads the language of their browser.
  const alice = await signedIn(PEOPLE.alice);
  await alice.app('PATCH', '/me', { locale: null });
  await alice.request.dispose();
});

/** An address with the sample's ids in it. */
const filled = (path: string, sample: Sample) =>
  path.replace(/:(\w+)/g, (all, key: string) => encodeURIComponent(sample[key as keyof Sample] ?? all));

/** Every product's pages, as one area. */
const productVisits = Object.entries(PRODUCTS).flatMap(([product, pages]) => {
  const base = `/o/:org/${BASES[product] ?? `p/${product}`}`;
  return Object.entries(pages).flatMap(([page, views]) =>
    views.map((view) => `${page === 'home' ? base : `${base}/${page}`}${view}`),
  );
});

/** An entry of the menu of the plan on the page, by the words of the English account. */
const inPlanMenu = (entry: string) => async (page: Page) => {
  await page.getByRole('button', { name: 'More for Website relaunch' }).click();
  await page.getByRole('menuitem', { name: entry }).click();
};

/** An entry of the menu "View" of the plan on the page. */
const inViewMenu = (entry: string) => async (page: Page) => {
  await page.getByRole('button', { name: /^View: / }).click();
  await page.getByRole('menuitem', { name: entry }).click();
};

/**
 * The dialogs of Gantt plans that a button opens: a plan's settings, from the list and from the plan, its people, what
 * a view of it consists of, its marked periods, what is made from it, the copy of a group, and a template's name.
 */
const GANTT_DIALOGS: readonly Address[] = [
  {
    name: 'plans, Edit',
    path: '/o/:org/gantt',
    open: (page) => page.getByRole('button', { name: /^Edit Website relaunch/ }).click(),
  },
  { name: 'plan, Edit', path: '/o/:org/gantt?plan=:plan', open: inPlanMenu('Edit') },
  { name: 'plan, People', path: '/o/:org/gantt?plan=:plan', open: inPlanMenu('People') },
  {
    name: 'plan, Filter',
    path: '/o/:org/gantt?plan=:plan',
    open: async (page) => {
      await page.getByRole('button', { name: 'Filter', exact: true }).click();
      const add = page.getByRole('button', { name: 'Add a condition' });
      await add.click();
      await add.click();
    },
  },
  ...['Columns…', 'Sorting and grouping…', 'Color by…', 'Save as…'].map((entry) => ({
    name: `plan, ${entry}`,
    path: '/o/:org/gantt?plan=:plan',
    open: inViewMenu(entry),
  })),
  { name: 'plan, Marked periods', path: '/o/:org/gantt?plan=:plan', open: inPlanMenu('Marked periods') },
  {
    name: 'plan, Edit a period',
    path: '/o/:org/gantt?plan=:plan&view=list',
    open: async (page) => {
      await page.getByRole('button', { name: 'Edit marked periods' }).click();
      await page.getByRole('button', { name: 'Edit “Trade fair”' }).click();
    },
  },
  { name: 'plan, Save as a template', path: '/o/:org/gantt?plan=:plan', open: inPlanMenu('Save as a template') },
  { name: 'plan, Copy plan', path: '/o/:org/gantt?plan=:plan', open: inPlanMenu('Copy plan') },
  ...['Concept', 'Task\tStart\tCost\nConcept\t3/4/2027\tsoon\nTests\t4/5/2020\t'].map((text, n) => ({
    name: `plan, Paste tasks…, ${n === 0 ? 'a name' : 'with what can’t be read, and a date before the plan'}`,
    path: '/o/:org/gantt?plan=:plan',
    open: async (page: Page) => {
      await inPlanMenu('Paste tasks…')(page);
      await page.getByRole('textbox', { name: 'Copied rows' }).fill(text);
      await page.getByRole('table', { name: 'What is added' }).waitFor();
    },
  })),
  {
    name: 'plan, Duplicate group',
    path: '/o/:org/gantt?plan=:plan&view=list&task=:phase',
    open: (page) => page.getByRole('button', { name: 'Duplicate group' }).click(),
  },
  {
    name: 'templates, Edit',
    path: '/o/:org/gantt/templates',
    open: (page) => page.getByRole('button', { name: /^Edit Our relaunch/ }).click(),
  },
];

const AREAS: Record<string, readonly Visit[]> = {
  ...Object.fromEntries(Object.entries(PAGES).map(([area, pages]) => [area, Object.values(pages).flat()])),
  products: productVisits,
  'the dialogs of Gantt plans': GANTT_DIALOGS,
};

/**
 * Pages with long forms, for Firefox and Safari: there it is each browser's own doing how far a page scrolls to what
 * takes the focus, and how much room its fields take.
 */
const FORMS: readonly Visit[] = [
  '/settings/profile',
  '/o/:org/people/new',
  '/o/:org/equipment/catalogue?item=:item',
  '/o/:org/equipment/catalogue?link=item%3A:item',
  '/o/:org/gantt?plan=new',
  '/o/:org/gantt?plan=:plan&task=:task',
  '/o/:org/planning/projects?project=:project',
  `${ADMIN}/organization`,
  `${ADMIN}/advanced/resource-types/:resourceType`,
  `${ADMIN}/webhooks/new`,
  `${WORKSPACE}/booking-types/:type`,
  `${WORKSPACE}/quotas/:quota`,
];

/** Visits `visits` one after the other with `check`, and expects it to find nothing on any of them. */
async function visited(
  browser: Browser,
  info: TestInfo,
  visits: readonly Visit[],
  check: typeof checked,
  signedOut = false,
): Promise<void> {
  test.setTimeout(120_000);
  const { sample: ids, state } = await sample(`${info.project.name}${info.retry}-${info.workerIndex}`);
  const { page, open } = await visitor(browser, signedOut ? undefined : state);
  const found: Record<string, string[]> = {};
  for (const visit of visits) {
    const at = typeof visit === 'string' ? { path: visit } : visit;
    const lines = await check(page, open, { ...at, path: filled(at.path, ids) });
    if (lines.length > 0) found[at.name ?? at.path] = lines;
  }
  expect(found).toEqual({});
  expect(problems(page)).toEqual([]);
  await page.context().close();
}

for (const [area, visits] of Object.entries(AREAS)) {
  test(`${area}: readable, named, in order and never too wide`, async ({ browser, browserName }, info) => {
    test.skip(browserName !== 'chromium', 'every page in Chromium; the others where they differ');
    await visited(browser, info, visits, checked, area === 'signed out');
  });
}

test('the long forms on a phone: never too wide, and Tab stops in sight both ways', async ({
  browser,
  browserName,
}, info) => {
  test.skip(browserName === 'chromium', 'Chromium has every page');
  const tab = tabOf(browserName);
  await visited(browser, info, FORMS, async (page, open, { path }) => {
    await page.setViewportSize(PHONE);
    await page.goto(path);
    await settled(page, open);
    const found = [
      ...(await page.evaluate(() => window.__osLook.tooWide())),
      ...(await tabbed(page, tab)),
      ...(await tabbed(page, `Shift+${tab}`)),
    ];
    // Safari's Tab passes a colour's field by, with Option too.
    return browserName === 'webkit' ? found.filter((line) => !/never reaches "color" \(input/.test(line)) : found;
  });
});
